import { describe, expect, it } from "vitest";
import { cellRef, columnName, escapeXml, excelDate, excelTime, writeXlsx, type WorkbookSpec } from "../../src/export/xlsx.ts";
import { crc32, deflateWithCrc, zip } from "../../src/export/zip.ts";
import { unzip } from "./unzip.ts";

const LOCAL_TIME = new Date("2026-12-20T15:00:00Z");

describe("zip", () => {
  it("round-trips files, with the native gzip CRC matching a reference CRC-32", async () => {
    const encoder = new TextEncoder();
    const big = encoder.encode("<row>ABA 12.50 USD</row>".repeat(2000));
    const tiny = encoder.encode("x");
    const files = unzip(await zip([{ name: "a.xml", data: big }, { name: "b/c.txt", data: tiny }], LOCAL_TIME), crc32);
    expect([...files.keys()]).toEqual(["a.xml", "b/c.txt"]);
    expect(files.get("a.xml")).toBe("<row>ABA 12.50 USD</row>".repeat(2000));
    expect(files.get("b/c.txt")).toBe("x");
  });

  it("computes CRC-32 correctly", async () => {
    const data = new TextEncoder().encode("123456789");
    expect(crc32(data)).toBe(0xcbf43926); // the standard check value
    expect((await deflateWithCrc(data)).crc).toBe(0xcbf43926);
  });
});

describe("xlsx helpers", () => {
  it("names columns and cells like Excel", () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
    expect(cellRef(1, 0)).toBe("A1");
    expect(cellRef(83, 12)).toBe("M83");
  });

  it("converts dates and times to Excel numbers", () => {
    expect(excelDate("1900-03-01")).toBe(61);
    expect(excelDate("2026-12-20")).toBe(46376);
    expect(excelTime("14:52")).toBeCloseTo((14 * 60 + 52) / 1440, 12);
  });

  it("escapes XML and removes characters XML can't hold", () => {
    expect(escapeXml(`A&B <C> "D"\u0001`)).toBe("A&amp;B &lt;C&gt; &quot;D&quot;");
    expect(escapeXml("SOK DARA")).toBe("SOK DARA");
  });
});

describe("writeXlsx", () => {
  const spec = (rows: WorkbookSpec["sheets"][number]["rows"]): WorkbookSpec => ({
    title: "Test",
    author: "Yiyi Report Bot",
    localTime: LOCAL_TIME,
    sheets: [{ name: "Summary", rows, freeze: { rows: 1 }, autoFilter: "A1:B3", columns: [12, 10] }],
  });

  it("produces a complete workbook package", async () => {
    const files = unzip(await writeXlsx(spec([["Name", "Amount"]])), crc32);
    expect([...files.keys()].sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "docProps/core.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
    ]);
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(sheet).toContain('<autoFilter ref="A1:B3"/>');
    expect(files.get("xl/workbook.xml")).toContain("<definedName name=\"_xlnm._FilterDatabase\" localSheetId=\"0\" hidden=\"1\">'Summary'!$A$1:$B$3</definedName>");
    expect(files.get("xl/workbook.xml")).toContain('fullCalcOnLoad="1"');
  });

  it("writes formulas together with their calculated value", async () => {
    const files = unzip(await writeXlsx(spec([[{ value: 3, formula: "SUM(B2:B3)", style: "usd" }, { value: "", formula: 'IF(A1=0,"",1)' }]])), crc32);
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toMatch(/<c r="A1" s="\d+"><f>SUM\(B2:B3\)<\/f><v>3<\/v><\/c>/);
    expect(sheet).toContain('<c r="B1" t="str"><f>IF(A1=0,"",1)</f><v></v></c>');
  });

  it("always stores text as text, so a name starting with = can never become a formula", async () => {
    const files = unzip(await writeXlsx(spec([["=HYPERLINK(\"http://evil\")", "+1 & <b>"]])), crc32);
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain('<c r="A1" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK("http://evil")</t></is></c>');
    expect(sheet).toContain("+1 &amp; &lt;b&gt;");
    expect(sheet).not.toContain("<f>HYPERLINK");
  });

  it("rejects invalid sheet names", async () => {
    await expect(writeXlsx({ ...spec([]), sheets: [{ name: "a/b", rows: [] }] })).rejects.toThrow("Invalid sheet name");
  });
});
