import type { InputFile } from "grammy";
import { describe, expect, it } from "vitest";
import { VERIFIED_ABA_KHR } from "../parsers/fixtures.ts";
import {
  ABA_BOT,
  ABA_GROUP,
  buttonTap,
  createHarness,
  groupCommand,
  groupMessage,
  OTHER_OWNER,
  OWNER,
  privateMessage,
  REPORT_GROUP,
  SHOP,
  STRANGER,
} from "./harness.ts";

type Keyboard = { inline_keyboard: { text: string; callback_data: string }[][] };
const buttonsOf = (payload: Record<string, unknown> | undefined) =>
  ((payload?.reply_markup as Keyboard | undefined)?.inline_keyboard ?? []).flat().map((b) => b.callback_data);

async function withPayment() {
  const h = createHarness();
  await h.connectGroups();
  await h.send(groupMessage({ chatId: ABA_GROUP, fromId: ABA_BOT, isBot: true, text: VERIFIED_ABA_KHR }));
  h.calls.length = 0;
  return h;
}

describe("report commands are owner-only", () => {
  it("/today answers the shop owner, in private or in the shop's groups", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OWNER, text: "/today" }));
    expect(h.lastText()).toContain("Daily income");
    expect(h.lastText()).toContain("<b>ABA</b> · 1 payment\n៛19,000");
    await h.send(groupCommand(REPORT_GROUP, OWNER, "/today"));
    expect(h.callsTo("sendMessage").at(-1)?.payload.chat_id).toBe(REPORT_GROUP);
  });

  it("never answers strangers or owners of other shops in a shop's group", async () => {
    const h = await withPayment();
    await h.send(groupCommand(REPORT_GROUP, STRANGER, "/today"));
    await h.send(groupCommand(REPORT_GROUP, OTHER_OWNER, "/month"));
    await h.send(groupCommand(REPORT_GROUP, OTHER_OWNER, "/transactions"));
    expect(h.callsTo("sendMessage")).toHaveLength(0);
  });

  it("an owner of another shop only ever sees their own shop's numbers", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OTHER_OWNER, text: "/today" }));
    expect(h.lastText()).toContain("Other Shop");
    expect(h.lastText()).toContain("Net income</b>\n<b>$0.00</b>\n<b>៛0</b>");
  });

  it("navigation buttons move through time and switch bank", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OWNER, text: "/today" }));
    const buttons = buttonsOf(h.callsTo("sendMessage").at(-1)?.payload);
    expect(buttons).toContain("r:1:day:2026-12-19:ALL"); // ◀ yesterday
    expect(buttons).not.toContain("r:1:day:2026-12-21:ALL"); // no ▶ into the future
    expect(buttons).toContain("r:1:month:2026-12-01:ALL");
    expect(buttons).toContain("r:1:day:2026-12-20:ACLEDA");

    await h.send(buttonTap(OWNER, OWNER, "r:1:month:2026-12-01:ALL"));
    expect(h.callsTo("editMessageText").at(-1)?.payload.text).toContain("Monthly income");
  });

  it("report buttons can't be used to peek at another shop", async () => {
    const h = await withPayment();
    await h.send(buttonTap(OTHER_OWNER, OTHER_OWNER, "r:1:day:2026-12-20:ALL"));
    expect(h.callsTo("editMessageText")).toHaveLength(0);
    expect(h.callsTo("answerCallbackQuery")[0]?.payload).toMatchObject({ show_alert: true });
  });

  it("/aba, /week, /year, /summary, /report and /transactions work", async () => {
    const h = await withPayment();
    for (const [command, expected] of [
      ["/aba", "ABA only"],
      ["/week", "Weekly income"],
      ["/year", "By month"],
      ["/summary", "Summary"],
      ["/report 2026-12", "December 2026"],
      ["/report 2026-12-01 2026-12-20 acleda", "1 – 20 December 2026"],
      ["/report nonsense", "I don't understand"],
      ["/transactions", "#1"],
    ] as const) {
      await h.send(privateMessage({ fromId: OWNER, text: command }));
      expect(h.lastText(), command).toContain(expected);
    }
  });

  it("/transactions shows full customer names only in private chat", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OWNER, text: "/transactions" }));
    expect(h.lastText()).toContain("SOK DARA");
    await h.send(groupCommand(REPORT_GROUP, OWNER, "/transactions"));
    expect(h.lastText()).toContain("SOK D.");
    expect(h.lastText()).not.toContain("SOK DARA");
  });
});

