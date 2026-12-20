export const BANKS = ["ABA", "ACLEDA"] as const;
export type Bank = (typeof BANKS)[number];

export const CURRENCIES = ["USD", "KHR"] as const;
export type Currency = (typeof CURRENCIES)[number];

/**
 * PAYMENT  — customer paid the shop (the only type that counts as gross income)
 * REFUND   — shop gave money back to a customer (reduces net income)
 * REVERSAL — bank reversed a payment (reduces net income)
 * TRANSFER — money moved between the owner's own accounts (never income)
 * Messages the parser can't classify are not transactions: they go to unrecognized_messages for /review.
 */
export const TRANSACTION_TYPES = ["PAYMENT", "REFUND", "REVERSAL", "TRANSFER"] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];

/** VOIDED = cancelled by an admin. Rows are never deleted, so history stays intact. */
export const TRANSACTION_STATUSES = ["SUCCESS", "FAILED", "VOIDED"] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

export type TransactionSource = "TELEGRAM" | "MANUAL";

export interface Shop {
  id: number;
  name: string;
}

export interface NewTransaction {
  shopId: number;
  bank: Bank;
  type: TransactionType;
  status: TransactionStatus;
  currency: Currency;
  /** Amount × 100 as an integer (USD 12.50 → 1250, KHR 20,000 → 2000000). Always positive. */
  amountMinor: number;
  reference: string | null;
  customerName: string | null;
  /** UTC ISO-8601 timestamp of the bank transaction. */
  transactionAt: string;
  source: TransactionSource;
  chatId: number | null;
  messageId: number | null;
  /** Original notification text, kept so a wrong parse can be investigated. */
  rawText: string | null;
  /** For refunds: the payment being refunded, if known. */
  refundOf: number | null;
  note: string | null;
  /** Telegram user ID of the admin, for manual entries. */
  createdBy: number | null;
}

export interface Transaction extends NewTransaction {
  id: number;
  /** Shop-local date (Asia/Phnom_Penh), YYYY-MM-DD. Reports group by this. */
  businessDate: string;
  createdAt: string;
  updatedAt: string;
}

/** Raw environment values as given by Wrangler (`env`) or Node.js (`process.env`). */
export type RawEnv = Readonly<Record<string, unknown>>;
