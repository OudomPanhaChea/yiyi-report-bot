import { InlineKeyboard, InputFile, type Bot, type Context } from "grammy";
import { buildExport, describePeriod, MAX_EXPORT_ROWS } from "../../services/export.service.ts";
import { daysInclusive, isValidDate, minDate, periodFor, shiftPeriod, today, type Period, type PeriodKind } from "../../shared/period.ts";
import type { Bank, Shop } from "../../shared/types.ts";
import { escapeHtml, log } from "../../shared/utils.ts";
import { authorizeCallback, bestEffort, commandArgs, HTML, isPrivate, resolveShop, type BotDeps } from "../context.ts";
import { moneyInline } from "../formatters/money.ts";
import { exportCallback } from "../formatters/report.formatter.ts";
import { parseReportArgs } from "./reports.ts";

const EXAMPLES =
  "<code>/export 2026-12-20</code> (one day)\n<code>/export 2026-11</code> (a month)\n<code>/export 2026</code> (a year)\n" +
  "<code>/export 2026-12-01 2026-12-15 aba</code> (any dates, one bank)";

/** /export: the income report as an Excel file. Owner-only, like every report. */
export function registerExportHandlers(bot: Bot, deps: BotDeps): void {
  const todayDate = () => today(deps.now());

  bot.command("export", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    const args = commandArgs(ctx);
    if (!args) {
      await ctx.reply(`📥 <b>Excel export</b> · 🏪 ${escapeHtml(shop.name)}\nWhich period? Or type:\n${EXAMPLES}`, {
        ...HTML,
        reply_markup: exportMenu(shop.id, todayDate()),
      });
      return;
    }
    const parsed = parseReportArgs(args, todayDate());
    if ("error" in parsed) {
      await ctx.reply(`${parsed.error}\n\n${EXAMPLES}`, HTML);
      return;
    }
    await startExport(ctx, deps, shop, parsed.period, parsed.bank);
  });

  bot.callbackQuery(/^x:(\d+):(day|week|month|year|range):(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2}):(ALL|ABA|ACLEDA)$/, async (ctx) => {
    const shopId = Number(ctx.match[1]);
    if (!(await authorizeCallback(ctx, deps, shopId))) return;
    const shop = await deps.repo.getShop(shopId);
    const period = shop ? periodFromButton(ctx.match[2] as PeriodKind, ctx.match[3]!, ctx.match[4]!, todayDate()) : undefined;
    if (!shop || !period) return void (await ctx.answerCallbackQuery());
    await ctx.answerCallbackQuery({ text: "Preparing your Excel file…" });
    const bank = ctx.match[5] === "ALL" ? undefined : (ctx.match[5] as Bank);
    await startExport(ctx, deps, shop, period, bank);
  });
}

function periodFromButton(kind: PeriodKind, from: string, to: string, todayDate: string): Period | undefined {
  if (!isValidDate(from) || !isValidDate(to) || from > to || from > todayDate || daysInclusive(from, to) > 366) return undefined;
  if (kind === "range") return { kind, from, to };
  const period = periodFor(kind, from);
  return period.from === from && period.to === to ? period : undefined;
}

/**
 * Says "preparing", then builds and sends the file in the background (see BotDeps.defer):
 * a slow or failed export never makes Telegram re-send the update.
 */
async function startExport(ctx: Context, deps: BotDeps, shop: Shop, period: Period, bank: Bank | undefined): Promise<void> {
  const chatId = ctx.chat?.id;
  if (chatId === undefined) return;
  const todayDate = today(deps.now());
  const periodText = describePeriod(period, minDate(period.to, todayDate), bank);
  const fullNames = isPrivate(ctx);
  const api = ctx.api;
  const waiting = await ctx.reply(`⏳ Preparing your Excel file…\n🏪 ${escapeHtml(shop.name)} · ${escapeHtml(periodText)}`, HTML);
  const finish = (text: string) => bestEffort("export_notice", () => api.editMessageText(chatId, waiting.message_id, text, HTML));

  deps.defer("export", async () => {
    let result: Awaited<ReturnType<typeof buildExport>>;
    try {
      result = await buildExport(deps.repo, { shop, period, bank, todayDate, now: deps.now(), fullNames });
    } catch (error) {
      await finish("Sorry, the Excel file could not be made. Please try again, or export a shorter period.");
      throw error;
    }
    if (result.kind === "empty") return void (await finish(`No transactions in ${escapeHtml(periodText)}, so there is nothing to export.`));
    if (result.kind === "too_big") {
      return void (await finish(`That period has more than ${MAX_EXPORT_ROWS.toLocaleString("en-US")} transactions. Please export a shorter period.`));
    }
    const count = result.transactionCount;
    await api.sendDocument(chatId, new InputFile(result.bytes, result.filename), {
      caption:
        `📥 <b>Income report</b> · 🏪 ${escapeHtml(shop.name)}\n${escapeHtml(periodText)}\n` +
        `Net income: ${moneyInline(result.net)}\n${count} transaction${count === 1 ? "" : "s"}` +
        (fullNames ? "" : "\n<i>Customer names are shortened in groups.</i>"),
      ...HTML,
    });
    log.info("export_sent", { shopId: shop.id, kind: period.kind, rows: count, bytes: result.bytes.length });
    await bestEffort("delete_waiting", () => api.deleteMessage(chatId, waiting.message_id));
  });
}

function exportMenu(shopId: number, todayDate: string): InlineKeyboard {
  const day = periodFor("day", todayDate);
  const week = periodFor("week", todayDate);
  const month = periodFor("month", todayDate);
  const year = periodFor("year", todayDate);
  const button = (period: Period) => exportCallback(shopId, period, undefined);
  return new InlineKeyboard()
    .text("Today", button(day))
    .text("Yesterday", button(shiftPeriod(day, -1)))
    .row()
    .text("This week", button(week))
    .text("Last week", button(shiftPeriod(week, -1)))
    .row()
    .text("This month", button(month))
    .text("Last month", button(shiftPeriod(month, -1)))
    .row()
    .text("This year", button(year))
    .text("Last year", button(shiftPeriod(year, -1)));
}
