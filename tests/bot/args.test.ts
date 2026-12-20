import { describe, expect, it } from "vitest";
import { parseManualEntry, parseMoney } from "../../src/bot/commands/args.ts";
import { parseReportArgs } from "../../src/bot/handlers/reports.ts";

const TODAY = "2026-12-20";

describe("parseMoney", () => {
  it.each([
    ["12.50", { amountMinor: 1250 }],
    ["$12.50", { amountMinor: 1250, currency: "USD" }],
    ["12.50$", { amountMinor: 1250, currency: "USD" }],
    ["៛19,000", { amountMinor: 1900000, currency: "KHR" }],
    ["19000៛", { amountMinor: 1900000, currency: "KHR" }],
  ])("%s", (token, expected) => {
    expect(parseMoney(token)).toEqual(expected);
  });

  it.each(["abc", "0", "$12$", "-5", "1.234"])("rejects %s", (token) => {
    expect(parseMoney(token)).toBeUndefined();
  });
});

describe("parseManualEntry", () => {
  it("accepts any word order and keeps the rest as a note", () => {
    expect(parseManualEntry("12.50 usd aba lunch order", TODAY)).toEqual({
      ok: true,
      entry: { bank: "ABA", currency: "USD", amountMinor: 1250, date: TODAY, note: "lunch order" },
    });
    expect(parseManualEntry("acleda ៛19,000 yesterday", TODAY)).toEqual({
      ok: true,
      entry: { bank: "ACLEDA", currency: "KHR", amountMinor: 1900000, date: "2026-12-19", note: null },
    });
  });

  it("says what is missing", () => {
    expect(parseManualEntry("12.50", TODAY)).toEqual({ ok: false, error: "Missing currency (usd/khr) and bank (aba/acleda)." });
  });

  it("refuses future dates", () => {
    expect(parseManualEntry("5 usd aba 2026-12-25", TODAY)).toEqual({ ok: false, error: "The date can't be in the future." });
  });
});

describe("parseReportArgs", () => {
  it("understands days, months, years and ranges", () => {
    expect(parseReportArgs("2026-12-05", TODAY)).toEqual({ period: { kind: "day", from: "2026-12-05", to: "2026-12-05" }, bank: undefined });
    expect(parseReportArgs("2026-11 aba", TODAY)).toEqual({ period: { kind: "month", from: "2026-11-01", to: "2026-11-30" }, bank: "ABA" });
    expect(parseReportArgs("2025", TODAY)).toMatchObject({ period: { kind: "year", from: "2025-01-01" } });
    expect(parseReportArgs("2026-12-15 2026-12-01 acleda", TODAY)).toEqual({
      period: { kind: "range", from: "2026-12-01", to: "2026-12-15" },
      bank: "ACLEDA",
    });
  });

  it("explains problems", () => {
    expect(parseReportArgs("2027-01", TODAY)).toEqual({ error: "That period is in the future." });
    expect(parseReportArgs("banana", TODAY)).toEqual({ error: 'I don\'t understand "banana".' });
    expect(parseReportArgs("2024-01-01 2026-01-01", TODAY)).toEqual({ error: "A date range can be at most 366 days." });
  });
});
