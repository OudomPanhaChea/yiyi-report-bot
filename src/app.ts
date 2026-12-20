import { Api, BotError } from "grammy";
import type { BotFullInfo, Update } from "grammy/types";
import { createBot, type BotOptions } from "./bot/bot.ts";
import { RetryableError } from "./bot/context.ts";
import { Repository, type Db } from "./database/repository.ts";
import { ConfigError, loadConfig, type AppConfig } from "./shared/config.ts";
import type { RawEnv } from "./shared/types.ts";
import { jsonResponse, log, safeErrorMessage, secretsEqual } from "./shared/utils.ts";

/**
 * Everything the app needs from its host. The Worker (src/worker.ts) and the Node.js
 * server (src/server.ts) each build one of these; the app itself never knows which host it runs on.
 */
export interface Runtime {
  env: RawEnv;
  db: Db;
  /** Tests only: run the bot without contacting Telegram. */
  telegram?: Partial<BotOptions>;
  /** Tests only: a fixed clock. */
  now?: () => Date;
  /** Keeps background work running after the response (Workers: ctx.waitUntil). Without it, work simply continues (Node.js). */
  waitUntil?: (promise: Promise<unknown>) => void;
}

/** Validated config, or the list of problems. Never throws, so /health can always answer. */
export function readConfig(env: RawEnv): AppConfig | ConfigError {
  try {
    return loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
}

// The bot's own profile, fetched once per process/isolate instead of on every update.
let cachedBotInfo: { token: string; info: BotFullInfo } | undefined;

async function getBotInfo(token: string): Promise<BotFullInfo> {
  if (cachedBotInfo?.token !== token) cachedBotInfo = { token, info: await new Api(token).getMe() };
  return cachedBotInfo.info;
}

async function databaseHealthy(db: Db): Promise<boolean> {
  try {
    return await new Repository(db).ping();
  } catch (error) {
    log.error("database_unreachable", { error: safeErrorMessage(error) });
    return false;
  }
}

/** Shared HTTP entry point: standard Request in, standard Response out. */
export async function handleRequest(request: Request, runtime: Runtime): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (request.method === "POST" && pathname === "/telegram/webhook") {
    return handleWebhook(request, runtime);
  }

  if (request.method === "GET" && pathname === "/health") {
    const config = readConfig(runtime.env);
    if (config instanceof ConfigError) {
      // Details go to the private log only; the public endpoint just says "invalid".
      log.error("config_invalid", { problems: config.problems.join("; ") });
    }
    const database = (await databaseHealthy(runtime.db)) ? "ok" : "error";
    const ok = !(config instanceof ConfigError) && database === "ok";
    return jsonResponse(
      { ok, config: config instanceof ConfigError ? "invalid" : "ok", database },
      ok ? 200 : 503,
    );
  }

  return jsonResponse({ ok: false, error: "not_found" }, 404);
}

/**
 * Telegram webhook. Only requests carrying our secret token are processed.
 * Answers 200 when the update was handled (or deliberately ignored), and 500 only when a
 * payment could not be saved, so that Telegram retries it. Retries cannot create duplicates.
 */
async function handleWebhook(request: Request, runtime: Runtime): Promise<Response> {
  const config = readConfig(runtime.env);
  if (config instanceof ConfigError) {
    log.error("config_invalid", { problems: config.problems.join("; ") });
    return jsonResponse({ ok: false }, 503);
  }
  if (!secretsEqual(request.headers.get("x-telegram-bot-api-secret-token"), config.webhookSecret)) {
    log.warn("webhook_rejected_bad_secret");
    return jsonResponse({ ok: false }, 401);
  }

  let update: Update;
  try {
    update = (await request.json()) as Update;
  } catch {
    return jsonResponse({ ok: false, error: "invalid_json" }, 400);
  }
  if (typeof update?.update_id !== "number") return jsonResponse({ ok: false, error: "invalid_update" }, 400);

  try {
    const now = runtime.now ?? (() => new Date());
    const repo = new Repository(runtime.db, now);
    const botInfo = runtime.telegram?.botInfo ?? (await getBotInfo(config.botToken));
    const defer = (what: string, task: () => Promise<void>) => {
      const promise = task().catch((error: unknown) => log.error("background_task_failed", { what, error: safeErrorMessage(error) }));
      runtime.waitUntil?.(promise);
    };
    const bot = createBot(
      { config, repo, now, defer },
      { botInfo, ...(runtime.telegram?.transformer ? { transformer: runtime.telegram.transformer } : {}) },
    );
    await bot.handleUpdate(update);
    return jsonResponse({ ok: true });
  } catch (error) {
    const cause = error instanceof BotError ? error.error : error;
    const retry = cause instanceof RetryableError || !(error instanceof BotError);
    log.error("webhook_update_failed", {
      updateId: update.update_id,
      retry,
      error: safeErrorMessage(cause),
    });
    // Failures before the bot ran (settings, bot info) or while saving a payment: let Telegram retry.
    return jsonResponse({ ok: false }, retry ? 500 : 200);
  }
}
