import { describe, expect, it } from "vitest";
import { Repository, type Db } from "../../src/database/repository.ts";
import { SqliteDb } from "../../src/database/sqlite.ts";
import { fakeD1TestDb, payment, sqliteTestDb } from "../helpers.ts";

const FIXED_NOW = new Date("2026-12-20T10:00:00.000Z");
const SHOP = 1;
const OTHER_SHOP = 2;
const ALL_TIME = { shopId: SHOP, from: "2000-01-01", to: "2100-01-01" };

// The same behaviour must hold on both database implementations.
describe.each([
  ["SQLite (node:sqlite)", () => sqliteTestDb() as Db],
  ["D1 adapter (in-memory D1 stand-in)", fakeD1TestDb],
])("Repository on %s", (_name, makeDb) => {
  let clock = FIXED_NOW;
  const setup = () => {
    clock = FIXED_NOW;
    const db = makeDb();
    return { db, repo: new Repository(db, () => clock) };
  };

  describe("insertTransaction", () => {
    it("stores the transaction with its Phnom Penh business date", async () => {
      const { repo } = setup();
      // 17:30 UTC on the 20th is 00:30 on the 21st in Phnom Penh
      const result = await repo.insertTransaction(payment({ transactionAt: "2026-12-20T17:30:00Z" }));
      expect(result.status).toBe("inserted");
      if (result.status !== "inserted") return;
      expect(result.transaction).toMatchObject({
        id: 1,
        shopId: SHOP,
        bank: "ABA",
        amountMinor: 1250,
        currency: "USD",
        transactionAt: "2026-12-20T17:30:00.000Z",
        businessDate: "2026-12-21",
        createdAt: FIXED_NOW.toISOString(),
      });
      expect(await repo.getTransaction(SHOP, 1)).toEqual(result.transaction);
    });

    it("ignores a repeat of the same Telegram message (webhook retry)", async () => {
      const { repo } = setup();
      const tx = payment({ messageId: 42 });
      expect((await repo.insertTransaction(tx)).status).toBe("inserted");
      expect(await repo.insertTransaction(tx)).toEqual({ status: "duplicate", existingId: 1 });
      expect(await repo.insertTransaction({ ...tx, amountMinor: 999 })).toEqual({ status: "duplicate", existingId: 1 });
      expect(await repo.listTransactions(ALL_TIME)).toHaveLength(1);
    });

    it("ignores the same bank reference arriving in a different message (e.g. a forward)", async () => {
      const { repo } = setup();
      await repo.insertTransaction(payment({ reference: "REF-0001" }));
      const forwarded = await repo.insertTransaction(payment({ reference: " REF-0001 ", chatId: -1009, messageId: 7 }));
      expect(forwarded).toEqual({ status: "duplicate", existingId: 1 });
    });

    it("allows the same reference for a different type, bank or shop", async () => {
      const { repo } = setup();
      await repo.insertTransaction(payment({ reference: "REF-0002" }));
      expect((await repo.insertTransaction(payment({ reference: "REF-0002", type: "REFUND" }))).status).toBe("inserted");
      expect((await repo.insertTransaction(payment({ reference: "REF-0002", bank: "ACLEDA" }))).status).toBe("inserted");
      expect((await repo.insertTransaction(payment({ reference: "REF-0002", shopId: OTHER_SHOP }))).status).toBe("inserted");
    });

    it("allows several manual entries without reference or message", async () => {
      const { repo } = setup();
      const manual = payment({ source: "MANUAL", chatId: null, messageId: null, createdBy: 111 });
      expect((await repo.insertTransaction(manual)).status).toBe("inserted");
      expect((await repo.insertTransaction(manual)).status).toBe("inserted");
    });

    it("rejects zero, negative and fractional amounts", async () => {
      const { repo } = setup();
      await expect(repo.insertTransaction(payment({ amountMinor: 0 }))).rejects.toThrow(RangeError);
      await expect(repo.insertTransaction(payment({ amountMinor: -100 }))).rejects.toThrow(RangeError);
      await expect(repo.insertTransaction(payment({ amountMinor: 12.5 }))).rejects.toThrow(RangeError);
    });

    it("has database constraints as a second line of defence", async () => {
      const { db } = setup();
      const insert = (amount: number, currency = "USD", shopId = SHOP) =>
        db.run(
          `INSERT INTO transactions (shop_id, bank, type, status, currency, amount_minor, transaction_at,
             business_date, source, created_at, updated_at)
           VALUES (?, 'ABA', 'PAYMENT', 'SUCCESS', ?, ?, 'x', 'x', 'MANUAL', 'x', 'x')`,
          [shopId, currency, amount],
        );
      await expect(insert(12.5)).rejects.toThrow();
      await expect(insert(0)).rejects.toThrow();
      await expect(insert(100, "EUR")).rejects.toThrow();
      await expect(insert(100, "USD", 999)).rejects.toThrow(); // shop doesn't exist
      await expect(insert(100)).resolves.toEqual({ changes: 1 });
    });
  });

  describe("shop isolation", () => {
    it("never shows one shop's transactions, totals or reviews to another shop", async () => {
      const { repo } = setup();
      await repo.insertTransaction(payment({ amountMinor: 5000 }));
      await repo.addUnrecognized({ shopId: SHOP, bank: "ABA", chatId: -1, messageId: 1, text: "x", reason: "y" });

      expect(await repo.getTransaction(OTHER_SHOP, 1)).toBeUndefined();
      expect(await repo.listTransactions({ ...ALL_TIME, shopId: OTHER_SHOP })).toEqual([]);
      expect(await repo.totals({ ...ALL_TIME, shopId: OTHER_SHOP })).toEqual([]);
      expect((await repo.listOpenUnrecognized(OTHER_SHOP)).total).toBe(0);
      expect(await repo.updateTransaction(OTHER_SHOP, 1, { status: "VOIDED" }, { userId: 9, action: "void", reason: null })).toBeUndefined();
      expect(await repo.resolveUnrecognized(OTHER_SHOP, 1, 9, "x")).toBe(false);
      expect((await repo.getTransaction(SHOP, 1))?.status).toBe("SUCCESS");
    });
  });

  describe("totals", () => {
    const seed = async (repo: Repository) => {
      await repo.insertTransaction(payment({ amountMinor: 82550 })); // ABA USD 825.50
      await repo.insertTransaction(payment({ currency: "KHR", amountMinor: 20000000 })); // ABA KHR 200,000
      await repo.insertTransaction(payment({ bank: "ACLEDA", chatId: -1002, amountMinor: 42000 }));
      await repo.insertTransaction(payment({ type: "REFUND", amountMinor: 500 }));
      await repo.insertTransaction(payment({ status: "FAILED", amountMinor: 99999 })); // excluded
      await repo.insertTransaction(payment({ status: "VOIDED", amountMinor: 88888 })); // excluded
      await repo.insertTransaction(payment({ transactionAt: "2026-12-21T03:00:00Z", amountMinor: 7777 })); // next day
      await repo.insertTransaction(payment({ shopId: OTHER_SHOP, amountMinor: 123456 })); // other shop
    };
    const day = { shopId: SHOP, from: "2026-12-20", to: "2026-12-20" };

    it("sums successful transactions per bank, currency and type, never mixing currencies", async () => {
      const { repo } = setup();
      await seed(repo);
      expect(await repo.totals(day)).toEqual([
        { bank: "ABA", currency: "KHR", type: "PAYMENT", count: 1, totalMinor: 20000000 },
        { bank: "ABA", currency: "USD", type: "PAYMENT", count: 1, totalMinor: 82550 },
        { bank: "ABA", currency: "USD", type: "REFUND", count: 1, totalMinor: 500 },
        { bank: "ACLEDA", currency: "USD", type: "PAYMENT", count: 1, totalMinor: 42000 },
      ]);
    });

    it("filters by bank and date range", async () => {
      const { repo } = setup();
      await seed(repo);
      expect(await repo.totals({ ...day, to: "2026-12-21", bank: "ACLEDA" })).toEqual([
        { bank: "ACLEDA", currency: "USD", type: "PAYMENT", count: 1, totalMinor: 42000 },
      ]);
      expect(await repo.totals({ shopId: SHOP, from: "2026-12-21", to: "2026-12-21" })).toEqual([
        { bank: "ABA", currency: "USD", type: "PAYMENT", count: 1, totalMinor: 7777 },
      ]);
    });

    it("groups totals per day", async () => {
      const { repo } = setup();
      await seed(repo);
      const daily = await repo.dailyTotals({ shopId: SHOP, from: "2026-12-01", to: "2026-12-31" });
      expect(daily).toContainEqual({ businessDate: "2026-12-20", currency: "USD", type: "PAYMENT", count: 2, totalMinor: 124550 });
      expect(daily).toContainEqual({ businessDate: "2026-12-21", currency: "USD", type: "PAYMENT", count: 1, totalMinor: 7777 });
    });

    it("tracks how much of a payment has been refunded", async () => {
      const { repo } = setup();
      await repo.insertTransaction(payment({ amountMinor: 1000 }));
      await repo.insertTransaction(payment({ type: "REFUND", amountMinor: 300, refundOf: 1, chatId: null, messageId: null }));
      await repo.insertTransaction(payment({ type: "REFUND", amountMinor: 200, refundOf: 1, status: "VOIDED", chatId: null, messageId: null }));
      expect(await repo.refundedAmount(SHOP, 1)).toBe(300);
    });
  });

  describe("listTransactions", () => {
    it("orders by time and supports newest-first with a limit", async () => {
      const { repo } = setup();
      await repo.insertTransaction(payment({ transactionAt: "2026-12-20T05:00:00Z", amountMinor: 2 }));
      await repo.insertTransaction(payment({ transactionAt: "2026-12-20T01:00:00Z", amountMinor: 1 }));
      await repo.insertTransaction(payment({ transactionAt: "2026-12-20T09:00:00Z", amountMinor: 3 }));
      const range = { shopId: SHOP, from: "2026-12-20", to: "2026-12-20" };
      expect((await repo.listTransactions(range)).map((t) => t.amountMinor)).toEqual([1, 2, 3]);
      expect((await repo.listTransactions({ ...range, order: "desc", limit: 2 })).map((t) => t.amountMinor)).toEqual([3, 2]);
    });
  });

  describe("updateTransaction", () => {
    it("records before and after values in the audit log", async () => {
      const { repo } = setup();
      await repo.insertTransaction(payment({ amountMinor: 1250 }));
      const result = await repo.updateTransaction(
        SHOP,
        1,
        { amountMinor: 1500, transactionAt: "2026-12-20T18:00:00Z" },
        { userId: 111, action: "adjust", reason: "typo in amount" },
      );
      expect(result?.before.amountMinor).toBe(1250);
      expect(result?.after).toMatchObject({ amountMinor: 1500, businessDate: "2026-12-21" });

      const audit = await repo.auditLogFor(1);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ action: "adjust", userId: 111, reason: "typo in amount" });
      expect(JSON.parse(audit[0]!.before!)).toEqual({ amountMinor: 1250, transactionAt: "2026-12-20T03:15:00.000Z" });
      expect(JSON.parse(audit[0]!.after!)).toEqual({ amountMinor: 1500, transactionAt: "2026-12-20T18:00:00.000Z" });
    });

    it("does nothing (and writes no audit) when nothing changes", async () => {
      const { repo } = setup();
      await repo.insertTransaction(payment());
      const result = await repo.updateTransaction(SHOP, 1, { amountMinor: 1250 }, { userId: 111, action: "adjust", reason: null });
      expect(result?.before).toBe(result?.after);
      expect(await repo.auditLogFor(1)).toHaveLength(0);
    });

    it("leaves the transaction untouched if the audit write fails", async () => {
      const { repo } = setup();
      await repo.insertTransaction(payment());
      // An audit row without a user ID violates NOT NULL, so the whole batch must roll back.
      await expect(
        repo.updateTransaction(SHOP, 1, { status: "VOIDED" }, { userId: null as unknown as number, action: "void", reason: null }),
      ).rejects.toThrow();
      expect((await repo.getTransaction(SHOP, 1))?.status).toBe("SUCCESS");
    });
  });

  describe("unrecognized messages", () => {
    it("stores each message once and lists open ones for review", async () => {
      const { repo } = setup();
      const message = { shopId: SHOP, bank: "ABA" as const, chatId: -100111, messageId: 5, text: "EXAMPLE ???", reason: "no amount found" };
      expect(await repo.addUnrecognized(message)).toBe("inserted");
      expect(await repo.addUnrecognized(message)).toBe("duplicate");
      await repo.addUnrecognized({ ...message, messageId: 6 });

      const open = await repo.listOpenUnrecognized(SHOP, 1);
      expect(open.total).toBe(2);
      expect(open.items[0]).toMatchObject({ id: 1, shopId: SHOP, bank: "ABA", messageId: 5, reason: "no amount found", status: "OPEN" });

      expect(await repo.resolveUnrecognized(SHOP, 1, 111, "added manually")).toBe(true);
      expect(await repo.resolveUnrecognized(SHOP, 1, 111, "again")).toBe(false);
      expect((await repo.listOpenUnrecognized(SHOP)).total).toBe(1);
    });
  });

  describe("shops, owners and invites", () => {
    it("creates shops and lists them", async () => {
      const { repo } = setup();
      const shop = await repo.createShop("  New Shop ", 111);
      expect(shop).toEqual({ id: 3, name: "New Shop" });
      expect((await repo.listShops()).map((s) => s.name)).toEqual(["Test Shop", "Other Shop", "New Shop"]);
    });

    it("lets exactly one person redeem an invite, once", async () => {
      const { repo } = setup();
      const code = await repo.createInvite(SHOP, 111);
      expect(code).toMatch(/^[A-Za-z0-9_-]{16}$/);

      expect(await repo.redeemInvite(code, { id: 500, name: "Dara" })).toEqual({ status: "joined", shop: { id: SHOP, name: "Test Shop" } });
      expect(await repo.redeemInvite(code, { id: 500, name: "Dara" })).toMatchObject({ status: "already_owner" });
      expect(await repo.redeemInvite(code, { id: 600, name: "Someone else" })).toEqual({ status: "used" });
      expect(await repo.redeemInvite("not-a-code", { id: 600, name: null })).toEqual({ status: "invalid" });

      expect(await repo.isShopOwner(SHOP, 500)).toBe(true);
      expect(await repo.isShopOwner(OTHER_SHOP, 500)).toBe(false);
      expect(await repo.shopsOwnedBy(500)).toEqual([{ id: SHOP, name: "Test Shop" }]);
      expect(await repo.listOwners(SHOP)).toEqual([{ userId: 500, name: "Dara", createdAt: FIXED_NOW.toISOString() }]);
    });

    it("refuses expired invites", async () => {
      const { repo } = setup();
      const code = await repo.createInvite(SHOP, 111, 7);
      clock = new Date(FIXED_NOW.getTime() + 8 * 86_400_000);
      expect(await repo.redeemInvite(code, { id: 500, name: null })).toEqual({ status: "expired" });
      expect(await repo.isShopOwner(SHOP, 500)).toBe(false);
    });

    it("removes an owner with an audit record", async () => {
      const { repo, db } = setup();
      await repo.redeemInvite(await repo.createInvite(SHOP, 111), { id: 500, name: "Dara" });
      await repo.setCurrentShopId(500, SHOP);
      expect(await repo.removeOwner(SHOP, 500, 111)).toBe(true);
      expect(await repo.removeOwner(SHOP, 500, 111)).toBe(false);
      expect(await repo.isShopOwner(SHOP, 500)).toBe(false);
      expect(await repo.getCurrentShopId(500)).toBeUndefined();
      const actions = (await db.all<{ action: string }>("SELECT action FROM audit_log ORDER BY id")).map((r) => r.action);
      expect(actions).toEqual(["join_shop", "remove_owner"]);
    });

    it("remembers which shop a person is working on", async () => {
      const { repo } = setup();
      expect(await repo.getCurrentShopId(500)).toBeUndefined();
      await repo.setCurrentShopId(500, SHOP);
      await repo.setCurrentShopId(500, OTHER_SHOP);
      expect(await repo.getCurrentShopId(500)).toBe(OTHER_SHOP);
    });
  });

  describe("settings", () => {
    it("keeps settings per shop and finds which shop a group belongs to", async () => {
      const { repo } = setup();
      await repo.saveSettings(SHOP, { "group.ABA": "-100", "report.weekly": "true" }, 111, "test");
      await repo.saveSettings(OTHER_SHOP, { "group.ACLEDA": "-200" }, 111, "test");
      expect(await repo.getSettings(SHOP)).toEqual({ "group.ABA": "-100", "report.weekly": "true" });
      expect(await repo.findGroupSettings(-100)).toEqual([{ shopId: SHOP, key: "group.ABA" }]);
      expect(await repo.findGroupSettings(-200)).toEqual([{ shopId: OTHER_SHOP, key: "group.ACLEDA" }]);
      await repo.saveSettings(SHOP, { "group.ABA": null }, 111, "test");
      expect(await repo.findGroupSettings(-100)).toEqual([]);
    });
  });
});

describe("SqliteDb migrations", () => {
  it("applies each migration only once", () => {
    const db = new SqliteDb(":memory:");
    expect(db.migrate()).toEqual(["0001_initial.sql"]);
    expect(db.migrate()).toEqual([]);
    db.close();
  });
});
