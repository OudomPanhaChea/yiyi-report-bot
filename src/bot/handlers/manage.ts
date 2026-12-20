import { InlineKeyboard, type Bot, type Context } from "grammy";
import type { TransactionChanges } from "../../database/repository.ts";
import { loadSettings, saveOptions } from "../../services/settings.service.ts";
import { formatMoney } from "../../shared/money.ts";
import { today } from "../../shared/period.ts";
import { shopTimeParts, shopTimeToUtc } from "../../shared/time.ts";
import type { Shop, Transaction } from "../../shared/types.ts";
import { escapeHtml, log } from "../../shared/utils.ts";
import { parseCurrency, parseDate, parseId, parseManualEntry, parseMoney, parseType, tokens } from "../commands/args.ts";
import { authorizeCallback, commandArgs, HTML, isPrivate, resolveShop, type BotDeps } from "../context.ts";
import { formatTransactionDetails, formatTransactionLine } from "../formatters/transaction.formatter.ts";

/**
 * Manual controls for shop owners. Every change is written to the audit log with the old and
 * new values; nothing is ever deleted (voiding keeps the row and can be undone).
 */
export function registerManageHandlers(bot: Bot, deps: BotDeps): void {
  const { repo } = deps;
  const todayDate = () => today(deps.now());

  /** Manual entries on today get the current time; past dates get noon. */
  function manualTimestamp(date: string): string {
    if (date === todayDate()) return deps.now().toISOString();
    const [y, m, d] = date.split("-").map(Number);
    return shopTimeToUtc(y!, m!, d!, 12, 0)!.toISOString();
  }

  const undoKeyboard = (shopId: number, id: number) => new InlineKeyboard().text("↩️ Undo", `adj:${shopId}:${id}:void`);

  // ------------------------------------------------------------------ /add
  bot.command("add", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    const args = commandArgs(ctx);
    const parsed = parseManualEntry(args, todayDate());
    if (!args || !parsed.ok) {
      await ctx.reply(
        `${parsed.ok ? "" : `${parsed.error}\n\n`}<b>Add income manually</b>\n` +
          "<code>/add 12.50 usd aba</code>\n<code>/add 19000 khr acleda yesterday customer paid late</code>\n" +
          "<code>/add $5 aba 2026-12-18 note</code>",
        HTML,
      );
      return;
    }
    const e = parsed.entry;
    const result = await repo.insertTransaction({
      shopId: shop.id, bank: e.bank, type: "PAYMENT", status: "SUCCESS", currency: e.currency, amountMinor: e.amountMinor,
      reference: null, customerName: null, transactionAt: manualTimestamp(e.date), source: "MANUAL",
      chatId: null, messageId: null, rawText: null, refundOf: null, note: e.note, createdBy: ctx.from!.id,
    });
    if (result.status !== "inserted") return;
    const t = result.transaction;
    await repo.recordAudit({ shopId: shop.id, userId: ctx.from!.id, action: "add", transactionId: t.id, before: null, after: snapshot(t), reason: e.note });
    log.info("manual_add", { shopId: shop.id, id: t.id, by: ctx.from!.id });
    await ctx.reply(`✅ Added\n\n${formatTransactionLine(t, { fullNames: true })}`, { ...HTML, reply_markup: undoKeyboard(shop.id, t.id) });
  });

  // --------------------------------------------------------------- /refund
  bot.command("refund", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    const args = tokens(commandArgs(ctx));
    const usage =
      "<b>Record a refund</b>\n<code>/refund #12</code> (full refund of transaction #12)\n" +
      "<code>/refund #12 5.00 wrong item</code> (part of it)\n<code>/refund 5 usd aba</code> (no original transaction)";
    if (args.length === 0) return void (await ctx.reply(usage, HTML));

    const originalId = parseId(args[0]);
    let refund: { bank: Transaction["bank"]; currency: Transaction["currency"]; amountMinor: number; refundOf: number | null; date: string; note: string | null };

    if (originalId !== undefined) {
      const original = await repo.getTransaction(shop.id, originalId);
      if (!original) return void (await ctx.reply(`Transaction #${originalId} was not found.`));
      if (original.type !== "PAYMENT" || original.status !== "SUCCESS") {
        return void (await ctx.reply(`#${originalId} is not a successful payment, so it can't be refunded.`));
      }
      const remaining = original.amountMinor - (await repo.refundedAmount(shop.id, original.id));
      if (remaining <= 0) return void (await ctx.reply(`#${originalId} has already been fully refunded.`));
      const money = args[1] ? parseMoney(args[1]) : undefined;
      if (money?.currency && money.currency !== original.currency) {
        return void (await ctx.reply(`#${originalId} was paid in ${original.currency}; the refund must be in ${original.currency} too.`));
      }
      const amountMinor = money?.amountMinor ?? remaining;
      if (amountMinor > remaining) {
        return void (await ctx.reply(`At most ${formatMoney(remaining, original.currency)} of #${originalId} can still be refunded.`));
      }
      refund = { bank: original.bank, currency: original.currency, amountMinor, refundOf: original.id, date: todayDate(), note: args.slice(money ? 2 : 1).join(" ") || null };
    } else {
      const parsed = parseManualEntry(args.join(" "), todayDate());
      if (!parsed.ok) return void (await ctx.reply(`${parsed.error}\n\n${usage}`, HTML));
      refund = { ...parsed.entry, refundOf: null };
    }

    const result = await repo.insertTransaction({
      shopId: shop.id, bank: refund.bank, type: "REFUND", status: "SUCCESS", currency: refund.currency, amountMinor: refund.amountMinor,
      reference: null, customerName: null, transactionAt: manualTimestamp(refund.date), source: "MANUAL",
      chatId: null, messageId: null, rawText: null, refundOf: refund.refundOf, note: refund.note, createdBy: ctx.from!.id,
    });
    if (result.status !== "inserted") return;
    const t = result.transaction;
    await repo.recordAudit({ shopId: shop.id, userId: ctx.from!.id, action: "refund", transactionId: t.id, before: null, after: snapshot(t), reason: refund.note });
    log.info("manual_refund", { shopId: shop.id, id: t.id, by: ctx.from!.id });
    await ctx.reply(`↩️ Refund recorded (reduces net income)\n\n${formatTransactionLine(t, { fullNames: true })}`, { ...HTML, reply_markup: undoKeyboard(shop.id, t.id) });
  });

  // --------------------------------------------------------------- /adjust
  bot.command("adjust", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    const args = tokens(commandArgs(ctx));
    const id = parseId(args[0]);
    if (id === undefined) {
      await ctx.reply(
        "<b>Correct a transaction</b>\n<code>/adjust #12</code> (show it, with quick buttons)\n" +
          "<code>/adjust #12 amount 15.00 typo</code>\n<code>/adjust #12 currency khr</code>\n" +
          "<code>/adjust #12 type transfer</code> (payment / refund / reversal / transfer)\n" +
          "<code>/adjust #12 date 2026-12-19 14:30</code>\n<code>/adjust #12 void duplicate</code> · <code>/adjust #12 restore</code>\n" +
          "<code>/adjust #12 note any text</code>\n\nEvery change is kept in the transaction's history.",
        HTML,
      );
      return;
    }
    const t = await repo.getTransaction(shop.id, id);
    if (!t) return void (await ctx.reply(`Transaction #${id} was not found.`));

    if (args.length === 1) {
      await ctx.reply(formatTransactionDetails(t, await repo.auditLogFor(t.id), { fullNames: isPrivate(ctx) }), {
        ...HTML,
        reply_markup: adjustKeyboard(shop.id, t),
      });
      return;
    }

    const field = args[1]!.toLowerCase();
    const rest = args.slice(2);
    const change = parseChange(field, rest, t, todayDate());
    if ("error" in change) return void (await ctx.reply(change.error, HTML));
    await applyChange(ctx, deps, shop, t, change.changes, field, change.reason);
  });

  bot.callbackQuery(/^adj:(\d+):(\d+):(void|restore|transfer|payment)$/, async (ctx) => {
    const shopId = Number(ctx.match[1]);
    if (!(await authorizeCallback(ctx, deps, shopId))) return;
    const shop = await repo.getShop(shopId);
    const t = shop ? await repo.getTransaction(shopId, Number(ctx.match[2])) : undefined;
    if (!shop || !t) return void (await ctx.answerCallbackQuery({ text: "Not found" }));
    const action = ctx.match[3]!;
    const changes: TransactionChanges =
      action === "void" ? { status: "VOIDED" } : action === "restore" ? { status: "SUCCESS" } : { type: action === "transfer" ? "TRANSFER" : "PAYMENT" };
    await ctx.answerCallbackQuery();
    await applyChange(ctx, deps, shop, t, changes, action, "via button");
  });

  // --------------------------------------------------------------- /review
  bot.command("review", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (shop) await sendReviewItem(ctx, deps, shop, false);
  });

  bot.callbackQuery(/^rev:(\d+):(\d+):(dismiss|added)$/, async (ctx) => {
    const shopId = Number(ctx.match[1]);
    if (!(await authorizeCallback(ctx, deps, shopId))) return;
    const shop = await repo.getShop(shopId);
    if (!shop) return void (await ctx.answerCallbackQuery());
    const note = ctx.match[3] === "added" ? "recorded manually" : "not income";
    await repo.resolveUnrecognized(shopId, Number(ctx.match[2]), ctx.from.id, note);
    await ctx.answerCallbackQuery({ text: "Done" });
    await sendReviewItem(ctx, deps, shop, true);
  });

  // ------------------------------------------------------------- /settings
  bot.command("settings", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    const args = tokens(commandArgs(ctx));
    if (args[0]?.toLowerCase() === "own" && (args[1] === "add" || args[1] === "remove")) {
      const name = args.slice(2).join(" ").toUpperCase().trim();
      if (!name) return void (await ctx.reply("Usage: <code>/settings own add NAME AS THE BANK SHOWS IT</code>", HTML));
      const current = (await loadSettings(repo, shop.id)).ownAccountNames;
      const next = args[1] === "add" ? [...new Set([...current, name])] : current.filter((n) => n !== name);
      await saveOptions(repo, shop.id, { ownAccountNames: next }, ctx.from!.id);
    }
    await sendSettings(ctx, deps, shop, false);
  });

  bot.callbackQuery(/^set:(\d+):(weekly|monthly)$/, async (ctx) => {
    const shopId = Number(ctx.match[1]);
    if (!(await authorizeCallback(ctx, deps, shopId))) return;
    const shop = await repo.getShop(shopId);
    if (!shop) return void (await ctx.answerCallbackQuery());
    const settings = await loadSettings(repo, shopId);
    const option = ctx.match[2] === "weekly" ? { weeklyReport: !settings.weeklyReport } : { monthlyReport: !settings.monthlyReport };
    await saveOptions(repo, shopId, option, ctx.from.id);
    await ctx.answerCallbackQuery({ text: "Saved" });
    await sendSettings(ctx, deps, shop, true);
  });
}

