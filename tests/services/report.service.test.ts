import { describe, expect, it } from "vitest";
import { Repository } from "../../src/database/repository.ts";
import { averagePayment, buildReport, figuresFrom, percentChange } from "../../src/services/report.service.ts";
import { periodFor } from "../../src/shared/period.ts";
import { formatReport } from "../../src/bot/formatters/report.formatter.ts";
import { payment, sqliteTestDb } from "../helpers.ts";

const TODAY = "2026-12-20";
/** A moment on a given shop-local date at 10:00. */
const at = (date: string) => `${date}T03:00:00.000Z`;

async function seededRepo() {
  const repo = new Repository(sqliteTestDb());
  const add = (o: Parameters<typeof payment>[0]) => repo.insertTransaction(payment({ chatId: null, messageId: null, ...o }));
  // Today — the numbers from the requested daily report example
  await add({ bank: "ABA", currency: "USD", amountMinor: 50000, transactionAt: at(TODAY) });
  await add({ bank: "ABA", currency: "USD", amountMinor: 32550, transactionAt: at(TODAY) });
  await add({ bank: "ABA", currency: "KHR", amountMinor: 20000000, transactionAt: at(TODAY) });
  await add({ bank: "ACLEDA", currency: "USD", amountMinor: 42000, transactionAt: at(TODAY) });
  await add({ bank: "ACLEDA", currency: "KHR", amountMinor: 15000000, transactionAt: at(TODAY) });
  // Yesterday
  await add({ bank: "ABA", currency: "USD", amountMinor: 100000, transactionAt: at("2026-12-19") });
  // Earlier this month and last month
  await add({ bank: "ACLEDA", currency: "USD", amountMinor: 20000, transactionAt: at("2026-12-02") });
  await add({ bank: "ABA", currency: "USD", amountMinor: 60000, transactionAt: at("2026-11-10") });
  // Never income
  await add({ type: "TRANSFER", amountMinor: 999999, transactionAt: at(TODAY) });
  await add({ status: "VOIDED", amountMinor: 888888, transactionAt: at(TODAY) });
  await add({ shopId: 2, amountMinor: 777777, transactionAt: at(TODAY) });
  return repo;
}

describe("income figures", () => {
  it("net = payments − refunds − reversals, per currency", () => {
    const f = figuresFrom([
      { currency: "USD", type: "PAYMENT", count: 3, totalMinor: 10000 },
      { currency: "USD", type: "REFUND", count: 1, totalMinor: 1500 },
      { currency: "USD", type: "REVERSAL", count: 1, totalMinor: 500 },
      { currency: "KHR", type: "PAYMENT", count: 2, totalMinor: 4000000 },
      { currency: "USD", type: "TRANSFER", count: 4, totalMinor: 999999 },
    ]);
    expect(f.gross).toEqual({ USD: 10000, KHR: 4000000 });
    expect(f.net).toEqual({ USD: 8000, KHR: 4000000 });
    expect(f.payments).toEqual({ USD: 3, KHR: 2 });
    expect(f.transferCount).toBe(4);
    expect(averagePayment(f, "USD")).toBe(3333); // 33.33
  });

  it("computes percentage change with integer maths", () => {
    expect(percentChange(12500, 10000)).toBe(250); // +25.0%
    expect(percentChange(9000, 10000)).toBe(-100); // −10.0%
    expect(percentChange(100, 0)).toBeUndefined();
  });
});

describe("buildReport", () => {
  it("builds the daily report: banks, total, net, comparison", async () => {
    const repo = await seededRepo();
    const r = await buildReport(repo, 1, periodFor("day", TODAY), undefined, TODAY);
    expect(r.byBank.ABA.gross).toEqual({ USD: 82550, KHR: 20000000 });
    expect(r.byBank.ACLEDA.gross).toEqual({ USD: 42000, KHR: 15000000 });
    expect(r.total.net).toEqual({ USD: 124550, KHR: 35000000 });
    expect(r.total.transferCount).toBe(1);
    expect(r.comparison?.label).toBe("vs yesterday");
    expect(r.comparison?.total.net).toEqual({ USD: 100000, KHR: 0 });
  });

  it("monthly: daily average over elapsed days and comparison with the same days last month", async () => {
    const repo = await seededRepo();
    const r = await buildReport(repo, 1, periodFor("month", TODAY), undefined, TODAY);
    expect(r.total.net.USD).toBe(82550 + 42000 + 100000 + 20000);
    expect(r.daysCounted).toBe(20);
    expect(r.dailyAverage).toEqual({ USD: Math.round(244550 / 20), KHR: 35000000 / 20 });
    expect(r.comparison?.label).toBe("vs same days last month");
    expect(r.comparison?.total.net.USD).toBe(60000);
  });

  it("weekly lists every day so far; yearly lists every month so far", async () => {
    const repo = await seededRepo();
    const week = await buildReport(repo, 1, periodFor("week", TODAY), undefined, TODAY);
    expect(week.days?.map((d) => d.date)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    expect(week.days?.at(-1)?.net).toEqual({ USD: 124550, KHR: 35000000 });

    const year = await buildReport(repo, 1, periodFor("year", TODAY), undefined, TODAY);
    expect(year.months).toHaveLength(12);
    expect(year.months?.[10]?.net.USD).toBe(60000);
    expect(year.months?.[11]?.net.USD).toBe(244550);
  });

  it("can be limited to one bank", async () => {
    const repo = await seededRepo();
    const r = await buildReport(repo, 1, periodFor("day", TODAY), "ACLEDA", TODAY);
    expect(r.total.net).toEqual({ USD: 42000, KHR: 15000000 });
  });

  it("formats the daily report like the requested example", async () => {
    const repo = await seededRepo();
    const text = formatReport(await buildReport(repo, 1, periodFor("day", TODAY), undefined, TODAY));
    expect(text).toContain("📊 <b>Daily income</b>\nTest Shop · Sunday, 20 December 2026");
    expect(text).toContain("<b>ABA</b> · 3 payments\n$825.50 · ៛200,000");
    expect(text).toContain("<b>ACLEDA</b> · 2 payments\n$420.00 · ៛150,000");
    expect(text).not.toContain("Total received"); // only shown when refunds make it differ from net
    expect(text).toContain("✅ <b>Net income</b>\n<b>$1,245.50</b>\n<b>៛350,000</b>");
    expect(text).toContain("5 payments");
    expect(text).toContain("Compared with yesterday: USD +24.6% · KHR new");
    expect(text).toContain("1 own-account transfer not counted as income");
    expect(text).not.toContain("9,999.99"); // transfer amount never shown as income
  });
});