describe("manual controls", () => {
  it("/add records income with an audit entry and an Undo button", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: OWNER, text: "/add 12.50 usd aba cash order" }));
    const [t] = await h.repo.listTransactions({ shopId: SHOP, from: "2026-12-20", to: "2026-12-20" });
    expect(t).toMatchObject({ source: "MANUAL", type: "PAYMENT", amountMinor: 1250, currency: "USD", note: "cash order", createdBy: OWNER });
    expect(buttonsOf(h.callsTo("sendMessage").at(-1)?.payload)).toEqual([`adj:1:${t!.id}:void`]);
    expect((await h.repo.auditLogFor(t!.id))[0]).toMatchObject({ action: "add", userId: OWNER });

    await h.send(buttonTap(OWNER, OWNER, `adj:1:${t!.id}:void`));
    expect((await h.repo.getTransaction(SHOP, t!.id))?.status).toBe("VOIDED");
  });

  it("/add without enough information explains how to use it", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: OWNER, text: "/add 12.50" }));
    expect(h.lastText()).toContain("Missing currency");
    expect(await h.transactionCount()).toBe(0);
  });

  it("/refund reduces net income and can't exceed what was paid", async () => {
    const h = await withPayment(); // #1 = KHR 19,000
    await h.send(privateMessage({ fromId: OWNER, text: "/refund #1 5000 wrong item" }));
    expect(h.lastText()).toContain("Refund recorded");
    await h.send(privateMessage({ fromId: OWNER, text: "/refund #1 $1" }));
    expect(h.lastText()).toContain("the refund must be in KHR");
    await h.send(privateMessage({ fromId: OWNER, text: "/refund #1 20000" }));
    expect(h.lastText()).toContain("Only ៛14,000 of #1");
    await h.send(privateMessage({ fromId: OWNER, text: "/refund #1" }));
    await h.send(privateMessage({ fromId: OWNER, text: "/refund #1" }));
    expect(h.lastText()).toContain("already fully refunded");

    await h.send(privateMessage({ fromId: OWNER, text: "/today" }));
    expect(h.lastText()).toContain("Refunds (2): −៛19,000");
    expect(h.lastText()).toContain("Net income</b>\n<b>$0.00</b>\n<b>៛0</b>");
  });

  it("/adjust corrects a transaction and keeps the history", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OWNER, text: "/adjust #1 amount 20000 bank typo" }));
    expect(h.lastText()).toContain("#1 updated");
    expect(h.lastText()).toContain("៛20,000");
    await h.send(privateMessage({ fromId: OWNER, text: "/adjust #1 type transfer" }));
    await h.send(privateMessage({ fromId: OWNER, text: "/adjust #1" }));
    expect(h.lastText()).toContain("History");
    expect(h.lastText()).toContain("bank typo");
    expect(buttonsOf(h.callsTo("sendMessage").at(-1)?.payload)).toEqual(["adj:1:1:void", "adj:1:1:payment"]);
    expect((await h.repo.auditLogFor(1)).map((a) => a.action)).toEqual(["amount", "type"]);
  });

  it("/adjust can't reach another shop's transaction", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OTHER_OWNER, text: "/adjust #1 void" }));
    expect(h.lastText()).toContain("Transaction #1 not found");
    expect((await h.repo.getTransaction(SHOP, 1))?.status).toBe("SUCCESS");
  });

  it("/review walks through unrecognized notifications", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: ABA_BOT, isBot: true, text: "Something unusual from the bank" }));
    await h.send(privateMessage({ fromId: OWNER, text: "/review" }));
    expect(h.lastText()).toContain("Something unusual from the bank");
    const [count, dismiss] = buttonsOf(h.callsTo("sendMessage").at(-1)?.payload);
    expect(count).toBe("rev:1:1:count");
    expect(dismiss).toBe("rev:1:1:dismiss");
    // No amount in it: "Count it" explains instead of recording anything.
    await h.send(buttonTap(OWNER, OWNER, count!));
    expect(String(h.callsTo("answerCallbackQuery").at(-1)?.payload.text)).toContain("can't find an amount");
    await h.send(buttonTap(OWNER, OWNER, dismiss!));
    expect(h.lastText()).toContain("All clear");
  });

  it("/review: Count it records the payment straight from the message", async () => {
    const h = createHarness();
    await h.connectGroups();
    // Worded like money going out, so it isn't counted on its own; the owner says it is income.
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: ABA_BOT, isBot: true, text: VERIFIED_ABA_KHR }));
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: ABA_BOT, isBot: true, text: "Transferred to YIYI SHOP: 7,500 KHR" }));
    await h.send(privateMessage({ fromId: OWNER, text: "/review" }));
    const [count] = buttonsOf(h.callsTo("sendMessage").at(-1)?.payload);
    await h.send(buttonTap(OWNER, OWNER, count!));
    expect(String(h.callsTo("answerCallbackQuery").at(-1)?.payload.text)).toContain("Counted: ៛7,500");
    expect(h.lastText()).toContain("All clear");
    const all = await h.repo.listTransactions({ shopId: SHOP, from: "2026-12-20", to: "2026-12-20" });
    expect(all.map((t) => t.amountMinor).sort()).toEqual([1900000, 750000].sort());
  });

  it("/settings toggles weekly and monthly reports and manages own accounts", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: OWNER, text: "/settings own add sok dara" }));
    expect(h.lastText()).toContain("• SOK DARA");
    await h.send(buttonTap(OWNER, OWNER, "set:1:weekly"));
    expect(h.lastText()).toContain("Weekly, Sunday 11:59 PM: on");
    expect((await h.repo.getSettings(SHOP))["report.weekly"]).toBe("true");

    // Money from an own account is now recorded as a transfer, not income.
    await h.connectGroups();
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: ABA_BOT, isBot: true, text: VERIFIED_ABA_KHR }));
    expect((await h.repo.getTransaction(SHOP, 1))?.type).toBe("TRANSFER");
  });
});

