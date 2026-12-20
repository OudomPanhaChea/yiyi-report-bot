import { describe, expect, it } from "vitest";
import { parseAba } from "../../src/parsers/aba.parser.ts";
import type { ParseOptions } from "../../src/parsers/common.ts";
import { ASSUMED_ABA_USD, VERIFIED_ABA_KHR, VERIFIED_ACLEDA_KHR } from "./fixtures.ts";

// Sent a few seconds after 02:52 PM Phnom Penh time (07:52 UTC) on 20 Dec 2026.
const options: ParseOptions = { receivedAt: new Date("2026-12-20T07:52:04Z"), ownAccountNames: [] };

describe("ABA parser", () => {
  it("parses the real KHR notification format", () => {
    expect(parseAba(VERIFIED_ABA_KHR, options)).toEqual({
      ok: true,
      value: {
        type: "PAYMENT",
        currency: "KHR",
        amountMinor: 1900000, // KHR 19,000
        reference: "100000000000001",
        customerName: "SOK DARA",
        transactionAt: "2026-12-20T07:52:00.000Z", // 02:52 PM in Phnom Penh
        timeSource: "message",
      },
    });
  });

  it("parses a USD notification (ASSUMED format)", () => {
    const result = parseAba(ASSUMED_ABA_USD, options);
    expect(result).toMatchObject({
      ok: true,
      value: { currency: "USD", amountMinor: 1250, transactionAt: "2026-12-20T02:05:00.000Z" },
    });
  });

  it("reads amounts with thousands separators and cents", () => {
    const text = VERIFIED_ABA_KHR.replace("៛19,000", "$1,234.56");
    expect(parseAba(text, options)).toMatchObject({ ok: true, value: { currency: "USD", amountMinor: 123456 } });
  });

  it("converts 12 AM and 12 PM correctly", () => {
    const midnight = VERIFIED_ABA_KHR.replace("Dec 20, 02:52 PM", "Dec 20, 12:05 AM");
    const noon = VERIFIED_ABA_KHR.replace("Dec 20, 02:52 PM", "Dec 20, 12:05 PM");
    const at = (r: ReturnType<typeof parseAba>) => (r.ok ? r.value.transactionAt : r.reason);
    expect(at(parseAba(midnight, options))).toBe("2026-12-19T17:05:00.000Z"); // 00:05 on the 20th
    expect(at(parseAba(noon, options))).toBe("2026-12-20T05:05:00.000Z");
  });

  it("infers the year across New Year (message has no year)", () => {
    const text = VERIFIED_ABA_KHR.replace("Dec 20, 02:52 PM", "Dec 31, 11:58 PM");
    // Sent at 00:01 on 1 Jan 2027 in Phnom Penh
    const result = parseAba(text, { ...options, receivedAt: new Date("2026-12-31T17:01:00Z") });
    expect(result).toMatchObject({ ok: true, value: { transactionAt: "2026-12-31T16:58:00.000Z" } });
  });

  it("works without the masked account part", () => {
    const text = VERIFIED_ABA_KHR.replace(" (*123)", "");
    expect(parseAba(text, options)).toMatchObject({ ok: true, value: { customerName: "SOK DARA" } });
  });

  it("tolerates extra whitespace and line breaks", () => {
    const text = VERIFIED_ABA_KHR.replace(" via ", "\nvia  ").replace(" Trx.", "\n\nTrx.");
    expect(parseAba(text, options).ok).toBe(true);
  });

  it("marks money from the owner's own account as a TRANSFER", () => {
    const result = parseAba(VERIFIED_ABA_KHR, { ...options, ownAccountNames: ["sok  dara"] });
    expect(result).toMatchObject({ ok: true, value: { type: "TRANSFER" } });
  });

  it("rejects a date far from when the message was sent", () => {
    const result = parseAba(VERIFIED_ABA_KHR, { ...options, receivedAt: new Date("2026-06-20T07:52:00Z") });
    expect(result).toEqual({ ok: false, reason: "date in the message is far from when it was sent" });
  });

  it.each([
    ["an unrelated message", "Hello, is the shop open today?"],
    ["an ACLEDA message", VERIFIED_ACLEDA_KHR],
    ["a message without Trx. ID", VERIFIED_ABA_KHR.replace(/Trx\. ID: \d+, /, "")],
    ["an unknown currency", VERIFIED_ABA_KHR.replace("៛", "€")],
    ["a refund-style wording we have not seen yet", VERIFIED_ABA_KHR.replace("paid by", "refunded to")],
    ["an impossible time", VERIFIED_ABA_KHR.replace("02:52 PM", "13:52 PM")],
  ])("does not count %s", (_label, text) => {
    expect(parseAba(text, options).ok).toBe(false);
  });
});
