// Cloudflare D1 implementation of Db. Only the few D1 methods we use are typed here,
// so the project does not need Cloudflare's type package.
import type { Db, SqlStatement, SqlValue } from "./repository.ts";

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<unknown[]>;
}

export class D1Db implements Db {
  readonly #d1: D1DatabaseLike;

  constructor(d1: D1DatabaseLike) {
    this.#d1 = d1;
  }

  #statement(sql: string, params: readonly SqlValue[] = []): D1PreparedStatementLike {
    const statement = this.#d1.prepare(sql);
    return params.length > 0 ? statement.bind(...params) : statement;
  }

  async all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]> {
    return (await this.#statement(sql, params).all<T>()).results;
  }

  async first<T>(sql: string, params?: readonly SqlValue[]): Promise<T | undefined> {
    return (await this.#statement(sql, params).first<T>()) ?? undefined;
  }

  async run(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number }> {
    return { changes: (await this.#statement(sql, params).run()).meta.changes };
  }

  /** D1 runs a batch as a single SQL transaction: all statements succeed or none do. */
  async batch(statements: readonly SqlStatement[]): Promise<void> {
    await this.#d1.batch(statements.map((s) => this.#statement(s.sql, s.params)));
  }
}
