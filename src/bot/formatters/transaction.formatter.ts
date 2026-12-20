import type { AuditRecord } from "../../database/repository.ts";
import { formatMoney } from "../../shared/money.ts";
import { shortDate } from "../../shared/period.ts";
import { shopTimeParts } from "../../shared/time.ts";
import type { Transaction } from "../../shared/types.ts";
import { escapeHtml } from "../../shared/utils.ts";

/** "KOY SREYMOM" → "KOY S." — used outside private chats so customer names aren't broadcast. */
export function maskName(name: string): string {
  const [first = "", ...rest] = name.trim().split(/\s+/);
  return [first, ...rest.map((w) => `${w.charAt(0)}.`)].join(" ");
}

function tags(t: Transaction): string {
  const parts: string[] = [];
  if (t.type === "REFUND") parts.push(t.refundOf ? `↩️ refund of #${t.refundOf}` : "↩️ refund");
  if (t.type === "REVERSAL") parts.push("↩️ reversal");
  if (t.type === "TRANSFER") parts.push("🔁 own transfer");
  if (t.status === "VOIDED") parts.push("❌ voided");
  if (t.status === "FAILED") parts.push("❌ failed");
  if (t.source === "MANUAL") parts.push("✍️ manual");
  return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
}

/** Two lines per transaction: number, time, bank, tags / amount and customer. */
export function formatTransactionLine(t: Transaction, options: { fullNames: boolean }): string {
  const when = shopTimeParts(t.transactionAt);
  const amount = formatMoney(t.amountMinor, t.currency);
  const sign = t.type === "REFUND" || t.type === "REVERSAL" ? "−" : "";
  const money = t.status === "SUCCESS" ? `${sign}${amount}` : `<s>${amount}</s>`;
  const customer = t.customerName ? ` · ${escapeHtml(options.fullNames ? t.customerName : maskName(t.customerName))}` : "";
  return `<b>#${t.id}</b> · ${shortDate(when.date)} ${when.time} · ${t.bank}${tags(t)}\n${money}${customer}`;
}

export function formatTransactionDetails(t: Transaction, history: readonly AuditRecord[], options: { fullNames: boolean }): string {
  const lines = [formatTransactionLine(t, options), ""];
  if (t.reference) lines.push(`Reference: <code>${escapeHtml(t.reference)}</code>`);
  lines.push(`Type: ${t.type.toLowerCase()} · Status: ${t.status.toLowerCase()}`);
  if (t.note) lines.push(`Note: ${escapeHtml(t.note)}`);
  if (t.rawText) lines.push("", `<blockquote>${escapeHtml(t.rawText.slice(0, 600))}</blockquote>`);
  if (history.length > 0) {
    lines.push("", "<b>History</b>");
    for (const h of history) {
      const when = shopTimeParts(h.createdAt);
      const change = h.before || h.after ? ` ${escapeHtml(h.before ?? "{}")} → ${escapeHtml(h.after ?? "{}")}` : "";
      lines.push(`• ${shortDate(when.date)} ${when.time} ${escapeHtml(h.action)}${change}${h.reason ? ` (${escapeHtml(h.reason)})` : ""}`);
    }
  }
  return lines.join("\n");
}
