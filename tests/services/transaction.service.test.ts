import { describe, expect, it } from "vitest";
import { Repository } from "../../src/database/repository.ts";
import { detectBank, GENERIC_NOTE, ingestNotification, retryOpenReviews } from "../../src/services/transaction.service.ts";
import { sqliteTestDb } from "../helpers.ts";
import { VERIFIED_ABA_KHR, VERIFIED_ACLEDA_KHR } from "../parsers/fixtures.ts";

const ACLEDA_AT = new Date("2026-12-20T07:26:05Z");
const acleda = (messageId: number, text = VERIFIED_ACLEDA_KHR) => ({
  shopId: 1,
  bank: "ACLEDA" as const,
  chatId: -1002222222222,
  messageId,
  text,
  receivedAt: ACLEDA_AT,
});

describe("ingestNotification", () => {
  it("records, then treats the same notification as a duplicate", async () => {
    const repo = new Repository(sqliteTestDb());
    expect((await ingestNotification(repo, acleda(1), [])).kind).toBe("recorded");
    expect(await ingestNotification(repo, acleda(1), [])).toEqual({ kind: "duplicate", existingId: 1 });
    expect(await ingestNotification(repo, acleda(2), [])).toEqual({ kind: "duplicate", existingId: 1 });
  });

  it("sends a same-reference, different-amount notification to review instead of dropping it", async () => {
    const repo = new Repository(sqliteTestDb());
    await ingestNotification(repo, acleda(1), []);
    const outcome = await ingestNotification(repo, acleda(2, VERIFIED_ACLEDA_KHR.replace("9,000", "15,000")), []);
    expect(outcome).toMatchObject({ kind: "unrecognized", isNew: true });
    expect((await repo.listOpenUnrecognized(1)).items[0]?.reason).toContain("already used by transaction #1");
  });

  it("records money from the owner's own account as a transfer", async () => {
    const repo = new Repository(sqliteTestDb());
    const outcome = await ingestNotification(repo, acleda(1), ["CHAN SOPHEA"]);
    expect(outcome).toMatchObject({ kind: "recorded", transaction: { type: "TRANSFER" } });
  });
});

describe("unknown formats", () => {
  it("records a new 'money received' format with the general reader", async () => {
    const repo = new Repository(sqliteTestDb());
    const outcome = await ingestNotification(repo, acleda(1, "បានទទួលប្រាក់ 15,000 រៀល ពីអតិថិជន"), []);
    expect(outcome).toMatchObject({ kind: "recorded", transaction: { bank: "ACLEDA", amountMinor: 1500000, note: GENERIC_NOTE } });
  });

  it("never second-guesses a date that is far off", async () => {
    const repo = new Repository(sqliteTestDb());
    const outcome = await ingestNotification(repo, acleda(1, VERIFIED_ACLEDA_KHR.replace("២០២៦", "២០២៥")), []);
    expect(outcome).toMatchObject({ kind: "unrecognized" });
  });

  it("retryOpenReviews records waiting notifications that can be read now, and leaves the rest", async () => {
    const repo = new Repository(sqliteTestDb());
    const base = { shopId: 1, bank: "ACLEDA" as const, chatId: -1002222222222 };
    // As if stored by an older version that didn't know these formats.
    await repo.addUnrecognized({ ...base, messageId: 1, text: VERIFIED_ACLEDA_KHR.replace("ទទួលប្រាក់ចំនួន", "បានទទួល"), reason: "old" });
    await repo.addUnrecognized({ ...base, messageId: 2, text: "Something unusual", reason: "old" });
    await repo.addUnrecognized({ ...base, messageId: 3, text: VERIFIED_ACLEDA_KHR, reason: "sent by bot 5003, not the ACLEDA bank bot" });
    const recorded = await retryOpenReviews(repo, 1, []);
    expect(recorded.map((t) => t.messageId)).toEqual([1]); // #3 is the same payment (same Hash, same amount)
    expect((await repo.listOpenUnrecognized(1)).items.map((i) => i.messageId)).toEqual([2]);
    expect(await retryOpenReviews(repo, 1, [])).toEqual([]); // nothing new the second time
  });
});

describe("detectBank", () => {
  it("identifies the bank by message format", () => {
    expect(detectBank(VERIFIED_ABA_KHR, { receivedAt: new Date("2026-12-20T07:52:04Z"), ownAccountNames: [] })).toBe("ABA");
    expect(detectBank(VERIFIED_ACLEDA_KHR, { receivedAt: ACLEDA_AT, ownAccountNames: [] })).toBe("ACLEDA");
    expect(detectBank("hello", { receivedAt: ACLEDA_AT, ownAccountNames: [] })).toBeUndefined();
  });
});
