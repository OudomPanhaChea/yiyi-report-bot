import { describe, expect, it } from "vitest";
import { TEST_ENV } from "../helpers.ts";
import {
  ABA_GROUP,
  BOT_OWNER,
  botAddedToGroup,
  buttonTap,
  createHarness,
  groupCommand,
  groupMigrated,
  OTHER_OWNER,
  OTHER_SHOP,
  OWNER,
  privateMessage,
  REPORT_GROUP,
  SHOP,
  STRANGER,
} from "./harness.ts";

type Keyboard = { inline_keyboard: { text: string; callback_data: string }[][] };
const buttonsOf = (payload: Record<string, unknown> | undefined) =>
  ((payload?.reply_markup as Keyboard | undefined)?.inline_keyboard ?? []).flat().map((b) => b.callback_data);

describe("adding the bot to a group", () => {
  it("asks a shop owner what the group is for, with buttons for their shop", async () => {
    const h = createHarness();
    await h.send(botAddedToGroup(ABA_GROUP, OWNER));
    const [prompt] = h.callsTo("sendMessage");
    expect(prompt?.payload.chat_id).toBe(ABA_GROUP);
    expect(prompt?.payload.text).toContain("What should I use this group for?");
    expect(prompt?.payload.text).toContain("Test Shop");
    expect(buttonsOf(prompt?.payload)).toEqual(["setup:1:ABA", "setup:1:ACLEDA", "setup:1:REPORT", "setup:1:cancel"]);
  });

  it("asks the bot owner which shop first, because they can see several", async () => {
    const h = createHarness();
    await h.send(botAddedToGroup(ABA_GROUP, BOT_OWNER));
    expect(buttonsOf(h.callsTo("sendMessage")[0]?.payload)).toEqual(["setupshop:1", "setupshop:2"]);
    await h.send(buttonTap(ABA_GROUP, BOT_OWNER, "setupshop:2"));
    expect(buttonsOf(h.callsTo("editMessageText")[0]?.payload)).toContain("setup:2:ABA");
  });

  it("leaves immediately if a stranger adds it", async () => {
    const h = createHarness();
    await h.send(botAddedToGroup(ABA_GROUP, STRANGER));
    expect(h.callsTo("leaveChat")[0]?.payload.chat_id).toBe(ABA_GROUP);
    expect(h.callsTo("sendMessage")).toHaveLength(0);
  });

  it("thanks the owner when made admin in a bank group", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(botAddedToGroup(ABA_GROUP, OWNER, "administrator", "member"));
    expect(h.lastText()).toContain("I'm an admin now");
  });

  it("warns the shop owner privately if removed from a connected group", async () => {
    const h = createHarness();
    await h.connectGroups();
    await h.send(botAddedToGroup(ABA_GROUP, STRANGER, "left" as never, "administrator"));
    expect(h.callsTo("sendMessage")[0]?.payload).toMatchObject({ chat_id: OWNER });
    expect(h.lastText()).toContain("removed from the ABA payments group");
  });
});

