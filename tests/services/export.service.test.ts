import { describe, expect, it } from "vitest";
import { Repository } from "../../src/database/repository.ts";
import { crc32 } from "../../src/export/zip.ts";
import { buildExport, buildWorkbook, exportFilename, netEffect, type ExportData } from "../../src/services/export.service.ts";
import { periodFor } from "../../src/shared/period.ts";
import type { Transaction } from "../../src/shared/types.ts";
import { unzip } from "../export/unzip.ts";
import { payment, sqliteTestDb } from "../helpers.ts";

const TODAY = "2026-12-20";
const NOW = new Date("2026-12-20T08:00:00Z");
const SHOP = { id: 1, name: "Yiyi Shop" };
const at = (date: string, hour = 10) => `${date}T${String(hour - 7).padStart(2, "0")}:00:00.000Z`;

async function seededRepo() {
  const repo = new Repository(sqliteTestDb());
  const add = (o: Parameters<typeof payment>[0]) => repo.insertTransaction(payment({ chatId: null, messageId: null, ...o }));
  await add({ bank: "ABA", currency: "USD", amountMinor: 1250, transactionAt: at("2026-12-01"), reference: "179775312896071" });
  await add({ bank: "ABA", currency: "KHR", amountMinor: 1900000, transactionAt: at("2026-12-01", 14) });
  await add({ bank: "ACLEDA", currency: "USD", amountMinor: 4000, transactionAt: at("2026-12-19") });
  await add({ bank: "ABA", currency: "USD", type: "REFUND", amountMinor: 250, refundOf: 1, source: "MANUAL", transactionAt: at("2026-12-19") });
  await add({ bank: "ABA", currency: "USD", type: "TRANSFER", amountMinor: 99999, transactionAt: at("2026-12-20") });
  await add({ bank: "ACLEDA", currency: "KHR", status: "VOIDED", amountMinor: 5000000, transactionAt: at("2026-12-20") });
  await add({ shopId: 2, bank: "ABA", currency: "USD", amountMinor: 777777, transactionAt: at("2026-12-20") }); // other shop
  await add({ bank: "ABA", currency: "USD", amountMinor: 3000, transactionAt: at("2026-11-05") }); // last month
  return repo;
}

const request = (period = periodFor("month", TODAY), extra: { fullNames?: boolean; bank?: "ABA" | "ACLEDA" } = {}) => ({
  shop: SHOP,
  period,
  bank: extra.bank,
  todayDate: TODAY,
  now: NOW,
  fullNames: extra.fullNames ?? true,
});

describe("buildExport", () => {
  it("builds the month's file from this shop's transactions only", async () => {
    const repo = await seededRepo();
    const result = await buildExport(repo, request());
    expect(result).toMatchObject({
      kind: "file",
      filename: "yiyi-shop_income_2026-12.xlsx",
      transactionCount: 6,
      net: { USD: 1250 + 4000 - 250, KHR: 1900000 },
      periodText: "December 2026 (to 20 Dec) · All banks",
    });
    if (result.kind !== "file") return;
    const files = unzip(result.bytes, crc32);
    expect(files.get("xl/workbook.xml")).toContain('<sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Daily" sheetId="2" r:id="rId2"/><sheet name="Transactions" sheetId="3" r:id="rId3"/>');
    const transactions = files.get("xl/worksheets/sheet3.xml")!;
    expect(transactions).not.toContain("7777.77");
    // Bank references stay text (no 1.79775E+14) and Excel is told not to flag them.
    expect(transactions).toContain("<t xml:space=\"preserve\">179775312896071</t>");
    expect(transactions).toContain('numberStoredAsText="1"');
  });

  it("says when there is nothing to export", async () => {
    const repo = await seededRepo();
    expect(await buildExport(repo, request(periodFor("day", "2026-12-10")))).toEqual({ kind: "empty", periodText: "Thursday, 10 December 2026 · All banks" });
  });

  it("can export one bank only", async () => {
    const repo = await seededRepo();
    const result = await buildExport(repo, request(periodFor("month", TODAY), { bank: "ACLEDA" }));
    expect(result).toMatchObject({ kind: "file", filename: "yiyi-shop_income_2026-12_acleda.xlsx", transactionCount: 2, net: { USD: 4000, KHR: 0 } });
  });
});

