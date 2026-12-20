-- Initial schema. Applied by `wrangler d1 migrations apply` (Cloudflare) and by
-- src/database/sqlite.ts (VPS). Both are SQLite, so this one file serves both.

-- One row per shop using the bot. The bot owner (BOT_OWNER_IDS) creates shops.
CREATE TABLE shops (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  created_by INTEGER NOT NULL,
  created_at TEXT    NOT NULL
);

-- People who own (and may fully manage) a shop. Added via single-use invite links.
CREATE TABLE shop_owners (
  shop_id    INTEGER NOT NULL REFERENCES shops (id),
  user_id    INTEGER NOT NULL,
  name       TEXT,
  added_by   INTEGER NOT NULL,
  created_at TEXT    NOT NULL,
  PRIMARY KEY (shop_id, user_id)
);

CREATE INDEX shop_owners_user ON shop_owners (user_id);

CREATE TABLE shop_invites (
  code       TEXT    PRIMARY KEY,
  shop_id    INTEGER NOT NULL REFERENCES shops (id),
  created_by INTEGER NOT NULL,
  created_at TEXT    NOT NULL,
  expires_at TEXT    NOT NULL,
  used_by    INTEGER,
  used_at    TEXT
);

-- Every recorded money movement. Rows are never deleted: cancelling sets status = 'VOIDED'.
CREATE TABLE transactions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id        INTEGER NOT NULL REFERENCES shops (id),
  bank           TEXT    NOT NULL CHECK (bank IN ('ABA', 'ACLEDA')),
  type           TEXT    NOT NULL CHECK (type IN ('PAYMENT', 'REFUND', 'REVERSAL', 'TRANSFER')),
  status         TEXT    NOT NULL CHECK (status IN ('SUCCESS', 'FAILED', 'VOIDED')),
  currency       TEXT    NOT NULL CHECK (currency IN ('USD', 'KHR')),
  -- Amount x 100 as an integer (USD 12.50 = 1250). Never a floating-point number.
  amount_minor   INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  reference      TEXT,
  customer_name  TEXT,
  transaction_at TEXT    NOT NULL, -- UTC ISO-8601
  business_date  TEXT    NOT NULL, -- Asia/Phnom_Penh date, YYYY-MM-DD
  source         TEXT    NOT NULL CHECK (source IN ('TELEGRAM', 'MANUAL')),
  chat_id        INTEGER,
  message_id     INTEGER,
  raw_text       TEXT,
  refund_of      INTEGER REFERENCES transactions (id),
  note           TEXT,
  created_by     INTEGER,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL
);

-- Duplicate prevention, enforced by the database itself:
-- 1. The same bank reference can only be recorded once per shop and type
--    (a refund/reversal may legitimately quote the original payment's reference).
CREATE UNIQUE INDEX transactions_reference_unique
  ON transactions (shop_id, bank, type, reference) WHERE reference IS NOT NULL;
-- 2. One Telegram message can only ever produce one transaction (covers webhook retries).
CREATE UNIQUE INDEX transactions_message_unique
  ON transactions (chat_id, message_id) WHERE chat_id IS NOT NULL;

CREATE INDEX transactions_shop_date ON transactions (shop_id, business_date);
CREATE INDEX transactions_shop_bank_date ON transactions (shop_id, bank, business_date);
CREATE INDEX transactions_refund_of ON transactions (refund_of) WHERE refund_of IS NOT NULL;

-- Notifications from a bank group that could not be parsed. Never counted as income;
-- shown by /review until an owner resolves them.
CREATE TABLE unrecognized_messages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id       INTEGER NOT NULL REFERENCES shops (id),
  bank          TEXT    CHECK (bank IN ('ABA', 'ACLEDA')),
  chat_id       INTEGER NOT NULL,
  message_id    INTEGER NOT NULL,
  text          TEXT    NOT NULL,
  reason        TEXT    NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  resolved_by   INTEGER,
  resolved_note TEXT,
  resolved_at   TEXT,
  received_at   TEXT    NOT NULL,
  UNIQUE (chat_id, message_id)
);

CREATE INDEX unrecognized_messages_shop_status ON unrecognized_messages (shop_id, status, id);

-- Append-only record of every manual change (who, what, before and after).
-- user_id 0 = an automatic change made by the bot itself.
CREATE TABLE audit_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id        INTEGER,
  user_id        INTEGER NOT NULL,
  action         TEXT    NOT NULL,
  transaction_id INTEGER REFERENCES transactions (id),
  before_json    TEXT,
  after_json     TEXT,
  reason         TEXT,
  created_at     TEXT    NOT NULL
);

CREATE INDEX audit_log_transaction ON audit_log (transaction_id);

-- Per-shop settings changed from Telegram (/setup, /settings): which group is which, options, etc.
CREATE TABLE settings (
  shop_id    INTEGER NOT NULL REFERENCES shops (id),
  key        TEXT    NOT NULL,
  value      TEXT    NOT NULL,
  updated_by INTEGER,
  updated_at TEXT    NOT NULL,
  PRIMARY KEY (shop_id, key)
);

CREATE INDEX settings_value ON settings (key, value);

-- Which shop a person is currently working on in private chat (for people with several shops).
CREATE TABLE user_state (
  user_id    INTEGER PRIMARY KEY,
  shop_id    INTEGER NOT NULL REFERENCES shops (id),
  updated_at TEXT    NOT NULL
);

-- Scheduled reports (daily 23:59, optional weekly/monthly): one row per report and recipient,
-- so a report is sent once even when the schedule runs again to retry failures.
CREATE TABLE report_deliveries (
  id          INTEGER PRIMARY KEY,
  shop_id     INTEGER NOT NULL REFERENCES shops (id),
  kind        TEXT    NOT NULL CHECK (kind IN ('DAILY', 'WEEKLY', 'MONTHLY')),
  period_from TEXT    NOT NULL,
  chat_id     INTEGER NOT NULL,
  status      TEXT    NOT NULL CHECK (status IN ('SENDING', 'SENT', 'FAILED')),
  attempts    INTEGER NOT NULL DEFAULT 1,
  last_error  TEXT,
  message_id  INTEGER,
  updated_at  TEXT    NOT NULL,
  UNIQUE (shop_id, kind, period_from, chat_id)
);
