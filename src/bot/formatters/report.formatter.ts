import { InlineKeyboard } from "grammy";
import {
  averagePayment,
  paymentCount,
  percentChange,
  type Figures,
  type Report,
} from "../../services/report.service.ts";
import { formatMoney } from "../../shared/money.ts";
import {
  elapsedEnd,
  monthName,
  periodFor,
  periodLabel,
  shiftPeriod,
  shortDate,
  weekdayShort,
  type Period,
  type PeriodKind,
} from "../../shared/period.ts";
import { BANKS, type Bank, type Currency } from "../../shared/types.ts";
import { escapeHtml } from "../../shared/utils.ts";
import { moneyInline, moneyLines, moneyNonZero, percentText } from "./money.ts";

const TITLES: Record<PeriodKind, string> = {
  day: "DAILY SHOP INCOME",
  week: "WEEKLY SHOP INCOME",
  month: "MONTHLY SHOP INCOME",
  year: "YEARLY SHOP INCOME",
  range: "SHOP INCOME",
};

function comparisonText(current: Figures, previous: Figures): string {
  const part = (c: Currency) => {
    const change = percentChange(current.net[c], previous.net[c]);
    if (change !== undefined) return `${c} ${percentText(change)}`;
    return current.net[c] === 0 ? `${c} —` : `${c} new`;
  };
  return `${part("USD")} · ${part("KHR")}`;
}

/** The report message (Telegram HTML), designed to read well on a phone. */
export function formatReport(r: Report): string {
  const lines: string[] = [
    `📊 <b>${TITLES[r.period.kind]}</b>`,
    periodLabel(r.period),
    `🏪 ${escapeHtml(r.shopName)}${r.bank ? ` · ${r.bank} only` : ""}`,
    "",
  ];

  for (const bank of r.bank ? [r.bank] : BANKS) {
    const f = r.byBank[bank];
    const count = paymentCount(f);
    lines.push(`🏦 <b>${bank} BANK</b>`, moneyLines(f.gross), `<i>${count} payment${count === 1 ? "" : "s"}</i>`, "");
  }
  if (!r.bank) lines.push("💰 <b>TOTAL</b>", moneyLines(r.total.gross), "");

  const t = r.total;
  lines.push(`Transactions: ${paymentCount(t)}`);
  const averages = (["USD", "KHR"] as const)
    .map((c) => [c, averagePayment(t, c)] as const)
    .filter((entry): entry is readonly [Currency, number] => entry[1] !== undefined)
    .map(([c, avg]) => formatMoney(avg, c));
  if (averages.length > 0) lines.push(`Average payment: ${averages.join(" · ")}`);
  if (t.refundCount > 0) lines.push(`↩️ Refunds (${t.refundCount}): ${moneyNonZero(t.refunds)}`);
  if (t.reversalCount > 0) lines.push(`↩️ Reversals (${t.reversalCount}): ${moneyNonZero(t.reversals)}`);
  if (t.transferCount > 0) lines.push(`🔁 Own-account transfers (not income): ${t.transferCount}`);

  lines.push("", "✅ <b>NET INCOME</b>", moneyLines(t.net));

  if (r.dailyAverage && r.daysCounted > 1) {
    lines.push("", `📅 Daily average (${r.daysCounted} days): ${moneyInline(r.dailyAverage)}`);
  }
  if (r.comparison) {
    if (!(r.dailyAverage && r.daysCounted > 1)) lines.push("");
    lines.push(`📈 ${r.comparison.label}: ${comparisonText(t, r.comparison.total)}`);
  }

  if (r.days) {
    lines.push("", "<b>By day</b> (net)");
    for (const d of r.days) lines.push(`${weekdayShort(d.date)} ${shortDate(d.date)} · ${moneyInline(d.net)}`);
  }
  if (r.months) {
    lines.push("", "<b>By month</b> (net)");
    for (const m of r.months) lines.push(`${monthName(m.month, true)} · ${moneyInline(m.net)}`);
  }

  if (r.openReviews > 0) {
    lines.push("", `⚠️ ${r.openReviews} notification${r.openReviews === 1 ? "" : "s"} not counted yet: check /review`);
  }
  return lines.join("\n");
}

/** Callback data for a report: r:<shopId>:<kind>:<from>:<bank|ALL> */
export function reportCallback(shopId: number, period: Period, bank: Bank | undefined): string {
  return `r:${shopId}:${period.kind}:${period.from}:${bank ?? "ALL"}`;
}

/** Button data for an Excel export of exactly this period: x:<shop>:<kind>:<from>:<to>:<bank>. */
export function exportCallback(shopId: number, period: Period, bank: Bank | undefined): string {
  return `x:${shopId}:${period.kind}:${period.from}:${period.to}:${bank ?? "ALL"}`;
}

const CURRENT_LABEL: Record<Exclude<PeriodKind, "range">, string> = {
  day: "Today",
  week: "This week",
  month: "This month",
  year: "This year",
};

/** ◀ / ▶ to move through time, then period and bank switches. */
export function reportKeyboard(r: Report, shopId: number, todayDate: string): InlineKeyboard | undefined {
  const kind = r.period.kind;
  const excel = new InlineKeyboard().text("📥 Excel", exportCallback(shopId, r.period, r.bank));
  if (kind === "range") return excel;
  const keyboard = new InlineKeyboard();

  const previous = shiftPeriod(r.period, -1);
  const next = shiftPeriod(r.period, 1);
  keyboard.text("◀", reportCallback(shopId, previous, r.bank));
  keyboard.text(CURRENT_LABEL[kind], reportCallback(shopId, periodFor(kind, todayDate), r.bank));
  if (next.from <= todayDate) keyboard.text("▶", reportCallback(shopId, next, r.bank));
  keyboard.row();

  const anchor = elapsedEnd(r.period, todayDate);
  for (const k of ["day", "week", "month", "year"] as const) {
    const label = { day: "Day", week: "Week", month: "Month", year: "Year" }[k];
    keyboard.text(k === kind ? `• ${label}` : label, reportCallback(shopId, periodFor(k, anchor), r.bank));
  }
  keyboard.row();

  for (const b of [undefined, ...BANKS] as const) {
    const label = b ?? "All banks";
    keyboard.text(b === r.bank ? `• ${label}` : label, reportCallback(shopId, r.period, b));
  }
  keyboard.row().text("📥 Excel", exportCallback(shopId, r.period, r.bank));
  return keyboard;
}