function snapshot(t: Transaction) {
  return { bank: t.bank, type: t.type, status: t.status, currency: t.currency, amountMinor: t.amountMinor, transactionAt: t.transactionAt, note: t.note };
}

function adjustKeyboard(shopId: number, t: Transaction): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  if (t.status === "VOIDED") keyboard.text("♻️ Restore", `adj:${shopId}:${t.id}:restore`);
  else keyboard.text("🗑 Void", `adj:${shopId}:${t.id}:void`);
  if (t.type === "PAYMENT") keyboard.text("🔁 Own transfer", `adj:${shopId}:${t.id}:transfer`);
  if (t.type === "TRANSFER") keyboard.text("✅ It's a payment", `adj:${shopId}:${t.id}:payment`);
  return keyboard;
}

type ParsedChange = { changes: TransactionChanges; reason: string | null } | { error: string };

function parseChange(field: string, rest: string[], t: Transaction, todayDate: string): ParsedChange {
  const reasonFrom = (index: number) => rest.slice(index).join(" ") || null;
  switch (field) {
    case "amount": {
      const money = rest[0] ? parseMoney(rest[0]) : undefined;
      if (!money) return { error: "Usage: <code>/adjust #12 amount 15.00 reason</code>" };
      if (money.currency && money.currency !== t.currency) return { error: "To change the currency, use <code>/adjust #12 currency khr</code> first." };
      return { changes: { amountMinor: money.amountMinor }, reason: reasonFrom(1) };
    }
    case "currency": {
      const currency = rest[0] ? parseCurrency(rest[0]) : undefined;
      return currency ? { changes: { currency }, reason: reasonFrom(1) } : { error: "Usage: <code>/adjust #12 currency usd</code> (or khr)" };
    }
    case "type": {
      const type = rest[0] ? parseType(rest[0]) : undefined;
      return type ? { changes: { type }, reason: reasonFrom(1) } : { error: "Usage: <code>/adjust #12 type payment</code> (payment, refund, reversal or transfer)" };
    }
    case "date": {
      const date = rest[0] ? parseDate(rest[0], todayDate) : undefined;
      const time = rest[1] && /^\d{1,2}:\d{2}$/.test(rest[1]) ? rest[1] : undefined;
      const current = shopTimeParts(t.transactionAt);
      const [h, m] = (time ?? current.time).split(":").map(Number);
      const [y, mo, d] = (date ?? "").split("-").map(Number);
      const at = date ? shopTimeToUtc(y!, mo!, d!, h!, m!) : undefined;
      if (!at || date! > todayDate) return { error: "Usage: <code>/adjust #12 date 2026-12-19 14:30</code> (not in the future)" };
      return { changes: { transactionAt: at.toISOString() }, reason: reasonFrom(time ? 2 : 1) };
    }
    case "void":
      return t.status === "VOIDED" ? { error: "It is already voided." } : { changes: { status: "VOIDED" }, reason: reasonFrom(0) };
    case "restore":
      return t.status !== "VOIDED" ? { error: "Only a voided transaction can be restored." } : { changes: { status: "SUCCESS" }, reason: reasonFrom(0) };
    case "note":
      return { changes: { note: rest.join(" ") || null }, reason: null };
    default:
      return { error: "I can change: amount, currency, type, date, void, restore, note. See <code>/adjust</code>." };
  }
}

