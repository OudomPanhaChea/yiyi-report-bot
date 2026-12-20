import { describe, expect, it } from "vitest";
import { divideRounded, formatAmount, formatMoney, parseAmount, toDecimalString } from "../../src/shared/money.ts";

describe("parseAmount", () => {
  it.each([
    ["12.50", 1250],
    ["12.5", 1250],
    ["12", 1200],
    ["0.01", 1],
    ["1,245.50", 124550],
    ["350,000", 35000000],
    ["1,000,000.99", 100000099],
    [" 7.05 ", 705],
  ])("%s → %i", (text, expected) => {
    expect(parseAmount(text)).toBe(expected);
  });

  it("avoids floating-point errors", () => {
    // 0.1 + 0.2 !== 0.3 in floating point; integer minor units are exact.
    expect(parseAmount("0.1")! + parseAmount("0.2")!).toBe(parseAmount("0.3"));
    expect(parseAmount("1.15")).toBe(115); // 1.15 * 100 = 114.99999999999999 in floats
    expect(parseAmount("4.35")).toBe(435);
  });

  it.each(["", "abc", "1.234", "-5", "1,23", "12,34.50", "1.2.3", "$5", "1e3", "12,"])(
    "rejects %j",
    (text) => {
      expect(parseAmount(text)).toBeUndefined();
    },
  );
});

describe("formatting", () => {
  it("formats USD with two decimals and thousands separators", () => {
    expect(formatAmount(124550, "USD")).toBe("1,245.50");
    expect(formatAmount(5, "USD")).toBe("0.05");
    expect(formatMoney(82550, "USD")).toBe("USD 825.50");
  });

  it("formats KHR without decimals unless they are non-zero", () => {
    expect(formatMoney(35000000, "KHR")).toBe("KHR 350,000");
    expect(formatAmount(35000050, "KHR")).toBe("350,000.50");
  });

  it("formats negative amounts", () => {
    expect(formatAmount(-1250, "USD")).toBe("-12.50");
  });

  it("produces plain decimals for spreadsheets", () => {
    expect(toDecimalString(124550)).toBe("1245.50");
    expect(toDecimalString(7)).toBe("0.07");
    expect(toDecimalString(-35000000)).toBe("-350000.00");
  });
});

describe("divideRounded", () => {
  it("rounds half away from zero using integer maths", () => {
    expect(divideRounded(1000, 3)).toBe(333); // 333.33
    expect(divideRounded(2000, 3)).toBe(667); // 666.67
    expect(divideRounded(5, 2)).toBe(3); // 2.5
    expect(divideRounded(-5, 2)).toBe(-3);
    expect(divideRounded(0, 4)).toBe(0);
  });

  it("rejects a zero divisor", () => {
    expect(() => divideRounded(100, 0)).toThrow(RangeError);
  });
});
