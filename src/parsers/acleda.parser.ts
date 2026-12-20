import { parseAmount } from "../shared/money.ts";
import { shopTimeToUtc } from "../shared/time.ts";
import type { Currency } from "../shared/types.ts";
import { finish, normalizeText, to24Hour, type NotificationParser } from "./common.ts";

/*
 * ACLEDA notification (Khmer), format verified against a real (redacted) message:
 *
 *   លោកអ្នកបានទទួលប្រាក់ចំនួន 9,000 រៀល  ពីឈ្មោះ CHAN SOPHEA ធនាគារ ABA Bank តាមការស្កេន  KHQR
 *   ថ្ងៃទី ២០ ធ្នូ ២០២៦ ម៉ោង ០២:២៦ល្ងាច នៅ YIYI SHOP , STAND:0000000001 (Hash. 1a2b3c4d).
 *
 *   "You have received 9,000 riel from CHAN SOPHEA (ABA Bank) by scanning KHQR
 *    on 20 December 2026 at 02:26 PM at YIYI SHOP ... (Hash. 1a2b3c4d)"
 *
 * A second, shorter format (seen 20 Dec 2026, e.g. for transfers by phone number):
 *
 *   បានទទួល 6,000 រៀល ពី 012***3456 CHAN SOPHEA, ថ្ងៃទី២០ ធ្នូ ២០២៦, ០២:២៦ល្ងាច, លេខយោង 12345678901, នៅ YIYI SHOP STAND: 0000000001.
 *
 *   "Received 6,000 riel from 012***3456 CHAN SOPHEA, 20 December 2026, 02:26 PM, reference 12345678901, at YIYI SHOP"
 *
 * - Date and time use Khmer digits; "ល្ងាច" = PM. "ព្រឹក" = AM (assumed, not yet seen in a real sample).
 * - "រៀល" = KHR. "ដុល្លារ" = USD (assumed, not yet seen in a real sample).
 * - "Hash." (long format) or "លេខយោង" (short format) is the reference used for duplicate detection.
 * Anything that doesn't match goes to /review instead of being counted.
 */

const CURRENCY_BY_WORD: Record<string, Currency> = { រៀល: "KHR", KHR: "KHR", ដុល្លារ: "USD", USD: "USD" };
const MONTHS: Record<string, number> = {
  មករា: 1, កុម្ភៈ: 2, មីនា: 3, មេសា: 4, ឧសភា: 5, មិថុនា: 6,
  កក្កដា: 7, សីហា: 8, កញ្ញា: 9, តុលា: 10, វិច្ឆិកា: 11, ធ្នូ: 12,
};
/** Period words that unambiguously mean AM or PM. Others (e.g. "យប់", night) fall back to Telegram time. */
const PM_BY_PERIOD: Record<string, boolean> = { ព្រឹក: false, រសៀល: true, ល្ងាច: true };

const AMOUNT = /(?:ទទួលប្រាក់ចំនួន|បានទទួល)\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(រៀល|ដុល្លារ|KHR|USD)/;
const CUSTOMER_LONG = /ពីឈ្មោះ\s+(.+?)\s+(?:ធនាគារ|តាម|ថ្ងៃទី)/;
/** Short format: "ពី 012***3456 NAME, ថ្ងៃទី…" — the masked phone or account number is skipped. */
const CUSTOMER_SHORT = /ពី\s+(?:[\d*xX-]{4,}\s+)?([^,]+?)\s*,\s*ថ្ងៃទី/;
const DATE = /ថ្ងៃទី\s*(\d{1,2})\s*([^\s\d,]+)\s*(\d{4})/;
const TIME = /(?:ម៉ោង\s*|,\s*)(\d{1,2}):(\d{2})\s*(ព្រឹក|រសៀល|ល្ងាច)?/;
const REFERENCE = /(?:\bHash\.|លេខយោង)\s*:?\s*([0-9A-Za-z]+)/;

export const parseAcleda: NotificationParser = (text, options) => {
  const message = normalizeText(text);

  const amountMatch = AMOUNT.exec(message);
  if (!amountMatch) return { ok: false, reason: "not an ACLEDA money-received notification" };
  const currency = CURRENCY_BY_WORD[amountMatch[2]!]!;
  const amountMinor = parseAmount(amountMatch[1]!);
  if (amountMinor === undefined || amountMinor <= 0) return { ok: false, reason: "amount could not be read" };

  const reference = REFERENCE.exec(message)?.[1];
  if (!reference) return { ok: false, reason: "no Hash or លេខយោង reference found" };

  let parsedTime: Date | undefined;
  const date = DATE.exec(message);
  const time = TIME.exec(message);
  if (date && time?.[3]) {
    const month = MONTHS[date[2]!];
    const hour = to24Hour(Number(time[1]), PM_BY_PERIOD[time[3]]!);
    if (month === undefined || hour === undefined) return { ok: false, reason: "date or time could not be read" };
    parsedTime = shopTimeToUtc(Number(date[3]), month, Number(date[1]), hour, Number(time[2]));
    if (!parsedTime) return { ok: false, reason: "date or time could not be read" };
  }

  return finish(
    { currency, amountMinor, reference, customerName: (CUSTOMER_LONG.exec(message) ?? CUSTOMER_SHORT.exec(message))?.[1]?.trim() || null },
    parsedTime,
    options,
  );
};
