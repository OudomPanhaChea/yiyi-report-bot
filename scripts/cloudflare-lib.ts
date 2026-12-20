// Small helpers for scripts/setup-cloudflare.ts, kept separate so they can be tested.

export const DATABASE_NAME = "shop-income";
export const MIN_NODE: readonly [number, number] = [22, 19];

/** The update types the bot handles. Telegram sends nothing else to the webhook. */
export const ALLOWED_UPDATES = ["message", "callback_query", "my_chat_member"] as const;

export function nodeVersionOk(version: string): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

/** A random webhook secret: 32 bytes as base64url (43 characters, valid for Telegram). */
export function newWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The database's ID from `wrangler d1 list --json` output. */
export function findDatabaseId(listJson: string, name = DATABASE_NAME): string | undefined {
  const list = JSON.parse(listJson) as { name?: string; uuid?: string }[];
  return list.find((db) => db.name === name)?.uuid;
}

/** Writes the database ID into wrangler.jsonc, keeping comments and layout. */
export function setDatabaseId(config: string, id: string, name = DATABASE_NAME): string {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`Unexpected database ID: ${id}`);
  const pattern = new RegExp(`("database_name":\\s*"${name}"[\\s\\S]*?"database_id":\\s*")[^"]*(")`);
  if (!pattern.test(config)) throw new Error(`No d1_databases entry for "${name}" in wrangler.jsonc`);
  return config.replace(pattern, `$1${id}$2`);
}

/** The Worker's address(es) from Wrangler's output file (one JSON object per line). */
export function deployTargets(outputFile: string): string[] {
  const targets: string[] = [];
  for (const line of outputFile.split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as { type?: string; targets?: unknown };
      if (entry.type === "deploy" && Array.isArray(entry.targets)) {
        targets.push(...entry.targets.filter((t): t is string => typeof t === "string" && t.startsWith("https://")));
      }
    } catch {
      // not a JSON line
    }
  }
  return targets;
}

export function webhookUrl(base: string): string {
  const url = new URL(base);
  if (url.protocol !== "https:") throw new Error("The Worker address must start with https://");
  return `${url.origin}/telegram/webhook`;
}
