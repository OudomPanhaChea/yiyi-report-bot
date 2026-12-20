import type { AuditRecord } from "../../database/repository.ts";
import { shortDate } from "../../shared/period.ts";
import { shopTimeParts } from "../../shared/time.ts";
import type { Currency, Transaction } from "../../shared/types.ts";
import { escapeHtml } from "../../shared/utils.ts";
import { money } from "./money.ts";

/** "KOY SREYMOM" → "KOY S." — used outside private chats so customer names aren't broadcast. */
export function maskName(name: string): string {
  const [first = "", ...rest] = name.trim().split(/\s+/);
  return [first, ...rest.map((w) => `${w.charAt(0)}.`)].join(" ");
}

function tags(t: Transaction): string[] {
  const parts: string[] = [];
  if (t.type === "REFUND") parts.push(t.refundOf ? `refund of #${t.refundOf}` : "refund");
  if (t.type === "REVERSAL") parts.push("reversal");
  if (t.type === "TRANSFER") parts.push("own transfer");
  if (t.status === "VOIDED") parts.push("voided");
  if (t.status === "FAILED") parts.push("failed");
  if (t.source === "MANUAL") parts.push("manual");
  return parts;
}

/**
 * Two lines per transaction:
 *   #12 · ABA · 20 Dec 14:30
 *   $12.50 · KOY S. · refund of #3
 */
export function formatTransactionLine(t: Transaction, options: { fullNames: boolean }): string {
  const when = shopTimeParts(t.transactionAt);
  const negative = t.type === "REFUND" || t.type === "REVERSAL";
  const amount = money(negative ? -t.amountMinor : t.amountMinor, t.currency);
  const second = [t.status === "SUCCESS" ? `<b>${amount}</b>` : `<s>${amount}</s>`];
  if (t.customerName) second.push(escapeHtml(options.fullNames ? t.customerName : maskName(t.customerName)));
  const extra = tags(t);
  if (extra.length > 0) second.push(`<i>${extra.join(", ")}</i>`);
  return `<b>#${t.id}</b> · ${t.bank} · ${shortDate(when.date)} ${when.time}\n${second.join(" · ")}`;
}

const TYPE_LABEL: Record<Transaction["type"], string> = { PAYMENT: "Payment", REFUND: "Refund", REVERSAL: "Reversal", TRANSFER: "Own-account transfer" };
const STATUS_LABEL: Record<Transaction["status"], string> = { SUCCESS: "Counted", VOIDED: "Voided (not counted)", FAILED: "Failed (not counted)" };

export function formatTransactionDetails(t: Transaction, history: readonly AuditRecord[], options: { fullNames: boolean }): string {
  const lines = [formatTransactionLine(t, options), ""];
  lines.push(`Type: ${TYPE_LABEL[t.type]}`, `Status: ${STATUS_LABEL[t.status]}`);
  if (t.reference) lines.push(`Reference: <code>${escapeHtml(t.reference)}</code>`);
  if (t.note) lines.push(`Note: ${escapeHtml(t.note)}`);
  if (t.rawText) lines.push("", `<blockquote expandable>${escapeHtml(t.rawText.slice(0, 600))}</blockquote>`);
  if (history.length > 0) {
    lines.push("", "<b>History</b>");
    for (const h of history) {
      const when = shopTimeParts(h.createdAt);
      const reason = h.reason && h.reason !== "via button" ? ` <i>(${escapeHtml(h.reason)})</i>` : "";
      lines.push(`• ${shortDate(when.date)} ${when.time} · ${describeChange(h, t.currency)}${reason}`);
    }
  }
  return lines.join("\n");
}

const ACTION_LABEL: Record<string, string> = { add: "Added manually", refund: "Refund recorded" };
const FIELD_LABEL: Record<string, string> = {
  amountMinor: "amount", currency: "currency", type: "type", status: "status", transactionAt: "time", note: "note", bank: "bank",
};

/** One history entry in plain words: "amount $12.50 → $15.00", "status counted → voided". */
function describeChange(h: AuditRecord, currency: Currency): string {
  if (ACTION_LABEL[h.action]) return ACTION_LABEL[h.action]!;
  const before = parseRecord(h.before);
  const after = parseRecord(h.after);
  const keys = Object.keys(after).filter((k) => FIELD_LABEL[k]);
  if (keys.length === 0) return escapeHtml(h.action);
  const value = (key: string, v: unknown, record: Record<string, unknown>): string => {
    if (v === null || v === undefined || v === "") return "none";
    if (key === "amountMinor" && typeof v === "number") return money(v, (record.currency as Currency | undefined) ?? currency);
    if (key === "transactionAt" && typeof v === "string") {
      const p = shopTimeParts(v);
      return `${shortDate(p.date)} ${p.time}`;
    }
    if (key === "status") return v === "SUCCESS" ? "counted" : String(v).toLowerCase();
    if (key === "type") return String(v).toLowerCase();
    return String(v);
  };
  return keys.map((k) => escapeHtml(`${FIELD_LABEL[k]} ${value(k, before[k], before)} → ${value(k, after[k], after)}`)).join(", ");
}

function parseRecord(json: string | null): Record<string, unknown> {
  if (!json) return {};
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
