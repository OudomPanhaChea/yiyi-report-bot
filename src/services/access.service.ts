import type { Repository } from "../database/repository.ts";
import { isBotOwner, type AppConfig } from "../shared/config.ts";
import type { Shop } from "../shared/types.ts";

/**
 * Who may do what:
 * - Bot owner (BOT_OWNER_IDS): creates shops, invites shop owners, can open every shop.
 * - Shop owner: everything inside their own shop(s), nothing outside.
 * - Anyone else: nothing (they only learn their own Telegram user ID from /start).
 */

export async function shopsFor(repo: Repository, config: AppConfig, userId: number): Promise<Shop[]> {
  return isBotOwner(config, userId) ? repo.listShops() : repo.shopsOwnedBy(userId);
}

export async function canManageShop(repo: Repository, config: AppConfig, userId: number | undefined, shopId: number): Promise<boolean> {
  if (userId === undefined) return false;
  return isBotOwner(config, userId) || repo.isShopOwner(shopId, userId);
}

/** True for the bot owner and for anyone who owns at least one shop. */
export async function isKnownUser(repo: Repository, config: AppConfig, userId: number | undefined): Promise<boolean> {
  if (userId === undefined) return false;
  return isBotOwner(config, userId) || (await repo.shopsOwnedBy(userId)).length > 0;
}

/**
 * The shop a private-chat command applies to: the only shop the person has, or the one they
 * picked with /shop. When there are several and none is picked, `choices` lists them.
 */
export async function currentShop(
  repo: Repository,
  config: AppConfig,
  userId: number,
): Promise<{ shop: Shop | undefined; choices: Shop[] }> {
  const shops = await shopsFor(repo, config, userId);
  if (shops.length === 1) return { shop: shops[0], choices: shops };
  const pickedId = await repo.getCurrentShopId(userId);
  return { shop: shops.find((s) => s.id === pickedId), choices: shops };
}
