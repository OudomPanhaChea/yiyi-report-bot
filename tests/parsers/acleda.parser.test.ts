import { describe, expect, it } from "vitest";
import { parseAcleda } from "../../src/parsers/acleda.parser.ts";
import type { ParseOptions } from "../../src/parsers/common.ts";
import { ASSUMED_ACLEDA_USD_MORNING, VERIFIED_ABA_KHR, VERIFIED_ACLEDA_KHR, VERIFIED_ACLEDA_SHORT_KHR } from "./fixtures.ts";

// Sent a few seconds after 02:26 PM Phnom Penh time (07:26 UTC) on 20 Dec 2026.
const options: ParseOptions = { receivedAt: new Date("2026-12-20T07:26:05Z"), ownAccountNames: [] };

describe("ACLEDA parser", () => {
  it("parses the real KHR notification format (Khmer text and digits)", () => {
    expect(parseAcleda(VERIFIED_ACLEDA_KHR, options)).toEqual({
      ok: true,
      value: {
        type: "PAYMENT",
        currency: "KHR",
        amountMinor: 900000, // KHR 9,000
        reference: "1a2b3c4d",
        customerName: "CHAN SOPHEA",
        transactionAt: "2026-12-20T07:26:00.000Z", // ០២:២៦ល្ងាច = 02:26 PM in Phnom Penh
        timeSource: "message",
      },
    });
  });

  it("parses the short format (បានទទួល … លេខយោង …)", () => {
    expect(parseAcleda(VERIFIED_ACLEDA_SHORT_KHR, options)).toEqual({
      ok: true,
      value: {
        type: "PAYMENT",
        currency: "KHR",
        amountMinor: 600000,
        reference: "12345678901",
        customerName: "CHAN SOPHEA", // masked phone number skipped
        transactionAt: "2026-12-20T07:26:00.000Z",
        timeSource: "message",
      },
    });
  });

  it("parses a USD morning notification (ASSUMED format)", () => {
    const result = parseAcleda(ASSUMED_ACLEDA_USD_MORNING, { ...options, receivedAt: new Date("2026-12-20T02:15:03Z") });
    expect(result).toMatchObject({
      ok: true,
      value: { currency: "USD", amountMinor: 1250, reference: "5e6f7a8b", transactionAt: "2026-12-20T02:15:00.000Z" },
    });
  });

  it("converts 12 o'clock correctly", () => {
    const noon = VERIFIED_ACLEDA_KHR.replace("០២:២៦ល្ងាច", "១២:១០ល្ងាច");
    const midnight = VERIFIED_ACLEDA_KHR.replace("០២:២៦ល្ងាច", "១២:១០ព្រឹក");
    const at = (r: ReturnType<typeof parseAcleda>) => (r.ok ? r.value.transactionAt : r.reason);
    expect(at(parseAcleda(noon, options))).toBe("2026-12-20T05:10:00.000Z");
    expect(at(parseAcleda(midnight, options))).toBe("2026-12-19T17:10:00.000Z");
  });

  it("falls back to the Telegram time when the time period word is ambiguous", () => {
    const text = VERIFIED_ACLEDA_KHR.replace("០២:២៦ល្ងាច", "១១:៣០យប់"); // "night" — AM or PM unclear
    expect(parseAcleda(text, options)).toMatchObject({
      ok: true,
      value: { transactionAt: options.receivedAt.toISOString(), timeSource: "telegram" },
    });
  });

  it("handles invisible zero-width spaces, common in Khmer text", () => {
    const text = VERIFIED_ACLEDA_KHR.replace("ទទួល", "ទ\u200Bទួល").replace("ធ្នូ", "ធ្នូ\u200B");
    expect(parseAcleda(text, options)).toMatchObject({ ok: true, value: { amountMinor: 900000 } });
  });

  it("accepts Khmer digits in the amount too", () => {
    const text = VERIFIED_ACLEDA_KHR.replace("9,000", "៩,០០០");
    expect(parseAcleda(text, options)).toMatchObject({ ok: true, value: { amountMinor: 900000 } });
  });

  it("marks money from the owner's own account as a TRANSFER", () => {
    const result = parseAcleda(VERIFIED_ACLEDA_KHR, { ...options, ownAccountNames: ["Chan Sophea"] });
    expect(result).toMatchObject({ ok: true, value: { type: "TRANSFER" } });
  });

  it("rejects a date far from when the message was sent", () => {
    const text = VERIFIED_ACLEDA_KHR.replace("២០២៦", "២០២៥");
    expect(parseAcleda(text, options)).toEqual({ ok: false, reason: "date in the message is far from when it was sent" });
  });

  it.each([
    ["an unrelated message", "សួស្តី"],
    ["an ABA message", VERIFIED_ABA_KHR],
    ["a message without Hash", VERIFIED_ACLEDA_KHR.replace(" (Hash. 1a2b3c4d)", "")],
    ["an unknown month", VERIFIED_ACLEDA_KHR.replace("ធ្នូ", "ABC")],
    ["an impossible date", VERIFIED_ACLEDA_KHR.replace("ថ្ងៃទី ២០", "ថ្ងៃទី ៣២")],
  ])("does not count %s", (_label, text) => {
    expect(parseAcleda(text, options).ok).toBe(false);
  });
});
