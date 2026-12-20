# Yiyi Report Bot

A small Telegram bot that reads ABA and ACLEDA payment notifications in Telegram groups,
records each payment once, and reports income in USD and KHR (never mixed). One bot can serve
several shops; each shop only ever sees its own money.

- Runs free on **Cloudflare Workers + D1**.
- Can move to a **VPS (Node.js + SQLite, Docker)** without changing the main code.

> **Status: Stages 1-11 of 12 done. Ready to deploy (see [DEPLOY.md](DEPLOY.md)), not deployed yet.** Do not rely on it to count real payments yet.
> The parsers match one real KHR sample from each bank; USD and morning (AM) formats are still unverified.

## Requirements

- Node.js **22.19 or newer** (Wrangler needs it). Node 24 LTS is recommended.
- A Cloudflare account (free plan is enough), needed from Stage 11.
- A bot created with @BotFather.

## Who can do what

| Person | How they get access | What they can do |
|---|---|---|
| **Bot owner** (you) | their Telegram ID in `BOT_OWNER_IDS` | create shops (`/newshop`), make invite links, remove shop owners, see and manage **every** shop |
| **Shop owner** | opens an invite link from the bot owner | connect their groups, reports, `/add` `/refund` `/adjust` `/review` `/settings`, **their shop(s) only** |
| Everyone else | – | nothing. In groups the bot stays silent; privately it only tells them their own user ID |

## How setup works (no config files for groups)

Only three values are set at deployment, as secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`
and `BOT_OWNER_IDS` (don't know your ID? deploy without it and send `/start`: the bot replies with it).
Everything else happens in Telegram:

1. **Bot owner:** send **/start** privately. The bot turns on what it needs (reading group messages
   and bot-to-bot messages).
2. **Bot owner:** `/newshop Yiyi Shop`. The bot replies with a one-time invite link (valid 7 days).
   Send it to the shop owner, or open it yourself if it's your shop.
3. **Shop owner:** open the link and tap Start. You are now the shop's owner.
4. **Shop owner:** add the bot to the shop's ABA group and make it an **admin**. It posts buttons;
   tap **ABA payments**. Do the same in the ACLEDA group (and optionally a report group).
5. When the bank bot posts a payment, the bot reacts 👍 once it is recorded.

People with more than one shop switch between them with `/shop`. In a group, commands always
apply to that group's shop.

Safety rules:
- Only bots' messages count (a bank may post from more than one bot). People chatting in the
  group are ignored. The first time a new bot's payment is counted, the shop owners get a private
  notice so they can remove it if it isn't their bank's.
- **Fallback:** if bank bot messages don't reach the bot, forward the notification to it
  privately (or inside the bank group). Only the shop owners' forwards are accepted, and
  duplicates are ignored.
- Every bank-bot message with an amount and a currency is counted, even in a format the bot has
  never seen (a general reader finds the amount). Not counted: refunds, reversals, failed or
  cancelled payments, withdrawals, money going out, balances, OTP codes and promotions.
- Only a message with no readable amount, or a date far from when it was sent, goes to
  `/review`, with a private alert. Waiting items are re-read automatically
  before every report; **Count it** in `/review` records one straight from its text.
- A group belongs to one shop; another shop can't take it over.
- If a stranger adds the bot to a group, it leaves immediately.
- Every manual change (add, refund, adjust, void, settings, owners) is kept in an audit log.
  Nothing is ever deleted: voided transactions can be restored.

## Commands

| Command | What it does |
|---|---|
| `/today` `/yesterday` `/week` `/month` `/year` | income report with ◀ ▶ buttons and bank switch |
| `/aba` `/acleda` | today, one bank only |
| `/summary` | net income for today, this week, month and year |
| `/report 2026-12` · `/report 2026-12-01 2026-12-15 aba` | any day, month, year or date range |
| `/transactions [count] [bank]` | latest transactions (names masked in groups) |
| `/export` · `/export 2026-11` · `/export 2026-12-01 2026-12-15 aba` | Excel file (also the 📥 button under every report) |
| `/add 12.50 usd aba [date] [note]` | record income by hand |
| `/refund #12 [amount] [reason]` | record a refund (reduces net income) |
| `/adjust #12 [amount/currency/type/date/void/restore/note …]` | correct a transaction |
| `/review` | notifications the bot couldn't read |
| `/settings` | weekly/monthly reports, your own account names (transfers) |
| `/setup` (in a group) · `/shop` · `/help` | group setup, switch shop, help |
| `/newshop NAME` · `/shops` | **bot owner only:** create shops, invites, owners |

## Automatic reports

Every night at **11:59 PM Phnom Penh time** each shop gets its daily report, with the same
buttons as `/today` (◀, Week, Month, 📥 Excel). Switch on more in `/settings`:

- **Weekly**: Sunday night, Monday–Sunday.
- **Monthly**: on the last day of the month.

Where reports go:
- To the shop's 📊 report group, if it has one. Otherwise privately to each shop owner.
- If the bot was removed from the report group, the report goes to the owners privately
  with a note.
- Shops that never connected a bank group are skipped.

The job runs at 23:59, then again at 00:15 and 00:45 to retry anything that failed (for
example Telegram being briefly unavailable). Each report is recorded in `report_deliveries`,
so it is sent **exactly once** per recipient, at most 3 attempts. On Cloudflare this uses two
cron triggers (`wrangler.jsonc`, in UTC); on the VPS the Node server has a small timer that
does the same.

