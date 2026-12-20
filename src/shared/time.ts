/**
 * Shop time is Asia/Phnom_Penh. Cambodia is UTC+7 all year with no daylight saving time,
 * so a fixed offset is exact and avoids depending on the host's timezone database.
 */
export const SHOP_TIMEZONE = "Asia/Phnom_Penh";
const OFFSET_MS = 7 * 60 * 60 * 1000;

/** Shop-local calendar date (YYYY-MM-DD) for a moment in time. */
export function businessDate(moment: Date | string): string {
  const ms = typeof moment === "string" ? Date.parse(moment) : moment.getTime();
  if (Number.isNaN(ms)) throw new RangeError(`invalid date: ${String(moment)}`);
  return new Date(ms + OFFSET_MS).toISOString().slice(0, 10);
}

/** Converts a shop-local wall-clock time to a UTC Date. Month is 1-12. Returns undefined if invalid. */
export function shopTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): Date | undefined {
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(ms);
  // Reject rollovers such as 31 February or 25:00.
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return undefined;
  }
  return new Date(ms - OFFSET_MS);
}

/** Shop-local wall-clock parts of a moment (for display: "20 December 2026, 10:15"). */
export function shopTimeParts(moment: Date | string): {
  date: string;
  time: string;
  year: number;
  month: number;
  day: number;
  weekday: number; // 0 = Sunday
} {
  const ms = typeof moment === "string" ? Date.parse(moment) : moment.getTime();
  const local = new Date(ms + OFFSET_MS);
  const iso = local.toISOString();
  return {
    date: iso.slice(0, 10),
    time: iso.slice(11, 16),
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
    weekday: local.getUTCDay(),
  };
}
