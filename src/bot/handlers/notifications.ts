import type { Api, Bot, Context } from "grammy";
import type { Repository } from "../../database/repository.ts";
import type { Message } from "grammy/types";
import { canManageShop, currentShop } from "../../services/access.service.ts";
import {
  bankOf,
  findShopForGroup,
  loadSettings,
  migrateGroupId,
  type ShopSettings,
  rememberBankBot,
} from "../../services/settings.service.ts";
import { detectBank, ingestNotification, retryOpenReviews, type IngestOutcome } from "../../services/transaction.service.ts";
import { money } from "../formatters/money.ts";
import type { Bank } from "../../shared/types.ts";
import { escapeHtml, log, safeErrorMessage } from "../../shared/utils.ts";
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

    // Every bot in a bank group is read: a bank may post from more than one bot. Only shop owners
    // can add bots to their groups, and owners are told the first time a new bot's payment counts.
    const settings = await guarded(() => loadSettings(repo, shopId));
    const outcome = await ingest(deps, shopId, bank, ctx.chat.id, message.message_id, text, message.date, settings.ownAccountNames);
    const known = settings.bankBots[bank];
    if (outcome.kind === "recorded" && !known.includes(from.id)) {
      await guarded(() => rememberBankBot(repo, shopId, bank, from.id));
      log.info("bank_bot_remembered", { shopId, bank, botId: from.id, count: known.length + 1 });
      if (known.length > 0) {
        const name = escapeHtml([from.first_name, from.username ? `(@${from.username})` : ""].filter(Boolean).join(" "));
        await notifyShop(
          ctx.api,
          deps,
          shopId,
          `ℹ️ <b>New bot in your ${bank} group</b>\n${name} posted a payment of ${money(outcome.transaction.amountMinor, outcome.transaction.currency)} and it was counted.\n\n` +
            "If this isn't your bank's bot, remove it from the group and void the payment with " +
            `<code>/adjust #${outcome.transaction.id} void</code>.`,
        );
      }
    }
    await afterIngest(ctx, deps, shopId, bank, outcome);
  });
}

/**
 * Records whatever in /review can be read now, and swaps the 🤔 reaction on those messages for 👍.
 * Runs before reports so they always include every readable payment. Never throws.
 */
export async function catchUpReviews(api: Api, repo: Repository, shopId: number): Promise<void> {
  try {
    const own = (await loadSettings(repo, shopId)).ownAccountNames;
    for (const t of await retryOpenReviews(repo, shopId, own)) {
      if (t.chatId === null || t.messageId === null) continue;
      const [chatId, messageId] = [t.chatId, t.messageId];
      await bestEffort("react", () => api.setMessageReaction(chatId, messageId, [{ type: "emoji", emoji: "👍" }]));
    }
  } catch (error) {
    log.warn("review_catch_up_failed", { shopId, error: safeErrorMessage(error) });
  }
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
    `⚠️ <b>${bank} payment not counted</b>\nReason: ${escapeHtml(outcome.reason)}\n\nSend /review to check it.`,
  );
}

async function handlePrivateForward(ctx: Context, message: Message, text: string, deps: BotDeps): Promise<void> {
  const userId = ctx.from?.id;
  if (userId === undefined) return;
  const { shop, choices } = await currentShop(deps.repo, deps.config, userId);
  if (!shop) {
    await ctx.reply(choices.length > 1 ? "Choose a shop with /shop first, then forward the notification again." : "You don't have a shop yet.");
    return;
  }
  const originalDate = message.forward_origin?.date ?? message.date;
  const settings = await guarded(() => loadSettings(deps.repo, shop.id));
  const bank = bankOfForward(message, text, settings, new Date(originalDate * 1000));
  if (!bank) {
    await ctx.reply(
      "I can't tell which bank this is from, so nothing was recorded. Forward it inside your ABA or ACLEDA group instead and I'll count it there.",
    );
    return;
  }
  const outcome = await ingest(deps, shop.id, bank, message.chat.id, message.message_id, text, originalDate, settings.ownAccountNames);
  await ctx.reply(describeOutcome(bank, outcome), HTML);
}

/**
 * Which bank a privately forwarded notification belongs to, in this order:
 * the bot it was forwarded from (if it posts in one of the shop's bank groups), a known bank format,
 * or the shop's only bank group.
 */
function bankOfForward(message: Message, text: string, settings: ShopSettings, receivedAt: Date): Bank | undefined {
  const origin = message.forward_origin;
  if (origin?.type === "user") {
    const fromBot = (Object.keys(settings.bankBots) as Bank[]).find((b) => settings.bankBots[b].includes(origin.sender_user.id));
    if (fromBot) return fromBot;
  }
  const byFormat = detectBank(text, { receivedAt, ownAccountNames: settings.ownAccountNames });
  if (byFormat) return byFormat;
  const connected = (["ABA", "ACLEDA"] as const).filter((b) => settings.groups[b] !== undefined);
  return connected.length === 1 ? connected[0] : undefined;
}

export function describeOutcome(bank: Bank, outcome: IngestOutcome): string {
  switch (outcome.kind) {
    case "recorded": {
      const t = outcome.transaction;
      const amount = money(t.amountMinor, t.currency);
      if (t.type === "TRANSFER") return `✅ <b>Recorded #${t.id}</b> · ${bank} · ${amount}\nOwn-account transfer, not counted as income.`;
      return `✅ <b>Payment recorded #${t.id}</b> · ${bank} · ${amount}`;
    }
    case "duplicate":
      return `Already recorded as <b>#${outcome.existingId}</b>. Nothing was added.`;
    case "unrecognized":
      return `⚠️ <b>Not counted</b>\nReason: ${escapeHtml(outcome.reason)}\nIt's waiting in /review.`;
  }
}
