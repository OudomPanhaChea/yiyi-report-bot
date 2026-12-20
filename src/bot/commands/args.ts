import { parseAmount } from "../../shared/money.ts";
import { addDays, isValidDate } from "../../shared/period.ts";
import type { Bank, Currency, TransactionType } from "../../shared/types.ts";

/** Forgiving parsing of what people type after a command. Word order doesn't matter. */

export function tokens(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

export function parseBank(token: string): Bank | undefined {
  const t = token.toLowerCase();
  if (t === "aba") return "ABA";
  if (t === "acleda" || t === "ac") return "ACLEDA";
  return undefined;
}

export function parseCurrency(token: string): Currency | undefined {
  const t = token.toLowerCase();
  if (["usd", "$", "dollar", "dollars", "ដុល្លារ"].includes(t)) return "USD";
  if (["khr", "៛", "riel", "riels", "រៀល"].includes(t)) return "KHR";
  return undefined;
}

/** "12.50", "$12.50", "12.50$", "៛19,000", "19,000៛" → amount (+ currency if a symbol was used). */
export function parseMoney(token: string): { amountMinor: number; currency?: Currency } | undefined {
  const match = /^([$៛])?([\d,]+(?:\.\d{1,2})?)([$៛])?$/.exec(token);
  if (!match || (match[1] && match[3])) return undefined;
  const amountMinor = parseAmount(match[2]!);
  if (amountMinor === undefined || amountMinor <= 0) return undefined;
  const symbol = match[1] ?? match[3];
  return symbol ? { amountMinor, currency: symbol === "$" ? "USD" : "KHR" } : { amountMinor };
}

export function parseDate(token: string, todayDate: string): string | undefined {
  const t = token.toLowerCase();
  if (t === "today") return todayDate;
  if (t === "yesterday") return addDays(todayDate, -1);
  return isValidDate(token) ? token : undefined;
}

/** "#12" → 12 */
export function parseId(token: string | undefined): number | undefined {
  const match = token ? /^#(\d{1,12})$/.exec(token) : null;
  return match ? Number(match[1]) : undefined;
}

export function parseType(token: string): TransactionType | undefined {
  const t = token.toLowerCase();
  const types: Record<string, TransactionType> = { payment: "PAYMENT", refund: "REFUND", reversal: "REVERSAL", transfer: "TRANSFER" };
  return types[t];
}

export interface ManualEntry {
  bank: Bank;
  currency: Currency;
  amountMinor: number;
  date: string;
  note: string | null;
}

/**
 * "/add 12.50 usd aba lunch order", "/add aba ៛19,000 yesterday", ... → a manual entry.
 * Words that are not amount, currency, bank or date become the note.
 */
export function parseManualEntry(text: string, todayDate: string): { ok: true; entry: ManualEntry } | { ok: false; error: string } {
  let bank: Bank | undefined;
  let currency: Currency | undefined;
  let amountMinor: number | undefined;
  let date: string | undefined;
  const note: string[] = [];

  for (const token of tokens(text)) {
    const b = !bank ? parseBank(token) : undefined;
    const c = !currency ? parseCurrency(token) : undefined;
    const m = amountMinor === undefined ? parseMoney(token) : undefined;
    const d = !date ? parseDate(token, todayDate) : undefined;
    if (b) bank = b;
    else if (c) currency = c;
    else if (m) {
      amountMinor = m.amountMinor;
      if (m.currency) currency ??= m.currency;
    } else if (d) date = d;
    else note.push(token);
  }

  const missing = [!amountMinor && "amount", !currency && "currency (usd/khr)", !bank && "bank (aba/acleda)"].filter(Boolean);
  if (missing.length > 0) {
    const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
    return { ok: false, error: `Missing ${list}.` };
  }
  const finalDate = date ?? todayDate;
  if (finalDate > todayDate) return { ok: false, error: "The date can't be in the future." };
  return { ok: true, entry: { bank: bank!, currency: currency!, amountMinor: amountMinor!, date: finalDate, note: note.join(" ") || null } };
}
