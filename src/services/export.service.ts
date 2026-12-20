import type { Repository, TotalsRow } from "../database/repository.ts";
import { maskName } from "../bot/formatters/transaction.formatter.ts";
import { columnName as colLetter, excelDate, writeXlsx, type Cell, type SheetSpec, type StyleName, type WorkbookSpec } from "../export/xlsx.ts";
import { formatMoney } from "../shared/money.ts";
import {
  addDays,
  comparisonFor,
  minDate,
  periodLabel,
  shortDate,
  weekdayShort,
  type Period,
} from "../shared/period.ts";
import { shopTimeParts } from "../shared/time.ts";
import { BANKS, CURRENCIES, type Bank, type Currency, type Shop, type Transaction } from "../shared/types.ts";
import { figuresFrom, type Figures, type PerCurrency } from "./report.service.ts";

/** More rows than this and the file is refused (ask for a shorter period). */
export const MAX_EXPORT_ROWS = 20_000;

export interface ExportRequest {
  shop: Shop;
  period: Period;
  bank: Bank | undefined;
  todayDate: string;
  now: Date;
  /** Full customer names (private chat) or shortened ones (group). */
  fullNames: boolean;
}

export type ExportResult =
  | { kind: "file"; filename: string; bytes: Uint8Array; net: PerCurrency; transactionCount: number; periodText: string }
  | { kind: "empty"; periodText: string }
  | { kind: "too_big"; periodText: string };

/** Everything the workbook is built from. */
export interface ExportData {
  shop: Shop;
  period: Period;
  /** Last day included (today, if the period isn't over yet). */
  end: string;
  bank: Bank | undefined;
  transactions: readonly Transaction[];
  previous: { label: string; figures: Figures } | undefined;
  openReviews: number;
  generatedAt: Date;
  fullNames: boolean;
}

export async function buildExport(repo: Repository, req: ExportRequest): Promise<ExportResult> {
  const end = minDate(req.period.to, req.todayDate);
  const periodText = describePeriod(req.period, end, req.bank);
  const bankFilter = req.bank ? { bank: req.bank } : {};
  const transactions = await repo.listTransactions({ shopId: req.shop.id, from: req.period.from, to: end, ...bankFilter, limit: MAX_EXPORT_ROWS + 1 });
  if (transactions.length === 0) return { kind: "empty", periodText };
  if (transactions.length > MAX_EXPORT_ROWS) return { kind: "too_big", periodText };

  const comparison = comparisonFor(req.period, req.todayDate);
  const previous = comparison
    ? {
        label: comparison.label,
        figures: figuresFrom(await repo.totals({ shopId: req.shop.id, from: comparison.period.from, to: comparison.period.to, ...bankFilter })),
      }
    : undefined;
  const openReviews = (await repo.listOpenUnrecognized(req.shop.id, 1)).total;

  const data: ExportData = { shop: req.shop, period: req.period, end, bank: req.bank, transactions, previous, openReviews, generatedAt: req.now, fullNames: req.fullNames };
  const bytes = await writeXlsx(buildWorkbook(data));
  return {
    kind: "file",
    filename: exportFilename(req.shop, req.period, req.bank),
    bytes,
    net: figuresFrom(successTotals(transactions)).net,
    transactionCount: transactions.length,
    periodText,
  };
}

/** "December 2026 (to 20 Dec) · All banks" */
export function describePeriod(period: Period, end: string, bank: Bank | undefined): string {
  const soFar = end < period.to && period.kind !== "day" ? ` (to ${shortDate(end)})` : "";
  return `${periodLabel(period)}${soFar} · ${bank ? `${bank} only` : "All banks"}`;
}

/** "yiyi-shop_income_2026-12.xlsx" */
export function exportFilename(shop: Shop, period: Period, bank: Bank | undefined): string {
  const slug = shop.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || `shop-${shop.id}`;
  const when =
    period.kind === "day" ? period.from
    : period.kind === "month" ? period.from.slice(0, 7)
    : period.kind === "year" ? period.from.slice(0, 4)
    : `${period.from}_to_${period.to}`;
  return `${slug}_income_${when}${bank ? `_${bank.toLowerCase()}` : ""}.xlsx`;
}

// ------------------------------------------------------------------------------- workbook

