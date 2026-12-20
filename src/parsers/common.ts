import { shopTimeParts, shopTimeToUtc } from "../shared/time.ts";
import type { Currency, TransactionType } from "../shared/types.ts";

export interface ParseOptions {
  /** When the notification was sent (Telegram message date). Used for a missing year or time. */
  receivedAt: Date;
  /** Names of the owner's own accounts; a payment "from" one of these is a TRANSFER, not income. */
  ownAccountNames: readonly string[];
}

export interface ParsedTransaction {
  type: TransactionType;
  currency: Currency;
  amountMinor: number;
  reference: string;
  customerName: string | null;
  /** UTC ISO timestamp. */
  transactionAt: string;
  /** "message" = taken from the notification text; "telegram" = fell back to the Telegram send time. */
  timeSource: "message" | "telegram";
}

export type ParseResult = { ok: true; value: ParsedTransaction } | { ok: false; reason: string };

export type NotificationParser = (text: string, options: ParseOptions) => ParseResult;

const KHMER_DIGITS = "០១២៣៤៥៦៧៨៩";

/** Khmer digits → ASCII, zero-width characters removed, whitespace collapsed. */
export function normalizeText(text: string): string {
  return text
    .replace(/[០-៩]/g, (d) => String(KHMER_DIGITS.indexOf(d)))
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 12-hour clock → 24-hour. 12 AM = 0, 12 PM = 12. */
export function to24Hour(hour: number, pm: boolean): number | undefined {
  if (hour < 1 || hour > 12) return undefined;
  if (hour === 12) return pm ? 12 : 0;
  return pm ? hour + 12 : hour;
}

/**
 * For notifications without a year ("Dec 20, 02:52 PM"): picks the year that puts the
 * date closest to when the message was sent, so a Dec 31 payment sent on Jan 1 stays in December.
 */
export function withInferredYear(
  month: number,
  day: number,
  hour: number,
  minute: number,
  receivedAt: Date,
): Date | undefined {
  const year = shopTimeParts(receivedAt).year;
  let best: Date | undefined;
  for (const candidate of [year - 1, year, year + 1]) {
    const date = shopTimeToUtc(candidate, month, day, hour, minute);
    if (!date) continue;
    if (!best || Math.abs(date.getTime() - receivedAt.getTime()) < Math.abs(best.getTime() - receivedAt.getTime())) {
      best = date;
    }
  }
  return best;
}

export const IMPLAUSIBLE_TIME_REASON = "date in the message is far from when it was sent";

const MAX_CLOCK_DIFFERENCE_MS = 36 * 60 * 60 * 1000;

/** A notification time far from its Telegram send time almost certainly means a misread date. */
export function isPlausibleTime(date: Date, receivedAt: Date): boolean {
  return Math.abs(date.getTime() - receivedAt.getTime()) <= MAX_CLOCK_DIFFERENCE_MS;
}

function normalizeName(name: string): string {
  return name.toUpperCase().replace(/\s+/g, " ").trim();
}

export function isOwnAccount(customerName: string | null, ownAccountNames: readonly string[]): boolean {
  if (!customerName) return false;
  const name = normalizeName(customerName);
  return ownAccountNames.some((own) => normalizeName(own) === name);
}

/** Final shared step: time sanity check and transfer detection. */
export function finish(
  fields: Omit<ParsedTransaction, "type" | "transactionAt" | "timeSource">,
  parsedTime: Date | undefined,
  options: ParseOptions,
): ParseResult {
  if (parsedTime && !isPlausibleTime(parsedTime, options.receivedAt)) {
    return { ok: false, reason: IMPLAUSIBLE_TIME_REASON };
  }
  return {
    ok: true,
    value: {
      ...fields,
      type: isOwnAccount(fields.customerName, options.ownAccountNames) ? "TRANSFER" : "PAYMENT",
      transactionAt: (parsedTime ?? options.receivedAt).toISOString(),
      timeSource: parsedTime ? "message" : "telegram",
    },
  };
}
