import type { PerCurrency } from "../../services/report.service.ts";
import { formatAmount } from "../../shared/money.ts";
import type { Currency } from "../../shared/types.ts";

const SYMBOL: Record<Currency, string> = { USD: "$", KHR: "៛" };

/** 1250, "USD" → "$12.50" · 900000, "KHR" → "៛9,000" · negatives get a real minus sign. */
export function money(minor: number, currency: Currency): string {
  const sign = minor < 0 ? "−" : "";
  return `${sign}${SYMBOL[currency]}${formatAmount(Math.abs(minor), currency)}`;
}

/** Both currencies on one line: "$12.50 · ៛9,000". */
export function moneyBoth(amounts: PerCurrency): string {
  return `${money(amounts.USD, "USD")} · ${money(amounts.KHR, "KHR")}`;
}

/** Only the non-zero currencies: "$5.00", "៛2,000", "$5.00 · ៛2,000" — or `empty` when both are zero. */
export function moneyNonZero(amounts: PerCurrency, empty = "—"): string {
  const parts: string[] = [];
  if (amounts.USD !== 0) parts.push(money(amounts.USD, "USD"));
  if (amounts.KHR !== 0) parts.push(money(amounts.KHR, "KHR"));
  return parts.join(" · ") || empty;
}

/** Tenths of a percent → "+12.5%" / "−3.0%". */
export function percentText(tenths: number): string {
  const sign = tenths > 0 ? "+" : tenths < 0 ? "−" : "±";
  const abs = Math.abs(tenths);
  return `${sign}${Math.floor(abs / 10)}.${abs % 10}%`;
}

/** "1 payment" / "3 payments". */
export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