async function applyChange(
  ctx: Context,
  deps: BotDeps,
  shop: Shop,
  t: Transaction,
  changes: TransactionChanges,
  action: string,
  reason: string | null,
): Promise<void> {
  const result = await deps.repo.updateTransaction(shop.id, t.id, changes, { userId: ctx.from!.id, action, reason });
  if (!result) return;
  if (result.before === result.after) {
    await ctx.reply(`Nothing changed on #${t.id}.`);
    return;
  }
  log.info("transaction_adjusted", { shopId: shop.id, id: t.id, action, by: ctx.from!.id });
  await ctx.reply(
    `✏️ <b>#${t.id} updated</b>${reason ? ` (${escapeHtml(reason)})` : ""}\n\n` +
      `<b>Before</b>\n${formatTransactionLine(result.before, { fullNames: isPrivate(ctx) })}\n\n` +
      `<b>After</b>\n${formatTransactionLine(result.after, { fullNames: isPrivate(ctx) })}`,
    { ...HTML, reply_markup: adjustKeyboard(shop.id, result.after) },
  );
}

async function sendReviewItem(ctx: Context, deps: BotDeps, shop: Shop, edit: boolean): Promise<void> {
  const { items, total } = await deps.repo.listOpenUnrecognized(shop.id, 1);
  const item = items[0];
  let text: string;
  let keyboard: InlineKeyboard | undefined;
  if (!item) {
    text = `✅ Nothing to review for 🏪 ${escapeHtml(shop.name)}. Every notification was counted.`;
  } else {
    const when = shopTimeParts(item.receivedAt);
    text =
      `🔎 <b>Review</b> (${total} waiting) · 🏪 ${escapeHtml(shop.name)}\n` +
      `${item.bank ?? "?"} · ${when.date} ${when.time}\nReason: ${escapeHtml(item.reason)}\n\n` +
      `<blockquote>${escapeHtml(item.text.slice(0, 600))}</blockquote>\n\n` +
      "This was <b>not counted</b>. If it is income, record it with /add (e.g. <code>/add 19000 khr aba</code>), " +
      "then tap <b>Added manually</b>. Otherwise tap <b>Not income</b>.";
    keyboard = new InlineKeyboard()
      .text("➕ Added manually", `rev:${shop.id}:${item.id}:added`)
      .text("🚫 Not income", `rev:${shop.id}:${item.id}:dismiss`);
  }
  const options = { ...HTML, ...(keyboard ? { reply_markup: keyboard } : {}) };
  if (edit) await ctx.editMessageText(text, options);
  else await ctx.reply(text, options);
}

