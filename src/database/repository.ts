import { businessDate } from "../shared/time.ts";
import type {
  Bank,
  Currency,
  NewTransaction,
  Shop,
  Transaction,
  TransactionStatus,
  TransactionType,
} from "../shared/types.ts";

export type SqlValue = string | number | null;
export interface SqlStatement {
  sql: string;
  params?: readonly SqlValue[];
}

/**
 * The only thing the app needs from a database. D1 (src/database/d1.ts) and
 * SQLite (src/database/sqlite.ts) implement it; both speak the same SQL dialect,
 * so the Repository below works unchanged on either.
 */
export interface Db {
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  first<T>(sql: string, params?: readonly SqlValue[]): Promise<T | undefined>;
  run(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number }>;
  /** Runs all statements in one atomic transaction. */
  batch(statements: readonly SqlStatement[]): Promise<void>;
}

export type InsertResult =
  | { status: "inserted"; transaction: Transaction }
  | { status: "duplicate"; existingId: number };

export interface DateRange {
  shopId: number;
  /** Inclusive shop-local dates, YYYY-MM-DD. */
  from: string;
  to: string;
  bank?: Bank;
}

export interface TotalsRow {
  bank: Bank;
  currency: Currency;
  type: TransactionType;
  count: number;
  totalMinor: number;
}

export interface DailyTotalsRow {
  businessDate: string;
  currency: Currency;
  type: TransactionType;
  count: number;
  totalMinor: number;
}

/** Fields an owner may correct with /adjust. Anything else is immutable. */
export interface TransactionChanges {
  type?: TransactionType;
  status?: TransactionStatus;
  currency?: Currency;
  amountMinor?: number;
  reference?: string | null;
  customerName?: string | null;
  transactionAt?: string;
  note?: string | null;
}

export interface AuditEntry {
  shopId: number | null;
  userId: number;
  action: string;
  transactionId: number | null;
  before: unknown;
  after: unknown;
  reason: string | null;
}

export interface AuditRecord {
  action: string;
  userId: number;
  before: string | null;
  after: string | null;
  reason: string | null;
  createdAt: string;
}

export interface UnrecognizedMessage {
  id: number;
  shopId: number;
  bank: Bank | null;
  chatId: number;
  messageId: number;
  text: string;
  reason: string;
  status: "OPEN" | "RESOLVED";
  receivedAt: string;
}

export type ReportKind = "DAILY" | "WEEKLY" | "MONTHLY";

/** One scheduled report for one recipient chat. */
export interface DeliveryKey {
  shopId: number;
  kind: ReportKind;
  periodFrom: string;
  chatId: number;
}

export interface DeliveryRecord {
  kind: ReportKind;
  periodFrom: string;
  chatId: number;
  status: "SENDING" | "SENT" | "FAILED";
  attempts: number;
  lastError: string | null;
  messageId: number | null;
}

/** A report that failed this many times is given up on (the schedule runs 3 times a night). */
export const MAX_DELIVERY_ATTEMPTS = 3;

export interface ShopOwner {
  userId: number;
  name: string | null;
  createdAt: string;
}

export type RedeemResult =
  | { status: "joined"; shop: Shop }
  | { status: "already_owner"; shop: Shop }
  | { status: "invalid" | "expired" | "used" };