describe("setup buttons", () => {
  it("connects the group when the shop owner taps a button, and shows a checklist", async () => {
    const h = createHarness();
    h.state.botIsGroupAdmin = false;
    await h.send(buttonTap(ABA_GROUP, OWNER, "setup:1:ABA"));

    expect((await h.repo.getSettings(SHOP))["group.ABA"]).toBe(String(ABA_GROUP));
    const checklist = h.lastText();
    expect(checklist).toContain("This is now the ABA payments group");
    expect(checklist).toContain("I'm not an admin yet");
    expect(checklist).toContain("I can read all messages");
  });

  it("refuses taps from strangers and from owners of other shops", async () => {
    const h = createHarness();
    await h.send(buttonTap(ABA_GROUP, STRANGER, "setup:1:ABA"));
    await h.send(buttonTap(ABA_GROUP, OTHER_OWNER, "setup:1:ABA"));
    expect(await h.repo.getSettings(SHOP)).toEqual({});
    expect(h.callsTo("answerCallbackQuery").every((c) => c.payload.show_alert === true)).toBe(true);
  });

  it("won't let a second shop take over a group that belongs to another shop", async () => {
    const h = createHarness();
    await h.send(buttonTap(ABA_GROUP, OWNER, "setup:1:ABA"));
    await h.send(buttonTap(ABA_GROUP, OTHER_OWNER, "setup:2:ABA"));
    expect(await h.repo.getSettings(OTHER_SHOP)).toEqual({});
    expect(h.callsTo("answerCallbackQuery").at(-1)?.payload).toMatchObject({ text: "This group is already connected to another shop." });
  });

  it("moves a group from ABA to ACLEDA without leaving it as both", async () => {
    const h = createHarness();
    await h.send(buttonTap(ABA_GROUP, OWNER, "setup:1:ABA"));
    await h.send(buttonTap(ABA_GROUP, OWNER, "setup:1:ACLEDA"));
    const settings = await h.repo.getSettings(SHOP);
    expect(settings["group.ACLEDA"]).toBe(String(ABA_GROUP));
    expect(settings["group.ABA"]).toBeUndefined();
  });

  it("can disconnect a group", async () => {
    const h = createHarness();
    await h.send(buttonTap(ABA_GROUP, OWNER, "setup:1:ABA"));
    await h.send(groupCommand(ABA_GROUP, OWNER, "/setup"));
    expect(buttonsOf(h.callsTo("sendMessage").at(-1)?.payload)).toContain("setup:1:disconnect");
    await h.send(buttonTap(ABA_GROUP, OWNER, "setup:1:disconnect"));
    expect(await h.repo.getSettings(SHOP)).toEqual({});
  });

  it("records every setup change in the audit log", async () => {
    const h = createHarness();
    await h.send(buttonTap(REPORT_GROUP, OWNER, "setup:1:REPORT"));
    const rows = await h.db.all<{ action: string; user_id: number; shop_id: number; after_json: string }>("SELECT * FROM audit_log");
    expect(rows).toEqual([expect.objectContaining({ action: "settings", user_id: OWNER, shop_id: SHOP })]);
    expect(JSON.parse(rows[0]!.after_json)).toEqual({ "group.REPORT": String(REPORT_GROUP) });
  });

  it("/setup in a group shows the buttons again (owners only)", async () => {
    const h = createHarness();
    await h.send(groupCommand(ABA_GROUP, STRANGER, "/setup"));
    expect(h.callsTo("sendMessage")).toHaveLength(0);
    await h.send(groupCommand(ABA_GROUP, OWNER, "/setup"));
    expect(h.lastText()).toContain("What should I use this group for?");
  });

  it("follows the group when Telegram upgrades it to a supergroup", async () => {
    const h = createHarness();
    await h.repo.saveSettings(SHOP, { "group.ABA": "-4001" }, OWNER, "test");
    await h.send(groupMigrated(-4001, ABA_GROUP));
    expect((await h.repo.getSettings(SHOP))["group.ABA"]).toBe(String(ABA_GROUP));
  });
});

describe("/start", () => {
  it("for the bot owner: configures the bot's Telegram settings and command menus", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: BOT_OWNER, text: "/start" }));
    expect(h.callsTo("setMySettings")[0]?.payload).toEqual({ can_read_all_group_messages: true, can_communicate_with_bots: true });
    const menus = h.callsTo("setMyCommands");
    expect(menus).toHaveLength(2); // everyone + the bot owner's own extended menu
    expect(menus[1]?.payload.scope).toEqual({ type: "chat", chat_id: BOT_OWNER });
    expect(h.lastText()).toContain("Bot owner");
  });

  it("for a shop owner: shows their shop's setup status, without touching bot settings", async () => {
    const h = createHarness();
    await h.repo.saveSettings(SHOP, { "group.ABA": String(ABA_GROUP) }, OWNER, "test");
    await h.send(privateMessage({ fromId: OWNER, text: "/start" }));
    expect(h.callsTo("setMySettings")).toHaveLength(0);
    const status = h.lastText();
    expect(status).toContain("Test Shop");
    expect(status).toContain("✅ ABA payments group connected");
    expect(status).toContain("⬜ ACLEDA payments group");
  });

  it("explains what to do in BotFather if self-configuration fails", async () => {
    const h = createHarness();
    h.state.failMethods.add("setMySettings");
    await h.send(privateMessage({ fromId: BOT_OWNER, text: "/start" }));
    expect(h.lastText()).toContain("@BotFather");
  });

  it("tells a stranger only their own user ID", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: STRANGER, text: "/start" }));
    const text = h.lastText();
    expect(text).toContain(`<code>${STRANGER}</code>`);
    expect(text).toContain("ask the bot owner for an invite link");
    expect(h.callsTo("setMySettings")).toHaveLength(0);
  });

  it("in setup mode (no bot owner configured yet) explains where to put the ID", async () => {
    const h = createHarness({ env: { ...TEST_ENV, BOT_OWNER_IDS: "" } });
    await h.send(privateMessage({ fromId: STRANGER, text: "/start" }));
    expect(h.lastText()).toContain("BOT_OWNER_IDS");
  });

  it("answers strangers' other messages with a short notice only", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: STRANGER, text: "/today" }));
    await h.send(privateMessage({ fromId: STRANGER, text: "hi" }));
    expect(h.callsTo("sendMessage").map((c) => c.payload.text)).toEqual([
      "This is a private shop bot. Send /start to see your Telegram user ID.",
      "This is a private shop bot. Send /start to see your Telegram user ID.",
    ]);
  });
});

