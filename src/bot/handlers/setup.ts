import { InlineKeyboard, type Api, type Bot, type Context } from "grammy";
import { canManageShop, currentShop, isKnownUser, shopsFor } from "../../services/access.service.ts";
import {
  assignGroup,
  disconnectGroup,
  findShopForGroup,
  loadSettings,
  type GroupRole,
} from "../../services/settings.service.ts";
import { isBotOwner } from "../../shared/config.ts";
import type { Shop } from "../../shared/types.ts";
import { escapeHtml, log, safeErrorMessage } from "../../shared/utils.ts";
import { BOT_OWNER_COMMANDS, SHOP_COMMANDS } from "../commands/list.ts";
import { authorizeCallback, bestEffort, HTML, notifyShop, shopPicker, type BotDeps } from "../context.ts";

const ROLE_LABEL: Record<GroupRole, string> = {
  ABA: "ABA payments group",
  ACLEDA: "ACLEDA payments group",
  REPORT: "report group",
};

const GROUP_TYPES = new Set(["group", "supergroup"]);
const IN_CHAT = new Set(["member", "administrator", "creator", "restricted"]);

function roleKeyboard(shopId: number, connected: boolean): InlineKeyboard {
  const keyboard = new InlineKeyboard()
    .text("🏦 ABA payments", `setup:${shopId}:ABA`)
    .text("🏦 ACLEDA payments", `setup:${shopId}:ACLEDA`)
    .row()
    .text("📊 Reports", `setup:${shopId}:REPORT`)
    .text("✖️ Cancel", `setup:${shopId}:cancel`);
  if (connected) keyboard.row().text("🔌 Disconnect this group", `setup:${shopId}:disconnect`);
  return keyboard;
}

function rolePrompt(shop: Shop): string {
  return (
    `👋 <b>What should I use this group for?</b>\nShop: 🏪 ${escapeHtml(shop.name)}\n\n` +
    "• <b>ABA / ACLEDA payments</b>: the group where that bank's bot posts payment notifications.\n" +
    "• <b>Reports</b>: the group where I send the daily income report."
  );
}

/**
 * Group setup without editing any config file: add the bot to a group, tap a button.
 * Only the bot owner and shop owners can set the bot up; if anyone else adds it to a group,
 * it leaves straight away.
 */
