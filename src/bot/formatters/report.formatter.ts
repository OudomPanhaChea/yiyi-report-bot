import { InlineKeyboard } from "grammy";
import {
  averagePayment,
  paymentCount,
  percentChange,
  type Figures,
  type Report,
} from "../../services/report.service.ts";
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
import { money, moneyNonZero, percentText, plural } from "./money.ts";

const TITLES: Record<PeriodKind, string> = {
  day: "Daily income",
  week: "Weekly income",
  month: "Monthly income",
  year: "Yearly income",
  range: "Income",
};

/** "USD +12.5% · KHR new" — currencies that are zero in both periods are left out. */
function comparisonText(current: Figures, previous: Figures): string | undefined {
  const parts = (["USD", "KHR"] as const).flatMap((c) => {
    if (current.net[c] === 0 && previous.net[c] === 0) return [];
    const change = percentChange(current.net[c], previous.net[c]);
    return [`${c} ${change !== undefined ? percentText(change) : "new"}`];
  });
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/**
 * The report message (Telegram HTML), designed to read well on a phone:
 * title, one block per bank, the net income in bold, then secondary details in italics.
 */
export function formatReport(r: Report): string {
  const lines: string[] = [
    `📊 <b>${TITLES[r.period.kind]}</b>${r.bank ? ` · ${r.bank} only` : ""}`,
    `${escapeHtml(r.shopName)} · ${periodLabel(r.period)}`,
    "",
  ];

  for (const bank of r.bank ? [r.bank] : BANKS) {
    const f = r.byBank[bank];
    const count = paymentCount(f);
    if (count === 0 && f.gross.USD === 0 && f.gross.KHR === 0) {
      lines.push(`<b>${bank}</b> · no payments`, "");
    } else {
      lines.push(`<b>${bank}</b> · ${plural(count, "payment")}`, moneyNonZero(f.gross), "");
    }
  }

  const t = r.total;
  const deductions: string[] = [];
  if (t.refundCount > 0) deductions.push(`Refunds (${t.refundCount}): −${moneyNonZero(t.refunds)}`);
  if (t.reversalCount > 0) deductions.push(`Reversals (${t.reversalCount}): −${moneyNonZero(t.reversals)}`);
  if (deductions.length > 0) lines.push(`Total received: ${moneyNonZero(t.gross)}`, ...deductions, "");

  lines.push("✅ <b>Net income</b>", `<b>${money(t.net.USD, "USD")}</b>`, `<b>${money(t.net.KHR, "KHR")}</b>`);

  const details: string[] = [];
  const averages = (["USD", "KHR"] as const)
    .map((c) => [c, averagePayment(t, c)] as const)
    .filter((entry): entry is readonly [Currency, number] => entry[1] !== undefined)
    .map(([c, avg]) => money(avg, c));
  details.push(`${plural(paymentCount(t), "payment")}${averages.length > 0 ? ` · average ${averages.join(" · ")}` : ""}`);
  if (r.dailyAverage && r.daysCounted > 1) details.push(`Daily average (${r.daysCounted} days): ${moneyNonZero(r.dailyAverage, "0")}`);
  const change = r.comparison && comparisonText(t, r.comparison.total);
  if (r.comparison && change) details.push(`${r.comparison.label.replace(/^vs (previous|same)/, "vs the $1").replace(/^vs /, "Compared with ")}: ${change}`);
  if (t.transferCount > 0) details.push(`${plural(t.transferCount, "own-account transfer")} not counted as income`);
  lines.push("", ...details.map((d) => `<i>${d}</i>`));

  if (r.days) {
    lines.push("", "<b>By day</b>");
    for (const d of r.days) lines.push(`${weekdayShort(d.date)} ${shortDate(d.date)} · ${moneyNonZero(d.net)}`);
  }
  if (r.months) {
    lines.push("", "<b>By month</b>");
    for (const m of r.months) lines.push(`${monthName(m.month, true)} · ${moneyNonZero(m.net)}`);
  }

  if (r.openReviews > 0) {
    lines.push("", `⚠️ ${plural(r.openReviews, "notification")} not counted yet · /review`);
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

export const EXCEL_BUTTON = "📥 Download Excel";

const CURRENT_LABEL: Record<Exclude<PeriodKind, "range">, string> = {
  day: "Today",
  week: "This week",
  month: "This month",
  year: "This year",
};

const KIND_LABEL: Record<Exclude<PeriodKind, "range">, string> = { day: "Day", week: "Week", month: "Month", year: "Year" };

/** Short name for a neighbouring period on the ◀ / ▶ buttons: "19 Dec", "Nov 2026", "2025". */
function navLabel(period: Period): string {
  const [y, m] = period.from.split("-").map(Number);
  switch (period.kind) {
    case "month":
      return `${monthName(m!, true)} ${y}`;
    case "year":
      return String(y);
    default:
      return shortDate(period.from);
  }
}

const selected = (label: string, on: boolean) => (on ? `✓ ${label}` : label);

/**
 * Row 1: ◀ previous · current · next ▶ (labelled with the period they open).
 * Row 2: Day / Week / Month / Year. Row 3: which bank. Row 4: Excel download.
 */
export function reportKeyboard(r: Report, shopId: number, todayDate: string): InlineKeyboard | undefined {
  const kind = r.period.kind;
  const excel = new InlineKeyboard().text(EXCEL_BUTTON, exportCallback(shopId, r.period, r.bank));
  if (kind === "range") return excel;
  const keyboard = new InlineKeyboard();

  const previous = shiftPeriod(r.period, -1);
  const next = shiftPeriod(r.period, 1);
  keyboard.text(`◀ ${navLabel(previous)}`, reportCallback(shopId, previous, r.bank));
  keyboard.text(CURRENT_LABEL[kind], reportCallback(shopId, periodFor(kind, todayDate), r.bank));
  if (next.from <= todayDate) keyboard.text(`${navLabel(next)} ▶`, reportCallback(shopId, next, r.bank));
  keyboard.row();

  const anchor = elapsedEnd(r.period, todayDate);
  for (const k of ["day", "week", "month", "year"] as const) {
    keyboard.text(selected(KIND_LABEL[k], k === kind), reportCallback(shopId, periodFor(k, anchor), r.bank));
  }
  keyboard.row();

  for (const b of [undefined, ...BANKS] as const) {
    keyboard.text(selected(b ?? "All banks", b === r.bank), reportCallback(shopId, r.period, b));
  }
  keyboard.row().text(EXCEL_BUTTON, exportCallback(shopId, r.period, r.bank));
  return keyboard;
}
