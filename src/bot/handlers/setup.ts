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
import { BOT_OWNER_COMMANDS, exampleDates, HELP_SECTIONS, SHOP_COMMANDS } from "../commands/list.ts";
import { today } from "../../shared/period.ts";
import { authorizeCallback, bestEffort, HTML, notifyShop, shopPicker, type BotDeps } from "../context.ts";

const ROLE_LABEL: Record<GroupRole, string> = {
  ABA: "ABA payments group",
  ACLEDA: "ACLEDA payments group",
  REPORT: "Report group",
};

const GROUP_TYPES = new Set(["group", "supergroup"]);
const IN_CHAT = new Set(["member", "administrator", "creator", "restricted"]);

function roleKeyboard(shopId: number, connected: boolean): InlineKeyboard {
  const keyboard = new InlineKeyboard()
    .text("ABA payments", `setup:${shopId}:ABA`)
    .text("ACLEDA payments", `setup:${shopId}:ACLEDA`)
    .row()
    .text("Daily reports", `setup:${shopId}:REPORT`)
    .row();
  if (connected) keyboard.text("Disconnect group", `setup:${shopId}:disconnect`);
  return keyboard.text("Cancel", `setup:${shopId}:cancel`);
}

function rolePrompt(shop: Shop): string {
  return (
    `<b>Set up this group</b>\nShop: ${escapeHtml(shop.name)}\n\n` +
    "What is this group for?\n" +
    "• <b>ABA / ACLEDA payments</b> – the bank's bot posts payment alerts here\n" +
    "• <b>Daily reports</b> – I post the income report here every night"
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
      await api.sendMessage(chatId, "No shop exists yet. The bot owner can create one by sending /newshop to me in a private chat.");
    } else if (shops.length === 1) {
      await api.sendMessage(chatId, rolePrompt(shops[0]!), { ...HTML, reply_markup: roleKeyboard(shops[0]!.id, false) });
    } else {
      await api.sendMessage(chatId, "<b>Set up this group</b>\nWhich shop is it for?", { ...HTML, reply_markup: shopPicker(shops, "setupshop") });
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
        await ctx.api.sendMessage(chat.id, "✅ I'm an admin now, so I can read the bank bot's payment alerts.");
      }
      return;
    }

    if (wasIn && !isIn && connected) {
      log.warn("removed_from_group", { chatId: chat.id, shopId: connected.shopId });
      const roles = connected.roles.map((r) => ROLE_LABEL[r].replace("Report", "report")).join(" and ");
      await notifyShop(ctx.api, deps, connected.shopId, `⚠️ I was removed from the ${roles}. Add me back, then send /setup in that group.`);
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
      await ctx.answerCallbackQuery({ text: "Group disconnected" });
      await ctx.editMessageText("This group is disconnected. I won't read or post anything here.\nSend /setup to connect it again.");
      return;
    }
    if ((await assignGroup(repo, shopId, choice, chat.id, ctx.from.id)) === "other_shop") {
      await ctx.answerCallbackQuery({ text: "This group is already connected to another shop.", show_alert: true });
      return;
    }
    log.info("group_assigned", { chatId: chat.id, shopId, role: choice, by: ctx.from.id });
    await ctx.answerCallbackQuery({ text: "Saved" });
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
        `Your Telegram ID: <code>${ctx.from.id}</code>\n\n` +
          (setupMode
            ? "<b>Setup mode</b>\nAdd this ID to <b>BOT_OWNER_IDS</b>, deploy again, then send /start."
            : "This is a private bot for shop owners. To use it, ask the bot owner for an invite link."),
        HTML,
      );
      return;
    }
    await sendStatus(ctx, deps);
  });

  bot.command("help", async (ctx) => {
    if (!(await isKnownUser(repo, config, ctx.from?.id))) return;
    await ctx.reply(helpText(isBotOwner(config, ctx.from?.id), today(deps.now())), HTML);
  });
}

