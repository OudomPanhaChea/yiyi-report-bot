import { InlineKeyboard, type Bot, type Context } from "grammy";
import { canManageShop, shopsFor } from "../../services/access.service.ts";
import { loadSettings } from "../../services/settings.service.ts";
import { isBotOwner } from "../../shared/config.ts";
import type { Shop } from "../../shared/types.ts";
import { escapeHtml, log } from "../../shared/utils.ts";
import { commandArgs, HTML, isPrivate, shopPicker, type BotDeps } from "../context.ts";

const INVITE_DAYS = 7;

/**
 * Multi-shop management. The bot owner creates shops and invites owners with single-use links,
 * so nobody needs to know Telegram user IDs. /shop lets people with several shops switch.
 */
export function registerShopHandlers(bot: Bot, deps: BotDeps): void {
  const { config, repo } = deps;
  const botOwnerOnly = (ctx: Context) => isPrivate(ctx) && isBotOwner(config, ctx.from?.id);

  async function inviteMessage(ctx: Context, shop: Shop): Promise<string> {
    const code = await repo.createInvite(shop.id, ctx.from!.id, INVITE_DAYS);
    const link = `https://t.me/${ctx.me.username}?start=join_${code}`;
    return (
      `🔗 <b>Owner invite · ${escapeHtml(shop.name)}</b>\n\n${link}\n\n` +
      `Send this link to the shop owner. The first person to open it becomes an owner. ` +
      `It works once and expires in ${INVITE_DAYS} days.`
    );
  }

  bot.command("newshop", async (ctx) => {
    if (!botOwnerOnly(ctx)) return;
    const name = commandArgs(ctx).replace(/\s+/g, " ").slice(0, 60);
    if (!name) {
      await ctx.reply("To create a shop, send:\n<code>/newshop Shop name</code>", HTML);
      return;
    }
    const shop = await repo.createShop(name, ctx.from!.id);
    await repo.setCurrentShopId(ctx.from!.id, shop.id);
    log.info("shop_created", { shopId: shop.id, by: ctx.from!.id });
    await ctx.reply(`✅ Shop created: <b>${escapeHtml(shop.name)}</b> (#${shop.id})`, HTML);
    await ctx.reply(await inviteMessage(ctx, shop), { ...HTML, link_preview_options: { is_disabled: true } });
  });

  bot.command("shops", async (ctx) => {
    if (!botOwnerOnly(ctx)) return;
    const shops = await repo.listShops();
    if (shops.length === 0) {
      await ctx.reply("No shops yet. Create one with <code>/newshop Shop name</code>", HTML);
      return;
    }
    const lines: string[] = [`🏪 <b>Shops</b> (${shops.length})`, ""];
    const keyboard = new InlineKeyboard();
    for (const shop of shops) {
      const [owners, settings] = await Promise.all([repo.listOwners(shop.id), loadSettings(repo, shop.id)]);
      const mark = (connected: boolean) => (connected ? "✅" : "⬜");
      lines.push(
        `<b>#${shop.id} ${escapeHtml(shop.name)}</b>`,
        `${owners.length} owner${owners.length === 1 ? "" : "s"} · ABA ${mark(settings.groups.ABA !== undefined)} · ` +
          `ACLEDA ${mark(settings.groups.ACLEDA !== undefined)} · Reports ${mark(settings.groups.REPORT !== undefined)}`,
        "",
      );
      keyboard.text(`Invite link #${shop.id}`, `shops:${shop.id}:invite`).text(`Owners #${shop.id}`, `shops:${shop.id}:owners`).row();
    }
    await ctx.reply(lines.join("\n"), { ...HTML, reply_markup: keyboard });
  });

  bot.callbackQuery(/^shops:(\d+):(invite|owners)$/, async (ctx) => {
    if (!isBotOwner(config, ctx.from.id)) return void (await ctx.answerCallbackQuery());
    const shop = await repo.getShop(Number(ctx.match[1]));
    await ctx.answerCallbackQuery();
    if (!shop) return;
    if (ctx.match[2] === "invite") {
      await ctx.reply(await inviteMessage(ctx, shop), { ...HTML, link_preview_options: { is_disabled: true } });
      return;
    }
    await sendOwners(ctx, deps, shop);
  });

  bot.callbackQuery(/^owner:(\d+):(\d+):remove$/, async (ctx) => {
    if (!isBotOwner(config, ctx.from.id)) return void (await ctx.answerCallbackQuery());
    const shop = await repo.getShop(Number(ctx.match[1]));
    if (!shop) return void (await ctx.answerCallbackQuery());
    const removed = await repo.removeOwner(shop.id, Number(ctx.match[2]), ctx.from.id);
    await ctx.answerCallbackQuery({ text: removed ? "Owner removed" : "Already removed" });
    log.info("owner_removed", { shopId: shop.id, userId: Number(ctx.match[2]), by: ctx.from.id });
    await sendOwners(ctx, deps, shop, true);
  });

  bot.command("shop", async (ctx) => {
    if (!isPrivate(ctx) || !ctx.from) return;
    const shops = await shopsFor(repo, config, ctx.from.id);
    if (shops.length === 0) return;
    if (shops.length === 1) {
      await ctx.reply(`You have one shop: <b>${escapeHtml(shops[0]!.name)}</b>`, HTML);
      return;
    }
    await ctx.reply("Choose a shop to work on:", { reply_markup: shopPicker(shops) });
  });

  bot.callbackQuery(/^shop:(\d+)$/, async (ctx) => {
    const shopId = Number(ctx.match[1]);
    if (!(await canManageShop(repo, config, ctx.from.id, shopId))) return void (await ctx.answerCallbackQuery());
    const shop = await repo.getShop(shopId);
    if (!shop) return void (await ctx.answerCallbackQuery());
    await repo.setCurrentShopId(ctx.from.id, shopId);
    await ctx.answerCallbackQuery({ text: shop.name });
    await ctx.editMessageText(`✅ Now working on <b>${escapeHtml(shop.name)}</b>. Send your command again.`, HTML);
  });
}

async function sendOwners(ctx: Context, deps: BotDeps, shop: Shop, edit = false): Promise<void> {
  const owners = await deps.repo.listOwners(shop.id);
  const keyboard = new InlineKeyboard();
  const lines = [`👤 <b>Owners · ${escapeHtml(shop.name)}</b>`, ""];
  if (owners.length === 0) lines.push("No owners yet. Send an invite link to add one.");
  for (const owner of owners) {
    const label = owner.name ?? String(owner.userId);
    lines.push(`• ${escapeHtml(label)} (<code>${owner.userId}</code>)`);
    keyboard.text(`Remove ${label}`.slice(0, 40), `owner:${shop.id}:${owner.userId}:remove`).row();
  }
  keyboard.text("🔗 New invite link", `shops:${shop.id}:invite`);
  const options = { ...HTML, reply_markup: keyboard };
  if (edit) await ctx.editMessageText(lines.join("\n"), options);
  else await ctx.reply(lines.join("\n"), options);
}
