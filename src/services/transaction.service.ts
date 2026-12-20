import type { Repository } from "../database/repository.ts";
import { parseAba } from "../parsers/aba.parser.ts";
import { parseAcleda } from "../parsers/acleda.parser.ts";
import { IMPLAUSIBLE_TIME_REASON, type NotificationParser, type ParseOptions, type ParseResult } from "../parsers/common.ts";
import { NO_AMOUNT_REASON, parseAnyAmount, parseGeneric } from "../parsers/generic.parser.ts";
import type { Bank, Transaction } from "../shared/types.ts";
import { log } from "../shared/utils.ts";

const PARSERS: Record<Bank, NotificationParser> = { ABA: parseAba, ACLEDA: parseAcleda };

export interface IncomingNotification {
  shopId: number;
  bank: Bank;
  chatId: number;
  messageId: number;
  text: string;
  /** When the bank sent it (for a forward: the original message's date). */
  receivedAt: Date;
}

export type IngestOutcome =
  | { kind: "recorded"; transaction: Transaction }
  | { kind: "duplicate"; existingId: number }
  | { kind: "unrecognized"; reason: string; isNew: boolean };

export const GENERIC_NOTE = "new message format, read automatically";
export const CONFIRMED_NOTE = "counted from /review by the owner";

/**
 * The bank's own parser first; if it doesn't know the format, the general reader (any
 * "money received" message with an amount). A date that is far off is never second-guessed.
 */
function parseNotification(bank: Bank, text: string, options: ParseOptions): { result: ParseResult; generic: boolean } {
  const specific = PARSERS[bank](text, options);
  if (specific.ok || specific.reason === IMPLAUSIBLE_TIME_REASON) return { result: specific, generic: false };
  const generic = parseGeneric(text, options);
  if (generic.ok) return { result: generic, generic: true };
  // If the text has no amount at all, the bank parser's reason is the more useful one.
  return { result: generic.reason === NO_AMOUNT_REASON ? specific : generic, generic: false };
}

/**
 * Turns one bank notification into at most one transaction.
 * - Parsed (by the bank's parser, or the general reader for new formats) and new → recorded.
 * - Already recorded (same message or same bank reference) → ignored, nothing changes.
 * - Not understood, or suspicious → stored in unrecognized_messages for /review, never counted.
 * Throws only if the database fails; the caller then lets Telegram retry, which is safe
 * because every step above is idempotent.
 */
export async function ingestNotification(
  repo: Repository,
  notification: IncomingNotification,
  ownAccountNames: readonly string[],
  options: { confirmedByOwner?: boolean } = {},
): Promise<IngestOutcome> {
  const { shopId, bank, chatId, messageId, text, receivedAt } = notification;
  let { result: parsed, generic } = parseNotification(bank, text, { receivedAt, ownAccountNames });
  let confirmed = false;
  if (!parsed.ok && options.confirmedByOwner) {
    const forced = parseAnyAmount(text, { receivedAt, ownAccountNames });
    if (forced.ok) [parsed, generic, confirmed] = [forced, false, true];
  }

  if (!parsed.ok) return markUnrecognized(repo, notification, parsed.reason);

  const result = await repo.insertTransaction({
    ...parsed.value,
    shopId,
    bank,
    status: "SUCCESS",
    source: "TELEGRAM",
    chatId,
    messageId,
    rawText: text,
    refundOf: null,
    note: confirmed ? CONFIRMED_NOTE : generic ? GENERIC_NOTE : parsed.value.timeSource === "telegram" ? "time taken from Telegram (not readable in message)" : null,
    createdBy: null,
  });

  if (result.status === "inserted") {
    log.info("transaction_recorded", { id: result.transaction.id, shopId, bank, type: result.transaction.type, generic });
    return { kind: "recorded", transaction: result.transaction };
  }

  // Same reference but a different amount is not a repeat of the same payment — most likely two
  // payments whose short references collide. Never drop it silently: send it to /review.
  const existing = await repo.getTransaction(shopId, result.existingId);
  if (
    existing &&
    existing.messageId !== messageId &&
    (existing.amountMinor !== parsed.value.amountMinor || existing.currency !== parsed.value.currency)
  ) {
    return markUnrecognized(
      repo,
      notification,
      `reference ${parsed.value.reference} is already used by transaction #${existing.id} with a different amount`,
    );
  }

  log.info("duplicate_ignored", { shopId, bank, existingId: result.existingId, chatId, messageId });
  return { kind: "duplicate", existingId: result.existingId };
}

async function markUnrecognized(
  repo: Repository,
  notification: IncomingNotification,
  reason: string,
): Promise<IngestOutcome> {
  const { shopId, bank, chatId, messageId, text } = notification;
  const stored = await repo.addUnrecognized({ shopId, bank, chatId, messageId, text, reason });
  log.warn("notification_unrecognized", { shopId, bank, chatId, messageId, reason, repeat: stored === "duplicate" });
  return { kind: "unrecognized", reason, isNew: stored === "inserted" };
}

/**
 * Re-reads the notifications waiting in /review with today's parsers (formats learned since they
 * arrived, or the general reader) and records the ones that can now be read. Returns the newly
 * recorded transactions.
 */
export async function retryOpenReviews(repo: Repository, shopId: number, ownAccountNames: readonly string[]): Promise<Transaction[]> {
  const { items, total } = await repo.listOpenUnrecognized(shopId, 50);
  if (total === 0) return [];
  const recorded: Transaction[] = [];
  for (const item of items) {
    if (!item.bank) continue;
    const outcome = await ingestNotification(
      repo,
      { shopId, bank: item.bank, chatId: item.chatId, messageId: item.messageId, text: item.text, receivedAt: new Date(item.receivedAt) },
      ownAccountNames,
    );
    if (outcome.kind === "unrecognized") continue;
    await repo.resolveUnrecognized(shopId, item.id, 0, "recorded automatically");
    if (outcome.kind === "recorded") recorded.push(outcome.transaction);
  }
  if (recorded.length > 0) log.info("reviews_recorded_automatically", { shopId, count: recorded.length });
  return recorded;
}

/**
 * For notifications forwarded to the bot privately: the two banks' formats are distinct,
 * so the bank is the one whose parser understands the text. Undefined if neither (or both) do.
 */
export function detectBank(text: string, options: ParseOptions): Bank | undefined {
  const matches = (Object.keys(PARSERS) as Bank[]).filter((bank) => PARSERS[bank](text, options).ok);
  return matches.length === 1 ? matches[0] : undefined;
}
