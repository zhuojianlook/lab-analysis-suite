import { describe, expect, it } from "vitest";
import type { QpcrTableRow } from "../../api/client";
import {
  countInvalid, countUnsaved, differsFromFile, draftChanges, isBlock, isInvalid, isUnsaved, parseValue, shownText,
  withCell, withFileValues, withPasted, withReplaced, type Draft,
} from "./runEdits";

const row = (key: string, sample: string, gene: string, cp: number | null,
  orig?: Partial<QpcrTableRow["orig"]>, edited: QpcrTableRow["edited"] = []): QpcrTableRow => ({
  key, well: key, sample, gene, cp, omitted: false, edited,
  orig: { sample, gene, cp, ...orig },
});

describe("value cells", () => {
  it("reads numbers, a decimal comma and words for undetermined", () => {
    expect(parseValue(" 24.5 ")).toBe(24.5);
    expect(parseValue("24,5")).toBe(24.5);
    for (const t of ["", "-", "Undetermined", "undet.", "N/A", "nd"]) expect(parseValue(t)).toBeNull();
    for (const t of ["abc", "101", "-3", "1e3"]) expect(parseValue(t)).toBeUndefined();
  });
});

describe("draft", () => {
  const rows = [
    row("A1", "Ctrl", "REF", 20),
    row("A2", "Ctlr", "REF", 20.1),
    row("A3", "Trt", "REF", 30, { cp: 31 }, ["cp"]),   // stored edit: the file said 31
  ];

  it("marks a typed cell unsaved and edited; typing the stored text back clears it", () => {
    let d: Draft = withCell({}, rows[0], "sample", "Control");
    expect(isUnsaved(d, rows[0], "sample")).toBe(true);
    expect(differsFromFile(d, rows[0], "sample")).toBe(true);
    d = withCell(d, rows[0], "sample", "Ctrl");
    expect(d).toEqual({});
  });

  it("shows a stored edit as edited but not unsaved, and reverting it is a change", () => {
    expect(differsFromFile({}, rows[2], "cp")).toBe(true);
    expect(isUnsaved({}, rows[2], "cp")).toBe(false);
    const d = withFileValues({}, [rows[2]]);
    expect(shownText(d, rows[2], "cp")).toBe("31");
    expect(draftChanges(d, rows)).toEqual([{ key: "A3", cp: 31 }]);
  });

  it("sends trimmed names, numbers and null; leaves invalid cells out and counts them", () => {
    let d = withCell({}, rows[0], "gene", " REF2 ");
    d = withCell(d, rows[1], "cp", "undetermined");
    d = withCell(d, rows[1], "sample", "   ");
    d = withCell(d, rows[0], "cp", "abc");
    expect(isInvalid(d, rows[1], "sample")).toBe(true);
    expect(countInvalid(d, rows)).toBe(2);
    expect(countUnsaved(d, rows)).toBe(4);
    expect(draftChanges(d, rows)).toEqual([{ key: "A1", gene: "REF2" }, { key: "A2", cp: null }]);
  });

  it("treats 20 and 20.0 as the same value", () => {
    const d = withCell({}, rows[0], "cp", "20.0");
    expect(isUnsaved(d, rows[0], "cp")).toBe(false);
    expect(draftChanges(d, rows)).toEqual([]);
  });

  it("renames a sample in every well that shows it", () => {
    const d = withReplaced({}, rows, "sample", "Ctlr", "Ctrl");
    expect(draftChanges(d, rows)).toEqual([{ key: "A2", sample: "Ctrl" }]);
  });

  it("pastes a block from a spreadsheet across rows and columns", () => {
    const { draft, cells } = withPasted({}, rows, 1, 0, "S2\tG2\t21\r\nS3\tG3\t22\r\nS4\tG4\t23\r\n");
    expect(cells).toBe(6);   // the third line has no row left
    expect(draftChanges(draft, rows)).toEqual([
      { key: "A2", sample: "S2", gene: "G2", cp: 21 },
      { key: "A3", sample: "S3", gene: "G3", cp: 22 },
    ]);
    const one = withPasted({}, rows, 0, 2, "25\n26");
    expect(draftChanges(one.draft, rows)).toEqual([{ key: "A1", cp: 25 }, { key: "A2", cp: 26 }]);
    expect(isBlock("25")).toBe(false);
    expect(isBlock("25\n")).toBe(false);
    expect(isBlock("25\n26")).toBe(true);
    expect(isBlock("a\tb")).toBe(true);
  });
});