const STATUS_LABEL = { SUCCESS: "Success", FAILED: "Failed", VOIDED: "Voided" } as const;
const TYPE_LABEL = { PAYMENT: "Payment", REFUND: "Refund", REVERSAL: "Reversal", TRANSFER: "Transfer" } as const;
const CURRENCY_NAME = { USD: "US Dollars (USD)", KHR: "Khmer Riel (KHR)" } as const;

/** Transactions sheet columns. Summary, Daily and Monthly formulas read from these. */
const TX_HEADERS = ["Date", "Time", "Bank", "Reference", "Currency", "Amount", "Status", "Type", "Net effect", "Customer", "Source", "Note", "ID"] as const;
const T = {
  date: "Transactions!$A:$A",
  bank: "Transactions!$C:$C",
  currency: "Transactions!$E:$E",
  amount: "Transactions!$F:$F",
  status: "Transactions!$G:$G",
  type: "Transactions!$H:$H",
  net: "Transactions!$I:$I",
};

const toMoney = (minor: number) => minor / 100;
const moneyStyle = (c: Currency, kind: "row" | "total" | "plain"): StyleName =>
  kind === "row" ? (c === "USD" ? "rowUsd" : "rowKhr") : kind === "total" ? (c === "USD" ? "totalUsd" : "totalKhr") : c === "USD" ? "usd" : "khr";

/** The amount a transaction adds to (or takes from) net income, in minor units. */
export function netEffect(t: Transaction): number {
  if (t.status !== "SUCCESS") return 0;
  if (t.type === "PAYMENT") return t.amountMinor;
  if (t.type === "REFUND" || t.type === "REVERSAL") return -t.amountMinor;
  return 0;
}

function successTotals(transactions: readonly Transaction[]): TotalsRow[] {
  const map = new Map<string, TotalsRow>();
  for (const t of transactions) {
    if (t.status !== "SUCCESS") continue;
    const key = `${t.bank}|${t.currency}|${t.type}`;
    const row = map.get(key) ?? { bank: t.bank, currency: t.currency, type: t.type, count: 0, totalMinor: 0 };
    row.count += 1;
    row.totalMinor += t.amountMinor;
    map.set(key, row);
  }
  return [...map.values()];
}

function datesBetween(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return dates;
}

export function buildWorkbook(d: ExportData): WorkbookSpec {
  const banks: readonly Bank[] = d.bank ? [d.bank] : BANKS;
  const dates = datesBetween(d.period.from, d.end);
  const months = [...new Set(dates.map((x) => x.slice(0, 7)))];
  const sheets: SheetSpec[] = [summarySheet(d, banks, dates)];
  if (dates.length > 1) sheets.push(dailySheet(d, banks, dates));
  if (months.length > 1) sheets.push(monthlySheet(d, banks, months));
  sheets.push(transactionsSheet(d));
  const local = new Date(d.generatedAt.getTime() + 7 * 3_600_000);
  return { title: `${d.shop.name} income ${describePeriod(d.period, d.end, d.bank)}`, author: "Yiyi Report Bot", sheets, localTime: local };
}