async function sendSettings(ctx: Context, deps: BotDeps, shop: Shop, edit: boolean): Promise<void> {
  const s = await loadSettings(deps.repo, shop.id);
  const onOff = (v: boolean) => (v ? "✅ on" : "⬜ off");
  const text =
    `⚙️ <b>Settings</b> · 🏪 ${escapeHtml(shop.name)}\n\n` +
    `Reports go to: ${s.groups.REPORT !== undefined ? "📊 the report group" : "shop owners privately (no report group connected)"}\n` +
    "Daily report at 11:59 PM: ✅ always on\n" +
    `Weekly report (Sunday 11:59 PM): ${onOff(s.weeklyReport)}\n` +
    `Monthly report (last day, 11:59 PM): ${onOff(s.monthlyReport)}\n\n` +
    "<b>Your own accounts</b> (money from these names is a transfer, not income):\n" +
    (s.ownAccountNames.length > 0 ? s.ownAccountNames.map((n) => `• ${escapeHtml(n)}`).join("\n") : "none") +
    "\n\nAdd: <code>/settings own add NAME</code>\nRemove: <code>/settings own remove NAME</code>";
  const keyboard = new InlineKeyboard()
    .text(`Weekly: ${s.weeklyReport ? "on" : "off"}`, `set:${shop.id}:weekly`)
    .text(`Monthly: ${s.monthlyReport ? "on" : "off"}`, `set:${shop.id}:monthly`);
  if (edit) await ctx.editMessageText(text, { ...HTML, reply_markup: keyboard });
  else await ctx.reply(text, { ...HTML, reply_markup: keyboard });
}
