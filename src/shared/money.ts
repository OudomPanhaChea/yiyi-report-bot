import type { Currency } from "./types.ts";

/**
 * All money is held as an integer number of hundredths ("minor units"): USD 12.50 → 1250.
 * Parsing and formatting work on strings and integers only, so floating-point rounding errors
 * can never creep into stored amounts or totals. JavaScript integers are exact up to 2^53,
 * which is about 90 trillion dollars in minor units.
 */

const PLAIN = /^\d+(\.\d{1,2})?$/;
const WITH_COMMAS = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/;

/** "1,245.50" → 124550. Returns undefined for anything that isn't a clean positive amount. */
export function parseAmount(text: string): number | undefined {
  const value = text.trim();
  if (!PLAIN.test(value) && !WITH_COMMAS.test(value)) return undefined;
  const [whole = "", fraction = ""] = value.replace(/,/g, "").split(".");
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(minor) ? minor : undefined;
}

/** 124550 → "1,245.50" (USD always 2 decimals; KHR shows decimals only when non-zero). */
export function formatAmount(minor: number, currency: Currency): string {
  assertMinor(minor);
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = (abs % 100).toString().padStart(2, "0");
  if (currency === "KHR" && cents === "00") return `${sign}${whole}`;
  return `${sign}${whole}.${cents}`;
}

/** 124550, "USD" → "USD 1,245.50" */
export function formatMoney(minor: number, currency: Currency): string {
  return `${currency} ${formatAmount(minor, currency)}`;
}

/** Plain decimal string for spreadsheets: 124550 → "1245.50". */
export function toDecimalString(minor: number): string {
  assertMinor(minor);
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${(abs % 100).toString().padStart(2, "0")}`;
}

/** Integer division rounded half away from zero, e.g. for averages. */
export function divideRounded(minor: number, divisor: number): number {
  assertMinor(minor);
  if (!Number.isSafeInteger(divisor) || divisor <= 0) throw new RangeError("divisor must be a positive integer");
  const abs = Math.abs(minor);
  const quotient = Math.floor(abs / divisor);
  const rounded = (abs - quotient * divisor) * 2 >= divisor ? quotient + 1 : quotient;
  return minor < 0 ? -rounded : rounded;
}

function assertMinor(minor: number): void {
  if (!Number.isSafeInteger(minor)) throw new RangeError(`invalid money amount: ${minor}`);
}
