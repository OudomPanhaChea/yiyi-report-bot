import { describe, expect, it } from "vitest";
import {
  comparisonFor,
  daysInclusive,
  elapsedDays,
  isValidDate,
  periodFor,
  periodLabel,
  shiftPeriod,
} from "../../src/shared/period.ts";

describe("periods (shop-local dates)", () => {
  it("weeks run Monday to Sunday", () => {
    expect(periodFor("week", "2026-12-20")).toEqual({ kind: "week", from: "2026-12-14", to: "2026-12-20" }); // Sunday
    expect(periodFor("week", "2026-12-14")).toEqual({ kind: "week", from: "2026-12-14", to: "2026-12-20" }); // Monday
    expect(periodFor("week", "2026-12-31")).toEqual({ kind: "week", from: "2026-12-28", to: "2027-01-03" }); // across New Year
  });

  it("months and years have the right lengths", () => {
    expect(periodFor("month", "2026-02-10")).toEqual({ kind: "month", from: "2026-02-01", to: "2026-02-28" });
    expect(periodFor("month", "2028-02-10").to).toBe("2028-02-29");
    expect(periodFor("year", "2026-06-15")).toEqual({ kind: "year", from: "2026-01-01", to: "2026-12-31" });
  });

  it("moves backwards and forwards", () => {
    expect(shiftPeriod(periodFor("month", "2026-03-31"), -1)).toEqual({ kind: "month", from: "2026-02-01", to: "2026-02-28" });
    expect(shiftPeriod(periodFor("month", "2026-12-05"), 1).from).toBe("2027-01-01");
    expect(shiftPeriod(periodFor("day", "2027-01-01"), -1).from).toBe("2026-12-31");
    expect(shiftPeriod({ kind: "range", from: "2026-12-11", to: "2026-12-20" }, -1)).toEqual({ kind: "range", from: "2026-12-01", to: "2026-12-10" });
  });

  it("counts elapsed days only up to today", () => {
    expect(elapsedDays(periodFor("month", "2026-12-20"), "2026-12-20")).toBe(20);
    expect(elapsedDays(periodFor("month", "2026-11-01"), "2026-12-20")).toBe(30);
    expect(elapsedDays(periodFor("month", "2027-01-01"), "2026-12-20")).toBe(0);
    expect(daysInclusive("2026-12-01", "2026-12-01")).toBe(1);
  });

  describe("comparison period", () => {
    it("compares today with yesterday", () => {
      expect(comparisonFor(periodFor("day", "2026-12-20"), "2026-12-20")).toEqual({
        period: { kind: "day", from: "2026-12-19", to: "2026-12-19" },
        label: "vs yesterday",
      });
    });

    it("compares a month in progress with the same days of last month", () => {
      expect(comparisonFor(periodFor("month", "2026-12-20"), "2026-12-20")).toEqual({
        period: { kind: "month", from: "2026-11-01", to: "2026-11-20" },
        label: "vs same days last month",
      });
      // 31 March so far vs February: capped at February's last day
      expect(comparisonFor(periodFor("month", "2026-03-31"), "2026-03-31")?.period.to).toBe("2026-02-28");
    });

    it("compares a finished month with the whole previous month", () => {
      expect(comparisonFor(periodFor("month", "2026-11-01"), "2026-12-20")).toEqual({
        period: { kind: "month", from: "2026-10-01", to: "2026-10-31" },
        label: "vs previous month",
      });
    });

    it("compares the week and year so far with the same days before", () => {
      expect(comparisonFor(periodFor("week", "2026-12-16"), "2026-12-16")?.period).toEqual({ kind: "week", from: "2026-12-07", to: "2026-12-09" });
      expect(comparisonFor(periodFor("year", "2026-12-20"), "2026-12-20")?.period).toEqual({ kind: "year", from: "2025-01-01", to: "2025-12-20" });
    });
  });

  it("labels periods for humans", () => {
    expect(periodLabel(periodFor("day", "2026-12-20"))).toBe("Sunday, 20 December 2026");
    expect(periodLabel(periodFor("week", "2026-12-20"))).toBe("14 – 20 December 2026");
    expect(periodLabel(periodFor("week", "2026-12-31"))).toBe("28 December 2026 – 3 January 2027");
    expect(periodLabel(periodFor("month", "2026-12-20"))).toBe("December 2026");
    expect(periodLabel({ kind: "range", from: "2026-11-25", to: "2026-12-05" })).toBe("25 November – 5 December 2026");
  });

  it("validates dates strictly", () => {
    expect(isValidDate("2026-12-20")).toBe(true);
    expect(isValidDate("2026-02-30")).toBe(false);
    expect(isValidDate("2026-1-5")).toBe(false);
  });
});
