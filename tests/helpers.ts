import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { D1Db, type D1DatabaseLike, type D1PreparedStatementLike } from "../src/database/d1.ts";
import type { Db } from "../src/database/repository.ts";
import { SqliteDb } from "../src/database/sqlite.ts";
import type { NewTransaction } from "../src/shared/types.ts";

const MIGRATIONS = new URL("../src/database/migrations/", import.meta.url);

/** Fictional test configuration. */
export const TEST_ENV = {
  TELEGRAM_BOT_TOKEN: "123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop",
  TELEGRAM_WEBHOOK_SECRET: "test_secret_1234567890",
  BOT_OWNER_IDS: "111",
};

/** Two fictional shops exist in every test database: #1 "Test Shop" and #2 "Other Shop". */
const SEED_SHOPS = `INSERT INTO shops (id, name, created_by, created_at) VALUES
  (1, 'Test Shop', 111, '2026-12-01T00:00:00.000Z'),
  (2, 'Other Shop', 111, '2026-12-01T00:00:00.000Z')`;

export function sqliteTestDb(options: { seedShops?: boolean } = {}): SqliteDb {
  const db = new SqliteDb(":memory:");
  db.migrate();
  if (options.seedShops !== false) void db.run(SEED_SHOPS);
  return db;
}

/**
 * An in-memory stand-in for a Cloudflare D1 binding with D1's method shapes
 * (first() → null when empty, run() → { meta: { changes } }, batch() atomic).
 * It lets the D1 adapter be tested without Wrangler; real D1 is checked at deployment.
 */
class FakeD1Statement implements D1PreparedStatementLike {
  readonly db: DatabaseSync;
  readonly sql: string;
  readonly values: unknown[];

  constructor(db: DatabaseSync, sql: string, values: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.values = values;
  }
  bind(...values: unknown[]): D1PreparedStatementLike {
    return new FakeD1Statement(this.db, this.sql, values);
  }
  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...(this.values as never[])) as T[] };
  }
  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...(this.values as never[])) as T | undefined) ?? null;
  }
  async run(): Promise<{ meta: { changes: number } }> {
    return { meta: { changes: Number(this.db.prepare(this.sql).run(...(this.values as never[])).changes) } };
  }
}

export function fakeD1TestDb(): Db {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  db.exec(SEED_SHOPS);
  const binding: D1DatabaseLike = {
    prepare: (sql) => new FakeD1Statement(db, sql),
    async batch(statements) {
      db.exec("BEGIN");
      try {
        for (const s of statements) await s.run();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return [];
    },
  };
  return new D1Db(binding);
}

let messageCounter = 1000;

/** A fictional Telegram payment; override any field. */
export function payment(overrides: Partial<NewTransaction> = {}): NewTransaction {
  return {
    shopId: 1,
    bank: "ABA",
    type: "PAYMENT",
    status: "SUCCESS",
    currency: "USD",
    amountMinor: 1250,
    reference: null,
    customerName: "TEST CUSTOMER",
    transactionAt: "2026-12-20T03:15:00.000Z",
    source: "TELEGRAM",
    chatId: -1001111111111,
    messageId: messageCounter++,
    rawText: "EXAMPLE notification text (fictional)",
    refundOf: null,
    note: null,
    createdBy: null,
    ...overrides,
  };
}
