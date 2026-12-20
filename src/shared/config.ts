import * as z from "zod/mini";
import type { RawEnv } from "./types.ts";

/**
 * Deployment-time settings: only the three things the bot cannot learn by itself.
 * Everything else (shops, their owners and groups, report options) is set from Telegram
 * with commands and stored in the database.
 */
export interface AppConfig {
  botToken: string;
  webhookSecret: string;
  /**
   * The bot owner(s): create shops and choose who owns each one, and can see every shop.
   * Empty = setup mode (the bot only tells people their user ID).
   */
  botOwnerIds: readonly number[];
}

export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

// zod/mini: the same validation as full Zod at a fraction of the size (keeps the Worker small).
const userIdList = z.pipe(
  z.optional(z.string()),
  z.transform((value, ctx) => {
    const ids: number[] = [];
    for (const part of (value ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
      if (!/^\d{1,16}$/.test(part)) {
        ctx.issues.push({ code: "custom", message: `"${part}" is not a numeric Telegram user ID`, input: value });
        return z.NEVER;
      }
      ids.push(Number(part));
    }
    return ids;
  }),
);

const envSchema = z.object({
  TELEGRAM_BOT_TOKEN: z
    .string("is required")
    .check(z.trim(), z.regex(/^\d+:[A-Za-z0-9_-]{30,}$/, "does not look like a token from @BotFather")),
  TELEGRAM_WEBHOOK_SECRET: z
    .string("is required")
    .check(z.regex(/^[A-Za-z0-9_-]{16,256}$/, "must be 16-256 characters using only A-Z, a-z, 0-9, _ and -")),
  BOT_OWNER_IDS: userIdList,
});

/**
 * Validates the environment. Error messages name the variable but never echo its value,
 * so a mistyped token is not leaked into logs.
 */
export function loadConfig(env: RawEnv): AppConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "environment"} ${issue.message}`),
    );
  }
  return {
    botToken: result.data.TELEGRAM_BOT_TOKEN,
    webhookSecret: result.data.TELEGRAM_WEBHOOK_SECRET,
    botOwnerIds: result.data.BOT_OWNER_IDS,
  };
}

export function isBotOwner(config: AppConfig, userId: number | undefined): boolean {
  return userId !== undefined && config.botOwnerIds.includes(userId);
}
