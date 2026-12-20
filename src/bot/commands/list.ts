/**
 * Commands shown in Telegram's "/" menu and in /help. Add each command here when it is built,
 * so the menu never advertises something that doesn't exist yet.
 */
export interface CommandInfo {
  command: string;
  description: string;
}

/** For shop owners (and the bot owner), in "/" menu order. */
export const SHOP_COMMANDS: readonly CommandInfo[] = [
  { command: "today", description: "Today's income" },
  { command: "yesterday", description: "Yesterday's income" },
  { command: "week", description: "This week (Mon–Sun)" },
  { command: "month", description: "This month" },
  { command: "year", description: "This year, month by month" },
  { command: "summary", description: "Today, week, month and year at a glance" },
  { command: "report", description: "Any day, month, year or date range" },
  { command: "aba", description: "Today, ABA only" },
  { command: "acleda", description: "Today, ACLEDA only" },
  { command: "transactions", description: "Latest transactions" },
  { command: "export", description: "Download an Excel report" },
  { command: "add", description: "Add income by hand" },
  { command: "refund", description: "Record a refund" },
  { command: "adjust", description: "Fix or void a transaction" },
  { command: "review", description: "Notifications that were not counted" },
  { command: "settings", description: "Scheduled reports and own accounts" },
  { command: "setup", description: "Connect groups and check status" },
  { command: "shop", description: "Switch shop" },
  { command: "help", description: "How to use this bot" },
];

/** Extra commands only the bot owner sees. */
export const BOT_OWNER_COMMANDS: readonly CommandInfo[] = [
  { command: "newshop", description: "Create a shop and get an owner invite link" },
  { command: "shops", description: "All shops, owners and invite links" },
];

/** How /help groups the commands. Anything not listed here appears under "More". */
export const HELP_SECTIONS: readonly { title: string; commands: readonly string[] }[] = [
  { title: "Reports", commands: ["today", "yesterday", "week", "month", "year", "summary", "report", "aba", "acleda"] },
  { title: "Transactions", commands: ["transactions", "export", "add", "refund", "adjust", "review"] },
  { title: "Setup", commands: ["setup", "settings", "shop", "help"] },
  { title: "Bot owner", commands: ["newshop", "shops"] },
];

/** Example arguments built from today's date, so help texts never show stale dates. */
export function exampleDates(todayDate: string): { day: string; month: string; year: string; rangeFrom: string; rangeTo: string } {
  const [year, month] = todayDate.split("-");
  return { day: todayDate, month: `${year}-${month}`, year: year!, rangeFrom: `${year}-${month}-01`, rangeTo: todayDate };
}
