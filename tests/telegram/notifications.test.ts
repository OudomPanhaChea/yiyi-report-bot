import { describe, expect, it } from "vitest";
import type { Db } from "../../src/database/repository.ts";
import { sqliteTestDb } from "../helpers.ts";
import { VERIFIED_ABA_KHR, VERIFIED_ACLEDA_KHR } from "../parsers/fixtures.ts";
import {
  ABA_BOT,
  ABA_GROUP,
  ACLEDA_BOT,
  ACLEDA_GROUP,
  createHarness,
  groupMessage,
  OTHER_BOT,
  OTHER_OWNER,
  OWNER,
  SHOP,
  privateMessage,
  STRANGER,
  UNKNOWN_GROUP,
} from "./harness.ts";

const abaFromBankBot = (overrides: Partial<Parameters<typeof groupMessage>[0]> = {}) =>
  groupMessage({ chatId: ABA_GROUP, fromId: ABA_BOT, isBot: true, text: VERIFIED_ABA_KHR, ...overrides });

describe("webhook security", () => {
  it("rejects requests without the right secret token, before doing anything", async () => {
    const h = createHarness();
    await h.connectGroups();
    expect((await h.send(abaFromBankBot(), null)).status).toBe(401);
    expect((await h.send(abaFromBankBot(), "wrong_secret_1234567890")).status).toBe(401);
    expect(await h.transactionCount()).toBe(0);
    expect(h.calls).toHaveLength(0);
  });

  it("rejects malformed bodies", async () => {
    const h = createHarness();
    const response = await h.send({ hello: "world" });
    expect(response.status).toBe(400);
  });
});

