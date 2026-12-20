import { describe, expect, it } from "vitest";
import { isOwnAccount, normalizeText, to24Hour, withInferredYear } from "../../src/parsers/common.ts";

describe("parser helpers", () => {
  it("normalizes Khmer digits, invisible characters and whitespace", () => {
    expect(normalizeText("  ថ្ងៃទី ២០ ធ្នូ\u200B ២០២៦ \n ម៉ោង ០២:២៦  ")).toBe("ថ្ងៃទី 20 ធ្នូ 2026 ម៉ោង 02:26");
  });

  it("converts 12-hour times", () => {
    expect(to24Hour(12, false)).toBe(0);
    expect(to24Hour(12, true)).toBe(12);
    expect(to24Hour(1, true)).toBe(13);
    expect(to24Hour(11, false)).toBe(11);
    expect(to24Hour(0, false)).toBeUndefined();
    expect(to24Hour(13, true)).toBeUndefined();
  });

  it("infers the closest year", () => {
    const jan1 = new Date("2026-12-31T17:30:00Z"); // 00:30 on 1 Jan 2027, Phnom Penh
    expect(withInferredYear(12, 31, 23, 50, jan1)?.toISOString()).toBe("2026-12-31T16:50:00.000Z");
    expect(withInferredYear(1, 1, 0, 10, jan1)?.toISOString()).toBe("2026-12-31T17:10:00.000Z");
    expect(withInferredYear(2, 30, 0, 0, jan1)).toBeUndefined();
  });

  it("matches own account names case- and space-insensitively", () => {
    expect(isOwnAccount("SOK  DARA", ["sok dara"])).toBe(true);
    expect(isOwnAccount("SOK DARAA", ["sok dara"])).toBe(false);
    expect(isOwnAccount(null, ["sok dara"])).toBe(false);
  });
});
