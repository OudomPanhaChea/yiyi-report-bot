import { zip } from "./zip.ts";

/**
 * A small .xlsx writer: just what the income export needs (styled cells, formulas with their
 * calculated values, frozen headers, filters, conditional formatting). The output opens in
 * Excel, Google Sheets, LibreOffice and phone viewers.
 *
 * Text is always written as a plain string, never as a formula, so a customer name or note
 * that starts with "=" can't run anything in the spreadsheet.
 */

export type StyleName = keyof typeof STYLES;

export interface CellValue {
  /** The value shown. For a formula cell: its calculated result (viewers that don't calculate show this). */
  value?: string | number | null;
  /** A formula without the leading "=". */
  formula?: string;
  style?: StyleName;
}

export type Cell = string | number | null | undefined | CellValue;

export interface SheetSpec {
  name: string;
  /** Column widths in characters, from column A. */
  columns?: readonly number[];
  rows: readonly (readonly Cell[])[];
  /** Number of rows/columns to keep visible while scrolling. */
  freeze?: { rows?: number; columns?: number };
  /** e.g. "A1:M120" */
  autoFilter?: string;
  merges?: readonly string[];
  /** Highlight rows: when `formula` (written for the first row of `range`) is true, apply the style. */
  conditional?: readonly { range: string; formula: string; style: ConditionalStyle }[];
  showGridLines?: boolean;
  landscape?: boolean;
  /** Ranges holding digits stored as text on purpose (bank references): hides Excel's warning triangles. */
  textNumbers?: string;
  tabColor?: string;
}

export interface WorkbookSpec {
  title: string;
  author: string;
  sheets: readonly SheetSpec[];
  /** Timestamp for the file, as a Date whose UTC fields hold shop-local time. */
  localTime: Date;
}

// ---------------------------------------------------------------------------------- styles

const BRAND = "FF1F4E5F";
const MUTED = "FF6B7280";
const RED = "FFC62828";

/** Number formats (ids from 164 are custom). */
const NUM_FMTS = {
  // positive; negative (red); zero shown as a dash so empty days stand out less
  usd: { id: 164, code: '"$"#,##0.00;[Red]-"$"#,##0.00;"–"' },
  khr: { id: 165, code: '#,##0" ៛";[Red]-#,##0" ៛";"–"' },
  date: { id: 166, code: "yyyy-mm-dd" },
  month: { id: 167, code: "mmm yyyy" },
  time: { id: 168, code: "h:mm AM/PM" },
  percent: { id: 169, code: "+0.0%;-0.0%;0.0%" },
  int: { id: 3, code: "" }, // built-in #,##0
} as const;
type NumFmt = keyof typeof NUM_FMTS;

const FONTS = [
  '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>',
  '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>',
  `<font><b/><sz val="16"/><color rgb="${BRAND}"/><name val="Calibri"/><family val="2"/></font>`,
  `<font><sz val="10"/><color rgb="${MUTED}"/><name val="Calibri"/><family val="2"/></font>`,
  '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>',
  `<font><b/><sz val="12"/><color rgb="${BRAND}"/><name val="Calibri"/><family val="2"/></font>`,
  `<font><i/><sz val="9"/><color rgb="${MUTED}"/><name val="Calibri"/><family val="2"/></font>`,
  `<font><b/><sz val="11"/><color rgb="${RED}"/><name val="Calibri"/><family val="2"/></font>`,
] as const;
const FONT = { normal: 0, bold: 1, title: 2, muted: 3, header: 4, section: 5, note: 6, warn: 7 } as const;

const FILLS = [
  '<fill><patternFill patternType="none"/></fill>',
  '<fill><patternFill patternType="gray125"/></fill>',
  `<fill><patternFill patternType="solid"><fgColor rgb="${BRAND}"/><bgColor indexed="64"/></patternFill></fill>`,
  '<fill><patternFill patternType="solid"><fgColor rgb="FFE6EFF1"/><bgColor indexed="64"/></patternFill></fill>',
] as const;
const FILL = { none: 0, header: 2, total: 3 } as const;

