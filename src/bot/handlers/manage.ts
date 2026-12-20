import { InlineKeyboard, type Bot, type Context } from "grammy";
import type { TransactionChanges } from "../../database/repository.ts";
import { loadSettings, saveOptions } from "../../services/settings.service.ts";
import { today } from "../../shared/period.ts";
import { shopTimeParts, shopTimeToUtc } from "../../shared/time.ts";
import type { Shop, Transaction } from "../../shared/types.ts";
import { escapeHtml, log } from "../../shared/utils.ts";
import { parseCurrency, parseDate, parseId, parseManualEntry, parseMoney, parseType, tokens } from "../commands/args.ts";
import { ingestNotification } from "../../services/transaction.service.ts";
import { authorizeCallback, bestEffort, commandArgs, HTML, isPrivate, resolveShop, type BotDeps } from "../context.ts";
import { catchUpReviews } from "./notifications.ts";
import { exampleDates } from "../commands/list.ts";
import { money as showMoney } from "../formatters/money.ts";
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

  const undoKeyboard = (shopId: number, id: number) => new InlineKeyboard().text("Undo", `adj:${shopId}:${id}:void`);

  // ------------------------------------------------------------------ /add
  bot.command("add", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    const args = commandArgs(ctx);
    const parsed = parseManualEntry(args, todayDate());
    if (!args || !parsed.ok) {
      await ctx.reply(
        `${parsed.ok ? "" : `⚠️ ${parsed.error}\n\n`}<b>Add income</b>\n` +
          "Amount, currency and bank, then an optional date and note:\n" +
          "<code>/add 12.50 usd aba</code>\n<code>/add 19000 khr acleda yesterday paid late</code>\n" +
          `<code>/add $5 aba ${exampleDates(todayDate()).rangeFrom} cash</code>`,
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
    await ctx.reply(`✅ <b>Income added</b>\n\n${formatTransactionLine(t, { fullNames: true })}`, { ...HTML, reply_markup: undoKeyboard(shop.id, t.id) });
  });

  // --------------------------------------------------------------- /refund
  bot.command("refund", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    const args = tokens(commandArgs(ctx));
    const usage =
      "<b>Record a refund</b>\n<code>/refund #12</code> – full refund of #12\n" +
      "<code>/refund #12 5.00 wrong item</code> – part of it\n<code>/refund 5 usd aba</code> – without a transaction number";
    if (args.length === 0) return void (await ctx.reply(usage, HTML));

    const originalId = parseId(args[0]);
    let refund: { bank: Transaction["bank"]; currency: Transaction["currency"]; amountMinor: number; refundOf: number | null; date: string; note: string | null };

    if (originalId !== undefined) {
      const original = await repo.getTransaction(shop.id, originalId);
      if (!original) return void (await ctx.reply(`Transaction #${originalId} not found.`));
      if (original.type !== "PAYMENT" || original.status !== "SUCCESS") {
        return void (await ctx.reply(`#${originalId} isn't a counted payment, so it can't be refunded.`));
      }
      const remaining = original.amountMinor - (await repo.refundedAmount(shop.id, original.id));
      if (remaining <= 0) return void (await ctx.reply(`#${originalId} is already fully refunded.`));
      const money = args[1] ? parseMoney(args[1]) : undefined;
      if (money?.currency && money.currency !== original.currency) {
        return void (await ctx.reply(`#${originalId} was paid in ${original.currency}, so the refund must be in ${original.currency} too.`));
      }
      const amountMinor = money?.amountMinor ?? remaining;
      if (amountMinor > remaining) {
        return void (await ctx.reply(`Only ${showMoney(remaining, original.currency)} of #${originalId} can still be refunded.`));
      }
      refund = { bank: original.bank, currency: original.currency, amountMinor, refundOf: original.id, date: todayDate(), note: args.slice(money ? 2 : 1).join(" ") || null };
    } else {
      const parsed = parseManualEntry(args.join(" "), todayDate());
      if (!parsed.ok) return void (await ctx.reply(`⚠️ ${parsed.error}\n\n${usage}`, HTML));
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
    await ctx.reply(`✅ <b>Refund recorded</b>\nIt is subtracted from net income.\n\n${formatTransactionLine(t, { fullNames: true })}`, { ...HTML, reply_markup: undoKeyboard(shop.id, t.id) });
  });

  // --------------------------------------------------------------- /adjust
  bot.command("adjust", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    const args = tokens(commandArgs(ctx));
    const id = parseId(args[0]);
    if (id === undefined) {
      await ctx.reply(
        "<b>Fix a transaction</b>\n<code>/adjust #12</code> – show it, with quick buttons\n" +
          "<code>/adjust #12 amount 15.00 typo</code>\n<code>/adjust #12 currency khr</code>\n" +
          "<code>/adjust #12 type transfer</code> – payment, refund, reversal or transfer\n" +
          `<code>/adjust #12 date ${todayDate()} 14:30</code>\n<code>/adjust #12 void duplicate</code> · <code>/adjust #12 restore</code>\n` +
          "<code>/adjust #12 note any text</code>\n\nEvery change is saved in the transaction's history.",
        HTML,
      );
      return;
    }
    const t = await repo.getTransaction(shop.id, id);
    if (!t) return void (await ctx.reply(`Transaction #${id} not found.`));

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
    if (!shop || !t) return void (await ctx.answerCallbackQuery({ text: "Transaction not found" }));
    const action = ctx.match[3]!;
    const changes: TransactionChanges =
      action === "void" ? { status: "VOIDED" } : action === "restore" ? { status: "SUCCESS" } : { type: action === "transfer" ? "TRANSFER" : "PAYMENT" };
    await ctx.answerCallbackQuery();
    await applyChange(ctx, deps, shop, t, changes, action, "via button");
  });

  // --------------------------------------------------------------- /review
  bot.command("review", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    await catchUpReviews(ctx.api, repo, shop.id);
    await sendReviewItem(ctx, deps, shop, false);
  });

  // "count": record it from the message text. "added" (older buttons): the owner already used /add.
  bot.callbackQuery(/^rev:(\d+):(\d+):(dismiss|added|count)$/, async (ctx) => {
    const shopId = Number(ctx.match[1]);
    if (!(await authorizeCallback(ctx, deps, shopId))) return;
    const shop = await repo.getShop(shopId);
    if (!shop) return void (await ctx.answerCallbackQuery());
    const itemId = Number(ctx.match[2]);
    const action = ctx.match[3]!;

    if (action === "count") {
      const item = await repo.getUnrecognized(shopId, itemId);
      if (!item || item.status !== "OPEN") return void (await ctx.answerCallbackQuery({ text: "Already handled" }));
      if (!item.bank) {
        return void (await ctx.answerCallbackQuery({ text: "I don't know which bank this is from. Use /add to enter it.", show_alert: true }));
      }
      const outcome = await ingestNotification(
        repo,
        { shopId, bank: item.bank, chatId: item.chatId, messageId: item.messageId, text: item.text, receivedAt: new Date(item.receivedAt) },
        (await loadSettings(repo, shopId)).ownAccountNames,
        { confirmedByOwner: true },
      );
      if (outcome.kind === "unrecognized") {
        await ctx.answerCallbackQuery({ text: "I can't find an amount in this message. Use /add to enter it.", show_alert: true });
        return;
      }
      await repo.resolveUnrecognized(shopId, itemId, ctx.from.id, "counted by owner");
      if (outcome.kind === "recorded") {
        const t = outcome.transaction;
        await bestEffort("react", () => ctx.api.setMessageReaction(item.chatId, item.messageId, [{ type: "emoji", emoji: "👍" }]));
        await ctx.answerCallbackQuery({ text: `Counted: ${showMoney(t.amountMinor, t.currency)}` });
      } else {
        await ctx.answerCallbackQuery({ text: "It was already counted" });
      }
      await sendReviewItem(ctx, deps, shop, true);
      return;
    }

    await repo.resolveUnrecognized(shopId, itemId, ctx.from.id, action === "added" ? "recorded manually" : "not income");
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
      if (!name) return void (await ctx.reply("Write the name exactly as the bank shows it:\n<code>/settings own add NAME</code>", HTML));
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
    const [label, on] = "weeklyReport" in option ? ["Weekly report", option.weeklyReport] : ["Monthly report", option.monthlyReport];
    await ctx.answerCallbackQuery({ text: `${label} turned ${on ? "on" : "off"}` });
    await sendSettings(ctx, deps, shop, true);
  });
}

