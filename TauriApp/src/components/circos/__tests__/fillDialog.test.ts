import { describe, expect, it } from "vitest";
import { blockNames, initialRequest, missingField, sheetColumns, shortBlockName, targetForKind } from "../FillDialog";
import type { ImportSheet } from "../contract";

const sheet = (grid: string[][], kind: ImportSheet["guess"]["kind"], options: ImportSheet["guess"]["options"] = { header_row: 0 }): ImportSheet => ({
  name: "Sheet1", grid, n_rows: grid.length, n_cols: grid[0]?.length ?? 0, truncated: false, guess: { kind, options, confidence: "high", note: "" },
});

describe("Fill from files: helpers (synthetic sheets)", () => {
  it("guessed kinds go to the matching fixed table", () => {
    expect(["genes", "blocked", "gene_sets_long", "gene_sets_wide", "pathway_check", "background", "links", "samples", "plain"].map((k) => targetForKind(k as never)))
      .toEqual(["genes", "scores", "pathways", "pathways", "pathway_check", "panel", "links", "none", "none"]);
  });

  it("column titles as the engine reads them: empty columns dropped, repeats numbered ignoring case", () => {
    expect(sheetColumns([["Gene", "", "p", "P"], ["A", "", "1", "2"]], 0)).toEqual(["Gene", "p", "P (2)"]);
    expect(sheetColumns([["x"], ["Gene", ""], ["A", "1"]], 1)).toEqual(["Gene", "Column 2"]);
  });

  it("block names and their short names", () => {
    const g = [["Gene", "r", "p"], ["ALPHA SCORE", "", ""], ["A", "0.5", "0.01"], ["BETA SCORE", "", ""], ["B", "0.1", "0.2"]];
    expect(blockNames(g, 0)).toEqual(["ALPHA SCORE", "BETA SCORE"]);
    expect(shortBlockName("ALPHA SCORE")).toBe("Alpha");
    expect(shortBlockName("total score")).toBe("Total");
  });

  it("pickers start from the guess and the titles", () => {
    const genes = sheet([["Name", "Alias", "Fold Change", "p-Adj"], ["A", "", "2", "0.01"]], "genes", { header_row: 0, gene_column: "Name", alias_column: "Alias" });
    expect(initialRequest(genes, "genes", 0)).toEqual({ gene_column: "Name", alias_column: "Alias", fc_column: "Fold Change", fc_scale: "linear", p_column: "p-Adj" });
    const log2 = sheet([["Gene", "log2FoldChange", "padj"], ["A", "1", "0.01"]], "genes");
    expect(initialRequest(log2, "genes", 0)).toMatchObject({ gene_column: "Gene", fc_column: "log2FoldChange", fc_scale: "log2", p_column: "padj" });
    const blocked = sheet([["Gene", "Correlation Coefficient", "p-value"], ["ALPHA SCORE", "", ""], ["A", "0.5", "0.01"], ["BETA SCORE", "", ""], ["B", "0.2", "0.3"]], "blocked",
      { header_row: 0, gene_column: "Gene", block_value_columns: ["Correlation Coefficient", "p-value"] });
    expect(initialRequest(blocked, "scores", 0)).toEqual({
      layout: "blocked", gene_column: "Gene", r_column: "Correlation Coefficient", score_p_column: "p-value", score_names: { "ALPHA SCORE": "Alpha", "BETA SCORE": "Beta" },
    });
    const flat = sheet([["Gene", "Alpha r", "Alpha p", "Beta r"], ["A", "0.1", "0.2", "0.3"]], "plain");
    expect(initialRequest(flat, "scores", 0)).toEqual({
      layout: "flat", gene_column: "Gene", score_pairs: [{ name: "Alpha", r_column: "Alpha r", p_column: "Alpha p" }, { name: "Beta", r_column: "Beta r" }],
    });
    const check = sheet([["Name", "Unaffected Genes", "Modulated Genes"], ["P", "8", "2"]], "pathway_check", { header_row: 0, name_column: "Name", modulated_column: "Modulated Genes", unaffected_column: "Unaffected Genes" });
    expect(initialRequest(check, "pathway_check", 0)).toEqual({ name_column: "Name", modulated_column: "Modulated Genes", unaffected_column: "Unaffected Genes" });
  });

  it("says which choice is still missing", () => {
    expect(missingField("genes", { gene_column: "Gene" })).toBe("the fold change column");
    expect(missingField("scores", { gene_column: "Gene", layout: "flat", score_pairs: [{ name: "", r_column: "x" }] })).toBe("at least one score");
    expect(missingField("pathway_check", { name_column: "N", modulated_column: "M" })).toBe("the genes-on-panel or unaffected column");
    expect(missingField("links", { from_column: "a", to_column: "b" })).toBe("");
  });
});
