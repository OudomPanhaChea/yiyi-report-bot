import { describe, expect, it, vi } from "vitest";
import { handleRequest } from "../src/app.ts";
import type { Db } from "../src/database/repository.ts";
import { sqliteTestDb, TEST_ENV } from "./helpers.ts";

const get = (path: string) => new Request(`https://bot.example${path}`);

describe("handleRequest", () => {
  it("reports healthy when configuration and database are fine", async () => {
    const response = await handleRequest(get("/health"), { env: TEST_ENV, db: sqliteTestDb() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, config: "ok", database: "ok" });
  });

  it("reports 503 without revealing details when the configuration is invalid", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await handleRequest(get("/health"), { env: {}, db: sqliteTestDb() });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, config: "invalid", database: "ok" });
    expect(errorLog).toHaveBeenCalledOnce();
    errorLog.mockRestore();
  });

  it("reports 503 when the database is unreachable", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const brokenDb = { first: () => Promise.reject(new Error("connection refused")) } as unknown as Db;
    const response = await handleRequest(get("/health"), { env: TEST_ENV, db: brokenDb });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, config: "ok", database: "error" });
    errorLog.mockRestore();
  });

  it("returns 404 for unknown paths", async () => {
    const response = await handleRequest(get("/nope"), { env: TEST_ENV, db: sqliteTestDb() });
    expect(response.status).toBe(404);
  });
});
