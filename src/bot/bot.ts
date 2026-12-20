import { Bot, type Transformer } from "grammy";
import type { BotFullInfo } from "grammy/types";
import { isKnownUser } from "../services/access.service.ts";
import { log, safeErrorMessage } from "../shared/utils.ts";
import { RetryableError, type BotDeps } from "./context.ts";
import { registerExportHandlers } from "./handlers/export.ts";
import { registerManageHandlers } from "./handlers/manage.ts";
import { registerNotificationHandlers } from "./handlers/notifications.ts";
import { registerReportHandlers } from "./handlers/reports.ts";
import { registerSetupHandlers } from "./handlers/setup.ts";
import { registerShopHandlers } from "./handlers/shops.ts";

export interface BotOptions {
  botInfo: BotFullInfo;
  /** Intercepts Telegram API calls (used by tests to run without network). */
  transformer?: Transformer;
}

/** Builds the bot for one incoming update. Independent of the hosting platform. */
export function createBot(deps: BotDeps, options: BotOptions): Bot {
  const bot = new Bot(deps.config.botToken, { botInfo: options.botInfo });
  if (options.transformer) bot.api.config.use(options.transformer);

  // Errors in commands get a short reply and are logged. Errors while recording a payment
  // are re-thrown so the webhook answers 500 and Telegram retries.
  bot.use(async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      if (error instanceof RetryableError) throw error;
      log.error("bot_handler_error", { updateId: ctx.update.update_id, error: safeErrorMessage(error) });
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: "Something went wrong. Please try again." }).catch(() => undefined);
      else if (ctx.chat?.type === "private") await ctx.reply("Sorry, something went wrong. Please try again.").catch(() => undefined);
    }
  });

  // The bot is private: in a private chat, strangers only ever learn their own user ID (/start)
  // or redeem an invite link (/start join_...).
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== "private" || ctx.message?.text?.startsWith("/start")) return next();
    if (await isKnownUser(deps.repo, deps.config, ctx.from?.id)) return next();
    if (ctx.message) await ctx.reply("This is a private bot for shop owners. Send /start to see your Telegram ID.");
    else if (ctx.callbackQuery) await ctx.answerCallbackQuery();
  });

  registerNotificationHandlers(bot, deps);
  registerSetupHandlers(bot, deps);
  registerShopHandlers(bot, deps);
  registerReportHandlers(bot, deps);
  registerExportHandlers(bot, deps);
  registerManageHandlers(bot, deps);

  bot.on("message", async (ctx) => {
    if (ctx.chat.type === "private") await ctx.reply("I didn't understand that. Send /help to see what I can do.");
  });
  bot.on("callback_query", (ctx) => ctx.answerCallbackQuery());

  return bot;
}