function summarySheet(d: ExportData, banks: readonly Bank[], dates: readonly string[]): SheetSpec {
  const rows: Cell[][] = [];
  const push = (...cells: Cell[]): number => rows.push(cells);
  const all = successTotals(d.transactions);
  const byBank = (bank: Bank) => figuresFrom(all.filter((r) => r.bank === bank));
  const total = figuresFrom(all);
  const generated = shopTimeParts(d.generatedAt);

  push({ value: `${d.shop.name} · Income report`, style: "title" });
  push({ value: describePeriod(d.period, d.end, d.bank), style: "strong" });
  push({ value: `Generated ${shortDate(generated.date)} ${generated.year}, ${twelveHour(generated.time)} (Phnom Penh time)`, style: "subtitle" });
  push();

  // One table per currency: USD and KHR are never added together.
  const totalRow = {} as Record<Currency, number>;
  for (const c of CURRENCIES) {
    push({ value: CURRENCY_NAME[c], style: "section" }, ...Array<Cell>(5).fill({ style: "section" }));
    push(
      { value: "Bank", style: "headerLeft" },
      { value: "Payments", style: "header" },
      { value: "Gross income", style: "header" },
      { value: "Refunds", style: "header" },
      { value: "Reversals", style: "header" },
      { value: "Net income", style: "header" },
    );
    const first = rows.length + 1;
    for (const bank of banks) {
      const f = byBank(bank);
      const r = rows.length + 1;
      const criteria = `${T.bank},$A${r},${T.currency},"${c}",${T.status},"Success",${T.type}`;
      push(
        { value: bank, style: "bold" },
        { formula: `COUNTIFS(${criteria},"Payment")`, value: f.payments[c], style: "rowInt" },
        { formula: `SUMIFS(${T.amount},${criteria},"Payment")`, value: toMoney(f.gross[c]), style: moneyStyle(c, "row") },
        { formula: `SUMIFS(${T.amount},${criteria},"Refund")`, value: toMoney(f.refunds[c]), style: moneyStyle(c, "row") },
        { formula: `SUMIFS(${T.amount},${criteria},"Reversal")`, value: toMoney(f.reversals[c]), style: moneyStyle(c, "row") },
        { formula: `C${r}-D${r}-E${r}`, value: toMoney(f.net[c]), style: moneyStyle(c, "row") },
      );
    }
    const last = rows.length;
    const sum = (col: string) => `SUM(${col}${first}:${col}${last})`;
    totalRow[c] = push(
      { value: "Total", style: "totalLabel" },
      { formula: sum("B"), value: total.payments[c], style: "totalInt" },
      { formula: sum("C"), value: toMoney(total.gross[c]), style: moneyStyle(c, "total") },
      { formula: sum("D"), value: toMoney(total.refunds[c]), style: moneyStyle(c, "total") },
      { formula: sum("E"), value: toMoney(total.reversals[c]), style: moneyStyle(c, "total") },
      { formula: sum("F"), value: toMoney(total.net[c]), style: moneyStyle(c, "total") },
    );
    push();
  }

  // Key figures, side by side for USD and KHR.
  const u = totalRow.USD;
  const k = totalRow.KHR;
  push({ value: "Key figures", style: "section" }, ...Array<Cell>(5).fill({ style: "section" }));
  push({ value: "", style: "headerLeft" }, { value: "USD", style: "header" }, { value: "KHR", style: "header" });
  const daysRow = push({ value: "Days in this report", style: "label" }, { value: dates.length, style: "rowInt" }, { style: "label" });
  const average = (c: Currency) => (total.payments[c] > 0 ? toMoney(total.gross[c]) / total.payments[c] : 0);
  push(
    { value: "Average payment", style: "label" },
    { formula: `IF(B${u}>0,C${u}/B${u},0)`, value: average("USD"), style: "rowUsd" },
    { formula: `IF(B${k}>0,C${k}/B${k},0)`, value: average("KHR"), style: "rowKhr" },
  );
  push(
    { value: "Average net income per day", style: "label" },
    { formula: `F${u}/$B$${daysRow}`, value: toMoney(total.net.USD) / dates.length, style: "rowUsd" },
    { formula: `F${k}/$B$${daysRow}`, value: toMoney(total.net.KHR) / dates.length, style: "rowKhr" },
  );
  if (dates.length > 1) {
    push({ value: "Best day", style: "label" }, { value: bestDay(d.transactions, "USD"), style: "rowText" }, { value: bestDay(d.transactions, "KHR"), style: "rowText" });
  }
  if (d.previous) {
    const prev = d.previous.figures.net;
    const prevRow = push(
      { value: `Net income, ${d.previous.label.replace(/^vs /, "")}`, style: "label" },
      { value: toMoney(prev.USD), style: "rowUsd" },
      { value: toMoney(prev.KHR), style: "rowKhr" },
    );
    const change = (c: Currency, col: string, totalAt: number): Cell => ({
      formula: `IF(${col}${prevRow}=0,"",(F${totalAt}-${col}${prevRow})/ABS(${col}${prevRow}))`,
      value: prev[c] === 0 ? "" : (total.net[c] - prev[c]) / Math.abs(prev[c]),
      style: "rowPercent",
    });
    push({ value: "Change", style: "label" }, change("USD", "B", u), change("KHR", "C", k));
  }
  push();
  const transfers = d.transactions.filter((t) => t.status === "SUCCESS" && t.type === "TRANSFER").length;
  const notCounted = d.transactions.filter((t) => t.status !== "SUCCESS").length;
  push(
    { value: "Own-account transfers (not income)", style: "label" },
    { formula: `COUNTIFS(${T.type},"Transfer",${T.status},"Success")`, value: transfers, style: "rowInt" },
  );
  push(
    { value: "Voided or failed (not counted)", style: "label" },
    { formula: `COUNTIFS(${T.status},"Voided")+COUNTIFS(${T.status},"Failed")`, value: notCounted, style: "rowInt" },
  );
  push({ value: "Waiting in /review (not counted yet)", style: d.openReviews > 0 ? "warn" : "label" }, { value: d.openReviews, style: "rowInt" });
  push();
  push({ value: "Net income = payments − refunds − reversals. USD and KHR are never added together.", style: "note" });
  push({ value: "Totals are formulas: they update if you correct the Transactions sheet.", style: "note" });
  if (!d.fullNames) push({ value: "Customer names are shortened because this file was requested in a group.", style: "note" });

  return { name: "Summary", columns: [36, 13, 16, 14, 14, 16], rows, showGridLines: false, tabColor: "FF1F4E5F" };
}

