import type { Repository } from "../database/repository.ts";
import type { Bank } from "../shared/types.ts";

/** What a group is used for. A group can be a bank group and the report group at the same time. */
export type GroupRole = Bank | "REPORT";

export interface ShopSettings {
  groups: Partial<Record<GroupRole, number>>;
  /** Telegram user IDs of the bots that have posted payments in each bank group (a bank may use several). */
  bankBots: Record<Bank, number[]>;
  /** Names of the owner's own accounts: money from these is a transfer, not income. */
  ownAccountNames: string[];
  weeklyReport: boolean;
  monthlyReport: boolean;
}

const KEYS = {
  group: (role: GroupRole) => `group.${role}`,
  bankBot: (bank: Bank) => `bank_bot.${bank}`,
  ownAccountNames: "own_account_names",
  weeklyReport: "report.weekly",
  monthlyReport: "report.monthly",
} as const;

const ROLES: readonly GroupRole[] = ["ABA", "ACLEDA", "REPORT"];

function toId(value: string | undefined): number | undefined {
  return value !== undefined && /^-?\d+$/.test(value) ? Number(value) : undefined;
}

function toNames(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === "string") : [];
  } catch {
    return [];
  }
}

export async function loadSettings(repo: Repository, shopId: number): Promise<ShopSettings> {
  const raw = await repo.getSettings(shopId);
  const groups: ShopSettings["groups"] = {};
  const bankBots: ShopSettings["bankBots"] = { ABA: [], ACLEDA: [] };
  for (const role of ROLES) {
    const id = toId(raw[KEYS.group(role)]);
    if (id !== undefined) groups[role] = id;
  }
  for (const bank of ["ABA", "ACLEDA"] as const) {
    // Stored as "123" (older versions) or "123,456".
    bankBots[bank] = (raw[KEYS.bankBot(bank)] ?? "").split(",").flatMap((part) => toId(part.trim()) ?? []);
  }
  return {
    groups,
    bankBots,
    ownAccountNames: toNames(raw[KEYS.ownAccountNames]),
    weeklyReport: raw[KEYS.weeklyReport] === "true",
    monthlyReport: raw[KEYS.monthlyReport] === "true",
  };
}

/** The shop a group belongs to and its role(s) there, or undefined for an unconnected group. */
export async function findShopForGroup(
  repo: Repository,
  chatId: number,
): Promise<{ shopId: number; roles: GroupRole[] } | undefined> {
  const rows = await repo.findGroupSettings(chatId);
  const first = rows[0];
  if (!first) return undefined;
  const roles = rows
    .filter((r) => r.shopId === first.shopId)
    .map((r) => r.key.slice("group.".length) as GroupRole)
    .filter((role) => ROLES.includes(role));
  return { shopId: first.shopId, roles };
}

export function bankOf(roles: readonly GroupRole[]): Bank | undefined {
  return roles.find((r): r is Bank => r !== "REPORT");
}

/**
 * Connects a group to a shop with a role. A group belongs to at most one shop, and can't be
 * both the ABA and the ACLEDA group. Changing a bank's group forgets its remembered bank bot,
 * which is re-learned from the first valid notification in the new group.
 */
export async function assignGroup(
  repo: Repository,
  shopId: number,
  role: GroupRole,
  chatId: number,
  userId: number,
): Promise<"ok" | "other_shop"> {
  const owner = await findShopForGroup(repo, chatId);
  if (owner && owner.shopId !== shopId) return "other_shop";

  const settings = await loadSettings(repo, shopId);
  const changes: Record<string, string | null> = { [KEYS.group(role)]: String(chatId) };
  if (role !== "REPORT") {
    const other: Bank = role === "ABA" ? "ACLEDA" : "ABA";
    if (settings.groups[other] === chatId) {
      changes[KEYS.group(other)] = null;
      changes[KEYS.bankBot(other)] = null;
    }
    if (settings.groups[role] !== chatId) changes[KEYS.bankBot(role)] = null;
  }
  await repo.saveSettings(shopId, changes, userId, `connect group as ${role}`);
  return "ok";
}

/** Removes every role this group has in its shop. */
export async function disconnectGroup(repo: Repository, shopId: number, chatId: number, userId: number): Promise<void> {
  const settings = await loadSettings(repo, shopId);
  const changes: Record<string, string | null> = {};
  for (const role of ROLES) {
    if (settings.groups[role] !== chatId) continue;
    changes[KEYS.group(role)] = null;
    if (role !== "REPORT") changes[KEYS.bankBot(role)] = null;
  }
  await repo.saveSettings(shopId, changes, userId, "disconnect group");
}

/** Adds a bot to the bank group's list of bots that post payments. */
export async function rememberBankBot(repo: Repository, shopId: number, bank: Bank, botUserId: number): Promise<void> {
  const known = (await loadSettings(repo, shopId)).bankBots[bank];
  if (known.includes(botUserId)) return;
  await repo.saveSettings(shopId, { [KEYS.bankBot(bank)]: [...known, botUserId].join(",") }, null, `new ${bank} payment bot`);
}

/** Telegram gives a group a new ID when it is upgraded to a supergroup; follow it. */
export async function migrateGroupId(repo: Repository, oldChatId: number, newChatId: number): Promise<boolean> {
  const rows = await repo.findGroupSettings(oldChatId);
  for (const row of rows) {
    await repo.saveSettings(row.shopId, { [row.key]: String(newChatId) }, null, "group upgraded to supergroup");
  }
  return rows.length > 0;
}

export async function saveOptions(
  repo: Repository,
  shopId: number,
  options: { weeklyReport?: boolean; monthlyReport?: boolean; ownAccountNames?: string[] },
  userId: number,
): Promise<void> {
  const changes: Record<string, string | null> = {};
  if (options.weeklyReport !== undefined) changes[KEYS.weeklyReport] = String(options.weeklyReport);
  if (options.monthlyReport !== undefined) changes[KEYS.monthlyReport] = String(options.monthlyReport);
  if (options.ownAccountNames !== undefined) changes[KEYS.ownAccountNames] = JSON.stringify(options.ownAccountNames);
  await repo.saveSettings(shopId, changes, userId, "settings changed");
}