export function registerSetupHandlers(bot: Bot, deps: BotDeps): void {
  const { config, repo } = deps;

  /** Posts the right setup question in a group for this person. */
  async function askInGroup(api: Api, chatId: number, userId: number): Promise<void> {
    const connected = await findShopForGroup(repo, chatId);
    if (connected) {
      if (!(await canManageShop(repo, config, userId, connected.shopId))) return;
      const shop = await repo.getShop(connected.shopId);
      if (shop) await api.sendMessage(chatId, rolePrompt(shop), { ...HTML, reply_markup: roleKeyboard(shop.id, true) });
      return;
    }
    const shops = await shopsFor(repo, config, userId);
    if (shops.length === 0) {
      await api.sendMessage(chatId, "There is no shop yet. The bot owner can create one with /newshop in a private chat with me.");
    } else if (shops.length === 1) {
      await api.sendMessage(chatId, rolePrompt(shops[0]!), { ...HTML, reply_markup: roleKeyboard(shops[0]!.id, false) });
    } else {
      await api.sendMessage(chatId, "👋 <b>Which shop is this group for?</b>", { ...HTML, reply_markup: shopPicker(shops, "setupshop") });
    }
  }

  bot.on("my_chat_member", async (ctx) => {
    const { chat, from, old_chat_member: before, new_chat_member: after } = ctx.myChatMember;
    if (!GROUP_TYPES.has(chat.type)) return;
    const wasIn = IN_CHAT.has(before.status);
    const isIn = IN_CHAT.has(after.status);

    if (!wasIn && isIn) {
      if (!(await isKnownUser(repo, config, from.id))) {
        log.warn("added_by_stranger_leaving", { chatId: chat.id, userId: from.id });
        await bestEffort("leave", () => ctx.api.leaveChat(chat.id));
        return;
      }
      await askInGroup(ctx.api, chat.id, from.id);
      return;
    }

    const connected = await findShopForGroup(repo, chat.id);
    if (wasIn && before.status !== "administrator" && after.status === "administrator") {
      if (connected && connected.roles.some((r) => r !== "REPORT")) {
        await ctx.api.sendMessage(chat.id, "✅ Thanks, I'm an admin now, so I can see the bank bot's notifications.");
      }
      return;
    }

    if (wasIn && !isIn && connected) {
      log.warn("removed_from_group", { chatId: chat.id, shopId: connected.shopId });
      const roles = connected.roles.map((r) => ROLE_LABEL[r]).join(" and ");
      await notifyShop(ctx.api, deps, connected.shopId, `⚠️ I was removed from the ${roles}. Add me back and send /setup there.`);
    }
  });

  bot.command("setup", async (ctx) => {
    const userId = ctx.from?.id;
    if (userId === undefined || !(await isKnownUser(repo, config, userId))) return;
    if (ctx.chat.type === "private") {
      await sendStatus(ctx, deps);
      return;
    }
    await askInGroup(ctx.api, ctx.chat.id, userId);
  });

  bot.callbackQuery(/^setupshop:(\d+)$/, async (ctx) => {
    const shopId = Number(ctx.match[1]);
    if (!(await authorizeCallback(ctx, deps, shopId))) return;
    const shop = await repo.getShop(shopId);
    await ctx.answerCallbackQuery();
    if (shop) await ctx.editMessageText(rolePrompt(shop), { ...HTML, reply_markup: roleKeyboard(shop.id, false) });
  });

  bot.callbackQuery(/^setup:(\d+):(ABA|ACLEDA|REPORT|cancel|disconnect)$/, async (ctx) => {
    const shopId = Number(ctx.match[1]);
    const choice = ctx.match[2] as GroupRole | "cancel" | "disconnect";
    if (!(await authorizeCallback(ctx, deps, shopId))) return;
    const chat = ctx.chat;
    if (!chat || !GROUP_TYPES.has(chat.type)) return void (await ctx.answerCallbackQuery());

    if (choice === "cancel") {
      await ctx.answerCallbackQuery();
      await ctx.editMessageText("Setup cancelled. Send /setup to start again.");
      return;
    }
    if (choice === "disconnect") {
      await disconnectGroup(repo, shopId, chat.id, ctx.from.id);
      await ctx.answerCallbackQuery({ text: "Disconnected" });
      await ctx.editMessageText("🔌 This group is no longer connected to the shop. I won't read or report anything here.");
      return;
    }
    if ((await assignGroup(repo, shopId, choice, chat.id, ctx.from.id)) === "other_shop") {
      await ctx.answerCallbackQuery({ text: "This group is already connected to another shop.", show_alert: true });
      return;
    }
    log.info("group_assigned", { chatId: chat.id, shopId, role: choice, by: ctx.from.id });
    await ctx.answerCallbackQuery({ text: "Saved ✅" });
    await ctx.editMessageText(await groupChecklist(ctx.api, chat.id, choice), HTML);
  });

  bot.command("start", async (ctx) => {
    if (ctx.chat.type !== "private" || !ctx.from) return;
    const payload = typeof ctx.match === "string" ? ctx.match.trim() : "";
    if (payload.startsWith("join_")) {
      await joinShop(ctx, deps, payload.slice("join_".length));
      return;
    }
    if (!(await isKnownUser(repo, config, ctx.from.id))) {
      const setupMode = config.botOwnerIds.length === 0;
      await ctx.reply(
        `Your Telegram user ID is <code>${ctx.from.id}</code>.\n\n` +
          (setupMode
            ? "Setup mode: put this number in <b>BOT_OWNER_IDS</b> and deploy again, then send /start."
            : "This is a private shop bot. To use it for your shop, ask the bot owner for an invite link."),
        HTML,
      );
      return;
    }
    await sendStatus(ctx, deps);
  });

  bot.command("help", async (ctx) => {
    if (!(await isKnownUser(repo, config, ctx.from?.id))) return;
    const list = [...SHOP_COMMANDS, ...(isBotOwner(config, ctx.from?.id) ? BOT_OWNER_COMMANDS : [])];
    await ctx.reply(
      `<b>Commands</b>\n${list.map((c) => `/${c.command}: ${c.description}`).join("\n")}\n\n` +
        "<b>Examples</b>\n" +
        "<code>/report 2026-12-05</code> · <code>/report 2026-11</code> · <code>/report 2026-12-01 2026-12-15 aba</code>\n" +
        "<code>/export</code> · <code>/export 2026-11</code> · <code>/export 2026-12-01 2026-12-15</code>\n" +
        "<code>/add 12.50 usd aba lunch order</code>\n" +
        "<code>/refund #12</code> · <code>/adjust #12</code>\n\n" +
        "<b>Missed payment?</b> Forward the bank's notification to me here and I'll record it " +
        "(duplicates are ignored automatically).",
      HTML,
    );
  });
}

async function joinShop(ctx: Context, deps: BotDeps, code: string): Promise<void> {
  const from = ctx.from;
  if (!from) return;
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ") || from.username || null;
  const result = await deps.repo.redeemInvite(code, { id: from.id, name });
  switch (result.status) {
    case "joined":
    case "already_owner":
      await deps.repo.setCurrentShopId(from.id, result.shop.id);
      log.info("shop_joined", { shopId: result.shop.id, userId: from.id, already: result.status === "already_owner" });
      await ctx.reply(
        result.status === "joined"
          ? `🎉 You are now an owner of 🏪 <b>${escapeHtml(result.shop.name)}</b>.`
          : `You are already an owner of 🏪 <b>${escapeHtml(result.shop.name)}</b>.`,
        HTML,
      );
      if (result.status === "joined") {
        for (const ownerId of deps.config.botOwnerIds) {
          await bestEffort("notify_bot_owner", () =>
            ctx.api.sendMessage(ownerId, `👤 ${escapeHtml(name ?? String(from.id))} joined 🏪 ${escapeHtml(result.shop.name)} as owner.`, HTML),
          );
        }
      }
      await sendStatus(ctx, deps);
      return;
    case "used":
      await ctx.reply("This invite link has already been used. Ask the bot owner for a new one.");
      return;
    case "expired":
      await ctx.reply("This invite link has expired. Ask the bot owner for a new one.");
      return;
    case "invalid":
      await ctx.reply("This invite link is not valid.");
      return;
  }
}

