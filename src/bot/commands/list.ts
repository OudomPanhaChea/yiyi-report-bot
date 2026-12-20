/**
 * Commands shown in Telegram's "/" menu and in /help. Add each command here when it is built,
 * so the menu never advertises something that doesn't exist yet.
 */
export interface CommandInfo {
  command: string;
  description: string;
}

/** For shop owners (and the bot owner). */
export const SHOP_COMMANDS: readonly CommandInfo[] = [
  { command: "today", description: "Today's income" },
  { command: "yesterday", description: "Yesterday's income" },
  { command: "week", description: "This week (Mon–Sun)" },
  { command: "month", description: "This month" },
  { command: "year", description: "This year, month by month" },
  { command: "summary", description: "Today, week, month and year at a glance" },
  { command: "aba", description: "ABA only" },
  { command: "acleda", description: "ACLEDA only" },
  { command: "report", description: "Any day, month, year or date range" },
  { command: "transactions", description: "Latest transactions" },
  { command: "export", description: "Excel file: day, month, year or any dates" },
  { command: "add", description: "Add income manually" },
  { command: "refund", description: "Record a refund" },
  { command: "adjust", description: "Correct or void a transaction" },
  { command: "review", description: "Notifications that were not counted" },
  { command: "settings", description: "Weekly/monthly reports, own accounts" },
  { command: "setup", description: "Connect a group / setup status" },
  { command: "shop", description: "Switch shop (if you have several)" },
  { command: "help", description: "How to use this bot" },
];

/** Extra commands only the bot owner sees. */
export const BOT_OWNER_COMMANDS: readonly CommandInfo[] = [
  { command: "newshop", description: "Create a shop and get its owner invite link" },
  { command: "shops", description: "All shops, invite links and owners" },
];
