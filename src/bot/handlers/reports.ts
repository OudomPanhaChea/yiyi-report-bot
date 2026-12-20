import { InlineKeyboard, type Bot, type Context } from "grammy";
import { buildReport, figuresFrom, paymentCount } from "../../services/report.service.ts";
import {
  addDays,
  daysInclusive,
  isValidDate,
  longDate,
  periodFor,
  shiftPeriod,
  today,
  type Period,
  type PeriodKind,
} from "../../shared/period.ts";
import type { Bank, Shop } from "../../shared/types.ts";
import { escapeHtml } from "../../shared/utils.ts";
import { parseBank, tokens } from "../commands/args.ts";
import { authorizeCallback, commandArgs, HTML, isPrivate, resolveShop, type BotDeps } from "../context.ts";
import { formatTransactionLine } from "../formatters/transaction.formatter.ts";
import { exampleDates } from "../commands/list.ts";
import { moneyNonZero, plural } from "../formatters/money.ts";
import { formatReport, reportCallback, reportKeyboard } from "../formatters/report.formatter.ts";
import { catchUpReviews } from "./notifications.ts";

const MAX_RANGE_DAYS = 366;

/** Report commands. Owner-only: anyone else gets no answer (see resolveShop). */
export function registerReportHandlers(bot: Bot, deps: BotDeps): void {
  const { repo } = deps;
  const todayDate = () => today(deps.now());

  async function sendReport(ctx: Context, shop: Shop, period: Period, bank: Bank | undefined, edit = false): Promise<void> {
    await catchUpReviews(ctx.api, repo, shop.id);
    const report = await buildReport(repo, shop.id, period, bank, todayDate());
    const keyboard = reportKeyboard(report, shop.id, todayDate());
    const options = { ...HTML, ...(keyboard ? { reply_markup: keyboard } : {}) };
    if (edit) await ctx.editMessageText(formatReport(report), options).catch(ignoreNotModified);
    else await ctx.reply(formatReport(report), options);
  }

  const simple: [string, () => Period, Bank | undefined][] = [
    ["today", () => periodFor("day", todayDate()), undefined],
    ["yesterday", () => periodFor("day", addDays(todayDate(), -1)), undefined],
    ["week", () => periodFor("week", todayDate()), undefined],
    ["month", () => periodFor("month", todayDate()), undefined],
    ["year", () => periodFor("year", todayDate()), undefined],
    ["aba", () => periodFor("day", todayDate()), "ABA"],
    ["acleda", () => periodFor("day", todayDate()), "ACLEDA"],
  ];
  for (const [command, period, bank] of simple) {
    bot.command(command, async (ctx) => {
      const shop = await resolveShop(ctx, deps);
      if (shop) await sendReport(ctx, shop, period(), bank);
    });
  }

  bot.callbackQuery(/^r:(\d+):(day|week|month|year):(\d{4}-\d{2}-\d{2}):(ALL|ABA|ACLEDA)$/, async (ctx) => {
    const shopId = Number(ctx.match[1]);
    if (!(await authorizeCallback(ctx, deps, shopId))) return;
    const shop = await repo.getShop(shopId);
    await ctx.answerCallbackQuery();
    if (!shop || !isValidDate(ctx.match[3]!)) return;
    const period = periodFor(ctx.match[2] as Exclude<PeriodKind, "range">, ctx.match[3]!);
    if (period.from > todayDate()) return;
    const bank = ctx.match[4] === "ALL" ? undefined : (ctx.match[4] as Bank);
    await sendReport(ctx, shop, period, bank, true);
  });

  bot.command("report", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    const args = commandArgs(ctx);
    if (!args) {
      await ctx.reply(`📊 <b>Reports</b> · ${escapeHtml(shop.name)}\nChoose a period, or type one:\n${reportExamples("report", todayDate())}`, {
        ...HTML,
        reply_markup: reportMenu(shop.id, todayDate()),
      });
      return;
    }
    const parsed = parseReportArgs(args, todayDate());
    if ("error" in parsed) {
      await ctx.reply(`⚠️ ${parsed.error}\n\n${reportExamples("report", todayDate())}`, HTML);
      return;
    }
    await sendReport(ctx, shop, parsed.period, parsed.bank);
  });

  bot.command("summary", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    await catchUpReviews(ctx.api, repo, shop.id);
    const now = todayDate();
    const lines = [`📈 <b>Summary</b>`, `${escapeHtml(shop.name)} · ${longDate(now)}`, ""];
    for (const [label, kind] of [["Today", "day"], ["This week", "week"], ["This month", "month"], ["This year", "year"]] as const) {
      const period = periodFor(kind, now);
      const f = figuresFrom(await repo.totals({ shopId: shop.id, from: period.from, to: now }));
      const count = paymentCount(f);
      lines.push(`<b>${label}</b> · ${plural(count, "payment")}`, moneyNonZero(f.net, "No income yet"), "");
    }
    const open = (await repo.listOpenUnrecognized(shop.id, 1)).total;
    lines.push("<i>Net income, after refunds.</i>");
    if (open > 0) lines.push("", `⚠️ ${plural(open, "notification")} not counted yet · /review`);
    await ctx.reply(lines.join("\n"), { ...HTML, reply_markup: reportMenu(shop.id, now) });
  });

  bot.command("transactions", async (ctx) => {
    const shop = await resolveShop(ctx, deps);
    if (!shop) return;
    let limit = 10;
    let bank: Bank | undefined;
    for (const token of tokens(commandArgs(ctx))) {
      if (/^\d{1,3}$/.test(token)) limit = Math.min(50, Math.max(1, Number(token)));
      bank = parseBank(token) ?? bank;
    }
    const list = await repo.listTransactions({ shopId: shop.id, from: "2000-01-01", to: todayDate(), ...(bank ? { bank } : {}), order: "desc", limit });
    if (list.length === 0) {
      await ctx.reply(bank ? `No ${bank} transactions yet.` : "No transactions yet.");
      return;
    }
    const fullNames = isPrivate(ctx);
    await ctx.reply(
      `🧾 <b>Latest transactions</b>${bank ? ` · ${bank} only` : ""}\n${escapeHtml(shop.name)} · last ${list.length}\n\n` +
        list.map((t) => formatTransactionLine(t, { fullNames })).join("\n\n") +
        "\n\n<i>To see or fix one, send /adjust #number</i>",
      HTML,
    );
  });
}