/** Bot owner only: Group Privacy off + bot-to-bot on (bot-wide settings) and the command menus. */
async function configureBotAccount(api: Api, ownerIds: readonly number[]): Promise<boolean> {
  try {
    await api.setMySettings({ can_read_all_group_messages: true, can_communicate_with_bots: true });
    await api.setMyCommands(SHOP_COMMANDS);
    for (const chatId of ownerIds) {
      await api.setMyCommands([...SHOP_COMMANDS, ...BOT_OWNER_COMMANDS], { scope: { type: "chat", chat_id: chatId } });
    }
    return true;
  } catch (error) {
    log.warn("bot_self_configuration_failed", { error: safeErrorMessage(error) });
    return false;
  }
}

async function sendStatus(ctx: Context, deps: BotDeps): Promise<void> {
  const userId = ctx.from?.id;
  if (userId === undefined) return;
  const lines: string[] = [];

  if (isBotOwner(deps.config, userId)) {
    const configured = await configureBotAccount(ctx.api, deps.config.botOwnerIds);
    const shops = await deps.repo.listShops();
    lines.push(
      "👑 <b>Bot owner</b>",
      configured
        ? "✅ My Telegram settings are ready (I can read group messages and bank bots)"
        : "⚠️ I couldn't update my Telegram settings. In @BotFather → your bot → Bot Settings, " +
          "turn Group Privacy <b>off</b> and Bot-to-Bot Communication <b>on</b>.",
      `Shops: ${shops.length} · /shops · /newshop`,
      "",
    );
  }

  const { shop, choices } = await currentShop(deps.repo, deps.config, userId);
  if (shop) {
    const { groups } = await loadSettings(deps.repo, shop.id);
    const line = (role: GroupRole, missing: string) =>
      groups[role] !== undefined ? `✅ ${ROLE_LABEL[role]} connected` : `⬜ ${ROLE_LABEL[role]}: ${missing}`;
    lines.push(
      `🏪 <b>${escapeHtml(shop.name)}</b>${choices.length > 1 ? " (switch with /shop)" : ""}`,
      line("ABA", "not connected yet"),
      line("ACLEDA", "not connected yet"),
      line("REPORT", "optional; without it I send reports to the owners privately"),
      "",
      "<b>To connect a group:</b> add me to it, make me an <b>admin</b>, then tap the button I post there.",
      "Then try /today. All commands: /help",
    );
  } else if (choices.length > 1) {
    lines.push("Pick a shop to work on:");
    await ctx.reply(lines.join("\n"), { ...HTML, reply_markup: shopPicker(choices) });
    return;
  } else if (!isBotOwner(deps.config, userId)) {
    lines.push("You don't have a shop yet. Ask the bot owner for an invite link.");
  } else {
    lines.push("Create your first shop: <code>/newshop Shop name</code>");
  }
  await ctx.reply(lines.join("\n"), HTML);
}

async function groupChecklist(api: Api, chatId: number, role: GroupRole): Promise<string> {
  if (role === "REPORT") {
    return "✅ <b>This is now the report group.</b>\nI'll send the daily income report here at 11:59 PM.";
  }

  let isGroupAdmin = false;
  let readsAll = false;
  try {
    const me = await api.getMe(); // fresh, in case privacy was just changed
    readsAll = me.can_read_all_group_messages;
    isGroupAdmin = (await api.getChatMember(chatId, me.id)).status === "administrator";
  } catch (error) {
    log.warn("setup_check_failed", { error: safeErrorMessage(error) });
  }

  return [
    `✅ <b>This is now the ${ROLE_LABEL[role]}.</b>`,
    "",
    "<b>Checklist</b>",
    isGroupAdmin
      ? "✅ I am an admin here"
      : "❌ I'm not an admin yet. Open the group's settings → Administrators → Add admin → choose me.",
    readsAll
      ? "✅ I can read all messages"
      : "⚠️ Group Privacy is on. The bot owner should send me /start privately (I'll turn it off), then remove me and add me back here.",
    "",
    "<b>What happens next</b>",
    "When the bank bot posts a payment here, I'll react 👍 once it is recorded.",
    "No 👍 after a payment? Forward that notification to me privately and I'll record it.",
  ].join("\n");
}
