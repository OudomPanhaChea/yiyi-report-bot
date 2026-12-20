import { describe, expect, it } from "vitest";
import { ConfigError, isBotOwner, loadConfig } from "../../src/shared/config.ts";
import { TEST_ENV } from "../helpers.ts";

function problemsFor(env: Record<string, unknown>): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return [...error.problems];
    throw error;
  }
  throw new Error("expected loadConfig to fail");
}

describe("loadConfig", () => {
  it("needs only the token, webhook secret and bot owner IDs", () => {
    const config = loadConfig({ ...TEST_ENV, BOT_OWNER_IDS: "111, 222" });
    expect(config).toEqual({
      botToken: TEST_ENV.TELEGRAM_BOT_TOKEN,
      webhookSecret: TEST_ENV.TELEGRAM_WEBHOOK_SECRET,
      botOwnerIds: [111, 222],
    });
  });

  it("allows an empty bot owner list (setup mode: the bot only tells people their ID)", () => {
    expect(loadConfig({ ...TEST_ENV, BOT_OWNER_IDS: "" }).botOwnerIds).toEqual([]);
    expect(loadConfig({ ...TEST_ENV, BOT_OWNER_IDS: undefined }).botOwnerIds).toEqual([]);
  });

  it("requires the token and webhook secret", () => {
    const problems = problemsFor({});
    expect(problems.some((p) => p.startsWith("TELEGRAM_BOT_TOKEN"))).toBe(true);
    expect(problems.some((p) => p.startsWith("TELEGRAM_WEBHOOK_SECRET"))).toBe(true);
  });

  it("rejects malformed values", () => {
    expect(problemsFor({ ...TEST_ENV, BOT_OWNER_IDS: "111,@me" })[0]).toMatch(/^BOT_OWNER_IDS/);
    expect(problemsFor({ ...TEST_ENV, TELEGRAM_WEBHOOK_SECRET: "short" })[0]).toMatch(/^TELEGRAM_WEBHOOK_SECRET/);
  });

  it("never echoes the token value in error messages", () => {
    const badToken = "123456789:short";
    let message = "";
    try {
      loadConfig({ ...TEST_ENV, TELEGRAM_BOT_TOKEN: badToken });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("TELEGRAM_BOT_TOKEN");
    expect(message).not.toContain(badToken);
  });
});

describe("isBotOwner", () => {
  it("accepts only the listed bot owner IDs", () => {
    const config = loadConfig(TEST_ENV);
    expect(isBotOwner(config, 111)).toBe(true);
    expect(isBotOwner(config, 222)).toBe(false);
    expect(isBotOwner(config, undefined)).toBe(false);
  });
});
