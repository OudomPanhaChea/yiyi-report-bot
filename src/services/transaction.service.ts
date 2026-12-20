import type { Repository } from "../database/repository.ts";
import { parseAba } from "../parsers/aba.parser.ts";
import { parseAcleda } from "../parsers/acleda.parser.ts";
import type { NotificationParser, ParseOptions } from "../parsers/common.ts";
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

/**
 * Turns one bank notification into at most one transaction.
 * - Parsed and new → recorded.
 * - Already recorded (same message or same bank reference) → ignored, nothing changes.
 * - Not understood, or suspicious → stored in unrecognized_messages for /review, never counted.
 * Throws only if the database fails; the caller then lets Telegram retry, which is safe
 * because every step above is idempotent.
 */
export async function ingestNotification(
  repo: Repository,
  notification: IncomingNotification,
  ownAccountNames: readonly string[],
): Promise<IngestOutcome> {
  const { shopId, bank, chatId, messageId, text, receivedAt } = notification;
  const parsed = PARSERS[bank](text, { receivedAt, ownAccountNames });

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
    note: parsed.value.timeSource === "telegram" ? "time taken from Telegram (not readable in message)" : null,
    createdBy: null,
  });

  if (result.status === "inserted") {
    log.info("transaction_recorded", { id: result.transaction.id, shopId, bank, type: result.transaction.type });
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
 * For notifications forwarded to the bot privately: the two banks' formats are distinct,
 * so the bank is the one whose parser understands the text. Undefined if neither (or both) do.
 */
export function detectBank(text: string, options: ParseOptions): Bank | undefined {
  const matches = (Object.keys(PARSERS) as Bank[]).filter((bank) => PARSERS[bank](text, options).ok);
  return matches.length === 1 ? matches[0] : undefined;
}