function snapshot(t: Transaction) {
  return { bank: t.bank, type: t.type, status: t.status, currency: t.currency, amountMinor: t.amountMinor, transactionAt: t.transactionAt, note: t.note };
}

function adjustKeyboard(shopId: number, t: Transaction): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  if (t.status === "VOIDED") keyboard.text("Restore", `adj:${shopId}:${t.id}:restore`);
  else keyboard.text("Void", `adj:${shopId}:${t.id}:void`);
  if (t.type === "PAYMENT") keyboard.text("Mark as own transfer", `adj:${shopId}:${t.id}:transfer`);
  if (t.type === "TRANSFER") keyboard.text("Mark as payment", `adj:${shopId}:${t.id}:payment`);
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
      return t.status === "VOIDED" ? { error: `#${t.id} is already voided.` } : { changes: { status: "VOIDED" }, reason: reasonFrom(0) };
    case "restore":
      return t.status !== "VOIDED" ? { error: "Only a voided transaction can be restored." } : { changes: { status: "SUCCESS" }, reason: reasonFrom(0) };
    case "note":
      return { changes: { note: rest.join(" ") || null }, reason: null };
    default:
      return { error: "I can change: amount, currency, type, date, void, restore or note. Send /adjust for examples." };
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
    await ctx.reply(`No change: #${t.id} already has that value.`);
    return;
  }
  log.info("transaction_adjusted", { shopId: shop.id, id: t.id, action, by: ctx.from!.id });
  await ctx.reply(
    `✏️ <b>#${t.id} updated</b>${reason && reason !== "via button" ? ` · ${escapeHtml(reason)}` : ""}\n\n` +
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
    text = `✅ <b>All clear</b>\nEvery notification for ${escapeHtml(shop.name)} was counted.`;
  } else {
    const when = shopTimeParts(item.receivedAt);
    text =
      `🔎 <b>Not counted</b> · ${total} waiting\n` +
      `${escapeHtml(shop.name)} · ${item.bank ?? "Unknown bank"} · ${when.date} ${when.time}\n` +
      `Reason: ${escapeHtml(item.reason)}\n\n` +
      `<blockquote expandable>${escapeHtml(item.text.slice(0, 600))}</blockquote>\n\n` +
      "Tap <b>Count it</b> to record this payment, or <b>Not income</b> to ignore it.";
    keyboard = new InlineKeyboard()
      .text("✅ Count it", `rev:${shop.id}:${item.id}:count`)
      .text("Not income", `rev:${shop.id}:${item.id}:dismiss`);
  }
  const options = { ...HTML, ...(keyboard ? { reply_markup: keyboard } : {}) };
  if (edit) await ctx.editMessageText(text, options);
  else await ctx.reply(text, options);
}