/** Column headers and formulas shared by the Daily and Monthly sheets. */
function breakdownColumns(banks: readonly Bank[]) {
  const columns: { header: string; currency: Currency; bank: Bank | undefined }[] = [];
  for (const c of CURRENCIES) {
    for (const bank of banks) columns.push({ header: `${bank} ${c}`, currency: c, bank });
    if (banks.length > 1) columns.push({ header: `Total ${c}`, currency: c, bank: undefined });
  }
  return columns;
}

function breakdownSheet(
  name: string,
  d: ExportData,
  banks: readonly Bank[],
  keys: readonly string[],
  lead: { headers: string[]; widths: number[]; cells: (key: string) => Cell[] },
  dateCriteria: (r: number) => string,
  keyOf: (t: Transaction) => string,
): SheetSpec {
  const grouped = new Map<string, Transaction[]>();
  for (const t of d.transactions) {
    const key = keyOf(t);
    const list = grouped.get(key);
    if (list) list.push(t);
    else grouped.set(key, [t]);
  }
  const columns = breakdownColumns(banks);
  const offset = lead.headers.length;
  const rows: Cell[][] = [[...lead.headers.map((h) => ({ value: h, style: "headerLeft" as const })), ...columns.map((c) => ({ value: c.header, style: "header" as const })), { value: "Payments", style: "header" }]];

  for (const key of keys) {
    const r = rows.length + 1;
    const txs = grouped.get(key) ?? [];
    const cells: Cell[] = [...lead.cells(key)];
    for (const col of columns) {
      if (col.bank) {
        const net = txs.filter((t) => t.bank === col.bank && t.currency === col.currency).reduce((s, t) => s + netEffect(t), 0);
        cells.push({ formula: `SUMIFS(${T.net},${dateCriteria(r)},${T.bank},"${col.bank}",${T.currency},"${col.currency}")`, value: toMoney(net), style: moneyStyle(col.currency, "row") });
      } else {
        const bankCells = columns.map((c, j) => (c.currency === col.currency && c.bank ? j : -1)).filter((j) => j >= 0);
        const refs = bankCells.map((j) => `${colLetter(offset + j)}${r}`);
        const net = txs.filter((t) => t.currency === col.currency).reduce((s, t) => s + netEffect(t), 0);
        cells.push({ formula: refs.join("+"), value: toMoney(net), style: col.currency === "USD" ? "totalUsd" : "totalKhr" });
      }
    }
    const payments = txs.filter((t) => t.status === "SUCCESS" && t.type === "PAYMENT").length;
    cells.push({ formula: `COUNTIFS(${dateCriteria(r)},${T.status},"Success",${T.type},"Payment")`, value: payments, style: "rowInt" });
    rows.push(cells);
  }

  const first = 2;
  const last = rows.length;
  const totals: Cell[] = [{ value: "Total", style: "totalLabel" }, ...Array<Cell>(offset - 1).fill({ style: "totalLabel" })];
  columns.forEach((col, i) => {
    const net = d.transactions.filter((t) => t.currency === col.currency && (!col.bank || t.bank === col.bank)).reduce((s, t) => s + netEffect(t), 0);
    const letter = colLetter(offset + i);
    totals.push({ formula: `SUM(${letter}${first}:${letter}${last})`, value: toMoney(net), style: moneyStyle(col.currency, "total") });
  });
  const paymentsLetter = colLetter(offset + columns.length);
  totals.push({
    formula: `SUM(${paymentsLetter}${first}:${paymentsLetter}${last})`,
    value: d.transactions.filter((t) => t.status === "SUCCESS" && t.type === "PAYMENT").length,
    style: "totalInt",
  });
  rows.push(totals);
  rows.push([]);
  rows.push([{ value: "Net income per bank (payments − refunds − reversals).", style: "note" }]);

  return { name, columns: [...lead.widths, ...columns.map(() => 14), 10], rows, freeze: { rows: 1, columns: offset } };
}

