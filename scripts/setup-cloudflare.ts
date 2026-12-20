// Guided Cloudflare setup:  npm run setup:cloudflare
// Webhook status check:     npm run webhook:info
//
// Safe to run again at any time (e.g. to change the bot token): it reuses the database,
// applies only new migrations, redeploys, replaces the secrets and re-registers the webhook.
//
// The bot token is typed into a hidden prompt and sent straight to Cloudflare (as a Worker
// secret) and to Telegram. It is never written to a file or shown on screen.

import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { ConfigError, loadConfig } from "../src/shared/config.ts";
import {
  ALLOWED_UPDATES,
  DATABASE_NAME,
  deployTargets,
  findDatabaseId,
  MIN_NODE,
  newWebhookSecret,
  nodeVersionOk,
  setDatabaseId,
  webhookUrl,
} from "./cloudflare-lib.ts";

const WRANGLER = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const WRANGLER_CONFIG = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url));

class StepFailed extends Error {}

function step(title: string): void {
  console.log(`\n━━ ${title}`);
}

function wrangler(args: string[], options: { capture?: boolean; input?: string; env?: Record<string, string> } = {}) {
  const result = spawnSync(process.execPath, [WRANGLER, ...args], {
    stdio: [options.input !== undefined ? "pipe" : "inherit", options.capture ? "pipe" : "inherit", "inherit"],
    input: options.input,
    encoding: "utf8",
    env: { ...process.env, ...options.env },
  });
  return { ok: result.status === 0, stdout: result.stdout ?? "" };
}

function must(ok: boolean, what: string): void {
  if (!ok) throw new StepFailed(`${what} failed (see the message above). Fix it and run this setup again.`);
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Reads a line without showing it (each character is shown as *). */
function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    throw new StepFailed("Run this in PowerShell, Command Prompt or Windows Terminal, so the token can be typed hidden.");
  }
  process.stdout.write(question);
  return new Promise((resolve) => {
    let value = "";
    const finish = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
      resolve(value.trim());
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish();
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value) {
            value = value.slice(0, -1);
            process.stdout.write("\b \b");
          }
        } else if (ch >= " ") {
          value += ch;
          process.stdout.write("*");
        }
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function telegram<T>(token: string, method: string, body?: object): Promise<T> {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = (await response.json()) as { ok: boolean; result?: T; description?: string };
  if (!data.ok) throw new StepFailed(`Telegram ${method}: ${data.description ?? response.status}`);
  return data.result as T;
}

async function askToken(): Promise<{ token: string; username: string }> {
  for (;;) {
    const token = await askHidden("Paste the bot token from @BotFather (hidden): ");
    if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) {
      console.log("That doesn't look like a bot token (it looks like 123456789:AA...). Try again.");
      continue;
    }
    try {
      const me = await telegram<{ username: string }>(token, "getMe");
      console.log(`✓ Token works for @${me.username}`);
      return { token, username: me.username };
    } catch (error) {
      console.log(`Telegram did not accept that token (${(error as Error).message}). Try again.`);
    }
  }
}

interface WebhookInfo {
  url: string;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  allowed_updates?: string[];
}

function printWebhookInfo(info: WebhookInfo): void {
  console.log(`  Webhook:          ${info.url || "(not set)"}`);
  console.log(`  Waiting updates:  ${info.pending_update_count}`);
  console.log(`  Update types:     ${(info.allowed_updates ?? ["(all)"]).join(", ")}`);
  if (info.last_error_message) {
    console.log(`  Last error:       ${info.last_error_message} (${new Date((info.last_error_date ?? 0) * 1000).toLocaleString()})`);
  }
}