describe("bank notifications in the bank groups", () => {
  it("records a payment posted by the bank bot and reacts 👍", async () => {
    const h = createHarness();
    await h.connectGroups();
    const response = await h.send(abaFromBankBot());

    expect(response.status).toBe(200);
    const [tx] = await h.repo.listTransactions({ shopId: SHOP, from: "2026-12-20", to: "2026-12-20" });
    expect(tx).toMatchObject({
      bank: "ABA",
      type: "PAYMENT",
      status: "SUCCESS",
      currency: "KHR",
      amountMinor: 1900000,
      reference: "100000000000001",
      chatId: ABA_GROUP,
      rawText: VERIFIED_ABA_KHR,
      source: "TELEGRAM",
    });
    expect(h.callsTo("setMessageReaction")[0]?.payload).toMatchObject({
      chat_id: ABA_GROUP,
      reaction: [{ type: "emoji", emoji: "👍" }],
    });
  });

  it("uses the group, not the message, to decide the bank", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(groupMessage({ chatId: ACLEDA_GROUP, fromId: ACLEDA_BOT, isBot: true, text: VERIFIED_ACLEDA_KHR, date: "2026-12-20T07:26:05Z" }));
    // An ABA-format message from the ACLEDA bank bot is still money received in the ACLEDA account.
    await h.send(groupMessage({ chatId: ACLEDA_GROUP, fromId: ACLEDA_BOT, isBot: true, text: VERIFIED_ABA_KHR }));

    const all = await h.repo.listTransactions({ shopId: SHOP, from: "2026-12-20", to: "2026-12-20" });
    expect(all).toHaveLength(2);
    expect(all.every((t) => t.bank === "ACLEDA")).toBe(true);
    expect(all[0]).toMatchObject({ amountMinor: 900000, reference: "1a2b3c4d" });
    expect((await h.repo.listOpenUnrecognized(SHOP)).total).toBe(0);
  });

  it("never records the same update twice when Telegram retries it", async () => {
    const h = createHarness();
    await h.connectGroups();
    const update = abaFromBankBot();
    for (let i = 0; i < 3; i++) expect((await h.send(update)).status).toBe(200);
    expect(await h.transactionCount()).toBe(1);
    expect(h.callsTo("setMessageReaction")).toHaveLength(1);
  });

  it("never records the same payment twice when it arrives as a second message", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(abaFromBankBot());
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: OWNER, text: VERIFIED_ABA_KHR, forwardedFrom: { botId: ABA_BOT, date: "2026-12-20T07:52:04Z" } }));
    await h.send(privateMessage({ fromId: OWNER, text: VERIFIED_ABA_KHR, forwardedFrom: { botId: ABA_BOT, date: "2026-12-20T07:52:04Z" } }));
    expect(await h.transactionCount()).toBe(1);
    expect(h.callsTo("sendMessage").at(-1)?.payload.text).toContain("Already recorded as <b>#1</b>");
  });

  it("counts payments from every bot in the bank group, and tells the owner about a new one", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(abaFromBankBot());
    expect((await h.repo.getSettings(SHOP))["bank_bot.ABA"]).toBe(String(ABA_BOT));
    expect(h.callsTo("sendMessage").some((c) => c.payload.chat_id === OWNER)).toBe(false);

    const second = VERIFIED_ABA_KHR.replace("100000000000001", "100000000000099");
    await h.send(abaFromBankBot({ fromId: OTHER_BOT, text: second }));
    expect(await h.transactionCount()).toBe(2);
    expect((await h.repo.getSettings(SHOP))["bank_bot.ABA"]).toBe(`${ABA_BOT},${OTHER_BOT}`);
    const notice = h.callsTo("sendMessage").find((c) => c.payload.chat_id === OWNER);
    expect(String(notice?.payload.text)).toContain("New bot in your ABA group");

    // Only the first time.
    await h.send(abaFromBankBot({ fromId: OTHER_BOT, text: second.replace("100000000000099", "100000000000098") }));
    expect(await h.transactionCount()).toBe(3);
    expect(h.callsTo("sendMessage").filter((c) => c.payload.chat_id === OWNER)).toHaveLength(1);
  });

  it("ignores people chatting in the bank group, even if they type a payment", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: STRANGER, text: VERIFIED_ABA_KHR }));
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: OWNER, text: VERIFIED_ABA_KHR })); // typed, not forwarded
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: STRANGER, text: VERIFIED_ABA_KHR, forwardedFrom: { botId: ABA_BOT, date: "2026-12-20T07:52:04Z" } }));
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: 1087968824, isBot: true, text: VERIFIED_ABA_KHR, senderChat: true })); // anonymous admin
    expect(await h.transactionCount()).toBe(0);
    expect((await h.repo.listOpenUnrecognized(SHOP)).total).toBe(0);
  });

  it("ignores forwards from the owner of a different shop", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(groupMessage({ chatId: ABA_GROUP, fromId: OTHER_OWNER, text: VERIFIED_ABA_KHR, forwardedFrom: { botId: ABA_BOT, date: "2026-12-20T07:52:04Z" } }));
    expect(await h.transactionCount()).toBe(0);
    expect(await h.transactionCount(2)).toBe(0);
  });

  it("ignores groups that are not connected", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(groupMessage({ chatId: UNKNOWN_GROUP, fromId: ABA_BOT, isBot: true, text: VERIFIED_ABA_KHR }));
    expect(await h.transactionCount()).toBe(0);
    expect(h.calls).toHaveLength(0);
  });

  it("keeps unreadable notifications for review, reacts 🤔 and alerts the owner once", async () => {
    const h = createHarness();
    await h.connectGroups();
    const update = abaFromBankBot({ text: "៛5,000 refunded to SOK DARA. Trx. ID: 100000000000777." });
    await h.send(update);
    await h.send(update); // retry: no second alert

    expect(await h.transactionCount()).toBe(0);
    const review = await h.repo.listOpenUnrecognized(SHOP);
    expect(review.total).toBe(1);
    expect(review.items[0]?.text).toContain("refunded");
    const alerts = h.callsTo("sendMessage").filter((c) => c.payload.chat_id === OWNER);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.payload.text).toContain("ABA payment not counted");
    expect(h.callsTo("setMessageReaction")[0]?.payload.reaction).toEqual([{ type: "emoji", emoji: "🤔" }]);
  });

  it("still records the payment if the reaction can't be sent", async () => {
    const h = createHarness();
    await h.connectGroups();
    h.state.failMethods.add("setMessageReaction");
    expect((await h.send(abaFromBankBot())).status).toBe(200);
    expect(await h.transactionCount()).toBe(1);
  });
});