function dailySheet(d: ExportData, banks: readonly Bank[], dates: readonly string[]): SheetSpec {
  return breakdownSheet(
    "Daily",
    d,
    banks,
    dates,
    { headers: ["Date", "Day"], widths: [12, 6], cells: (date) => [{ value: excelDate(date), style: "date" }, weekdayShort(date)] },
    (r) => `${T.date},$A${r}`,
    (t) => t.businessDate,
  );
}

function monthlySheet(d: ExportData, banks: readonly Bank[], months: readonly string[]): SheetSpec {
  return breakdownSheet(
    "Monthly",
    d,
    banks,
    months,
    { headers: ["Month"], widths: [12], cells: (month) => [{ value: excelDate(`${month}-01`), style: "month" }] },
    (r) => `${T.date},">="&$A${r},${T.date},"<="&EOMONTH($A${r},0)`,
    (t) => t.businessDate.slice(0, 7),
  );
}

function transactionsSheet(d: ExportData): SheetSpec {
  const rows: Cell[][] = [TX_HEADERS.map((h) => ({ value: h, style: "headerLeft" as const }))];
  for (const t of d.transactions) {
    const r = rows.length + 1;
    const money = moneyStyle(t.currency, "plain");
    const note = [t.refundOf ? `Refund of #${t.refundOf}` : "", t.note ?? ""].filter(Boolean).join(" · ");
    rows.push([
      { value: excelDate(t.businessDate), style: "date" },
      { value: excelTimeOfDay(t.transactionAt), style: "time" },
      t.bank,
      t.reference ?? "",
      t.currency,
      { value: toMoney(t.amountMinor), style: money },
      STATUS_LABEL[t.status],
      TYPE_LABEL[t.type],
      {
        formula: `IF(G${r}="Success",IF(H${r}="Payment",F${r},IF(OR(H${r}="Refund",H${r}="Reversal"),-F${r},0)),0)`,
        value: toMoney(netEffect(t)),
        style: money,
      },
      t.customerName ? (d.fullNames ? t.customerName : maskName(t.customerName)) : "",
      t.source === "TELEGRAM" ? "Bank message" : "Manual",
      note,
      { value: t.id, style: "int" },
    ]);
  }
  const last = rows.length;
  const body = `A2:M${Math.max(2, last)}`;
  return {
    name: "Transactions",
    columns: [11, 10, 9, 18, 9, 13, 9, 10, 13, 24, 13, 30, 7],
    rows,
    freeze: { rows: 1 },
    autoFilter: `A1:M${last}`,
    conditional: [
      { range: body, formula: '$G2<>"Success"', style: "struck" },
      { range: body, formula: 'OR($H2="Refund",$H2="Reversal")', style: "red" },
      { range: body, formula: '$H2="Transfer"', style: "muted" },
    ],
    landscape: true,
    textNumbers: `D2:D${Math.max(2, last)}`,
  };
}

/** "19 Dec · $150.50" — the day with the highest net income in one currency. */
function bestDay(transactions: readonly Transaction[], currency: Currency): string {
  const perDay = new Map<string, number>();
  for (const t of transactions) if (t.currency === currency) perDay.set(t.businessDate, (perDay.get(t.businessDate) ?? 0) + netEffect(t));
  let best: [string, number] | undefined;
  for (const entry of perDay) if (entry[1] > 0 && (!best || entry[1] > best[1])) best = entry;
  return best ? `${shortDate(best[0])} · ${formatMoney(best[1], currency)}` : "–";
}

const DAY_MS = 86_400_000;
const SHOP_OFFSET_MS = 7 * 3_600_000;

/** Shop-local time of day as Excel's fraction of a day, to the minute. */
function excelTimeOfDay(isoMoment: string): number {
  const minutes = Math.floor((((Date.parse(isoMoment) + SHOP_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS / 60_000);
  return minutes / 1440;
}

function twelveHour(time: string): string {
  const [h, m] = time.split(":").map(Number);
  return `${h! % 12 || 12}:${String(m).padStart(2, "0")} ${h! < 12 ? "AM" : "PM"}`;
}
