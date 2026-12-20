// Node.js entry point for running on your own VPS (see Dockerfile). Same app as the Worker.
import { createServer, type IncomingMessage } from "node:http";
import { handleRequest } from "./app.ts";
import { SqliteDb } from "./database/sqlite.ts";
import { runScheduledReports, startNodeScheduler } from "./scheduled.ts";
import { log, safeErrorMessage } from "./shared/utils.ts";

const MAX_BODY_BYTES = 1024 * 1024; // Telegram updates are a few KB; reject anything absurd.
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
const databasePath = process.env.DATABASE_PATH ?? "./data/shop.db";

const db = new SqliteDb(databasePath);
const applied = db.migrate();
log.info("database_ready", { path: databasePath, migrationsApplied: applied.join(",") || "none" });

class BodyTooLargeError extends Error {}

async function readBody(req: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function toRequest(req: IncomingMessage, body: Uint8Array | undefined): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) value.forEach((v) => headers.append(name, v));
    else if (value !== undefined) headers.set(name, value);
  }
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  return new Request(url, { method: req.method ?? "GET", headers, body: body ?? null });
}

const server = createServer(async (req, res) => {
  try {
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = toRequest(req, hasBody ? await readBody(req) : undefined);
    const response = await handleRequest(request, { env: process.env, db });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    const tooLarge = error instanceof BodyTooLargeError;
    if (!tooLarge) log.error("http_unhandled_error", { error: safeErrorMessage(error) });
    if (!res.headersSent) res.writeHead(tooLarge ? 413 : 500, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false }));
  }
});

server.listen(port, host, () => log.info("server_started", { host, port }));

// Nightly reports (23:59 Phnom Penh time, with retries after midnight).
const stopScheduler = startNodeScheduler((at) => runScheduledReports({ env: process.env, db }, at));

function shutdown(signal: string): void {
  log.info("server_stopping", { signal });
  stopScheduler();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref(); // don't hang forever on open connections
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