async function waitForHealth(base: string): Promise<boolean> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const health = (await (await fetch(`${base}/health`)).json()) as { ok?: boolean; config?: string; database?: string };
      if (health.ok) return true;
      if (attempt === 0) console.log(`  waiting for the new secrets to be live (config: ${health.config}, database: ${health.database})…`);
    } catch {
      // not reachable yet
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

async function setup(): Promise<void> {
  console.log("Yiyi Report Bot · Cloudflare setup (free plan)\n");

  step("1/7  Cloudflare login");
  if (!wrangler(["whoami", "--json"], { capture: true }).ok) {
    console.log("A browser window will open: log in to Cloudflare and allow Wrangler.");
    must(wrangler(["login"]).ok, "Cloudflare login");
  }
  console.log("✓ Logged in to Cloudflare");

  step(`2/7  Database "${DATABASE_NAME}" (Cloudflare D1)`);
  const list = wrangler(["d1", "list", "--json"], { capture: true });
  must(list.ok, "Listing D1 databases");
  let databaseId = findDatabaseId(list.stdout);
  if (!databaseId) {
    must(wrangler(["d1", "create", DATABASE_NAME, "--location", "apac", "--update-config=false"]).ok, "Creating the database");
    const again = wrangler(["d1", "list", "--json"], { capture: true });
    must(again.ok, "Listing D1 databases");
    databaseId = findDatabaseId(again.stdout);
    must(databaseId !== undefined, "Finding the new database");
  }
  const config = readFileSync(WRANGLER_CONFIG, "utf8");
  const updated = setDatabaseId(config, databaseId!);
  if (updated !== config) {
    writeFileSync(WRANGLER_CONFIG, updated);
    console.log("✓ Saved the database ID in wrangler.jsonc (not a secret; fine to commit)");
  }
  console.log(`✓ Database ready (${databaseId})`);

  step("3/7  Database tables");
  must(wrangler(["d1", "migrations", "apply", DATABASE_NAME, "--remote"]).ok, "Applying migrations");

  step("4/7  Deploy the bot");
  const outputFile = join(tmpdir(), `wrangler-output-${process.pid}.json`);
  const deployed = wrangler(["deploy"], { env: { WRANGLER_OUTPUT_FILE_PATH: outputFile } });
  let base: string | undefined;
  try {
    base = deployTargets(readFileSync(outputFile, "utf8"))[0];
  } catch {
    // no output file
  } finally {
    rmSync(outputFile, { force: true });
  }
  must(deployed.ok, "Deploying");
  if (!base) base = await ask("Paste the https://… address of your Worker shown above: ");
  const webhook = webhookUrl(base);
  console.log(`✓ Deployed at ${new URL(base).origin}`);

  step("5/7  Bot token and owner");
  const { token, username } = await askToken();
  console.log(
    "\nYour Telegram user ID makes you the bot owner (you create shops and invite their owners).\n" +
      "Don't know it? Press Enter now, send /start to the bot afterwards, and it will tell you.\n" +
      "Then run:  npx wrangler secret put BOT_OWNER_IDS",
  );
  const ownerIds = await ask("Your Telegram user ID (several: separate with commas): ");
  const secrets = { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: newWebhookSecret(), BOT_OWNER_IDS: ownerIds };
  try {
    loadConfig(secrets);
  } catch (error) {
    if (error instanceof ConfigError) throw new StepFailed(error.problems.join("; "));
    throw error;
  }

  step("6/7  Save the secrets in Cloudflare");
  // Sent through stdin: never written to a file, never visible in the process list.
  must(wrangler(["secret", "bulk"], { input: JSON.stringify(secrets) }).ok, "Saving secrets");
  if (!(await waitForHealth(new URL(base).origin))) {
    throw new StepFailed(`${new URL(base).origin}/health is not OK yet. Wait a minute and run this setup again.`);
  }
  console.log("✓ The bot is running (health check OK)");

  step("7/7  Connect Telegram to the bot");
  await telegram(token, "setWebhook", {
    url: webhook,
    secret_token: secrets.TELEGRAM_WEBHOOK_SECRET,
    allowed_updates: ALLOWED_UPDATES,
  });
  printWebhookInfo(await telegram<WebhookInfo>(token, "getWebhookInfo"));

  console.log(
    `\n✅ Done. Next, in Telegram:\n` +
      `  1. Open @${username} and send /start${ownerIds ? "" : " (it shows your user ID: then run  npx wrangler secret put BOT_OWNER_IDS  and send /start again)"}\n` +
      "  2. /newshop Your Shop Name  → you get an invite link (open it yourself if it's your shop)\n" +
      "  3. Add the bot to your ABA and ACLEDA groups, make it admin, and tap the buttons it posts.\n" +
      "\nLater code updates: npm run deploy   ·   live logs: npm run logs   ·   webhook status: npm run webhook:info",
  );
}

async function info(): Promise<void> {
  const { token } = await askToken();
  printWebhookInfo(await telegram<WebhookInfo>(token, "getWebhookInfo"));
}

if (!nodeVersionOk(process.version)) {
  console.error(`Node.js ${MIN_NODE.join(".")} or newer is needed (you have ${process.version}). Install Node 24 LTS from https://nodejs.org and try again.`);
  process.exit(1);
}
try {
  await (process.argv[2] === "info" ? info() : setup());
} catch (error) {
  console.error(`\n✗ ${error instanceof StepFailed ? error.message : (error as Error).stack}`);
  process.exit(1);
}