function helpText(botOwner: boolean, todayDate: string): string {
  const available = [...SHOP_COMMANDS, ...(botOwner ? BOT_OWNER_COMMANDS : [])];
  const byName = new Map(available.map((c) => [c.command, c]));
  const listed = new Set(HELP_SECTIONS.flatMap((s) => s.commands));
  const sections = [
    ...HELP_SECTIONS.map((s) => ({ title: s.title, commands: s.commands.flatMap((name) => byName.get(name) ?? []) })),
    { title: "More", commands: available.filter((c) => !listed.has(c.command)) },
  ].filter((s) => s.commands.length > 0);

  const ex = exampleDates(todayDate);
  return [
    "<b>Help</b>",
    ...sections.flatMap((s) => ["", `<b>${s.title}</b>`, ...s.commands.map((c) => `/${c.command} – ${c.description}`)]),
    "",
    "<b>Examples</b>",
    `<code>/report ${ex.day}</code> – one day`,
    `<code>/report ${ex.month}</code> – a month`,
    `<code>/report ${ex.rangeFrom} ${ex.rangeTo} aba</code> – date range, ABA only`,
    `<code>/export ${ex.month}</code> – Excel file for a month`,
    "<code>/add 12.50 usd aba lunch order</code> – add income",
    "<code>/refund #12</code> · <code>/adjust #12</code> – fix transaction #12",
    "",
    "<b>Missed a payment?</b>",
    "Forward the bank's notification to me here. Duplicates are ignored.",
  ].join("\n");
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
          ? `🎉 Welcome! You're now an owner of <b>${escapeHtml(result.shop.name)}</b>.`
          : `You're already an owner of <b>${escapeHtml(result.shop.name)}</b>.`,
        HTML,
      );
      if (result.status === "joined") {
        for (const ownerId of deps.config.botOwnerIds) {
          await bestEffort("notify_bot_owner", () =>
            ctx.api.sendMessage(ownerId, `👤 <b>${escapeHtml(name ?? String(from.id))}</b> joined <b>${escapeHtml(result.shop.name)}</b> as an owner.`, HTML),
          );
        }
      }
      await sendStatus(ctx, deps);
      return;
    case "used":
      await ctx.reply("This invite link was already used. Ask the bot owner for a new one.");
      return;
    case "expired":
      await ctx.reply("This invite link has expired. Ask the bot owner for a new one.");
      return;
    case "invalid":
      await ctx.reply("This invite link isn't valid. Check that you opened the full link, or ask the bot owner for a new one.");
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
        ? "✅ Telegram settings are ready"
        : "⚠️ I couldn't update my Telegram settings. In @BotFather → your bot → Bot Settings, " +
          "turn Group Privacy <b>off</b> and Bot-to-Bot Communication <b>on</b>.",
      `${shops.length} shop${shops.length === 1 ? "" : "s"} · /shops to manage · /newshop to add one`,
      "",
    );
  }

  const { shop, choices } = await currentShop(deps.repo, deps.config, userId);
  if (shop) {
    const { groups } = await loadSettings(deps.repo, shop.id);
    const line = (role: GroupRole, missing: string) =>
      groups[role] !== undefined ? `✅ ${ROLE_LABEL[role]}` : `⬜ ${ROLE_LABEL[role]} – ${missing}`;
    const allConnected = groups.ABA !== undefined && groups.ACLEDA !== undefined;
    lines.push(
      `🏪 <b>${escapeHtml(shop.name)}</b>${choices.length > 1 ? " · switch with /shop" : ""}`,
      line("ABA", "not connected"),
      line("ACLEDA", "not connected"),
      line("REPORT", "optional, reports come to you privately"),
      "",
    );
    if (!allConnected) {
      lines.push(
        "<b>Connect a group</b>",
        "1. Add me to the group",
        "2. Make me an admin",
        "3. Tap the button I post there",
        "",
      );
    }
    lines.push("Try /today, or /help for all commands.");
  } else if (choices.length > 1) {
    lines.push("Choose a shop to work on:");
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
    return "✅ <b>Report group connected</b>\nI'll post the daily income report here at 11:59 PM.";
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
    `✅ <b>${ROLE_LABEL[role]} connected</b>`,
    "",
    "<b>Checklist</b>",
    isGroupAdmin
      ? "✅ I'm an admin here"
      : "❌ I'm not an admin yet. Open the group settings → Administrators → Add admin → choose me.",
    readsAll
      ? "✅ I can read all messages"
      : "⚠️ I can't read all messages yet. The bot owner should send me /start privately, then remove me from this group and add me back.",
    "",
    "<b>How it works</b>",
    "I react 👍 to every payment I record.",
    "No 👍 on a payment? Forward it to me privately and I'll record it.",
  ].join("\n");
}
