// SQLite implementation of Db for the Node.js / VPS deployment, using Node's built-in
// node:sqlite module (no native add-on to compile). Node.js only — never imported by the Worker.
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Db, SqlStatement, SqlValue } from "./repository.ts";

const MIGRATIONS_DIR = new URL("./migrations/", import.meta.url);

export class SqliteDb implements Db {
  readonly #db: DatabaseSync;

  /** `path` is a file path, or ":memory:" for tests. */
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  }

  async all<T>(sql: string, params: readonly SqlValue[] = []): Promise<T[]> {
    return this.#db.prepare(sql).all(...params) as T[];
  }

  async first<T>(sql: string, params: readonly SqlValue[] = []): Promise<T | undefined> {
    return this.#db.prepare(sql).get(...params) as T | undefined;
  }

  async run(sql: string, params: readonly SqlValue[] = []): Promise<{ changes: number }> {
    return { changes: Number(this.#db.prepare(sql).run(...params).changes) };
  }

  async batch(statements: readonly SqlStatement[]): Promise<void> {
    this.#transaction(() => {
      for (const s of statements) this.#db.prepare(s.sql).run(...(s.params ?? []));
    });
  }

  /**
   * Applies pending files from src/database/migrations in name order. Progress is tracked in a
   * `d1_migrations` table shaped like Wrangler's, so a database exported from D1 carries over
   * its migration history unchanged.
   */
  migrate(directory: URL = MIGRATIONS_DIR): string[] {
    this.#db.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
    )`);
    const applied = new Set(
      (this.#db.prepare("SELECT name FROM d1_migrations").all() as { name: string }[]).map((r) => r.name),
    );
    const pending = readdirSync(directory)
      .filter((name) => name.endsWith(".sql") && !applied.has(name))
      .sort();
    for (const name of pending) {
      const sql = readFileSync(new URL(name, directory), "utf8");
      this.#transaction(() => {
        this.#db.exec(sql);
        this.#db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
      });
    }
    return pending;
  }

  close(): void {
    this.#db.close();
  }

  #transaction(work: () => void): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
}
