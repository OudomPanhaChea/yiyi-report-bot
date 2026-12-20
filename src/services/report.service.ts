import type { DailyTotalsRow, Repository, TotalsRow } from "../database/repository.ts";
import { divideRounded } from "../shared/money.ts";
import { addDays, comparisonFor, elapsedDays, elapsedEnd, type Period } from "../shared/period.ts";
import { BANKS, type Bank, type Currency } from "../shared/types.ts";

/** An amount (or count) per currency. USD and KHR are kept apart everywhere. */
export type PerCurrency = Record<Currency, number>;

const zero = (): PerCurrency => ({ USD: 0, KHR: 0 });

/**
 * Income figures for one bank or for the total.
 *   gross = successful customer PAYMENTs
 *   net   = gross − refunds − reversals
 * Transfers between the owner's own accounts are counted but never added to income.
 */
export interface Figures {
  gross: PerCurrency;
  refunds: PerCurrency;
  reversals: PerCurrency;
  net: PerCurrency;
  payments: PerCurrency; // number of payments per currency
  refundCount: number;
  reversalCount: number;
  transferCount: number;
}

export function emptyFigures(): Figures {
  return { gross: zero(), refunds: zero(), reversals: zero(), net: zero(), payments: zero(), refundCount: 0, reversalCount: 0, transferCount: 0 };
}

/** Builds figures from database totals (already restricted to SUCCESS transactions). */
export function figuresFrom(rows: readonly Pick<TotalsRow, "currency" | "type" | "count" | "totalMinor">[]): Figures {
  const f = emptyFigures();
  for (const row of rows) {
    switch (row.type) {
      case "PAYMENT":
        f.gross[row.currency] += row.totalMinor;
        f.payments[row.currency] += row.count;
        break;
      case "REFUND":
        f.refunds[row.currency] += row.totalMinor;
        f.refundCount += row.count;
        break;
      case "REVERSAL":
        f.reversals[row.currency] += row.totalMinor;
        f.reversalCount += row.count;
        break;
      case "TRANSFER":
        f.transferCount += row.count;
        break;
    }
  }
  for (const c of ["USD", "KHR"] as const) f.net[c] = f.gross[c] - f.refunds[c] - f.reversals[c];
  return f;
}

export function paymentCount(f: Figures): number {
  return f.payments.USD + f.payments.KHR;
}

/** Average payment in one currency, rounded to the nearest minor unit; undefined if no payments. */
export function averagePayment(f: Figures, currency: Currency): number | undefined {
  return f.payments[currency] > 0 ? divideRounded(f.gross[currency], f.payments[currency]) : undefined;
}

/** Change in tenths of a percent (125 = +12.5%), integer maths only. Undefined when there is no base. */
export function percentChange(current: number, previous: number): number | undefined {
  if (previous === 0) return undefined;
  return divideRounded((current - previous) * 1000, Math.abs(previous));
}

export interface DayLine {
  date: string;
  net: PerCurrency;
  payments: number;
}

export interface MonthLine {
  month: number; // 1-12
  net: PerCurrency;
  payments: number;
}

export interface Report {
  shopName: string;
  period: Period;
  /** Set for a single-bank report (/aba, /acleda). */
  bank: Bank | undefined;
  byBank: Record<Bank, Figures>;
  total: Figures;
  comparison: { label: string; total: Figures } | undefined;
  /** Net income per elapsed day (daily average) — for periods longer than a day. */
  dailyAverage: PerCurrency | undefined;
  daysCounted: number;
  /** Day-by-day lines (weekly reports). */
  days: DayLine[] | undefined;
  /** Month-by-month lines (yearly reports). */
  months: MonthLine[] | undefined;
  /** Notifications waiting in /review — the figures may be incomplete while any are open. */
  openReviews: number;
}

function netByDate(rows: readonly DailyTotalsRow[]): Map<string, { net: PerCurrency; payments: number }> {
  const byDate = new Map<string, DailyTotalsRow[]>();
  for (const row of rows) byDate.set(row.businessDate, [...(byDate.get(row.businessDate) ?? []), row]);
  const result = new Map<string, { net: PerCurrency; payments: number }>();
  for (const [date, dayRows] of byDate) {
    const f = figuresFrom(dayRows);
    result.set(date, { net: f.net, payments: paymentCount(f) });
  }
  return result;
}

/** All report numbers come from the database (the source of truth), never from chat history. */
export async function buildReport(
  repo: Repository,
  shopId: number,
  period: Period,
  bank: Bank | undefined,
  todayDate: string,
): Promise<Report> {
  const scope = { shopId, ...(bank ? { bank } : {}) };
  const range = { ...scope, from: period.from, to: period.to };
  const rows = await repo.totals(range);

  const byBank = Object.fromEntries(
    BANKS.map((b) => [b, figuresFrom(rows.filter((r) => r.bank === b))]),
  ) as Record<Bank, Figures>;
  const total = figuresFrom(rows);

  const compare = comparisonFor(period, todayDate);
  const comparison = compare
    ? { label: compare.label, total: figuresFrom(await repo.totals({ ...scope, from: compare.period.from, to: compare.period.to })) }
    : undefined;

  const daysCounted = elapsedDays(period, todayDate);
  const dailyAverage =
    period.kind !== "day" && daysCounted > 0
      ? { USD: divideRounded(total.net.USD, daysCounted), KHR: divideRounded(total.net.KHR, daysCounted) }
      : undefined;

  let days: DayLine[] | undefined;
  let months: MonthLine[] | undefined;
  if ((period.kind === "week" || period.kind === "year") && daysCounted > 0) {
    const daily = netByDate(await repo.dailyTotals({ ...scope, from: period.from, to: elapsedEnd(period, todayDate) }));
    if (period.kind === "week") {
      days = [];
      for (let date = period.from; date <= elapsedEnd(period, todayDate); date = addDays(date, 1)) {
        const d = daily.get(date);
        days.push({ date, net: d?.net ?? zero(), payments: d?.payments ?? 0 });
      }
    } else {
      const lastMonth = Number(elapsedEnd(period, todayDate).slice(5, 7));
      months = Array.from({ length: lastMonth }, (_, i) => ({ month: i + 1, net: zero(), payments: 0 }));
      for (const [date, d] of daily) {
        const line = months[Number(date.slice(5, 7)) - 1]!;
        line.net.USD += d.net.USD;
        line.net.KHR += d.net.KHR;
        line.payments += d.payments;
      }
    }
  }

  const openReviews = (await repo.listOpenUnrecognized(shopId, 1)).total;
  const shopName = (await repo.getShop(shopId))?.name ?? `Shop ${shopId}`;
  return { shopName, period, bank, byBank, total, comparison, dailyAverage, daysCounted, days, months, openReviews };
}
