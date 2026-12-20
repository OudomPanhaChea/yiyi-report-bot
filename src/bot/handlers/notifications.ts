import type { Bot, Context } from "grammy";
import type { Message } from "grammy/types";
import { canManageShop, currentShop } from "../../services/access.service.ts";
import {
  bankOf,
  findShopForGroup,
  loadSettings,
  migrateGroupId,
  rememberBankBot,
} from "../../services/settings.service.ts";
import { detectBank, ingestNotification, type IngestOutcome } from "../../services/transaction.service.ts";
import { formatMoney } from "../../shared/money.ts";
import type { Bank } from "../../shared/types.ts";
import { escapeHtml, log } from "../../shared/utils.ts";
import { bestEffort, HTML, notifyShop, RetryableError, type BotDeps } from "../context.ts";

/**
 * Bank notifications reach the bot in one of three ways:
 * 1. Directly: the bank's bot posts in the shop's bank group (needs Bot-to-Bot Communication,
 *    Group Privacy off, and our bot being a group admin).
 * 2. Fallback: a shop owner forwards the notification inside the bank group.
 * 3. Fallback: a shop owner forwards the notification to the bot in a private chat.
 * Ordinary chat messages from people are ignored, and only owners' forwards are trusted.
 */
export function registerNotificationHandlers(bot: Bot, deps: BotDeps): void {
  const { repo, config } = deps;

  bot.on("message", async (ctx, next) => {
    const message = ctx.message;

    if (message.migrate_to_chat_id !== undefined) {
      if (await migrateGroupId(repo, ctx.chat.id, message.migrate_to_chat_id)) {
        log.info("group_migrated", { from: ctx.chat.id, to: message.migrate_to_chat_id });
      }
      return;
    }

    const text = message.text ?? message.caption;
    if (!text || text.startsWith("/")) return next(); // commands are handled elsewhere

    if (ctx.chat.type === "private") {
      if (message.forward_origin) return handlePrivateForward(ctx, message, text, deps);
      return next();
    }

    const group = await guarded(() => findShopForGroup(repo, ctx.chat.id));
    const bank = group ? bankOf(group.roles) : undefined;
    if (!group || !bank) return; // not a bank group: never read

    const from = message.from;
    // Anonymous admins and channels post "as the group" via a system bot — never a bank bot.
    if (!from || message.sender_chat || from.id === ctx.me.id) return;
    const shopId = group.shopId;

    if (message.forward_origin) {
      if (!(await canManageShop(repo, config, from.id, shopId))) return;
      const outcome = await ingest(deps, shopId, bank, ctx.chat.id, message.message_id, text, message.forward_origin.date);
      await afterIngest(ctx, deps, shopId, bank, outcome);
      return;
    }

    if (!from.is_bot) return; // people chatting in the group

    const settings = await guarded(() => loadSettings(repo, shopId));
    const knownBankBot = settings.bankBots[bank];
    if (knownBankBot !== undefined && knownBankBot !== from.id) {
      const outcome = await guarded(async (): Promise<IngestOutcome> => {
        const stored = await repo.addUnrecognized({
          shopId, bank, chatId: ctx.chat.id, messageId: message.message_id, text,
          reason: `sent by bot ${from.id}, not the ${bank} bank bot this group normally uses`,
        });
        return { kind: "unrecognized", reason: "sent by an unexpected bot", isNew: stored === "inserted" };
      });
      log.warn("unexpected_bot_message", { shopId, bank, botId: from.id, chatId: ctx.chat.id });
      await afterIngest(ctx, deps, shopId, bank, outcome);
      return;
    }

    const outcome = await ingest(deps, shopId, bank, ctx.chat.id, message.message_id, text, message.date, settings.ownAccountNames);
    if (outcome.kind === "recorded" && knownBankBot === undefined) {
      await guarded(() => rememberBankBot(repo, shopId, bank, from.id));
      log.info("bank_bot_remembered", { shopId, bank, botId: from.id });
    }
    await afterIngest(ctx, deps, shopId, bank, outcome);
  });
}

/** Database failures while recording must make Telegram retry the update. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new RetryableError(error);
  }
}

async function ingest(
  deps: BotDeps,
  shopId: number,
  bank: Bank,
  chatId: number,
  messageId: number,
  text: string,
  unixDate: number,
  ownAccountNames?: readonly string[],
): Promise<IngestOutcome> {
  return guarded(async () =>
    ingestNotification(
      deps.repo,
      { shopId, bank, chatId, messageId, text, receivedAt: new Date(unixDate * 1000) },
      ownAccountNames ?? (await loadSettings(deps.repo, shopId)).ownAccountNames,
    ),
  );
}

/** Quiet feedback in the group (a reaction) and a private alert to the owners when something needs review. */
async function afterIngest(ctx: Context, deps: BotDeps, shopId: number, bank: Bank, outcome: IngestOutcome): Promise<void> {
  if (outcome.kind === "recorded") await bestEffort("react", () => ctx.react("👍"));
  if (outcome.kind !== "unrecognized" || !outcome.isNew) return;

  await bestEffort("react", () => ctx.react("🤔"));
  await notifyShop(
    ctx.api,
    deps,
    shopId,
    `⚠️ <b>An ${bank} notification was NOT counted</b>\nReason: ${escapeHtml(outcome.reason)}\n\nOpen /review to check it.`,
  );
}

async function handlePrivateForward(ctx: Context, message: Message, text: string, deps: BotDeps): Promise<void> {
  const userId = ctx.from?.id;
  if (userId === undefined) return;
  const { shop, choices } = await currentShop(deps.repo, deps.config, userId);
  if (!shop) {
    await ctx.reply(choices.length > 1 ? "Pick a shop with /shop first, then forward the notification again." : "You don't have a shop yet.");
    return;
  }
  const originalDate = message.forward_origin?.date ?? message.date;
  const settings = await guarded(() => loadSettings(deps.repo, shop.id));
  const bank = detectBank(text, { receivedAt: new Date(originalDate * 1000), ownAccountNames: settings.ownAccountNames });
  if (!bank) {
    await ctx.reply("I couldn't read this as an ABA or ACLEDA payment notification, so nothing was recorded.");
    return;
  }
  const outcome = await ingest(deps, shop.id, bank, message.chat.id, message.message_id, text, originalDate, settings.ownAccountNames);
  await ctx.reply(describeOutcome(bank, outcome), HTML);
}

export function describeOutcome(bank: Bank, outcome: IngestOutcome): string {
  switch (outcome.kind) {
    case "recorded": {
      const t = outcome.transaction;
      const kind = t.type === "TRANSFER" ? "transfer between your own accounts (not income)" : "payment";
      return `✅ Recorded ${bank} ${kind} <b>#${t.id}</b>: ${formatMoney(t.amountMinor, t.currency)}`;
    }
    case "duplicate":
      return `ℹ️ Already recorded as <b>#${outcome.existingId}</b>. Nothing was added.`;
    case "unrecognized":
      return `⚠️ Not counted: ${escapeHtml(outcome.reason)}. It is waiting in /review.`;
  }
}
