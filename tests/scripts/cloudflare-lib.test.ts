import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_UPDATES,
  deployTargets,
  findDatabaseId,
  newWebhookSecret,
  nodeVersionOk,
  setDatabaseId,
  webhookUrl,
} from "../../scripts/cloudflare-lib.ts";
import { loadConfig } from "../../src/shared/config.ts";
import { TEST_ENV } from "../helpers.ts";

const ID = "4f8e2c1a-1234-4abc-9def-0123456789ab";

describe("Cloudflare setup helpers", () => {
  it("checks the Node.js version Wrangler needs", () => {
    expect(nodeVersionOk("v22.14.0")).toBe(false);
    expect(nodeVersionOk("v22.19.0")).toBe(true);
    expect(nodeVersionOk("v24.24.0")).toBe(true);
  });

  it("generates webhook secrets the bot accepts", () => {
    const secret = newWebhookSecret();
    expect(secret).toHaveLength(43);
    expect(loadConfig({ ...TEST_ENV, TELEGRAM_WEBHOOK_SECRET: secret }).webhookSecret).toBe(secret);
    expect(newWebhookSecret()).not.toBe(secret);
  });

  it("reads the database ID and writes it into the real wrangler.jsonc, keeping comments", () => {
    expect(findDatabaseId(JSON.stringify([{ name: "other", uuid: "x" }, { name: "shop-income", uuid: ID }]))).toBe(ID);
    expect(findDatabaseId("[]")).toBeUndefined();

    const config = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
    const updated = setDatabaseId(config, ID);
    expect(updated).toContain(`"database_id": "${ID}"`);
    expect(updated).toContain("// Nightly reports"); // comments kept
    expect(updated.replace(ID, "")).toBe(config.replace(/"database_id": "[^"]*"/, '"database_id": ""'));
    expect(() => setDatabaseId(config, "not-an-id")).toThrow();
  });

  it("finds the Worker address in Wrangler's output file", () => {
    const output = [
      '{"type":"wrangler-session","version":1}',
      '{"type":"deploy","version":1,"worker_name":"yiyi-report-bot","targets":["https://yiyi-report-bot.example.workers.dev"]}',
      "",
    ].join("\n");
    expect(deployTargets(output)).toEqual(["https://yiyi-report-bot.example.workers.dev"]);
    expect(webhookUrl("https://yiyi-report-bot.example.workers.dev/")).toBe("https://yiyi-report-bot.example.workers.dev/telegram/webhook");
    expect(() => webhookUrl("http://insecure.example")).toThrow();
  });

  it("asks Telegram for exactly the update types the bot handles", () => {
    expect([...ALLOWED_UPDATES]).toEqual(["message", "callback_query", "my_chat_member"]);
  });
});