Payments arriving in the last seconds before 23:59 still count for that day in `/yesterday`,
`/week` and the exports, but may be missing from the 23:59 message itself.

## The Excel export

One file per request, made by a small built-in writer (no ExcelJS, so the Worker stays tiny):

- **Summary**: USD and KHR tables (never mixed), each with ABA, ACLEDA and Total. Columns are
  payments, gross income, refunds, reversals and net income. Below them come key figures:
  average payment, average per day, best day, change vs the previous period, transfers,
  voided rows, and items waiting in `/review`.
- **Daily** (for more than one day) and **Monthly** (if the period spans months): net income
  per bank and currency, plus a total row.
- **Transactions**: Date, Time, Bank, Reference, Currency, Amount, Status, Type, Net effect,
  Customer, Source, Note, ID. Headers stay frozen and filters are on. Voided rows are struck
  through and refunds are red.

Totals are real Excel formulas that read the Transactions sheet, so they update if you correct
a row. Each formula also stores its value, so phone previews show the numbers straight away.
Customer names are shortened when the export is requested in a group.

The file is built after Telegram has been answered, so a slow export can never hold up
payment notifications. On Cloudflare's free plan (10 ms CPU per request, occasional overruns
tolerated) a month for a small shop is fine. A very busy year may be cut off: the bot then
leaves its "Preparing…" message in place. Export a shorter period, or run on the VPS
(no such limit).

## Deploying

Run `npm run setup:cloudflare` once and follow [DEPLOY.md](DEPLOY.md). It logs in to
Cloudflare, creates the database, deploys, stores the secrets and connects Telegram. The
bot token goes only into a hidden prompt.

## Running it locally

```bash
npm install
npm run check        # typecheck + tests
npm run dev          # local Worker via Wrangler (needs .dev.vars, see .dev.vars.example)
npm run start:node   # same app on plain Node.js (needs .env, see .env.example)
```

`GET /health` returns `{"ok":true,"config":"ok","database":"ok"}` when everything is fine.

## Layout

```
src/
  app.ts               shared HTTP handler: /health and the Telegram webhook (secret-checked)
  worker.ts            Cloudflare Workers entry point (only Cloudflare-specific file)
  scheduled.ts         nightly reports: schedule, who gets what, send once with retries
  server.ts            Node.js entry point for a VPS (SQLite file, migrations applied on start)
  bot/
    bot.ts             builds the bot: error handling, private-access check, handlers
    handlers/          notifications, setup, shops, reports, manage (add/refund/adjust/review/settings)
    formatters/        report and transaction message layouts
    commands/          command list and argument parsing
  database/
    repository.ts      the small Db interface + all SQL (works on D1 and SQLite alike)
    d1.ts, sqlite.ts   the two Db implementations
    migrations/        SQL schema, used by Wrangler and by sqlite.ts
  services/
    transaction.service.ts   parse → record once → or send to /review
    report.service.ts        gross, refunds, net, averages, comparisons
    export.service.ts        the Excel workbook: Summary, Daily, Monthly, Transactions
    settings.service.ts      per-shop group roles and options, stored in the database
    access.service.ts        who can see which shop
  export/
    xlsx.ts, zip.ts    minimal .xlsx writer (built-in CompressionStream, no libraries)
  parsers/
    aba.parser.ts      ABA "៛19,000 paid by … Trx. ID: …" notifications
    acleda.parser.ts   ACLEDA Khmer "លោកអ្នកបានទទួលប្រាក់ចំនួន … (Hash. …)" and "បានទទួល … លេខយោង …" notifications
    generic.parser.ts  general reader for formats not seen yet: any "money received" message with an amount
    common.ts          Khmer digits, 12-hour clock, year inference, transfer detection
  shared/
    config.ts          environment validation (Zod)
    money.ts           decimal-safe money: integers in hundredths, never floats
    time.ts, period.ts Asia/Phnom_Penh dates (UTC+7), weeks Monday–Sunday
    types.ts, utils.ts
scripts/
  setup-cloudflare.ts  guided deployment (npm run setup:cloudflare, npm run webhook:info)
tests/                 Vitest tests
```

## How money and duplicates are handled

- Amounts are stored as whole numbers of hundredths (`USD 12.50` → `1250`). USD and KHR are
  always summed separately.
- Every transaction keeps its original notification text.
- The database itself refuses duplicates: one Telegram message can create at most one
  transaction, and a bank reference can be recorded only once per bank and type.
- Nothing is deleted. Cancelling sets the status to `VOIDED`, and every manual change writes
  the old and new values to `audit_log` in the same atomic step.

## Bank notification formats

| Bank | Verified from a real message | Still assumed (not yet seen) |
|---|---|---|
| ABA | KHR (`៛`), English text, date without year, `Trx. ID` | USD (`$`), refunds/reversals |
| ACLEDA | KHR (`រៀល`), Khmer text and digits, PM (`ល្ងាច`), `Hash.`; short format with `លេខយោង` | USD (`ដុល្លារ`), AM (`ព្រឹក`), refunds/reversals |

A notification that matches neither is read by the general reader (amount + currency, Telegram
time, labelled reference or a text fingerprint). Only if that fails too does it go to `/review`.
Fixtures in `tests/parsers/fixtures.ts` keep the real formats but use fictional names and IDs.