describe("buildWorkbook", () => {
  async function data(period = periodFor("month", TODAY), fullNames = true): Promise<ExportData> {
    const repo = await seededRepo();
    return {
      shop: SHOP,
      period,
      end: period.to < TODAY ? period.to : TODAY,
      bank: undefined,
      transactions: await repo.listTransactions({ shopId: 1, from: period.from, to: period.to }),
      previous: undefined,
      openReviews: 2,
      generatedAt: NOW,
      fullNames,
    };
  }
  const sheet = (wb: ReturnType<typeof buildWorkbook>, name: string) => wb.sheets.find((s) => s.name === name)!;
  const cellValue = (c: unknown) => (c !== null && typeof c === "object" ? (c as { value?: unknown }).value : c);
  const findRow = (rows: readonly (readonly unknown[])[], label: string) => rows.find((r) => cellValue(r[0]) === label)!.map(cellValue);

  it("Summary: one table per currency, banks and total, with values matching the formulas' meaning", async () => {
    const wb = buildWorkbook(await data());
    const rows = sheet(wb, "Summary").rows;
    const tables = rows.flatMap((r, i) => (cellValue(r[0]) === "Total" ? [i] : []));
    expect(tables).toHaveLength(2);
    // USD: Payments, Gross, Refunds, Reversals, Net
    expect(rows[tables[0]! - 2]!.map(cellValue)).toEqual(["ABA", 1, 12.5, 2.5, 0, 10]);
    expect(rows[tables[0]! - 1]!.map(cellValue)).toEqual(["ACLEDA", 1, 40, 0, 0, 40]);
    expect(rows[tables[0]!]!.map(cellValue)).toEqual(["Total", 2, 52.5, 2.5, 0, 50]);
    expect(rows[tables[1]!]!.map(cellValue)).toEqual(["Total", 1, 19000, 0, 0, 19000]);
    expect(findRow(rows, "Days in this report")[1]).toBe(20);
    expect(findRow(rows, "Own-account transfers (not income)")[1]).toBe(1);
    expect(findRow(rows, "Voided or failed (not counted)")[1]).toBe(1);
    expect(findRow(rows, "Waiting in /review (not counted yet)")[1]).toBe(2);
    expect(findRow(rows, "Best day")).toEqual(["Best day", "19 Dec · USD 37.50", "1 Dec · KHR 19,000"]);
  });

  it("Daily: every day up to today with net income per bank, and a total row", async () => {
    const daily = sheet(buildWorkbook(await data()), "Daily");
    expect(daily.rows[0]!.map(cellValue)).toEqual(["Date", "Day", "ABA USD", "ACLEDA USD", "Total USD", "ABA KHR", "ACLEDA KHR", "Total KHR", "Payments"]);
    expect(daily.rows).toHaveLength(1 + 20 + 1 + 2); // header, days, total, blank, note
    expect(daily.rows[19]!.map(cellValue)).toEqual([46375, "Sat", -2.5, 40, 37.5, 0, 0, 0, 1]); // 19 Dec
    expect(daily.rows[21]!.map(cellValue)).toEqual(["Total", undefined, 10, 40, 50, 19000, 0, 19000, 3]);
  });

  it("adds a Monthly sheet only when the period spans months, and no Daily sheet for one day", async () => {
    expect(buildWorkbook(await data(periodFor("year", TODAY))).sheets.map((s) => s.name)).toEqual(["Summary", "Daily", "Monthly", "Transactions"]);
    expect(buildWorkbook(await data(periodFor("day", "2026-12-19"))).sheets.map((s) => s.name)).toEqual(["Summary", "Transactions"]);
  });

  it("Transactions: the requested columns, voided rows kept but not counted, names shortened in groups", async () => {
    const tx = sheet(buildWorkbook(await data(periodFor("month", TODAY), false)), "Transactions");
    expect(tx.rows[0]!.map(cellValue).slice(0, 7)).toEqual(["Date", "Time", "Bank", "Reference", "Currency", "Amount", "Status"]);
    const voided = tx.rows.find((r) => r[6] === "Voided")!;
    expect(cellValue(voided[8])).toBe(0); // net effect
    expect(tx.rows[1]![9]).toBe("TEST C."); // fictional customer, shortened
    expect(tx.rows.find((r) => r[7] === "Refund")![11]).toBe("Refund of #1");
    expect(tx.autoFilter).toBe(`A1:M${tx.rows.length}`);
  });
});

describe("helpers", () => {
  it("net effect: payments add, refunds and reversals subtract, transfers and voided rows don't count", () => {
    const t = (o: Partial<Transaction>) => ({ ...payment(), id: 1, businessDate: TODAY, createdAt: "", updatedAt: "", ...o }) as Transaction;
    expect(netEffect(t({ amountMinor: 500 }))).toBe(500);
    expect(netEffect(t({ type: "REFUND", amountMinor: 500 }))).toBe(-500);
    expect(netEffect(t({ type: "REVERSAL", amountMinor: 500 }))).toBe(-500);
    expect(netEffect(t({ type: "TRANSFER", amountMinor: 500 }))).toBe(0);
    expect(netEffect(t({ status: "VOIDED", amountMinor: 500 }))).toBe(0);
  });

  it("file names are safe and say what's inside", () => {
    expect(exportFilename(SHOP, periodFor("year", TODAY), undefined)).toBe("yiyi-shop_income_2026.xlsx");
    expect(exportFilename({ id: 7, name: "ហាងយីយី" }, periodFor("day", TODAY), "ABA")).toBe("shop-7_income_2026-12-20_aba.xlsx");
    expect(exportFilename(SHOP, { kind: "range", from: "2026-12-01", to: "2026-12-15" }, undefined)).toBe("yiyi-shop_income_2026-12-01_to_2026-12-15.xlsx");
  });
});