describe("forwarding fallback (if bot-to-bot messages don't arrive)", () => {
  it("records a notification the owner forwards inside the bank group", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(groupMessage({
      chatId: ABA_GROUP, fromId: OWNER, text: VERIFIED_ABA_KHR,
      date: "2026-12-20T09:30:00Z", // forwarded later...
      forwardedFrom: { botId: ABA_BOT, date: "2026-12-20T07:52:04Z" }, // ...but sent by the bank at 02:52 PM
    }));
    const [tx] = await h.repo.listTransactions({ shopId: SHOP, from: "2026-12-20", to: "2026-12-20" });
    expect(tx).toMatchObject({ bank: "ABA", amountMinor: 1900000, transactionAt: "2026-12-20T07:52:00.000Z" });
  });

  it("records a notification the owner forwards privately, detecting the bank", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(privateMessage({ fromId: OWNER, text: VERIFIED_ACLEDA_KHR, forwardedFrom: { botId: ACLEDA_BOT, date: "2026-12-20T07:26:05Z" } }));
    const [tx] = await h.repo.listTransactions({ shopId: SHOP, from: "2026-12-20", to: "2026-12-20" });
    expect(tx).toMatchObject({ bank: "ACLEDA", amountMinor: 900000 });
    expect(h.callsTo("sendMessage")[0]?.payload.text).toContain("Payment recorded #1</b> · ACLEDA · ៛9,000");
  });

  it("tells the owner when a private forward can't be read", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: OWNER, text: "some other message", forwardedFrom: { botId: ABA_BOT, date: "2026-12-20T07:00:00Z" } }));
    expect(await h.transactionCount()).toBe(0);
    expect(h.callsTo("sendMessage")[0]?.payload.text).toContain("can't tell which bank");
  });

  it("records a privately forwarded notification in a new format, using the bot it came from", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(abaFromBankBot()); // ABA_BOT is now known as an ABA payment bot
    await h.send(privateMessage({ fromId: OWNER, text: "New format: you got 8,000 KHR from a customer", forwardedFrom: { botId: ABA_BOT, date: "2026-12-20T07:00:00Z" } }));
    expect(h.lastText()).toContain("Payment recorded #2</b> · ABA · ៛8,000");
  });

  it("does not accept private forwards from strangers", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: STRANGER, text: VERIFIED_ABA_KHR, forwardedFrom: { botId: ABA_BOT, date: "2026-12-20T07:52:04Z" } }));
    expect(await h.transactionCount()).toBe(0);
    expect(h.callsTo("sendMessage")[0]?.payload.text).toContain("This is a private bot for shop owners.");
  });
});

describe("database failures", () => {
  it("answers 500 so Telegram retries, and the retry records the payment exactly once", async () => {
    const real = sqliteTestDb();
    let failInserts = true;
    const flaky: Db = {
      all: (sql, params) => real.all(sql, params),
      first: (sql, params) =>
        failInserts && sql.includes("INSERT INTO transactions") ? Promise.reject(new Error("D1_ERROR: network")) : real.first(sql, params),
      run: (sql, params) => real.run(sql, params),
      batch: (statements) => real.batch(statements),
    };
    const h = createHarness({ db: flaky });
    await h.connectGroups();
    const update = abaFromBankBot();

    const errorLog = console.error;
    console.error = () => {};
    const first = await h.send(update);
    console.error = errorLog;
    expect(first.status).toBe(500);
    expect(await h.transactionCount()).toBe(0);

    failInserts = false;
    expect((await h.send(update)).status).toBe(200);
    expect((await h.send(update)).status).toBe(200);
    expect(await h.transactionCount()).toBe(1);
  });
});
