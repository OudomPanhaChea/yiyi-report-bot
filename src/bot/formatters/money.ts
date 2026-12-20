import type { PerCurrency } from "../../services/report.service.ts";
import { formatAmount } from "../../shared/money.ts";

/** Two lines, one per currency — the layout used in report sections. */
export function moneyLines(amounts: PerCurrency): string {
  return `USD ${formatAmount(amounts.USD, "USD")}\nKHR ${formatAmount(amounts.KHR, "KHR")}`;
}

/** "USD 12.50 · KHR 9,000" on one line. */
export function moneyInline(amounts: PerCurrency): string {
  return `USD ${formatAmount(amounts.USD, "USD")} · KHR ${formatAmount(amounts.KHR, "KHR")}`;
}

/** Only the currencies that are non-zero: "USD 5.00", "KHR 2,000", or both. */
export function moneyNonZero(amounts: PerCurrency): string {
  const parts: string[] = [];
  if (amounts.USD !== 0) parts.push(`USD ${formatAmount(amounts.USD, "USD")}`);
  if (amounts.KHR !== 0) parts.push(`KHR ${formatAmount(amounts.KHR, "KHR")}`);
  return parts.join(" · ") || "0";
}

/** Tenths of a percent → "+12.5%" / "−3.0%". */
export function percentText(tenths: number): string {
  const sign = tenths > 0 ? "+" : tenths < 0 ? "−" : "±";
  const abs = Math.abs(tenths);
  return `${sign}${Math.floor(abs / 10)}.${abs % 10}%`;
}
