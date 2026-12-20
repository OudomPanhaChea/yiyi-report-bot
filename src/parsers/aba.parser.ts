import { parseAmount } from "../shared/money.ts";
import type { Currency } from "../shared/types.ts";
import { finish, normalizeText, to24Hour, withInferredYear, type NotificationParser } from "./common.ts";

/*
 * ABA PayWay notification, format verified against a real (redacted) message:
 *
 *   ៛19,000 paid by SOK DARA (*123) on Dec 20, 02:52 PM via ABA PAY at YIYI SHOP. Trx. ID: 100000000000001, APV: 111111.
 *
 * - "៛" = KHR. "$" = USD (assumed from ABA's usual style — not yet seen in a real sample).
 * - The date has no year; it is inferred from the Telegram send time.
 * - "Trx. ID" is the bank reference used for duplicate detection.
 * Anything that doesn't match goes to /review instead of being counted.
 */

const CURRENCY_BY_SYMBOL: Record<string, Currency> = { "៛": "KHR", $: "USD" };
const MONTHS: Record<string, number> = {
  Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12,
};

const AMOUNT = /^([៛$])\s?(\d[\d,]*(?:\.\d{1,2})?)\s+paid by\s/;
const CUSTOMER = /\bpaid by\s+(.+?)(?:\s+\(\*\d+\))?\s+on\s+[A-Z][a-z]{2}\s+\d{1,2},/;
const DATE_TIME = /\bon\s+([A-Z][a-z]{2})\s+(\d{1,2}),\s+(\d{1,2}):(\d{2})\s*([AP]M)\b/;
const REFERENCE = /\bTrx\. ID:\s*(\d+)/;

export const parseAba: NotificationParser = (text, options) => {
  const message = normalizeText(text);

  const amountMatch = AMOUNT.exec(message);
  if (!amountMatch) return { ok: false, reason: 'not an ABA "paid by" payment notification' };
  const currency = CURRENCY_BY_SYMBOL[amountMatch[1]!]!;
  const amountMinor = parseAmount(amountMatch[2]!);
  if (amountMinor === undefined || amountMinor <= 0) return { ok: false, reason: "amount could not be read" };

  const reference = REFERENCE.exec(message)?.[1];
  if (!reference) return { ok: false, reason: "no Trx. ID found" };

  let parsedTime: Date | undefined;
  const dt = DATE_TIME.exec(message);
  if (dt) {
    const month = MONTHS[dt[1]!];
    const hour = to24Hour(Number(dt[3]), dt[5] === "PM");
    if (month === undefined || hour === undefined) return { ok: false, reason: "date or time could not be read" };
    parsedTime = withInferredYear(month, Number(dt[2]), hour, Number(dt[4]), options.receivedAt);
    if (!parsedTime) return { ok: false, reason: "date or time could not be read" };
  }

  return finish(
    { currency, amountMinor, reference, customerName: CUSTOMER.exec(message)?.[1]?.trim() || null },
    parsedTime,
    options,
  );
};
