import { describe, expect, it } from "vitest";
import { businessDate, shopTimeParts, shopTimeToUtc } from "../../src/shared/time.ts";

describe("Cambodia (UTC+7) business dates", () => {
  it("uses the shop's local date, not the UTC date", () => {
    // 16:59:59 UTC = 23:59:59 in Phnom Penh, still the same day
    expect(businessDate("2026-12-20T16:59:59Z")).toBe("2026-12-20");
    // 17:00 UTC = 00:00 the next day in Phnom Penh
    expect(businessDate("2026-12-20T17:00:00Z")).toBe("2026-12-21");
    // 06:00 Phnom Penh on the 21st is still the 20th in UTC
    expect(businessDate("2026-12-20T23:00:00Z")).toBe("2026-12-21");
  });

  it("handles month and year boundaries", () => {
    expect(businessDate("2026-12-31T17:00:00Z")).toBe("2027-01-01");
    expect(businessDate("2027-02-28T18:00:00Z")).toBe("2027-03-01");
  });

  it("converts shop wall-clock time to UTC", () => {
    expect(shopTimeToUtc(2026, 12, 20, 23, 59, 0)?.toISOString()).toBe("2026-12-20T16:59:00.000Z");
    expect(shopTimeToUtc(2026, 12, 21, 0, 0, 0)?.toISOString()).toBe("2026-12-20T17:00:00.000Z");
  });

  it("rejects impossible dates instead of rolling them over", () => {
    expect(shopTimeToUtc(2026, 2, 30)).toBeUndefined();
    expect(shopTimeToUtc(2026, 13, 1)).toBeUndefined();
    expect(shopTimeToUtc(2026, 12, 20, 24, 0)).toBeUndefined();
    expect(shopTimeToUtc(2028, 2, 29)).toBeDefined(); // leap year
  });

  it("gives local display parts", () => {
    expect(shopTimeParts("2026-12-20T03:15:00Z")).toEqual({
      date: "2026-12-20",
      time: "10:15",
      year: 2026,
      month: 12,
      day: 20,
      weekday: 0, // Sunday
    });
  });

  it("rejects invalid input", () => {
    expect(() => businessDate("not a date")).toThrow(RangeError);
  });
});
