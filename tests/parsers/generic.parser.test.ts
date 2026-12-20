import { describe, expect, it } from "vitest";
import type { ParseOptions } from "../../src/parsers/common.ts";
import { parseAnyAmount, parseGeneric } from "../../src/parsers/generic.parser.ts";
import { VERIFIED_ABA_KHR, VERIFIED_ACLEDA_KHR, VERIFIED_ACLEDA_SHORT_KHR } from "./fixtures.ts";

const options: ParseOptions = { receivedAt: new Date("2026-12-20T07:26:05Z"), ownAccountNames: [] };
const read = (text: string) => {
  const r = parseGeneric(text, options);
  return r.ok ? { currency: r.value.currency, amountMinor: r.value.amountMinor, reference: r.value.reference } : r.reason;
};

describe("general reader (new or unknown formats)", () => {
  it.each([
    ["the known ABA format", VERIFIED_ABA_KHR, "KHR", 1900000],
    ["the known ACLEDA format", VERIFIED_ACLEDA_KHR, "KHR", 900000],
    ["the short ACLEDA format", VERIFIED_ACLEDA_SHORT_KHR, "KHR", 600000],
    ["English, amount then code", "You have received 25.00 USD from SOK DARA. Ref: AB12CD34", "USD", 2500],
    ["English, code then amount", "Incoming transfer: KHR 40,000 credited to your account", "KHR", 4000000],
    ["dollar sign after the amount", "បានទទួល 3.5$ ពី CHAN SOPHEA", "USD", 350],
    ["Khmer digits", "បានទទួល ១២,០០០ រៀល", "KHR", 1200000],
    ["no 'received' wording at all", "KHQR payment 6,000 KHR · STAND: 0000000001", "KHR", 600000],
    ["symbol after, no space", "Payment 6000៛ success", "KHR", 600000],
    ["code stuck to the number", "Amount KHR6,000", "KHR", 600000],
    ["short riel sign រ", "ប្រាក់ចូល 6,000 រ ពី CHAN SOPHEA", "KHR", 600000],
    ["ដុល្លា spelling", "ទទួលបាន 2.25 ដុល្លា", "USD", 225],
    ["amount and currency on separate lines", "Amount: 15,000\nCurrency: KHR\nFrom: CHAN SOPHEA", "KHR", 1500000],
    ["a balance after the payment", "Received $12.00. Available balance: $500.00", "USD", 1200],
  ])("counts %s", (_label, text, currency, amountMinor) => {
    expect(read(text)).toMatchObject({ currency, amountMinor });
  });

  it("uses a labelled reference, or else a fingerprint that is the same for the same text", () => {
    expect(read("You have received 25.00 USD. Ref: AB12CD34")).toMatchObject({ reference: "AB12CD34" });
    const a = read("Received ៛5,000 from a customer");
    const b = read("Received ៛5,000 from a customer");
    const c = read("Received ៛5,000 from another customer");
    expect(typeof a === "object" && a.reference.startsWith("auto-")).toBe(true);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it("skips a balance shown before the payment amount", () => {
    expect(read("Balance: $500.00. Received $12.00 from SOK DARA")).toMatchObject({ currency: "USD", amountMinor: 1200 });
  });

  it.each([
    ["money going out", "You paid $10.00 to SOK DARA"],
    ["a withdrawal", "ដកប្រាក់ 50,000 រៀល"],
    ["a refund", "Refund of $5.00 received"],
    ["a failed payment", "Payment of $5.00 received but failed"],
    ["a balance", "Your balance is $500.00"],
    ["money transferred out", "បានផ្ទេរ 20,000 រៀល ទៅ SOK DARA"],
    ["no amount", "បានទទួល ការជូនដំណឹង"],
  ])("does not count %s", (_label, text) => {
    expect(parseGeneric(text, options).ok).toBe(false);
  });

  it("parseAnyAmount (owner tapped Count it) only needs an amount", () => {
    expect(parseAnyAmount("Payment notice: 7,500 KHR", options)).toMatchObject({ ok: true, value: { amountMinor: 750000 } });
    expect(parseAnyAmount("hello", options).ok).toBe(false);
  });
});