describe("shops and invite links (bot owner)", () => {
  it("creates a shop and an invite link that makes the person who opens it an owner", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: BOT_OWNER, text: "/newshop Yiyi Pharmacy" }));
    expect(h.callsTo("sendMessage")[0]?.payload.text).toContain("Created 🏪 <b>Yiyi Pharmacy</b> (shop #3)");
    const link = /start=join_([A-Za-z0-9_-]+)/.exec(h.lastText());
    expect(link).not.toBeNull();

    const NEW_OWNER = 777;
    await h.send(privateMessage({ fromId: NEW_OWNER, text: `/start join_${link![1]}`, firstName: "Sokha" }));
    expect(await h.repo.isShopOwner(3, NEW_OWNER)).toBe(true);
    expect(h.callsTo("sendMessage").some((c) => String(c.payload.text).includes("You are now an owner of 🏪 <b>Yiyi Pharmacy</b>"))).toBe(true);
    expect(h.callsTo("sendMessage").some((c) => c.payload.chat_id === BOT_OWNER && String(c.payload.text).includes("Sokha joined"))).toBe(true);

    // The link works once only.
    await h.send(privateMessage({ fromId: STRANGER, text: `/start join_${link![1]}` }));
    expect(h.lastText()).toContain("already been used");
    expect(await h.repo.isShopOwner(3, STRANGER)).toBe(false);
  });

  it("is not available to shop owners or strangers", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: OWNER, text: "/newshop Sneaky" }));
    await h.send(privateMessage({ fromId: OWNER, text: "/shops" }));
    expect((await h.repo.listShops()).length).toBe(2);
    expect(h.callsTo("sendMessage")).toHaveLength(0);
  });

  it("lists shops and lets the bot owner remove an owner", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: BOT_OWNER, text: "/shops" }));
    expect(h.lastText()).toContain("#1 Test Shop");
    expect(buttonsOf(h.callsTo("sendMessage")[0]?.payload)).toEqual(["shops:1:invite", "shops:1:owners", "shops:2:invite", "shops:2:owners"]);

    await h.send(buttonTap(BOT_OWNER, BOT_OWNER, "shops:1:owners"));
    expect(h.lastText()).toContain("Shop Owner");
    await h.send(buttonTap(BOT_OWNER, BOT_OWNER, `owner:1:${OWNER}:remove`));
    expect(await h.repo.isShopOwner(SHOP, OWNER)).toBe(false);
  });

  it("lets someone with several shops switch with /shop", async () => {
    const h = createHarness();
    await h.send(privateMessage({ fromId: BOT_OWNER, text: "/today" }));
    expect(h.lastText()).toContain("Which shop?");
    await h.send(buttonTap(BOT_OWNER, BOT_OWNER, "shop:2"));
    expect(await h.repo.getCurrentShopId(BOT_OWNER)).toBe(2);
    await h.send(privateMessage({ fromId: BOT_OWNER, text: "/today" }));
    expect(h.lastText()).toContain("Other Shop");
  });
});