const BORDERS = [
  "<border><left/><right/><top/><bottom/><diagonal/></border>",
  `<border><left/><right/><top/><bottom style="medium"><color rgb="${BRAND}"/></bottom><diagonal/></border>`,
  `<border><left/><right/><top style="thin"><color rgb="${BRAND}"/></top><bottom style="thin"><color rgb="${BRAND}"/></bottom><diagonal/></border>`,
  '<border><left/><right/><top/><bottom style="hair"><color rgb="FFD1D5DB"/></bottom><diagonal/></border>',
] as const;
const BORDER = { none: 0, section: 1, total: 2, row: 3 } as const;

interface XfSpec {
  font?: number;
  fill?: number;
  border?: number;
  numFmt?: NumFmt;
  align?: "left" | "center" | "right";
  wrap?: boolean;
}

/** Every cell style the export uses. The order gives each its index in styles.xml. */
const STYLES = {
  default: {},
  title: { font: FONT.title },
  subtitle: { font: FONT.muted },
  note: { font: FONT.note },
  warn: { font: FONT.warn },
  strong: { font: FONT.bold },
  section: { font: FONT.section, border: BORDER.section },
  header: { font: FONT.header, fill: FILL.header, align: "center", wrap: true },
  headerLeft: { font: FONT.header, fill: FILL.header, align: "left", wrap: true },
  label: { border: BORDER.row },
  bold: { font: FONT.bold, border: BORDER.row },
  text: {},
  usd: { numFmt: "usd" },
  khr: { numFmt: "khr" },
  int: { numFmt: "int" },
  date: { numFmt: "date", align: "left" },
  month: { numFmt: "month", align: "left" },
  time: { numFmt: "time", align: "left" },
  percent: { numFmt: "percent" },
  rowUsd: { numFmt: "usd", border: BORDER.row },
  rowKhr: { numFmt: "khr", border: BORDER.row },
  rowInt: { numFmt: "int", border: BORDER.row },
  rowPercent: { numFmt: "percent", border: BORDER.row },
  rowText: { border: BORDER.row, align: "right" },
  totalLabel: { font: FONT.bold, fill: FILL.total, border: BORDER.total },
  totalUsd: { font: FONT.bold, fill: FILL.total, border: BORDER.total, numFmt: "usd" },
  totalKhr: { font: FONT.bold, fill: FILL.total, border: BORDER.total, numFmt: "khr" },
  totalInt: { font: FONT.bold, fill: FILL.total, border: BORDER.total, numFmt: "int" },
} as const satisfies Record<string, XfSpec>;

const STYLE_INDEX = Object.fromEntries(Object.keys(STYLES).map((name, i) => [name, i])) as Record<StyleName, number>;

/** Conditional formats for whole rows (the "dxfs" in styles.xml). */
const CONDITIONAL = {
  struck: `<dxf><font><strike/><color rgb="FF9E9E9E"/></font></dxf>`,
  red: `<dxf><font><color rgb="${RED}"/></font></dxf>`,
  muted: `<dxf><font><i/><color rgb="${MUTED}"/></font></dxf>`,
} as const;
export type ConditionalStyle = keyof typeof CONDITIONAL;
const CONDITIONAL_INDEX = Object.fromEntries(Object.keys(CONDITIONAL).map((name, i) => [name, i])) as Record<ConditionalStyle, number>;

function stylesXml(): string {
  const custom = Object.values(NUM_FMTS).filter((f) => f.id >= 164);
  const xfs = Object.values(STYLES).map((s: XfSpec) => {
    const numFmtId = s.numFmt ? NUM_FMTS[s.numFmt].id : 0;
    const alignment = s.align || s.wrap
      ? `<alignment${s.align ? ` horizontal="${s.align}"` : ""} vertical="center"${s.wrap ? ' wrapText="1"' : ""}/>`
      : "";
    return (
      `<xf numFmtId="${numFmtId}" fontId="${s.font ?? 0}" fillId="${s.fill ?? 0}" borderId="${s.border ?? 0}" xfId="0"` +
      ' applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"' +
      (alignment ? ` applyAlignment="1">${alignment}</xf>` : "/>")
    );
  });
  return (
    XML_HEADER +
    `<styleSheet xmlns="${NS_MAIN}">` +
    `<numFmts count="${custom.length}">${custom.map((f) => `<numFmt numFmtId="${f.id}" formatCode="${escapeXml(f.code)}"/>`).join("")}</numFmts>` +
    `<fonts count="${FONTS.length}">${FONTS.join("")}</fonts>` +
    `<fills count="${FILLS.length}">${FILLS.join("")}</fills>` +
    `<borders count="${BORDERS.length}">${BORDERS.join("")}</borders>` +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    `<dxfs count="${Object.keys(CONDITIONAL).length}">${Object.values(CONDITIONAL).join("")}</dxfs>` +
    "</styleSheet>"
  );
}

