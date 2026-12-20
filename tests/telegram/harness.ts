import type { Transformer } from "grammy";
import type { BotFullInfo, Update } from "grammy/types";
import { handleRequest } from "../../src/app.ts";
import { Repository, type Db } from "../../src/database/repository.ts";
import { sqliteTestDb, TEST_ENV } from "../helpers.ts";

// Fictional Telegram IDs. Shops #1 "Test Shop" and #2 "Other Shop" come from sqliteTestDb().
export const BOT_OWNER = 111; // BOT_OWNER_IDS in TEST_ENV
export const OWNER = 222; // owner of shop #1
export const OTHER_OWNER = 333; // owner of shop #2 only
export const STRANGER = 999;
export const SHOP = 1;
export const OTHER_SHOP = 2;
export const OUR_BOT = 123456789;
export const ABA_BOT = 5001;
export const ACLEDA_BOT = 5002;
export const OTHER_BOT = 5003;
export const ABA_GROUP = -1001111111111;
export const ACLEDA_GROUP = -1002222222222;
export const REPORT_GROUP = -1003333333333;
export const UNKNOWN_GROUP = -1009999999999;

export const BOT_INFO = {
  id: OUR_BOT,
  is_bot: true,
  first_name: "Shop Income Bot",
  username: "shop_income_test_bot",
  can_join_groups: true,
  can_read_all_group_messages: true,
  supports_inline_queries: false,
} as unknown as BotFullInfo;

export interface ApiCall {
  method: string;
  payload: Record<string, unknown>;
}

const user = (id: number, isBot = false) => ({ id, is_bot: isBot, first_name: `User ${id}` });
const groupChat = (id: number) => ({ id, type: "supergroup" as const, title: `Group ${id}` });

let nextUpdateId = 1;
let nextMessageId = 100;
const unix = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** Fixed "now" for tests: Sunday 20 Dec 2026, 3:00 PM in Phnom Penh. */
export const NOW = new Date("2026-12-20T08:00:00Z");

export function createHarness(options: { env?: Record<string, unknown>; db?: Db; now?: Date } = {}) {
  const db = options.db ?? sqliteTestDb();
  const now = () => options.now ?? NOW;
  const repo = new Repository(db, now);
  void db.run(
    `INSERT INTO shop_owners (shop_id, user_id, name, added_by, created_at) VALUES
     (1, ${OWNER}, 'Shop Owner', 111, '2026-12-01T00:00:00Z'), (2, ${OTHER_OWNER}, 'Other Owner', 111, '2026-12-01T00:00:00Z')`,
  );
  const calls: ApiCall[] = [];
  const state = { botIsGroupAdmin: true, failMethods: new Set<string>(), blockedChats: new Set<number>() };

  const transformer: Transformer = async (_prev, method, payload) => {
    const p = (payload ?? {}) as Record<string, unknown>;
    calls.push({ method, payload: p });
    if (state.failMethods.has(method)) {
      return { ok: false, error_code: 400, description: `Bad Request: ${method} failed (test)` } as never;
    }
    if (state.blockedChats.has(Number(p.chat_id))) {
      return { ok: false, error_code: 403, description: "Forbidden: bot was kicked from the chat (test)" } as never;
    }
    const results: Record<string, unknown> = {
      getMe: BOT_INFO,
      getChatMember: { status: state.botIsGroupAdmin ? "administrator" : "member", user: user(OUR_BOT, true) },
      sendMessage: { message_id: nextMessageId++, date: unix("2026-12-20T08:00:00Z"), chat: { id: p.chat_id, type: "private" }, text: p.text },
      editMessageText: true,
    };
    return { ok: true, result: method in results ? results[method] : true } as never;
  };

  const background: Promise<unknown>[] = [];

  async function send(update: object, secret: string | null = TEST_ENV.TELEGRAM_WEBHOOK_SECRET) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (secret !== null) headers["x-telegram-bot-api-secret-token"] = secret;
    const response = await handleRequest(
      new Request("https://bot.example/telegram/webhook", { method: "POST", headers, body: JSON.stringify(update) }),
      { env: options.env ?? TEST_ENV, db, now, telegram: { botInfo: BOT_INFO, transformer }, waitUntil: (p) => background.push(p) },
    );
    // Finish background work (exports) so tests can check its result.
    await Promise.all(background.splice(0));
    return response;
  }

  return {
    db,
    repo,
    calls,
    state,
    send,
    callsTo: (method: string) => calls.filter((c) => c.method === method),
    /** The same runtime the webhook uses, for calling the scheduled reports directly. */
    runtime: (at: Date) => ({ env: options.env ?? TEST_ENV, db, now: () => at, telegram: { botInfo: BOT_INFO, transformer } }),
    /** Connects shop #1's groups as if its owner had tapped the setup buttons. */
    async connectGroups() {
      await repo.saveSettings(
        SHOP,
        { "group.ABA": String(ABA_GROUP), "group.ACLEDA": String(ACLEDA_GROUP), "group.REPORT": String(REPORT_GROUP) },
        OWNER,
        "test setup",
      );
    },
    async transactionCount(shopId = SHOP) {
      return (await repo.listTransactions({ shopId, from: "2000-01-01", to: "2100-01-01" })).length;
    },
    /** Text of the last message the bot sent. */
    lastText() {
      const sent = calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText");
      return String(sent.at(-1)?.payload.text ?? "");
    },
  };
}

