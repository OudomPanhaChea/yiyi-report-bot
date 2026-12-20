/**
 * Notification fixtures. Names, account digits, references and the shop name are FICTIONAL.
 *
 * VERIFIED_* fixtures copy the exact format, wording, symbols and spacing of real notifications
 * the owner supplied (2026-12-20), with only personal details replaced.
 *
 * ASSUMED_* fixtures are variants we have NOT seen in a real message yet (USD amounts, AM times).
 * Replace or confirm them once real examples arrive; until then, treat them as unverified.
 */

// ---- ABA (group: ABA notifications, sent by the ABA PayWay bot) ----

export const VERIFIED_ABA_KHR =
  "៛19,000 paid by SOK DARA (*123) on Dec 20, 02:52 PM via ABA PAY at YIYI SHOP. Trx. ID: 100000000000001, APV: 111111.";

export const ASSUMED_ABA_USD =
  "$12.50 paid by SOK DARA (*123) on Dec 20, 09:05 AM via ABA PAY at YIYI SHOP. Trx. ID: 100000000000002, APV: 222222.";

// ---- ACLEDA (group: ACLEDA notifications) ----

export const VERIFIED_ACLEDA_KHR =
  "លោកអ្នកបានទទួលប្រាក់ចំនួន 9,000 រៀល  ពីឈ្មោះ CHAN SOPHEA ធនាគារ ABA Bank តាមការស្កេន  KHQR ថ្ងៃទី ២០ ធ្នូ ២០២៦ ម៉ោង ០២:២៦ល្ងាច នៅ YIYI SHOP , STAND:0000000001 (Hash. 1a2b3c4d).";

export const ASSUMED_ACLEDA_USD_MORNING =
  "លោកអ្នកបានទទួលប្រាក់ចំនួន 12.50 ដុល្លារ  ពីឈ្មោះ CHAN SOPHEA ធនាគារ ABA Bank តាមការស្កេន  KHQR ថ្ងៃទី ២០ ធ្នូ ២០២៦ ម៉ោង ០៩:១៥ព្រឹក នៅ YIYI SHOP , STAND:0000000001 (Hash. 5e6f7a8b).";

/** ACLEDA's short format (layout verified 20 Dec 2026 from a real message; name, phone and numbers are fictional). */
export const VERIFIED_ACLEDA_SHORT_KHR =
  "បានទទួល 6,000 រៀល ពី 012***3456 CHAN SOPHEA, ថ្ងៃទី២០ ធ្នូ ២០២៦, ០២:២៦ល្ងាច, លេខយោង 12345678901, នៅ YIYI SHOP STAND: 0000000001.";
