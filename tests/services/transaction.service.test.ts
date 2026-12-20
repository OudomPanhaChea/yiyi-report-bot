import { describe, expect, it } from "vitest";
import { Repository } from "../../src/database/repository.ts";
import { detectBank, ingestNotification } from "../../src/services/transaction.service.ts";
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

describe("detectBank", () => {
  it("identifies the bank by message format", () => {
    expect(detectBank(VERIFIED_ABA_KHR, { receivedAt: new Date("2026-12-20T07:52:04Z"), ownAccountNames: [] })).toBe("ABA");
    expect(detectBank(VERIFIED_ACLEDA_KHR, { receivedAt: ACLEDA_AT, ownAccountNames: [] })).toBe("ACLEDA");
    expect(detectBank("hello", { receivedAt: ACLEDA_AT, ownAccountNames: [] })).toBeUndefined();
  });
});