interface TransactionRow {
  id: number;
  shop_id: number;
  bank: Bank;
  type: TransactionType;
  status: TransactionStatus;
  currency: Currency;
  amount_minor: number;
  reference: string | null;
  customer_name: string | null;
  transaction_at: string;
  business_date: string;
  source: Transaction["source"];
  chat_id: number | null;
  message_id: number | null;
  raw_text: string | null;
  refund_of: number | null;
  note: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

const CHANGE_COLUMNS = {
  type: "type",
  status: "status",
  currency: "currency",
  amountMinor: "amount_minor",
  reference: "reference",
  customerName: "customer_name",
  transactionAt: "transaction_at",
  note: "note",
} as const satisfies Record<keyof TransactionChanges, string>;

const UNRECOGNIZED_COLUMNS = `id, shop_id AS shopId, bank, chat_id AS chatId, message_id AS messageId, text, reason,
  status, received_at AS receivedAt`;

function toTransaction(row: TransactionRow): Transaction {
  return {
    id: row.id,
    shopId: row.shop_id,
    bank: row.bank,
    type: row.type,
    status: row.status,
    currency: row.currency,
    amountMinor: row.amount_minor,
    reference: row.reference,
    customerName: row.customer_name,
    transactionAt: row.transaction_at,
    businessDate: row.business_date,
    source: row.source,
    chatId: row.chat_id,
    messageId: row.message_id,
    rawText: row.raw_text,
    refundOf: row.refund_of,
    note: row.note,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assertValidAmount(minor: number): void {
  if (!Number.isSafeInteger(minor) || minor <= 0) {
    throw new RangeError("amount must be a positive whole number of minor units");
  }
}

function normalizeTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new RangeError(`invalid timestamp: ${iso}`);
  return new Date(ms).toISOString();
}

function auditStatement(entry: AuditEntry, createdAt: string): SqlStatement {
  const json = (value: unknown) => (value === undefined || value === null ? null : JSON.stringify(value));
  return {
    sql: `INSERT INTO audit_log (shop_id, user_id, action, transaction_id, before_json, after_json, reason, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [entry.shopId, entry.userId, entry.action, entry.transactionId, json(entry.before), json(entry.after), entry.reason, createdAt],
  };
}

function rangeFilter(range: DateRange, onlySuccess: boolean): { where: string; params: SqlValue[] } {
  const params: SqlValue[] = [range.shopId, range.from, range.to];
  let where = "shop_id = ? AND business_date BETWEEN ? AND ?";
  if (onlySuccess) where += " AND status = 'SUCCESS'";
  if (range.bank) {
    where += " AND bank = ?";
    params.push(range.bank);
  }
  return { where, params };
}

export class Repository {
  readonly #db: Db;
  readonly #now: () => Date;

  constructor(db: Db, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
  }

  async ping(): Promise<boolean> {
    const row = await this.#db.first<{ ok: number }>("SELECT 1 AS ok");
    return row?.ok === 1;
  }

  // ---------------------------------------------------------------- shops

  async createShop(name: string, userId: number): Promise<Shop> {
    const now = this.#now().toISOString();
    const shop = await this.#db.first<Shop>(
      "INSERT INTO shops (name, created_by, created_at) VALUES (?, ?, ?) RETURNING id, name",
      [name.trim(), userId, now],
    );
    if (!shop) throw new Error("shop was not created");
    await this.recordAudit({ shopId: shop.id, userId, action: "create_shop", transactionId: null, before: null, after: { name: shop.name }, reason: null });
    return shop;
  }

  async getShop(id: number): Promise<Shop | undefined> {
    return this.#db.first<Shop>("SELECT id, name FROM shops WHERE id = ?", [id]);
  }

  async listShops(): Promise<Shop[]> {
    return this.#db.all<Shop>("SELECT id, name FROM shops ORDER BY id");
  }

  async shopsOwnedBy(userId: number): Promise<Shop[]> {
    return this.#db.all<Shop>(
      `SELECT s.id, s.name FROM shops s JOIN shop_owners o ON o.shop_id = s.id
       WHERE o.user_id = ? ORDER BY s.id`,
      [userId],
    );
  }

  async isShopOwner(shopId: number, userId: number): Promise<boolean> {
    return (await this.#db.first("SELECT 1 AS ok FROM shop_owners WHERE shop_id = ? AND user_id = ?", [shopId, userId])) !== undefined;
  }

  async listOwners(shopId: number): Promise<ShopOwner[]> {
    return this.#db.all<ShopOwner>(
      "SELECT user_id AS userId, name, created_at AS createdAt FROM shop_owners WHERE shop_id = ? ORDER BY created_at",
      [shopId],
    );
  }

  async removeOwner(shopId: number, userId: number, removedBy: number): Promise<boolean> {
    const owner = await this.#db.first<ShopOwner>("SELECT user_id AS userId, name FROM shop_owners WHERE shop_id = ? AND user_id = ?", [shopId, userId]);
    if (!owner) return false;
    const now = this.#now().toISOString();
    await this.#db.batch([
      { sql: "DELETE FROM shop_owners WHERE shop_id = ? AND user_id = ?", params: [shopId, userId] },
      { sql: "DELETE FROM user_state WHERE user_id = ? AND shop_id = ?", params: [userId, shopId] },
      auditStatement({ shopId, userId: removedBy, action: "remove_owner", transactionId: null, before: owner, after: null, reason: null }, now),
    ]);
    return true;
  }

  /** Creates a single-use invite code that makes whoever redeems it an owner of the shop. */
  async createInvite(shopId: number, createdBy: number, validDays = 7): Promise<string> {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const code = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const now = this.#now();
    await this.#db.run(
      "INSERT INTO shop_invites (code, shop_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      [code, shopId, createdBy, now.toISOString(), new Date(now.getTime() + validDays * 86_400_000).toISOString()],
    );
    return code;
  }

  async redeemInvite(code: string, user: { id: number; name: string | null }): Promise<RedeemResult> {
    const invite = await this.#db.first<{ shop_id: number; expires_at: string; used_by: number | null }>(
      "SELECT shop_id, expires_at, used_by FROM shop_invites WHERE code = ?",
      [code],
    );
    if (!invite) return { status: "invalid" };
    const shop = await this.getShop(invite.shop_id);
    if (!shop) return { status: "invalid" };
    if (await this.isShopOwner(shop.id, user.id)) return { status: "already_owner", shop };
    if (invite.used_by !== null) return { status: "used" };
    const now = this.#now().toISOString();
    if (invite.expires_at < now) return { status: "expired" };

    // Claim the code first: only one person can win the race for a single-use code.
    const claimed = await this.#db.run(
      "UPDATE shop_invites SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL",
      [user.id, now, code],
    );
    if (claimed.changes !== 1) return { status: "used" };
    await this.#db.batch([
      {
        sql: "INSERT INTO shop_owners (shop_id, user_id, name, added_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
        params: [shop.id, user.id, user.name, user.id, now],
      },
      auditStatement({ shopId: shop.id, userId: user.id, action: "join_shop", transactionId: null, before: null, after: { userId: user.id, name: user.name }, reason: "invite link" }, now),
    ]);
    return { status: "joined", shop };
  }

  async getCurrentShopId(userId: number): Promise<number | undefined> {
    return (await this.#db.first<{ shop_id: number }>("SELECT shop_id FROM user_state WHERE user_id = ?", [userId]))?.shop_id;
  }

  async setCurrentShopId(userId: number, shopId: number): Promise<void> {
    await this.#db.run(
      `INSERT INTO user_state (user_id, shop_id, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET shop_id = excluded.shop_id, updated_at = excluded.updated_at`,
      [userId, shopId, this.#now().toISOString()],
    );
  }

  // --------------------------------------------------------- transactions

  /**
   * Inserts a transaction unless it already exists. Safe to call repeatedly with the same
   * notification (e.g. Telegram webhook retries): the unique indexes turn repeats into a no-op.
   */
  async insertTransaction(tx: NewTransaction): Promise<InsertResult> {
    assertValidAmount(tx.amountMinor);
    const transactionAt = normalizeTimestamp(tx.transactionAt);
    const now = this.#now().toISOString();
    const reference = tx.reference?.trim() || null;

    const row = await this.#db.first<TransactionRow>(
      `INSERT INTO transactions (
         shop_id, bank, type, status, currency, amount_minor, reference, customer_name,
         transaction_at, business_date, source, chat_id, message_id, raw_text,
         refund_of, note, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [
        tx.shopId, tx.bank, tx.type, tx.status, tx.currency, tx.amountMinor, reference, tx.customerName,
        transactionAt, businessDate(transactionAt), tx.source, tx.chatId, tx.messageId, tx.rawText,
        tx.refundOf, tx.note, tx.createdBy, now, now,
      ],
    );
    if (row) return { status: "inserted", transaction: toTransaction(row) };

    const existing = await this.#db.first<{ id: number }>(
      `SELECT id FROM transactions
       WHERE (chat_id IS NOT NULL AND chat_id = ? AND message_id = ?)
          OR (reference IS NOT NULL AND shop_id = ? AND bank = ? AND type = ? AND reference = ?)
       ORDER BY id LIMIT 1`,
      [tx.chatId, tx.messageId, tx.shopId, tx.bank, tx.type, reference],
    );
    if (!existing) throw new Error("insert was ignored but no conflicting transaction was found");
    return { status: "duplicate", existingId: existing.id };
  }

  /** A transaction of this shop only — IDs of other shops are invisible. */
  async getTransaction(shopId: number, id: number): Promise<Transaction | undefined> {
    const row = await this.#db.first<TransactionRow>("SELECT * FROM transactions WHERE id = ? AND shop_id = ?", [id, shopId]);
    return row ? toTransaction(row) : undefined;
  }

  /** All transactions (any status) in a date range, oldest first unless order = "desc". */
  async listTransactions(range: DateRange & { limit?: number; order?: "asc" | "desc" }): Promise<Transaction[]> {
    const { where, params } = rangeFilter(range, false);
    const direction = range.order === "desc" ? "DESC" : "ASC";
    let sql = `SELECT * FROM transactions WHERE ${where} ORDER BY transaction_at ${direction}, id ${direction}`;
    if (range.limit !== undefined) {
      sql += " LIMIT ?";
      params.push(Math.max(1, Math.floor(range.limit)));
    }
    return (await this.#db.all<TransactionRow>(sql, params)).map(toTransaction);
  }

  /** Sums of SUCCESS transactions per bank, currency and type. Reports are built from this. */
  async totals(range: DateRange): Promise<TotalsRow[]> {
    const { where, params } = rangeFilter(range, true);
    return this.#db.all<TotalsRow>(
      `SELECT bank, currency, type, COUNT(*) AS count, SUM(amount_minor) AS totalMinor
       FROM transactions WHERE ${where}
       GROUP BY bank, currency, type ORDER BY bank, currency, type`,
      params,
    );
  }

  /** Sums of SUCCESS transactions per shop-local day, currency and type. */
  async dailyTotals(range: DateRange): Promise<DailyTotalsRow[]> {
    const { where, params } = rangeFilter(range, true);
    return this.#db.all<DailyTotalsRow>(
      `SELECT business_date AS businessDate, currency, type, COUNT(*) AS count, SUM(amount_minor) AS totalMinor
       FROM transactions WHERE ${where}
       GROUP BY business_date, currency, type ORDER BY business_date, currency, type`,
      params,
    );
  }

  /** How much of a payment has already been refunded (successful refunds only). */
  async refundedAmount(shopId: number, paymentId: number): Promise<number> {
    const row = await this.#db.first<{ total: number | null }>(
      "SELECT SUM(amount_minor) AS total FROM transactions WHERE shop_id = ? AND refund_of = ? AND status = 'SUCCESS'",
      [shopId, paymentId],
    );
    return row?.total ?? 0;
  }