async function sendSettings(ctx: Context, deps: BotDeps, shop: Shop, edit: boolean): Promise<void> {
  const s = await loadSettings(deps.repo, shop.id);
  const onOff = (v: boolean) => (v ? "on" : "off");
  const text = [
    `⚙️ <b>Settings</b> · ${escapeHtml(shop.name)}`,
    "",
    "<b>Scheduled reports</b>",
    `Sent to: ${s.groups.REPORT !== undefined ? "the report group" : "shop owners, privately"}`,
    "Daily, 11:59 PM: always on",
    `Weekly, Sunday 11:59 PM: ${onOff(s.weeklyReport)}`,
    `Monthly, last day 11:59 PM: ${onOff(s.monthlyReport)}`,
    "",
    "<b>Own accounts</b>",
    "Money from these names is a transfer, not income.",
    ...(s.ownAccountNames.length > 0 ? s.ownAccountNames.map((n) => `• ${escapeHtml(n)}`) : ["<i>None yet</i>"]),
    "",
    "Add: <code>/settings own add NAME</code>",
    "Remove: <code>/settings own remove NAME</code>",
  ].join("\n");
  const check = (v: boolean) => (v ? "✅" : "⬜");
  const keyboard = new InlineKeyboard()
    .text(`${check(s.weeklyReport)} Weekly report`, `set:${shop.id}:weekly`)
    .row()
    .text(`${check(s.monthlyReport)} Monthly report`, `set:${shop.id}:monthly`);
  if (edit) await ctx.editMessageText(text, { ...HTML, reply_markup: keyboard });
  else await ctx.reply(text, { ...HTML, reply_markup: keyboard });
}
