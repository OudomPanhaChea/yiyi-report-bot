import { parseAmount } from "../shared/money.ts";
import type { Currency } from "../shared/types.ts";
import { finish, normalizeText, type NotificationParser } from "./common.ts";

/*
 * General reader for bank notifications in ANY format: banks word their messages in many ways,
 * change them over time, and one bank sends several kinds. The bank-specific parsers handle the
 * formats we have seen; this one makes sure every other payment message is still counted.
 *
 * It only runs on messages posted in a shop's bank group by a bot (the bank's notification bot),
 * or forwarded by a shop owner. So the default is to COUNT a message that has an amount with a
 * currency. It is not counted only when it clearly isn't income:
 *   - refunds, reversals, failed/declined/cancelled payments, withdrawals, debits, OTP codes,
 *     promotions;
 *   - money going out ("paid to", "transferred to", "ផ្ទេរទៅ") unless it also says money came in.
 *
 * - Time: the Telegram send time (the bank bot posts within seconds of the payment).
 * - Reference: a labelled bank reference (Trx. ID, Ref, Hash, លេខយោង…), or else a fingerprint of
 *   the text, so the same notification forwarded twice is still counted once.
 */

const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;
/** Currency words and symbols, longest first so "ដុល្លារ" wins over "ដុល្លា". */
const CURRENCY = String.raw`(ប្រាក់រៀល|រៀល|ដុល្លារ|ដុល្លា|KHR|USD|riels?|dollars?|\$|៛|រ\.?(?=[\s,.)]|$))`;

/** Each pattern finds "amount + currency" in one common layout. */
const AMOUNT_PATTERNS: { regex: RegExp; currency: number; amount: number }[] = [
  // ៛19,000 · $12.50 · KHR 19,000 · USD12.50
  { regex: new RegExp(String.raw`(\$|៛|\bKHR|\bUSD)\s?${NUMBER}`, "gi"), currency: 1, amount: 2 },
  // 19,000 រៀល · 12.50 USD · 6000៛ · 3.5$ · 5 dollars · 6,000 រ
  { regex: new RegExp(String.raw`${NUMBER}\s?${CURRENCY}`, "gi"), currency: 2, amount: 1 },
];

/** "Amount: 6,000" with the currency written somewhere else in the message. */
const LABELLED_AMOUNT = new RegExp(String.raw`(?:amount|ចំនួនទឹកប្រាក់|ទឹកប្រាក់|ចំនួន)\s*[:：]?\s*${NUMBER}`, "i");
const ANY_CURRENCY = new RegExp(CURRENCY, "i");

function currencyOf(text: string): Currency | undefined {
  const w = text.toLowerCase();
  if (w === "៛" || w === "khr" || w.startsWith("riel") || w.includes("រៀល") || w.startsWith("រ")) return "KHR";
  if (w === "$" || w === "usd" || w.startsWith("dollar") || w.startsWith("ដុល្លា")) return "USD";
  return undefined;
}

/** Never income, whatever else the message says. */
const NEVER_INCOME =
  /ដកប្រាក់|បរាជ័យ|បដិសេធ|លុបចោល|សងប្រាក់វិញ|ប្រូម៉ូសិន|withdraw|debited|refund|revers|fail|declin|cancel|reject|\bOTP\b|verification code|promo|cashback/i;
/** Words that say money came IN. */
const INCOMING = /ទទួល|ផ្ទេរមក|receiv|paid by|credited|deposit|incoming|payment from|transfer from|transferred from/i;
/** Words that say money went OUT (ignored if the message also says money came in). */
const OUTGOING = /ផ្ទេរទៅ|បានផ្ទេរ|you paid|paid to|sent to|transferred to|transfer to|payment to/i;
/** An amount right after one of these words is a balance, fee or limit, not the payment. */
const NOT_PAYMENT_AMOUNT = /(?:សមតុល្យ|balance|fee|កម្រៃ|limit|ដែនកំណត់|available)(?:\s*(?:is|of|was|នៅសល់|គឺ))?\W{0,4}$/i;

const REFERENCE =
  /(?:Trx\.?\s*ID|Transaction\s*(?:ID|No\.?|Ref\.?)|Txn\.?\s*(?:ID|No\.?)|\bRef(?:erence)?\.?(?:\s*(?:No\.?|ID|Code))?|\bHash\.?|\bAPV|លេខយោង|លេខប្រតិបត្តិការ|លេខកូដ)\s*[:#.：]?\s*([0-9A-Za-z]{4,})/i;

export const NO_AMOUNT_REASON = "no amount with a currency found";

export const parseGeneric: NotificationParser = (text, options) => {
  const message = normalizeText(text);
  if (NEVER_INCOME.test(message)) return { ok: false, reason: "looks like a refund, failure, withdrawal or promotion" };
  if (OUTGOING.test(message) && !INCOMING.test(message.replace(OUTGOING, ""))) {
    return { ok: false, reason: "looks like money going out" };
  }
  return parseAnyAmount(text, options);
};

/**
 * No wording checks at all: the first amount with a currency. Also used on its own when a shop
 * owner taps "Count it" in /review, i.e. a person has confirmed the message is income.
 */
export const parseAnyAmount: NotificationParser = (text, options) => {
  const message = normalizeText(text);
  const found = firstAmount(message);
  if (!found) return { ok: false, reason: NO_AMOUNT_REASON };

  const reference = REFERENCE.exec(message)?.[1] ?? `auto-${fingerprint(message)}`;
  return finish({ currency: found.currency, amountMinor: found.amountMinor, reference, customerName: null }, undefined, options);
};

function firstAmount(message: string): { currency: Currency; amountMinor: number } | undefined {
  let best: { index: number; currency: Currency; amountMinor: number } | undefined;
  for (const pattern of AMOUNT_PATTERNS) {
    pattern.regex.lastIndex = 0;
    for (let m = pattern.regex.exec(message); m; m = pattern.regex.exec(message)) {
      const currency = currencyOf(m[pattern.currency]!);
      const amountMinor = parseAmount(m[pattern.amount]!);
      if (!currency || amountMinor === undefined || amountMinor <= 0) continue;
      if (NOT_PAYMENT_AMOUNT.test(message.slice(Math.max(0, m.index - 24), m.index))) continue;
      if (!best || m.index < best.index) best = { index: m.index, currency, amountMinor };
      break; // the first valid match of each layout is enough
    }
  }
  if (best) return { currency: best.currency, amountMinor: best.amountMinor };

  // "Amount: 6,000 … Currency: KHR" — a labelled number, with exactly one kind of currency mentioned.
  const labelled = LABELLED_AMOUNT.exec(message);
  const currencies = new Set([...message.matchAll(new RegExp(CURRENCY, "gi"))].map((m) => currencyOf(m[1]!)).filter(Boolean));
  if (labelled && currencies.size === 1 && ANY_CURRENCY.test(message)) {
    const amountMinor = parseAmount(labelled[1]!);
    const currency = [...currencies][0]!;
    if (amountMinor !== undefined && amountMinor > 0) return { currency, amountMinor };
  }
  return undefined;
}

/** cyrb53: a small, fast 53-bit string hash. Enough to tell notifications apart. */
function fingerprint(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