// ---- Update builders (shapes follow the Telegram Bot API) ----

export function groupMessage(opts: {
  chatId: number;
  fromId: number;
  isBot?: boolean;
  text: string;
  date?: string;
  messageId?: number;
  forwardedFrom?: { botId: number; date: string };
  senderChat?: boolean;
}): Update {
  return {
    update_id: nextUpdateId++,
    message: {
      message_id: opts.messageId ?? nextMessageId++,
      date: unix(opts.date ?? "2026-12-20T07:52:04Z"),
      chat: groupChat(opts.chatId),
      from: user(opts.fromId, opts.isBot ?? false),
      text: opts.text,
      ...(opts.forwardedFrom
        ? { forward_origin: { type: "user", date: unix(opts.forwardedFrom.date), sender_user: user(opts.forwardedFrom.botId, true) } }
        : {}),
      ...(opts.senderChat ? { sender_chat: groupChat(opts.chatId) } : {}),
    },
  } as unknown as Update;
}

export function privateMessage(opts: { fromId: number; text: string; forwardedFrom?: { botId: number; date: string }; firstName?: string }): Update {
  return {
    update_id: nextUpdateId++,
    message: {
      message_id: nextMessageId++,
      date: unix("2026-12-20T08:00:00Z"),
      chat: { id: opts.fromId, type: "private", first_name: opts.firstName ?? `User ${opts.fromId}` },
      from: { ...user(opts.fromId), ...(opts.firstName ? { first_name: opts.firstName } : {}) },
      text: opts.text,
      ...(opts.text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: opts.text.split(" ")[0]!.length }] } : {}),
      ...(opts.forwardedFrom
        ? { forward_origin: { type: "user", date: unix(opts.forwardedFrom.date), sender_user: user(opts.forwardedFrom.botId, true) } }
        : {}),
    },
  } as unknown as Update;
}

export function groupCommand(chatId: number, fromId: number, command: string): Update {
  const update = groupMessage({ chatId, fromId, text: command }) as unknown as { message: Record<string, unknown> };
  update.message.entities = [{ type: "bot_command", offset: 0, length: command.split(" ")[0]!.length }];
  return update as unknown as Update;
}

export function botAddedToGroup(chatId: number, byUserId: number, newStatus: "member" | "administrator" = "member", oldStatus = "left"): Update {
  return {
    update_id: nextUpdateId++,
    my_chat_member: {
      chat: groupChat(chatId),
      from: user(byUserId),
      date: unix("2026-12-20T08:00:00Z"),
      old_chat_member: { status: oldStatus, user: user(OUR_BOT, true) },
      new_chat_member: { status: newStatus, user: user(OUR_BOT, true) },
    },
  } as unknown as Update;
}

/** A button tap (callback query) on a message in a group or private chat. */
export function buttonTap(chatId: number, fromId: number, data: string): Update {
  return setupButton(chatId, fromId, data);
}

export function setupButton(chatId: number, fromId: number, data: string): Update {
  return {
    update_id: nextUpdateId++,
    callback_query: {
      id: `cb-${nextUpdateId}`,
      from: user(fromId),
      chat_instance: "test",
      data,
      message: {
        message_id: nextMessageId++,
        date: unix("2026-12-20T08:00:00Z"),
        chat: chatId > 0 ? { id: chatId, type: "private", first_name: "User" } : groupChat(chatId),
        from: user(OUR_BOT, true),
        text: "previous message",
      },
    },
  } as unknown as Update;
}

export function groupMigrated(oldChatId: number, newChatId: number): Update {
  return {
    update_id: nextUpdateId++,
    message: {
      message_id: nextMessageId++,
      date: unix("2026-12-20T08:00:00Z"),
      chat: { id: oldChatId, type: "group", title: "Old group" },
      from: user(OWNER),
      migrate_to_chat_id: newChatId,
    },
  } as unknown as Update;
}
