import { describe, expect, it } from "vitest";
import { NO_PAIRS_MESSAGE, QPCR_ACCEPT, classifyQpcrFile, dropProblems, importSummary, unpairedMessage } from "./qpcrPairing";

describe("classifyQpcrFile", () => {
  it("knows the three kinds and their stems", () => {
    expect(classifyQpcrFile("run1_qpcr.txt")).toEqual({ kind: "lc-qpcr", stem: "run1" });
    expect(classifyQpcrFile("run1_platemap.txt")).toEqual({ kind: "platemap", stem: "run1" });
    expect(classifyQpcrFile("run1_qpcr.eds")).toEqual({ kind: "qs-eds", stem: "run1" });
  });
  it("accepts a bare <stem>.eds", () => {
    expect(classifyQpcrFile("plate 7.eds")).toEqual({ kind: "qs-eds", stem: "plate 7" });
  });
  it("is case-insensitive and keeps the stem's own case", () => {
    expect(classifyQpcrFile("Run1_QPCR.EDS")).toEqual({ kind: "qs-eds", stem: "Run1" });
    expect(classifyQpcrFile("Run1_PlateMap.TXT")).toEqual({ kind: "platemap", stem: "Run1" });
    expect(classifyQpcrFile("Run1_qPCR.Txt")).toEqual({ kind: "lc-qpcr", stem: "Run1" });
  });
  it("other files are not qPCR files", () => {
    expect(classifyQpcrFile("notes.txt").kind).toBeNull();
    expect(classifyQpcrFile("run1_qpcr.csv").kind).toBeNull();
  });
  it("ignores folders in the name", () => {
    expect(classifyQpcrFile("a/b/run2_qpcr.eds")).toEqual({ kind: "qs-eds", stem: "run2" });
  });
  it("the drop zone accepts .txt and .eds", () => {
    expect(QPCR_ACCEPT.split(",")).toEqual([".txt", ".eds"]);
  });
});

describe("unpairedMessage", () => {
  it("a plate map without a run file names both run kinds", () => {
    expect(unpairedMessage("run1_platemap.txt")).toBe("run1_platemap.txt has no matching _qpcr.txt or _qpcr.eds");
  });
  it("an .eds without a plate map explains why the map is needed", () => {
    expect(unpairedMessage("run1_qpcr.eds")).toBe("run1_qpcr.eds needs run1_platemap.txt (the .eds has no gene/sample names)");
    expect(unpairedMessage("run1.eds")).toBe("run1.eds needs run1_platemap.txt (the .eds has no gene/sample names)");
  });
  it("a LightCycler file without a plate map", () => {
    expect(unpairedMessage("run1_qpcr.txt")).toBe("run1_qpcr.txt needs run1_platemap.txt");
  });
  it("an .eds is no longer told it is missing a qPCR file (old bug)", () => {
    expect(unpairedMessage("x_qpcr.eds")).not.toMatch(/qPCR file/);
    expect(unpairedMessage("x_qpcr.eds")).toMatch(/platemap/);
  });
});

describe("dropProblems", () => {
  it("flags the same stem as both .txt and .eds", () => {
    expect(dropProblems(["r1_qpcr.txt", "R1_qpcr.eds", "r1_platemap.txt"])).toEqual([
      "r1 has both a LightCycler _qpcr.txt and a QuantStudio .eds — add one of them",
    ]);
  });
  it("is fine with one of each kind under different stems", () => {
    expect(dropProblems(["a_qpcr.txt", "a_platemap.txt", "b.eds", "b_platemap.txt"])).toEqual([]);
  });
});

describe("importSummary", () => {
  const empty = { added: [], replaced: [], unpaired: [], errors: [] };
  it("success with notes", () => {
    expect(importSummary({ ...empty, added: ["r1"], notes: ["r1: Ct calculated by the app; 2 wells flagged — see QC curves"] })).toEqual({
      tone: "success", text: "Added r1. r1: Ct calculated by the app; 2 wells flagged — see QC curves.",
    });
  });
  it("nothing found", () => {
    expect(importSummary(empty)).toEqual({ tone: "warning", text: `${NO_PAIRS_MESSAGE}.` });
  });
  it("unpaired and replaced are warnings", () => {
    const s = importSummary({ ...empty, replaced: ["r2"], unpaired: ["r3_qpcr.eds"] });
    expect(s.tone).toBe("warning");
    expect(s.text).toContain("Updated r2");
    expect(s.text).toContain("r3_qpcr.eds needs r3_platemap.txt");
    expect(s.text).toContain("its wells were replaced");
  });
  it("doesn't double full stops", () => {
    expect(importSummary({ ...empty, added: ["a"], errors: ["b: bad file."] }).text).toBe("Added a. b: bad file.");
  });
});
