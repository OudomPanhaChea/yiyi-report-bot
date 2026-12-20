# Deploying to Cloudflare (free plan)

You do this once. Afterwards everything else, like shops, groups and settings, is done
from Telegram.

## Before you start

1. **Node.js 24 LTS** from <https://nodejs.org> (Wrangler needs 22.19 or newer).
   Check with `node --version`.
2. **A free Cloudflare account**: <https://dash.cloudflare.com/sign-up>.
3. **Your bot**: in Telegram, open **@BotFather**, send `/newbot`, choose a name and a
   username. BotFather replies with a **token**. Keep it secret: you will only paste it into
   the setup's hidden prompt, never into a chat or a file.

## Setup: one command

Open **PowerShell** (or Windows Terminal) in the project folder and run:

```powershell
npm install
npm run check              # all tests should pass
npm run setup:cloudflare
```

The setup goes through 7 steps and asks you for four things:

| Step | What happens | What you do |
|---|---|---|
| 1. Login | Wrangler logs in to Cloudflare | a browser opens: log in and click **Allow** |
| 2. Database | creates the `shop-income` D1 database (Asia-Pacific) and saves its ID in `wrangler.jsonc` | nothing |
| 3. Tables | creates the tables | type **y** to confirm |
| 4. Deploy | uploads the bot (the first time, Cloudflare may ask you to pick a `workers.dev` name) | answer if asked |
| 5. Token | checks the token with Telegram | paste the BotFather token (shown as `****`) and enter your Telegram user ID, or press Enter if you don't know it |
| 6. Secrets | stores the token, a new random webhook secret and your ID as Cloudflare secrets | nothing |
| 7. Webhook | tells Telegram to send updates to your bot | nothing |

You can run it again at any time, for example to change the token. It reuses the database
and replaces the secrets.

## Then, in Telegram

1. Open your bot and send **/start**. As the bot owner, this also turns on the bot's group
   settings (reading group messages and bank-bot messages). If it can't, it tells you exactly
   what to switch on in @BotFather.
   - Didn't enter your user ID during setup? `/start` shows it. Run
     `npx wrangler secret put BOT_OWNER_IDS`, paste the number, and send `/start` again.
2. **/newshop Yiyi Shop** gives you an invite link. Open it yourself if it's your shop, or send
   it to the shop's owner.
3. The shop owner adds the bot to the **ABA group** and makes it **admin**. The bot posts
   buttons: tap **ABA payments**. Do the same for the **ACLEDA group**, and optionally a
   **report group** for the 11:59 PM reports.
4. When the next payment arrives, the bot reacts 👍 and `/today` shows it.

> ⚠️ Only one real KHR sample per bank has been checked so far. Watch the first days closely
> (compare `/today` with the bank apps) and send USD, morning (AM) and refund notifications
> so the parsers can be verified.

## Everyday commands

| Task | Command |
|---|---|
| Deploy a code update | `npm run deploy` |
| …if the update adds a database migration | `npm run db:migrate` first |
| Live logs (no customer names or message texts are logged) | `npm run logs` |
| Is Telegram reaching the bot? | `npm run webhook:info` |
| Add or change bot owner IDs | `npx wrangler secret put BOT_OWNER_IDS` |
| Token leaked? | `/revoke` in @BotFather, then `npm run setup:cloudflare` again |

## Backups

- **Time Travel:** D1 keeps a restore history automatically. It covers 7 days on the free
  plan. See `npx wrangler d1 time-travel info shop-income`.
- **Your own copy:** download the whole database with
  `npx wrangler d1 export shop-income --remote --output=backups/shop.sql`.
  The file contains customer names: keep it private. The `backups/` folder is excluded
  from git.

## Free plan limits (more than enough for a small shop)

| | Free limit | This bot uses |
|---|---|---|
| Worker requests | 100,000 / day | one per Telegram message or button tap |
| CPU per request | 10 ms (occasional overruns tolerated) | about 1–3 ms per message; Excel exports more (see README) |
| D1 storage | 5 GB | a few MB per year |
| D1 rows written | 100,000 / day | a few per payment |
| Cron triggers | 5 per account | 2 |

Current figures: <https://developers.cloudflare.com/workers/platform/limits/> and
<https://developers.cloudflare.com/d1/platform/limits/>.

## Without the setup script (manual steps)

```powershell
npx wrangler login
npx wrangler d1 create shop-income --location apac   # copy the database_id into wrangler.jsonc
npx wrangler d1 migrations apply shop-income --remote
npx wrangler deploy                                  # note the https://….workers.dev address
npx wrangler secret put TELEGRAM_BOT_TOKEN           # hidden prompt
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET      # 16-256 characters: A-Z a-z 0-9 _ -
npx wrangler secret put BOT_OWNER_IDS
```

Then register the webhook with Telegram's `setWebhook`. Set `url` to
`https://…workers.dev/telegram/webhook`, `secret_token` to the same webhook secret, and
`allowed_updates` to `["message","callback_query","my_chat_member"]`. The setup script
does exactly this.
