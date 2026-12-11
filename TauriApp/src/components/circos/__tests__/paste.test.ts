import { describe, expect, it } from "vitest";
import { emptyFixedTable, pasteFixed, setCell, splitPaste, uniqueTitles } from "../circosModel";
import type { CircosTable } from "../contract";

describe("splitPaste (Excel / Sheets clipboard → grid)", () => {
  it("splits tabs and LF / CRLF rows, drops one trailing newline", () => {
    expect(splitPaste("a\tb\nc\td\n")).toEqual([["a", "b"], ["c", "d"]]);
    expect(splitPaste("a\tb\r\nc\td\r\n")).toEqual([["a", "b"], ["c", "d"]]);
    expect(splitPaste("a\tb")).toEqual([["a", "b"]]);
  });

  it("keeps empty cells and pads short rows", () => {
    expect(splitPaste("a\t\tc\nd\n")).toEqual([["a", "", "c"], ["d", "", ""]]);
    expect(splitPaste("a\t\n")).toEqual([["a", ""]]);
  });

  it("keeps a second trailing blank line as an empty row (only one newline is dropped)", () => {
    expect(splitPaste("a\n\n")).toEqual([["a"], [""]]);
  });

  it("unquotes Excel's quoted cells: embedded tabs, newlines and doubled quotes", () => {
    const text = 'Gene\tNote\nGENEA\t"line 1\nline 2"\nGENEB\t"a\tb"\nX\t"say ""hi"""\n';
    expect(splitPaste(text)).toEqual([
      ["Gene", "Note"],
      ["GENEA", "line 1\nline 2"],
      ["GENEB", "a\tb"],
      ["X", 'say "hi"'],
    ]);
  });

  it("reads a quote that does not wrap the whole cell literally", () => {
    expect(splitPaste('"5" long\tx')).toEqual([['"5" long', "x"]]);
    expect(splitPaste('a"b\tc')).toEqual([['a"b', "c"]]);
    expect(splitPaste('"unclosed\tx')).toEqual([['"unclosed', "x"]]);
  });

  it("keeps text such as <0.001 and the minus sign exactly", () => {
    expect(splitPaste("p\n<0.001\n−1.5\n")).toEqual([["p"], ["<0.001"], ["−1.5"]]);
  });

  it("empty text → no rows", () => {
    expect(splitPaste("")).toEqual([]);
    expect(splitPaste("\n")).toEqual([]);
  });
});

describe("pasting into a fixed table (§3.1)", () => {
  const t: CircosTable = { ...emptyFixedTable("t-pathways"), rows: [["GENEA", "P1"]] };

  it("fills right and down and adds rows; the table is not changed in place", () => {
    const r = pasteFixed(t, 1, 0, [["GENEB", "P2"], ["GENEC", "P3"]]);
    expect(r.table.columns).toEqual(["Gene", "Pathway"]);
    expect(r.table.rows).toEqual([["GENEA", "P1"], ["GENEB", "P2"], ["GENEC", "P3"]]);
    expect(r).toMatchObject({ cells: 4, droppedCols: 0, skippedHeader: false, clipped: false });
    expect(t.rows).toEqual([["GENEA", "P1"]]);
  });

  it("columns beyond the last one are dropped and counted", () => {
    const r = pasteFixed(t, 0, 1, [["P9", "extra", "more"]]);
    expect(r.table.rows).toEqual([["GENEA", "P9"]]);
    expect(r.droppedCols).toBe(2);
  });

  it("a first row that repeats the headers (any case) is skipped", () => {
    const r = pasteFixed(t, 0, 0, [["gene", "PATHWAY"], ["X", "Y"]]);
    expect(r.skippedHeader).toBe(true);
    expect(r.table.rows).toEqual([["X", "Y"]]);
    const r2 = pasteFixed(t, 0, 1, [["Pathway"], ["Z"]]);
    expect(r2.skippedHeader).toBe(true);
    expect(r2.table.rows).toEqual([["GENEA", "Z"]]);
  });

  it("typing into the blank row below the last one adds a row; an empty value there adds nothing", () => {
    expect(setCell(t, 1, 1, "P2").rows).toEqual([["GENEA", "P1"], ["", "P2"]]);
    expect(setCell(t, 1, 1, "")).toBe(t);
  });

  it("titles: empty → Column N, repeats numbered", () => {
    expect(uniqueTitles(["", "p-value", "p-value", "p-value"])).toEqual(["Column 1", "p-value", "p-value (2)", "p-value (3)"]);
  });
});