function reportMenu(shopId: number, todayDate: string): InlineKeyboard {
  const day = periodFor("day", todayDate);
  const week = periodFor("week", todayDate);
  const month = periodFor("month", todayDate);
  return new InlineKeyboard()
    .text("Today", reportCallback(shopId, day, undefined))
    .text("Yesterday", reportCallback(shopId, shiftPeriod(day, -1), undefined))
    .row()
    .text("This week", reportCallback(shopId, week, undefined))
    .text("Last week", reportCallback(shopId, shiftPeriod(week, -1), undefined))
    .row()
    .text("This month", reportCallback(shopId, month, undefined))
    .text("Last month", reportCallback(shopId, shiftPeriod(month, -1), undefined))
    .row()
    .text("This year", reportCallback(shopId, periodFor("year", todayDate), undefined))
    .text("Last year", reportCallback(shopId, shiftPeriod(periodFor("year", todayDate), -1), undefined));
}

/** The examples shown under the /report and /export menus, built from today's date. */
export function reportExamples(command: "report" | "export", todayDate: string): string {
  const ex = exampleDates(todayDate);
  return [
    `<code>/${command} ${ex.day}</code> – one day`,
    `<code>/${command} ${ex.month}</code> – a month`,
    `<code>/${command} ${ex.year}</code> – a year`,
    `<code>/${command} ${ex.rangeFrom} ${ex.rangeTo} aba</code> – any dates, one bank`,
  ].join("\n");
}

/** "2026-12-05" · "2026-12" · "2026" · "2026-12-01 2026-12-15" · "yesterday", each optionally with "aba"/"acleda". */
export function parseReportArgs(args: string, todayDate: string): { period: Period; bank: Bank | undefined } | { error: string } {
  let bank: Bank | undefined;
  const dates: string[] = [];
  let period: Period | undefined;
  for (const token of tokens(args.toLowerCase())) {
    const b = parseBank(token);
    if (b) bank = b;
    else if (isValidDate(token)) dates.push(token);
    else if (/^\d{4}-\d{2}$/.test(token) && isValidDate(`${token}-01`)) period = periodFor("month", `${token}-01`);
    else if (/^\d{4}$/.test(token)) period = periodFor("year", `${token}-01-01`);
    else if (token === "today") period = periodFor("day", todayDate);
    else if (token === "yesterday") period = periodFor("day", addDays(todayDate, -1));
    else if (token === "week" || token === "month" || token === "year") period = periodFor(token, todayDate);
    else return { error: `I don't understand "${escapeHtml(token)}".` };
  }
  if (dates.length === 1) period = periodFor("day", dates[0]!);
  if (dates.length === 2) {
    const [from, to] = dates[0]! <= dates[1]! ? [dates[0]!, dates[1]!] : [dates[1]!, dates[0]!];
    if (daysInclusive(from, to) > MAX_RANGE_DAYS) return { error: `A date range can be at most ${MAX_RANGE_DAYS} days.` };
    period = { kind: "range", from, to };
  }
  if (dates.length > 2) return { error: "Give at most two dates." };
  if (!period) return { error: "Please give a date, month or year." };
  if (period.from > todayDate) return { error: "That period is in the future." };
  return { period, bank };
}

function ignoreNotModified(error: unknown): void {
  if (error instanceof Error && error.message.includes("message is not modified")) return;
  throw error;
}