  /**
   * Corrects a transaction and writes the before/after values to audit_log in the same
   * atomic batch, so a change can never happen without its audit record.
   */
  async updateTransaction(
    shopId: number,
    id: number,
    changes: TransactionChanges,
    audit: { userId: number; action: string; reason: string | null },
  ): Promise<{ before: Transaction; after: Transaction } | undefined> {
    const before = await this.getTransaction(shopId, id);
    if (!before) return undefined;

    const sets: string[] = [];
    const params: SqlValue[] = [];
    const beforeValues: Record<string, unknown> = {};
    const afterValues: Record<string, unknown> = {};

    for (const key of Object.keys(CHANGE_COLUMNS) as (keyof TransactionChanges)[]) {
      let value = changes[key];
      if (value === undefined) continue;
      if (key === "amountMinor") assertValidAmount(value as number);
      if (key === "transactionAt") value = normalizeTimestamp(value as string);
      if (before[key] === value) continue;
      sets.push(`${CHANGE_COLUMNS[key]} = ?`);
      params.push(value);
      beforeValues[key] = before[key];
      afterValues[key] = value;
      if (key === "transactionAt") {
        sets.push("business_date = ?");
        params.push(businessDate(value as string));
      }
    }
    if (sets.length === 0) return { before, after: before };

    const now = this.#now().toISOString();
    sets.push("updated_at = ?");
    params.push(now, id, shopId);

    await this.#db.batch([
      { sql: `UPDATE transactions SET ${sets.join(", ")} WHERE id = ? AND shop_id = ?`, params },
      auditStatement({ ...audit, shopId, transactionId: id, before: beforeValues, after: afterValues }, now),
    ]);
    const after = await this.getTransaction(shopId, id);
    if (!after) throw new Error(`transaction ${id} disappeared during update`);
    return { before, after };
  }

  async recordAudit(entry: AuditEntry): Promise<void> {
    const statement = auditStatement(entry, this.#now().toISOString());
    await this.#db.run(statement.sql, statement.params);
  }

  async auditLogFor(transactionId: number): Promise<AuditRecord[]> {
    return this.#db.all<AuditRecord>(
      `SELECT action, user_id AS userId, before_json AS before, after_json AS after, reason, created_at AS createdAt
       FROM audit_log WHERE transaction_id = ? ORDER BY id`,
      [transactionId],
    );
  }

  // --------------------------------------------------- unrecognized messages

  /** Stores a notification that could not be parsed. Repeats of the same message are ignored. */
  async addUnrecognized(message: {
    shopId: number;
    bank: Bank | null;
    chatId: number;
    messageId: number;
    text: string;
    reason: string;
  }): Promise<"inserted" | "duplicate"> {
    const result = await this.#db.run(
      `INSERT INTO unrecognized_messages (shop_id, bank, chat_id, message_id, text, reason, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      [message.shopId, message.bank, message.chatId, message.messageId, message.text, message.reason, this.#now().toISOString()],
    );
    return result.changes === 1 ? "inserted" : "duplicate";
  }

  async listOpenUnrecognized(shopId: number, limit = 10): Promise<{ items: UnrecognizedMessage[]; total: number }> {
    const items = await this.#db.all<UnrecognizedMessage>(
      `SELECT ${UNRECOGNIZED_COLUMNS} FROM unrecognized_messages
       WHERE shop_id = ? AND status = 'OPEN' ORDER BY id LIMIT ?`,
      [shopId, limit],
    );
    const count = await this.#db.first<{ total: number }>(
      "SELECT COUNT(*) AS total FROM unrecognized_messages WHERE shop_id = ? AND status = 'OPEN'",
      [shopId],
    );
    return { items, total: count?.total ?? 0 };
  }

  // ------------------------------------------------------------- scheduled report deliveries

  /**
   * Claims the right to send one scheduled report to one chat. Returns false if it was already
   * sent, is being sent right now by another run, or has failed too often. A claim left in
   * SENDING for over 10 minutes (the run crashed) can be taken over.
   */
  async claimDelivery(key: DeliveryKey): Promise<boolean> {
    const now = this.#now();
    const inserted = await this.#db.first<{ id: number }>(
      `INSERT INTO report_deliveries (shop_id, kind, period_from, chat_id, status, attempts, updated_at)
       VALUES (?, ?, ?, ?, 'SENDING', 1, ?)
       ON CONFLICT DO NOTHING RETURNING id`,
      [key.shopId, key.kind, key.periodFrom, key.chatId, now.toISOString()],
    );
    if (inserted) return true;
    const stale = new Date(now.getTime() - 10 * 60_000).toISOString();
    const retried = await this.#db.first<{ id: number }>(
      `UPDATE report_deliveries SET status = 'SENDING', attempts = attempts + 1, updated_at = ?
       WHERE shop_id = ? AND kind = ? AND period_from = ? AND chat_id = ? AND attempts < ?
         AND (status = 'FAILED' OR (status = 'SENDING' AND updated_at < ?))
       RETURNING id`,
      [now.toISOString(), key.shopId, key.kind, key.periodFrom, key.chatId, MAX_DELIVERY_ATTEMPTS, stale],
    );
    return retried !== undefined;
  }

  async finishDelivery(key: DeliveryKey, result: { messageId: number } | { error: string }): Promise<void> {
    const sent = "messageId" in result;
    await this.#db.run(
      `UPDATE report_deliveries SET status = ?, message_id = ?, last_error = ?, updated_at = ?
       WHERE shop_id = ? AND kind = ? AND period_from = ? AND chat_id = ?`,
      [sent ? "SENT" : "FAILED", sent ? result.messageId : null, sent ? null : result.error.slice(0, 300), this.#now().toISOString(),
        key.shopId, key.kind, key.periodFrom, key.chatId],
    );
  }

  async listDeliveries(shopId: number): Promise<DeliveryRecord[]> {
    return this.#db.all<DeliveryRecord>(
      `SELECT kind, period_from AS periodFrom, chat_id AS chatId, status, attempts, last_error AS lastError, message_id AS messageId
       FROM report_deliveries WHERE shop_id = ? ORDER BY id`,
      [shopId],
    );
  }

  async getUnrecognized(shopId: number, id: number): Promise<UnrecognizedMessage | undefined> {
    const row = await this.#db.first<UnrecognizedMessage>(
      `SELECT ${UNRECOGNIZED_COLUMNS} FROM unrecognized_messages WHERE id = ? AND shop_id = ?`,
      [id, shopId],
    );
    return row ?? undefined;
  }

  async resolveUnrecognized(shopId: number, id: number, userId: number, note: string): Promise<boolean> {
    const result = await this.#db.run(
      `UPDATE unrecognized_messages SET status = 'RESOLVED', resolved_by = ?, resolved_note = ?, resolved_at = ?
       WHERE id = ? AND shop_id = ? AND status = 'OPEN'`,
      [userId, note, this.#now().toISOString(), id, shopId],
    );
    return result.changes === 1;
  }

  // -------------------------------------------------------------- settings

  async getSettings(shopId: number): Promise<Record<string, string>> {
    const rows = await this.#db.all<{ key: string; value: string }>("SELECT key, value FROM settings WHERE shop_id = ?", [shopId]);
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  /** Every (shop, key) whose value is this group's chat ID, e.g. to find which shop a group belongs to. */
  async findGroupSettings(chatId: number): Promise<{ shopId: number; key: string }[]> {
    return this.#db.all(
      "SELECT shop_id AS shopId, key FROM settings WHERE key LIKE 'group.%' AND value = ? ORDER BY shop_id, key",
      [String(chatId)],
    );
  }

  /**
   * Sets (or, with value null, removes) settings of a shop. All changes and their audit record
   * are written in one atomic batch. `userId` null = automatic change by the bot itself.
   */
  async saveSettings(shopId: number, changes: Record<string, string | null>, userId: number | null, reason: string): Promise<void> {
    const current = await this.getSettings(shopId);
    const now = this.#now().toISOString();
    const statements: SqlStatement[] = [];
    const before: Record<string, string | null> = {};
    const after: Record<string, string | null> = {};

    for (const [key, value] of Object.entries(changes)) {
      const old = current[key] ?? null;
      if (old === value) continue;
      before[key] = old;
      after[key] = value;
      statements.push(
        value === null
          ? { sql: "DELETE FROM settings WHERE shop_id = ? AND key = ?", params: [shopId, key] }
          : {
              sql: `INSERT INTO settings (shop_id, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT (shop_id, key) DO UPDATE SET value = excluded.value,
                      updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
              params: [shopId, key, value, userId, now],
            },
      );
    }
    if (statements.length === 0) return;
    statements.push(auditStatement({ shopId, userId: userId ?? 0, action: "settings", transactionId: null, before, after, reason }, now));
    await this.#db.batch(statements);
  }
}