describe("/export", () => {
  const documentOf = (h: Awaited<ReturnType<typeof withPayment>>) => h.callsTo("sendDocument")[0]?.payload;

  it("shows a period menu, then sends the Excel file and removes the 'preparing' message", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OWNER, text: "/export" }));
    const buttons = buttonsOf(h.callsTo("sendMessage").at(-1)?.payload);
    expect(buttons).toContain("x:1:month:2026-12-01:2026-12-31:ALL");
    expect(buttons).toContain("x:1:year:2025-01-01:2025-12-31:ALL");

    await h.send(buttonTap(OWNER, OWNER, "x:1:month:2026-12-01:2026-12-31:ALL"));
    const doc = documentOf(h);
    expect(doc?.chat_id).toBe(OWNER);
    const file = doc?.document as InputFile;
    expect(file.filename).toBe("test-shop_income_2026-12.xlsx");
    const bytes = (await file.toRaw()) as Uint8Array;
    expect(bytes[0]).toBe(0x50); // "PK": a ZIP/XLSX file
    expect(String(doc?.caption)).toContain("Net income: <b>៛19,000</b>");
    expect(String(doc?.caption)).toContain("1 transaction");
    expect(h.callsTo("deleteMessage")).toHaveLength(1);
  });

  it("accepts typed periods and explains mistakes", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OWNER, text: "/export 2026-12-01 2026-12-20 aba" }));
    expect((documentOf(h)?.document as InputFile).filename).toBe("test-shop_income_2026-12-01_to_2026-12-20_aba.xlsx");
    await h.send(privateMessage({ fromId: OWNER, text: "/export tomorrow" }));
    expect(h.lastText()).toContain("I don't understand");
    expect(h.lastText()).toContain("/export 2026-12");
  });

  it("tells the owner when a period has no transactions", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OWNER, text: "/export 2026-11" }));
    expect(h.callsTo("sendDocument")).toHaveLength(0);
    expect(h.lastText()).toContain("No transactions in November 2026");
  });

  it("every report has an Excel button for the same period", async () => {
    const h = await withPayment();
    await h.send(privateMessage({ fromId: OWNER, text: "/week" }));
    expect(buttonsOf(h.callsTo("sendMessage").at(-1)?.payload)).toContain("x:1:week:2026-12-14:2026-12-20:ALL");
    await h.send(privateMessage({ fromId: OWNER, text: "/report 2026-12-01 2026-12-10" }));
    expect(buttonsOf(h.callsTo("sendMessage").at(-1)?.payload)).toEqual(["x:1:range:2026-12-01:2026-12-10:ALL"]);
  });

  it("shortens customer names when exported in a group", async () => {
    const h = await withPayment();
    await h.send(groupCommand(REPORT_GROUP, OWNER, "/export today"));
    expect(String(documentOf(h)?.caption)).toContain("Customer names are shortened");
  });

  it("never sends a file to strangers or to owners of other shops", async () => {
    const h = await withPayment();
    await h.send(groupCommand(REPORT_GROUP, STRANGER, "/export"));
    await h.send(groupCommand(REPORT_GROUP, OTHER_OWNER, "/export today"));
    await h.send(buttonTap(OTHER_OWNER, OTHER_OWNER, "x:1:month:2026-12-01:2026-12-31:ALL"));
    expect(h.callsTo("sendDocument")).toHaveLength(0);
  });

  it("ignores tampered buttons (future or inconsistent periods)", async () => {
    const h = await withPayment();
    await h.send(buttonTap(OWNER, OWNER, "x:1:month:2027-01-01:2027-01-31:ALL"));
    await h.send(buttonTap(OWNER, OWNER, "x:1:month:2026-12-05:2026-12-31:ALL"));
    await h.send(buttonTap(OWNER, OWNER, "x:1:range:2024-01-01:2026-12-20:ALL"));
    expect(h.callsTo("sendDocument")).toHaveLength(0);
  });

  it("a failed export does not make Telegram re-send the update", async () => {
    const h = await withPayment();
    h.state.failMethods.add("sendDocument");
    const response = await h.send(privateMessage({ fromId: OWNER, text: "/export today" }));
    expect(response.status).toBe(200);
  });
});
