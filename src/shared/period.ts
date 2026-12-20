import { businessDate } from "./time.ts";

/** Calendar maths on shop-local dates written as YYYY-MM-DD strings. */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function parts(date: string): [number, number, number] {
  const [y, m, d] = date.split("-").map(Number);
  return [y!, m!, d!];
}

function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function isValidDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [y, m, d] = parts(text);
  return fromUtc(Date.UTC(y, m - 1, d)) === text;
}

export function today(now: Date): string {
  return businessDate(now);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = parts(date);
  return fromUtc(Date.UTC(y, m - 1, d + days));
}

export function daysInclusive(from: string, to: string): number {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000) + 1;
}

export function weekday(date: string): number {
  const [y, m, d] = parts(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function monthEnd(year: number, month: number): string {
  return fromUtc(Date.UTC(year, month, 0));
}

export const minDate = (a: string, b: string) => (a < b ? a : b);

// ---- Periods ----

export type PeriodKind = "day" | "week" | "month" | "year" | "range";

export interface Period {
  kind: PeriodKind;
  /** Inclusive shop-local dates. */
  from: string;
  to: string;
}

/** The day/week/month/year containing `anchor`. Weeks run Monday to Sunday. */
export function periodFor(kind: Exclude<PeriodKind, "range">, anchor: string): Period {
  const [y, m] = parts(anchor);
  switch (kind) {
    case "day":
      return { kind, from: anchor, to: anchor };
    case "week": {
      const from = addDays(anchor, -((weekday(anchor) + 6) % 7));
      return { kind, from, to: addDays(from, 6) };
    }
    case "month":
      return { kind, from: `${anchor.slice(0, 7)}-01`, to: monthEnd(y, m) };
    case "year":
      return { kind, from: `${y}-01-01`, to: `${y}-12-31` };
  }
}

/** The period `steps` before (negative) or after (positive) this one. */
export function shiftPeriod(period: Period, steps: number): Period {
  const [y, m] = parts(period.from);
  switch (period.kind) {
    case "day":
      return periodFor("day", addDays(period.from, steps));
    case "week":
      return periodFor("week", addDays(period.from, 7 * steps));
    case "month":
      return periodFor("month", fromUtc(Date.UTC(y, m - 1 + steps, 1)));
    case "year":
      return periodFor("year", `${y + steps}-01-01`);
    case "range": {
      const length = daysInclusive(period.from, period.to);
      return { kind: "range", from: addDays(period.from, length * steps), to: addDays(period.to, length * steps) };
    }
  }
}

/** Last day that has already happened (a current period is only counted up to today). */
export function elapsedEnd(period: Period, todayDate: string): string {
  return minDate(period.to, todayDate);
}

/** Days already elapsed in the period (0 if it is entirely in the future). */
export function elapsedDays(period: Period, todayDate: string): number {
  if (period.from > todayDate) return 0;
  return daysInclusive(period.from, elapsedEnd(period, todayDate));
}

/**
 * What to compare a period with. A period still in progress is compared with the same number
 * of days of the previous one (1-20 Dec vs 1-20 Nov), so partial months aren't judged against full ones.
 */
export function comparisonFor(period: Period, todayDate: string): { period: Period; label: string } | undefined {
  if (period.from > todayDate) return undefined;
  const inProgress = period.to > todayDate;
  const previous = shiftPeriod(period, -1);
  const names: Record<PeriodKind, string> = {
    day: period.from === todayDate ? "yesterday" : "previous day",
    week: "week",
    month: "month",
    year: "year",
    range: `previous ${daysInclusive(period.from, period.to)} days`,
  };
  if (period.kind === "day" || period.kind === "range") return { period: previous, label: `vs ${names[period.kind]}` };
  if (!inProgress) return { period: previous, label: `vs previous ${names[period.kind]}` };

  const days = elapsedDays(period, todayDate);
  const to = minDate(addDays(previous.from, days - 1), previous.to);
  return { period: { ...previous, to }, label: `vs same days last ${names[period.kind]}` };
}

// ---- Display ----

export function longDate(date: string): string {
  const [y, m, d] = parts(date);
  return `${WEEKDAYS[weekday(date)]}, ${d} ${MONTHS[m - 1]} ${y}`;
}

export function shortDate(date: string): string {
  const [, m, d] = parts(date);
  return `${d} ${MONTHS[m - 1]!.slice(0, 3)}`;
}

export function monthName(month: number, short = false): string {
  const name = MONTHS[month - 1] ?? "?";
  return short ? name.slice(0, 3) : name;
}

export function weekdayShort(date: string): string {
  return WEEKDAYS[weekday(date)]!.slice(0, 3);
}

/** "Sunday, 20 December 2026" · "14 – 20 December 2026" · "December 2026" · "2026" */
export function periodLabel(period: Period): string {
  const [y1, m1, d1] = parts(period.from);
  const [y2, m2, d2] = parts(period.to);
  switch (period.kind) {
    case "day":
      return longDate(period.from);
    case "month":
      return `${MONTHS[m1 - 1]} ${y1}`;
    case "year":
      return String(y1);
    case "week":
    case "range":
      if (period.from === period.to) return longDate(period.from);
      if (y1 !== y2) return `${d1} ${MONTHS[m1 - 1]} ${y1} – ${d2} ${MONTHS[m2 - 1]} ${y2}`;
      if (m1 !== m2) return `${d1} ${MONTHS[m1 - 1]} – ${d2} ${MONTHS[m2 - 1]} ${y2}`;
      return `${d1} – ${d2} ${MONTHS[m2 - 1]} ${y2}`;
  }
}
