import { Api, GrammyError, type InlineKeyboard } from "grammy";
import { readConfig, type Runtime } from "./app.ts";
import { HTML } from "./bot/context.ts";
import { catchUpReviews } from "./bot/handlers/notifications.ts";
import { formatReport, reportKeyboard } from "./bot/formatters/report.formatter.ts";
import { Repository, type DeliveryKey, type ReportKind } from "./database/repository.ts";
import { buildReport } from "./services/report.service.ts";
import { loadSettings, type ShopSettings } from "./services/settings.service.ts";
import { ConfigError } from "./shared/config.ts";
import { addDays, periodFor, weekday, type Period } from "./shared/period.ts";
import { shopTimeParts } from "./shared/time.ts";
import type { Shop } from "./shared/types.ts";
import { log, safeErrorMessage } from "./shared/utils.ts";

/**
 * When the nightly reports run, in Phnom Penh time: at 23:59, then twice after midnight to
 * retry anything that failed. Reports already sent are never sent again.
 */
export const SCHEDULE_LOCAL_TIMES = ["23:59", "00:15", "00:45"] as const;

/** The same moments in UTC (Phnom Penh is UTC+7), as Cloudflare cron triggers in wrangler.jsonc. */
export const CRONS_UTC = ["59 16 * * *", "15,45 17 * * *"] as const;

/**
 * The business date a run at `at` reports on, or undefined outside the nightly window.
 * A run shortly after midnight is a retry for the day that just ended.
 */
export function reportDateFor(at: Date): string | undefined {
  const local = shopTimeParts(at);
  const [h, m] = local.time.split(":").map(Number);
  const minutes = h! * 60 + m!;
  if (minutes >= 23 * 60 + 50) return local.date;
  if (minutes < 2 * 60) return addDays(local.date, -1);
  return undefined;
}

/** Reports due for one shop on `date`: daily always, weekly on Sundays and monthly on the last day, if switched on. */
export function dueReports(date: string, settings: Pick<ShopSettings, "weeklyReport" | "monthlyReport">): { kind: ReportKind; period: Period }[] {
  const due: { kind: ReportKind; period: Period }[] = [{ kind: "DAILY", period: periodFor("day", date) }];
  if (settings.weeklyReport && weekday(date) === 0) due.push({ kind: "WEEKLY", period: periodFor("week", date) });
  if (settings.monthlyReport && addDays(date, 1).endsWith("-01")) due.push({ kind: "MONTHLY", period: periodFor("month", date) });
  return due;
}

export interface ScheduledRunSummary {
  reportDate: string | undefined;
  sent: number;
  alreadyDone: number;
  failed: number;
}

/** Sends every report due at `at`, to every shop. Safe to run any number of times. */
export async function runScheduledReports(runtime: Runtime, at: Date): Promise<ScheduledRunSummary> {
  const summary: ScheduledRunSummary = { reportDate: reportDateFor(at), sent: 0, alreadyDone: 0, failed: 0 };
  if (!summary.reportDate) return summary;
  const config = readConfig(runtime.env);
  if (config instanceof ConfigError) {
    log.error("config_invalid", { problems: config.problems.join("; ") });
    return summary;
  }
  const repo = new Repository(runtime.db, runtime.now ?? (() => new Date()));
  const api = new Api(config.botToken);
  if (runtime.telegram?.transformer) api.config.use(runtime.telegram.transformer);

  for (const shop of await repo.listShops()) {
    try {
      await sendShopReports(api, repo, shop, summary.reportDate, summary);
    } catch (error) {
      // e.g. the database was briefly unreachable: the next scheduled run retries.
      summary.failed += 1;
      log.error("scheduled_shop_failed", { shopId: shop.id, error: safeErrorMessage(error) });
    }
  }
  log.info("scheduled_reports_done", { ...summary });
  return summary;
}

async function sendShopReports(api: Api, repo: Repository, shop: Shop, date: string, summary: ScheduledRunSummary): Promise<void> {
  const settings = await loadSettings(repo, shop.id);
  // A shop that never connected a bank group has nothing to report yet.
  if (settings.groups.ABA === undefined && settings.groups.ACLEDA === undefined) return;
  await catchUpReviews(api, repo, shop.id);
  const owners = (await repo.listOwners(shop.id)).map((o) => o.userId);
  const reportGroup = settings.groups.REPORT;

  for (const { kind, period } of dueReports(date, settings)) {
    const report = await buildReport(repo, shop.id, period, undefined, date);
    const text = formatReport(report);
    const keyboard = reportKeyboard(report, shop.id, date);
    const send = (chatId: number, body: string) => deliver(api, repo, { shopId: shop.id, kind, periodFrom: period.from, chatId }, body, keyboard);

    let fallBack = reportGroup === undefined;
    if (reportGroup !== undefined) {
      const outcome = await send(reportGroup, text);
      count(summary, outcome);
      // Removed from the report group or not allowed to post: send it to the owners instead.
      fallBack = outcome === "blocked";
    }
    if (!fallBack) continue;
    const note = reportGroup !== undefined ? "⚠️ I couldn't post in the report group, so I'm sending the report here. Check that I'm still in the group and allowed to send messages.\n\n" : "";
    for (const ownerId of owners) count(summary, await send(ownerId, note + text));
  }
}

type Outcome = "sent" | "already_done" | "failed" | "blocked";

function count(summary: ScheduledRunSummary, outcome: Outcome): void {
  if (outcome === "sent") summary.sent += 1;
  else if (outcome === "already_done") summary.alreadyDone += 1;
  else summary.failed += 1;
}

async function deliver(api: Api, repo: Repository, key: DeliveryKey, text: string, keyboard: InlineKeyboard | undefined): Promise<Outcome> {
  if (!(await repo.claimDelivery(key))) return "already_done";
  try {
    const message = await api.sendMessage(key.chatId, text, { ...HTML, ...(keyboard ? { reply_markup: keyboard } : {}) });
    await repo.finishDelivery(key, { messageId: message.message_id });
    log.info("scheduled_report_sent", { shopId: key.shopId, kind: key.kind, period: key.periodFrom });
    return "sent";
  } catch (error) {
    const message = safeErrorMessage(error);
    await repo.finishDelivery(key, { error: message });
    log.warn("scheduled_report_failed", { shopId: key.shopId, kind: key.kind, period: key.periodFrom, error: message });
    return isPermanent(error) ? "blocked" : "failed";
  }
}

/** Telegram errors that retrying won't fix: the bot was removed, blocked, or can't post. */
function isPermanent(error: unknown): boolean {
  if (!(error instanceof GrammyError)) return false;
  return error.error_code === 403 || (error.error_code === 400 && /chat not found|not enough rights|have no rights/i.test(error.description));
}

/**
 * For the Node.js server: checks every 20 seconds and runs the reports at the scheduled
 * minutes. (On Cloudflare the cron triggers in wrangler.jsonc do this instead.)
 */
export function startNodeScheduler(run: (at: Date) => Promise<unknown>): () => void {
  let lastRun = "";
  const timer = setInterval(() => {
    const now = new Date();
    const local = shopTimeParts(now);
    const minute = `${local.date} ${local.time}`;
    if (minute === lastRun || !(SCHEDULE_LOCAL_TIMES as readonly string[]).includes(local.time)) return;
    lastRun = minute;
    run(now).catch((error: unknown) => log.error("scheduled_run_failed", { error: safeErrorMessage(error) }));
  }, 20_000);
  return () => clearInterval(timer);
}
