import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CRONS_UTC, dueReports, reportDateFor, runScheduledReports, SCHEDULE_LOCAL_TIMES } from "../src/scheduled.ts";
import { VERIFIED_ABA_KHR } from "./parsers/fixtures.ts";
import { ABA_BOT, ABA_GROUP, createHarness, groupMessage, OWNER, REPORT_GROUP, SHOP } from "./telegram/harness.ts";

// Sunday 20 December 2026, 23:59 in Phnom Penh, and the two retries after midnight.
const AT_2359 = new Date("2026-12-20T16:59:00Z");
const AT_0015 = new Date("2026-12-20T17:15:00Z");
const AT_0045 = new Date("2026-12-20T17:45:00Z");

describe("schedule", () => {
  it("knows which day a run reports on", () => {
    expect(reportDateFor(AT_2359)).toBe("2026-12-20");
    expect(reportDateFor(AT_0015)).toBe("2026-12-20"); // already the 21st locally: retry for the 20th
    expect(reportDateFor(new Date("2026-12-20T08:00:00Z"))).toBeUndefined(); // 3 PM: not a report time
  });

  it("daily always; weekly on Sundays and monthly on the last day, when switched on", () => {
    const kinds = (date: string, weeklyReport: boolean, monthlyReport: boolean) => dueReports(date, { weeklyReport, monthlyReport }).map((r) => r.kind);
    expect(kinds("2026-12-20", false, false)).toEqual(["DAILY"]);
    expect(kinds("2026-12-20", true, true)).toEqual(["DAILY", "WEEKLY"]); // Sunday
    expect(kinds("2026-12-31", true, true)).toEqual(["DAILY", "MONTHLY"]); // Thursday, last day
    expect(kinds("2027-02-28", true, true)).toEqual(["DAILY", "WEEKLY", "MONTHLY"]); // Sunday and last day
    expect(dueReports("2026-12-20", { weeklyReport: true, monthlyReport: false })[1]?.period).toEqual({ kind: "week", from: "2026-12-14", to: "2026-12-20" });
  });

  it("the Cloudflare cron triggers match the Phnom Penh schedule", () => {
    const wrangler = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(JSON.parse(wrangler).triggers.crons).toEqual([...CRONS_UTC]);
    const utcTimes = CRONS_UTC.flatMap((cron) => {
      const [minutes, hour] = cron.split(" ");
      return minutes!.split(",").map((m) => `${hour!.padStart(2, "0")}:${m.padStart(2, "0")}`);
    });
    const toLocal = (t: string) => {
      const [h, m] = t.split(":").map(Number);
      return `${String((h! + 7) % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    };
    expect(utcTimes.map(toLocal)).toEqual([...SCHEDULE_LOCAL_TIMES]);
  });
});

describe("runScheduledReports", () => {
  async function shopWithPayment() {
    const h = createHarness();
    await h.connectGroups();
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: ABA_BOT, isBot: true, text: VERIFIED_ABA_KHR }));
    h.calls.length = 0;
    return h;
  }
  const reportsSent = (h: ReturnType<typeof createHarness>) => h.callsTo("sendMessage").map((c) => ({ chat: c.payload.chat_id, text: String(c.payload.text) }));

  it("sends the daily report to the report group at 23:59, once", async () => {
    const h = await shopWithPayment();
    const first = await runScheduledReports(h.runtime(AT_2359), AT_2359);
    expect(first).toEqual({ reportDate: "2026-12-20", sent: 1, alreadyDone: 0, failed: 0 });
    const [report] = reportsSent(h);
    expect(report?.chat).toBe(REPORT_GROUP);
    expect(report?.text).toContain("DAILY SHOP INCOME</b>\nSunday, 20 December 2026");
    expect(report?.text).toContain("KHR 19,000");
    expect(h.callsTo("sendMessage")[0]?.payload.reply_markup).toBeDefined(); // ◀ / Excel buttons

    // The retries after midnight find nothing left to do.
    expect(await runScheduledReports(h.runtime(AT_0015), AT_0015)).toMatchObject({ sent: 0, alreadyDone: 1 });
    expect(await runScheduledReports(h.runtime(AT_0045), AT_0045)).toMatchObject({ sent: 0, alreadyDone: 1 });
    expect(h.callsTo("sendMessage")).toHaveLength(1);
  });

  it("skips shops that never connected a bank group (shop #2)", async () => {
    const h = await shopWithPayment();
    await runScheduledReports(h.runtime(AT_2359), AT_2359);
    expect((await h.repo.listDeliveries(2))).toEqual([]);
  });

  it("adds the weekly report on Sunday when it is switched on", async () => {
    const h = await shopWithPayment();
    await h.repo.saveSettings(SHOP, { "report.weekly": "true" }, OWNER, "test");
    await runScheduledReports(h.runtime(AT_2359), AT_2359);
    expect(reportsSent(h).map((r) => r.text.split("\n")[0])).toEqual(["📊 <b>DAILY SHOP INCOME</b>", "📊 <b>WEEKLY SHOP INCOME</b>"]);
  });

  it("without a report group, sends the report to the shop owners privately", async () => {
    const h = await shopWithPayment();
    await h.repo.saveSettings(SHOP, { "group.REPORT": null }, OWNER, "test");
    await runScheduledReports(h.runtime(AT_2359), AT_2359);
    expect(reportsSent(h).map((r) => r.chat)).toEqual([OWNER]);
  });

  it("if the bot was removed from the report group, sends it to the owners with a note", async () => {
    const h = await shopWithPayment();
    h.state.blockedChats.add(REPORT_GROUP);
    const summary = await runScheduledReports(h.runtime(AT_2359), AT_2359);
    expect(summary).toMatchObject({ sent: 1, failed: 1 });
    const delivered = h.calls.filter((c) => c.method === "sendMessage" && !h.state.blockedChats.has(Number(c.payload.chat_id)));
    expect(delivered.map((c) => c.payload.chat_id)).toEqual([OWNER]);
    expect(String(delivered[0]?.payload.text)).toContain("couldn't post in the report group");
  });

  it("retries a failed report on the next run, and gives up after 3 attempts", async () => {
    const h = await shopWithPayment();
    h.state.failMethods.add("sendMessage");
    expect(await runScheduledReports(h.runtime(AT_2359), AT_2359)).toMatchObject({ sent: 0, failed: 1 });
    h.state.failMethods.clear();
    expect(await runScheduledReports(h.runtime(AT_0015), AT_0015)).toMatchObject({ sent: 1 });
    expect((await h.repo.listDeliveries(SHOP))[0]).toMatchObject({ status: "SENT", attempts: 2, lastError: null });

    const g = await shopWithPayment();
    g.state.failMethods.add("sendMessage");
    for (const at of [AT_2359, AT_0015, AT_0045]) await runScheduledReports(g.runtime(at), at);
    expect(await runScheduledReports(g.runtime(AT_0045), AT_0045)).toMatchObject({ failed: 0, alreadyDone: 1 });
    expect((await g.repo.listDeliveries(SHOP))[0]).toMatchObject({ status: "FAILED", attempts: 3 });
  });

  it("does nothing outside the nightly window", async () => {
    const h = await shopWithPayment();
    const at = new Date("2026-12-20T08:00:00Z");
    expect(await runScheduledReports(h.runtime(at), at)).toEqual({ reportDate: undefined, sent: 0, alreadyDone: 0, failed: 0 });
    expect(h.callsTo("sendMessage")).toHaveLength(0);
  });
});
