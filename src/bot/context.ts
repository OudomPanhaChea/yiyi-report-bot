import { InlineKeyboard, type Api, type Context } from "grammy";
import type { Repository } from "../database/repository.ts";
import { canManageShop, currentShop, isKnownUser } from "../services/access.service.ts";
import { findShopForGroup } from "../services/settings.service.ts";
import { isBotOwner, type AppConfig } from "../shared/config.ts";
import type { Shop } from "../shared/types.ts";
import { log, safeErrorMessage } from "../shared/utils.ts";

/** Everything the bot's handlers need, created once per incoming update. */
export interface BotDeps {
  config: AppConfig;
  repo: Repository;
  now: () => Date;
  /**
   * Runs slow work (Excel exports) after Telegram has been told the update was received.
   * If that work fails or is cut off, Telegram does not re-send the update, so it can never
   * hold up payment notifications queued behind it.
   */
  defer: (what: string, task: () => Promise<void>) => void;
}

/**
 * Wraps a failure that Telegram should retry (e.g. the database was unreachable while recording
 * a payment). The webhook answers 500 for these so Telegram re-delivers the update; duplicates
 * are impossible because recording is idempotent. All other errors answer 200.
 */
export class RetryableError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "RetryableError";
  }
}

export const HTML = { parse_mode: "HTML" } as const;

export function isPrivate(ctx: Context): boolean {
  return ctx.chat?.type === "private";
}

export function shopPicker(shops: readonly Shop[], prefix = "shop"): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  shops.forEach((shop, i) => {
    keyboard.text(shop.name, `${prefix}:${shop.id}`);
    if (i % 2 === 1) keyboard.row();
  });
  return keyboard;
}

/**
 * The shop a command applies to, or undefined (after telling the user why, where appropriate).
 * - In a group: the group's shop, and only for that shop's owners or the bot owner.
 *   Anyone else gets no answer at all, so reports never reach the wrong people.
 * - In private: the user's only shop, or the one picked with /shop.
 */
export async function resolveShop(ctx: Context, deps: BotDeps): Promise<Shop | undefined> {
  const userId = ctx.from?.id;
  if (userId === undefined || !ctx.chat) return undefined;
  const { repo, config } = deps;

  if (isPrivate(ctx)) {
    const { shop, choices } = await currentShop(repo, config, userId);
    if (shop) return shop;
    if (choices.length > 1) {
      await ctx.reply("Choose a shop, then send the command again.", { reply_markup: shopPicker(choices) });
    } else {
      await ctx.reply(
        isBotOwner(config, userId)
          ? "No shops yet. Create one with <code>/newshop Shop name</code>"
          : "You don't have a shop yet. Ask the bot owner for an invite link.",
        HTML,
      );
    }
    return undefined;
  }

  const found = await findShopForGroup(repo, ctx.chat.id);
  if (!found) {
    if (await isKnownUser(repo, config, userId)) await ctx.reply("This group isn't connected to a shop yet. Send /setup to connect it.");
    return undefined;
  }
  if (!(await canManageShop(repo, config, userId, found.shopId))) return undefined;
  return repo.getShop(found.shopId);
}

/** For buttons that carry a shop ID: true only if the person tapping may manage that shop. */
export async function authorizeCallback(ctx: Context, deps: BotDeps, shopId: number): Promise<boolean> {
  if (await canManageShop(deps.repo, deps.config, ctx.from?.id, shopId)) return true;
  await ctx.answerCallbackQuery({ text: "Only the shop owner can do this.", show_alert: true });
  return false;
}

/** Private message to a shop's owners (or to the bot owner if the shop has no owner yet). */
export async function notifyShop(api: Api, deps: BotDeps, shopId: number, text: string): Promise<void> {
  const owners = (await deps.repo.listOwners(shopId)).map((o) => o.userId);
  for (const userId of owners.length > 0 ? owners : deps.config.botOwnerIds) {
    await bestEffort("notify_shop", () => api.sendMessage(userId, text, HTML));
  }
}

export async function bestEffort(what: string, action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    log.warn("telegram_call_failed", { what, error: safeErrorMessage(error) });
  }
}

/** Command arguments after "/command" (grammY puts them in ctx.match for commands). */
export function commandArgs(ctx: Context): string {
  return typeof ctx.match === "string" ? ctx.match.trim() : "";
}