// ---------------------------------------------------------------------------------- helpers

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const XML_SPECIAL = /[&<>"\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
const XML_SPECIAL_ALL = new RegExp(XML_SPECIAL.source, "g");
const TEXT_SPECIAL = /[&<>\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
const TEXT_SPECIAL_ALL = new RegExp(TEXT_SPECIAL.source, "g");
const XML_ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const replaceEntity = (ch: string) => XML_ENTITIES[ch] ?? "";

/** Escapes text for an XML attribute and drops control characters that XML can't contain. */
export function escapeXml(text: string): string {
  return XML_SPECIAL.test(text) ? text.replace(XML_SPECIAL_ALL, replaceEntity) : text;
}

/** The same for element content, where quotes need no escaping. */
function escapeText(text: string): string {
  return TEXT_SPECIAL.test(text) ? text.replace(TEXT_SPECIAL_ALL, replaceEntity) : text;
}

/** 0 → "A", 25 → "Z", 26 → "AA". */
export function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** Cell reference from 1-based row and 0-based column: cellRef(1, 0) = "A1". */
export function cellRef(row: number, column: number): string {
  return `${columnName(column)}${row}`;
}

const excelDates = new Map<string, number>();

/** Excel's date number for a YYYY-MM-DD date (days since 1899-12-30). */
export function excelDate(date: string): number {
  let value = excelDates.get(date);
  if (value === undefined) {
    value = Date.parse(`${date}T00:00:00Z`) / 86_400_000 + 25_569;
    if (excelDates.size < 5000) excelDates.set(date, value);
  }
  return value;
}

/** Excel's time-of-day fraction for "HH:MM". */
export function excelTime(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h! * 60 + m!) / 1440;
}

function cellXml(ref: string, cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  const c: CellValue = typeof cell === "object" ? cell : { value: cell };
  const style = c.style ? ` s="${STYLE_INDEX[c.style]}"` : "";
  const value = c.value;
  if (c.formula !== undefined) {
    const f = `<f>${escapeText(c.formula)}</f>`;
    if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}"${style}>${f}<v>${value}</v></c>`;
    return `<c r="${ref}"${style} t="str">${f}<v>${escapeText(String(value ?? ""))}</v></c>`;
  }
  if (typeof value === "number") return Number.isFinite(value) ? `<c r="${ref}"${style}><v>${value}</v></c>` : "";
  if (typeof value === "string" && value !== "") {
    return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeText(value)}</t></is></c>`;
  }
  return style ? `<c r="${ref}"${style}/>` : "";
}

function sheetXml(sheet: SheetSpec, selected: boolean): string {
  const width = Math.max(1, ...sheet.rows.map((r) => r.length));
  const letters = Array.from({ length: width }, (_, i) => columnName(i));
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row.map((cell, c) => cellXml(`${letters[c]}${r + 1}`, cell)).join("");
      return cells ? `<row r="${r + 1}">${cells}</row>` : "";
    })
    .join("");
  const dimension = `A1:${cellRef(Math.max(1, sheet.rows.length), width - 1)}`;

  const freezeRows = sheet.freeze?.rows ?? 0;
  const freezeCols = sheet.freeze?.columns ?? 0;
  let pane = "";
  if (freezeRows || freezeCols) {
    const active = freezeRows && freezeCols ? "bottomRight" : freezeRows ? "bottomLeft" : "topRight";
    const topLeft = cellRef(freezeRows + 1, freezeCols);
    pane =
      `<pane${freezeCols ? ` xSplit="${freezeCols}"` : ""}${freezeRows ? ` ySplit="${freezeRows}"` : ""}` +
      ` topLeftCell="${topLeft}" activePane="${active}" state="frozen"/>` +
      `<selection pane="${active}" activeCell="${topLeft}" sqref="${topLeft}"/>`;
  }
  const view =
    `<sheetViews><sheetView workbookViewId="0"${sheet.showGridLines === false ? ' showGridLines="0"' : ""}` +
    `${selected ? ' tabSelected="1"' : ""}>${pane}</sheetView></sheetViews>`;

  const cols = sheet.columns?.length
    ? `<cols>${sheet.columns.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`
    : "";
  const filter = sheet.autoFilter ? `<autoFilter ref="${sheet.autoFilter}"/>` : "";
  const merges = sheet.merges?.length
    ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>`
    : "";
  const conditional = (sheet.conditional ?? [])
    .map(
      (rule, i) =>
        `<conditionalFormatting sqref="${rule.range}"><cfRule type="expression" dxfId="${CONDITIONAL_INDEX[rule.style]}" priority="${i + 1}">` +
        `<formula>${escapeText(rule.formula)}</formula></cfRule></conditionalFormatting>`,
    )
    .join("");

  return (
    XML_HEADER +
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    `<sheetPr>${sheet.tabColor ? `<tabColor rgb="${sheet.tabColor}"/>` : ""}<pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<dimension ref="${dimension}"/>${view}<sheetFormatPr defaultRowHeight="15"/>${cols}` +
    `<sheetData>${rows}</sheetData>${filter}${merges}${conditional}` +
    '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
    `<pageSetup orientation="${sheet.landscape ? "landscape" : "portrait"}" fitToWidth="1" fitToHeight="0"/>` +
    (sheet.textNumbers ? `<ignoredErrors><ignoredError sqref="${sheet.textNumbers}" numberStoredAsText="1"/></ignoredErrors>` : "") +
    "</worksheet>"
  );
}

/** Builds the .xlsx file. */
export async function writeXlsx(spec: WorkbookSpec): Promise<Uint8Array> {
  if (spec.sheets.length === 0) throw new Error("A workbook needs at least one sheet");
  const names = new Set<string>();
  for (const s of spec.sheets) {
    if (!/^[^\[\]:*?/\\']{1,31}$/.test(s.name) || names.has(s.name)) throw new Error(`Invalid sheet name: ${s.name}`);
    names.add(s.name);
  }

  const sheetEntries = spec.sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, xml: sheetXml(s, i === 0) }));
  const filters = spec.sheets
    .map((s, i) => (s.autoFilter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${s.name}'!${absolute(s.autoFilter)}</definedName>` : ""))
    .join("");
  const created = spec.localTime.toISOString().replace(/\.\d{3}Z$/, "Z");

  const files: Record<string, string> = {
    "[Content_Types].xml":
      XML_HEADER +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      sheetEntries
        .map((e) => `<Override PartName="/${e.name}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
        .join("") +
      "</Types>",
    "_rels/.rels":
      XML_HEADER +
      `<Relationships xmlns="${NS_PKG_REL}">` +
      `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>` +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      "</Relationships>",
    "docProps/core.xml":
      XML_HEADER +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
      'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
      'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${escapeText(spec.title)}</dc:title><dc:creator>${escapeText(spec.author)}</dc:creator>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created>` +
      "</cp:coreProperties>",
    "xl/workbook.xml":
      XML_HEADER +
      `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
      '<workbookPr/><bookViews><workbookView activeTab="0"/></bookViews>' +
      `<sheets>${spec.sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>` +
      (filters ? `<definedNames>${filters}</definedNames>` : "") +
      '<calcPr calcId="191029" fullCalcOnLoad="1"/>' +
      "</workbook>",
    "xl/_rels/workbook.xml.rels":
      XML_HEADER +
      `<Relationships xmlns="${NS_PKG_REL}">` +
      sheetEntries.map((e, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
      `<Relationship Id="rId${sheetEntries.length + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>` +
      "</Relationships>",
    "xl/styles.xml": stylesXml(),
  };
  for (const e of sheetEntries) files[e.name] = e.xml;

  const encoder = new TextEncoder();
  return zip(
    Object.entries(files).map(([name, xml]) => ({ name, data: encoder.encode(xml) })),
    spec.localTime,
  );
}

/** "A1:M20" → "$A$1:$M$20" */
function absolute(range: string): string {
  return range.replace(/([A-Z]+)(\d+)/g, "$$$1$$$2");
}
