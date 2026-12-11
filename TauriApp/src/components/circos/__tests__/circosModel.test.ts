import { describe, expect, it } from "vitest";
import {
  FIXED_IDS, GENES_FIXED, ID_RE, SECTOR_COLOURS, addManualMembership, addScore, addSectors, applySizePreset, clearTables, coLegend,
  copyIntoPathwaysTable, countKept, emptyProject, exampleProject, figureCounts, fileName, foldFromLog2, linearToLog2, log2FromFold,
  mergeMemberships, naLabelFor, newId, parseNum, parseScores, pathwayKey, pathwayMode, pushBounded, readablePathway, removeScore,
  renameScore, rowKept, scoreNameError, scoresOf, setMembershipRemoved, sizePresetOf, summaries, syncDerived, tableHints,
  withRule, coScoreLayer, hasContent, setScoresPMax, sharedPMax, applyFill, fillBase, markEdited, setCell, T_GENES, GeneLookup,
} from "../circosModel";
import type { CircosProject, CircosTable, GeneFilter, Membership } from "../contract";
import exampleData from "../exampleData.json";
import { geneTable, resolveFor } from "./fakeEngine";

const withGenes = (p: CircosProject = emptyProject(), t: CircosTable = geneTable()): CircosProject =>
  syncDerived({ ...p, tables: p.tables.map((x) => (x.id === "t-genes" ? t : x)) });
const genes = (p: CircosProject) => p.tables.find((t) => t.id === "t-genes")!;
const ok = <T,>(r: { project: T } | { error: string }): T => {
  if ("error" in r) throw new Error(r.error);
  return r.project;
};

describe("ids", () => {
  it("are kind-prefixed and unique; the fixed ids match the id rule", () => {
    const taken = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = newId("s", taken);
      expect(id).toMatch(ID_RE);
      expect(id.startsWith("s-")).toBe(true);
      expect(taken.has(id)).toBe(false);
      taken.add(id);
    }
    for (const id of [...FIXED_IDS, "k-log2fc", "k-scores", "l-shared", "l-coscore", "l-table", "s-example1"]) expect(id).toMatch(ID_RE);
  });
});

describe("numbers", () => {
  it("parses like the engine (§2.2)", () => {
    expect(parseNum(" 1e-5 ")).toBe(1e-5);
    expect(parseNum("−2.5")).toBe(-2.5);
    expect(parseNum("<0.001")).toBe(0.001);
    expect(parseNum("≤0.05")).toBe(0.05);
    expect(parseNum("NA")).toBeNull();
    expect(parseNum("abc")).toBeNull();
  });

  it("linear fold changes become log2 (signed and unsigned), 4 decimals", () => {
    expect(linearToLog2("4")).toBe("2");
    expect(linearToLog2("-4")).toBe("-2");
    expect(linearToLog2("0.25")).toBe("-2");
    expect(linearToLog2("3")).toBe("1.585");
    expect(linearToLog2("")).toBe("");
    expect(linearToLog2("x")).toBe("");
  });

  it("the filter threshold is shown as a fold change and stored as log2", () => {
    expect(foldFromLog2(1)).toBe(2);
    expect(foldFromLog2(Math.log2(1.5))).toBe(1.5);
    expect(log2FromFold(1.5)).toBeCloseTo(0.585, 3);
    expect(log2FromFold(1)).toBe(0);
    expect(log2FromFold(0.5)).toBeNull(); // refused: "A fold change of at least 1."
  });
});

describe("the fixed tables", () => {
  it("an empty project has the five tables with their exact headers, in order", () => {
    const p = emptyProject();
    expect(p.version).toBe(2);
    expect(p.tables.map((t) => [t.id, t.name, t.role, t.columns])).toEqual([
      ["t-genes", "Genes", "genes", ["Gene", "Other symbols", "log2 FC", "p-adj"]],
      ["t-pathways", "Pathways", "gene_sets", ["Gene", "Pathway"]],
      ["t-check", "Pathway check", "pathway_check", ["Pathway", "Genes on panel", "Modulated"]],
      ["t-panel", "Panel genes", "background", ["Gene"]],
      ["t-links", "Links", "links", ["Gene 1", "Gene 2", "Group"]],
    ]);
    expect(p.tables[0]).toMatchObject({ gene_column: "Gene", alias_column: "Other symbols" });
    expect(p.tables[1]).toMatchObject({ gene_column: "Gene", second_column: "Pathway" });
    expect(p.tables[4]).toMatchObject({ gene_column: "Gene 1", second_column: "Gene 2" });
    expect(p.tracks.map((k) => k.id)).toEqual(["k-log2fc", "k-scores"]);
    expect(p.links.map((l) => l.id)).toEqual(["l-shared", "l-coscore"]);
    expect(p.filter).toEqual({ enabled: true, fold_change: { column: "log2 FC", scale: "log2", min_abs: 1 }, p: { column: "p-adj", max: 0.01 }, max_genes_per_sector: null });
    expect(p.pathway_source).toEqual({ kind: "msigdbr", release: "current", text: "" });
    expect(p.text.centre).toBe("{comparison}\n{samples}\n{genes} genes · {pathways} pathways");
    expect(p.text.fig_label).toBe("Fig. 1");
    expect(sizePresetOf(p)).toBe("journal");
    expect(emptyProject()).toEqual(p); // deterministic
  });

  it("parses score pairs; pairs that don't match are listed as bad", () => {
    expect(parseScores([...GENES_FIXED, "Alpha r", "Alpha p", "Beta r", "Beta p"])).toEqual({ scores: ["Alpha", "Beta"], bad: [] });
    expect(parseScores([...GENES_FIXED, "Alpha r", "Beta p", "Gamma r", "Gamma p"]).scores).toEqual(["Gamma"]);
    expect(parseScores([...GENES_FIXED, "Notes", "Alpha r", "Alpha p"])).toEqual({ scores: ["Alpha"], bad: ["Notes"] });
  });

  it("hints say what is wrong in plain words", () => {
    const t = geneTable();
    t.rows.push(["GENEA", "", "1", "0.5", "", "", "", ""], ["", "", "3", "", "", "", "", ""], ["GENEX", "", "x", "2", "", "", "", ""]);
    const h = tableHints(t);
    expect(h).toContain("1 row has no gene and is ignored.");
    expect(h).toContain("1 gene is listed twice: the first row is used.");
    expect(h).toContain("1 cell in “log2 FC” is not a number.");
    expect(h).toContain("1 p value in “p-adj” is not between 0 and 1.");
    expect(h.some((x) => x.includes("no log2 FC"))).toBe(true);
  });
});

describe("scores: add, rename, remove (§2.2)", () => {
  it("validates names with one plain line", () => {
    const s = ["Alpha", "Beta"];
    expect(scoreNameError("", s)).toBe("A score needs a name.");
    expect(scoreNameError("alpha", s)).toBe("There is already a score called “alpha”.");
    expect(scoreNameError("Alpha r", s)).toBe("A score name can't end in “ r” or “ p”.");
    expect(scoreNameError("Tab\there", s)).toMatch(/tabs/);
    expect(scoreNameError("x".repeat(41), s)).toMatch(/40/);
    expect(scoreNameError("Gamma", s)).toBeNull();
    expect(scoreNameError("alpha", s, "Alpha")).toBeNull(); // renaming to a change of case
    expect(scoreNameError("New", Array.from({ length: 12 }, (_, i) => `S${i}`))).toMatch(/12/);
  });

  it("add appends two columns and a sub-ring; rename follows everywhere; remove drops both; ring styling survives", () => {
    let p = withGenes();
    p = syncDerived({ ...p, tracks: p.tracks.map((k) => (k.id === "k-scores" ? { ...k, label: "My ring", scale: { ...k.scale, high: "#FF0000" }, ring_height: 0.09 } : k)) });
    p = syncDerived(ok(addScore(p, "Gamma")));
    expect(genes(p).columns.slice(-2)).toEqual(["Gamma r", "Gamma p"]);
    expect(genes(p).rows.every((r) => r.length === 10)).toBe(true);
    let k4 = p.tracks.find((k) => k.id === "k-scores")!;
    expect(k4.columns.map((c) => [c.column, c.label, c.p_column, c.p_max])).toEqual([
      ["Alpha r", "Alpha", "Alpha p", 0.05], ["Beta r", "Beta", "Beta p", 0.05], ["Gamma r", "Gamma", "Gamma p", 0.05],
    ]);
    expect(k4).toMatchObject({ label: "My ring", ring_height: 0.09 });
    expect(k4.scale.high).toBe("#FF0000");

    p = syncDerived(ok(renameScore(p, "Gamma", "Delta")));
    expect(genes(p).columns.slice(-2)).toEqual(["Delta r", "Delta p"]);
    k4 = p.tracks.find((k) => k.id === "k-scores")!;
    expect(k4.columns[2]).toMatchObject({ column: "Delta r", label: "Delta", p_column: "Delta p" });

    p = syncDerived(removeScore(p, "Delta"));
    expect(scoresOf(genes(p))).toEqual(["Alpha", "Beta"]);
    expect(p.tracks.find((k) => k.id === "k-scores")!.columns).toHaveLength(2);
    expect(p.tracks.find((k) => k.id === "k-scores")!).toMatchObject({ label: "My ring", ring_height: 0.09 });
    expect("error" in addScore(p, "beta")).toBe(true);
  });

  it("a renamed sub-ring label is kept on rename of another score", () => {
    let p = withGenes();
    p = syncDerived({ ...p, tracks: p.tracks.map((k) => (k.id === "k-scores" ? { ...k, columns: k.columns.map((c, j) => (j === 0 ? { ...c, label: "α" } : c)) } : k)) });
    p = syncDerived(ok(renameScore(p, "Alpha", "Alpha2")));
    expect(p.tracks.find((k) => k.id === "k-scores")!.columns[0]).toMatchObject({ column: "Alpha2 r", label: "α" });
  });

  it("Show r only where p ≤ sets every sub-ring and the missing-value key", () => {
    let p = withGenes();
    p = syncDerived(setScoresPMax(p, 0.01));
    const k4 = p.tracks.find((k) => k.id === "k-scores")!;
    expect(k4.columns.every((c) => c.p_max === 0.01)).toBe(true);
    expect(sharedPMax(k4.columns)).toBe(0.01);
    expect(k4.na_label).toBe("Not significant (p > 0.01) / not reported");
  });
});

describe("gene order by a score follows that score (§2.6)", () => {
  it("remapped by the column title when another score is removed or added; dropped when its own score goes", () => {
    let p = withGenes();
    p = syncDerived(ok(addScore(p, "Gamma")));
    p = syncDerived({ ...p, style: { ...p.style, gene_order: "value", gene_order_by: { track_id: "k-scores", column_index: 2 } } });
    p = syncDerived(ok(renameScore(p, "Gamma", "Delta")));
    expect(p.style.gene_order_by).toEqual({ track_id: "k-scores", column_index: 2 });
    p = syncDerived(removeScore(p, "Alpha"));
    expect(scoresOf(genes(p))).toEqual(["Beta", "Delta"]);
    expect(p.style.gene_order_by).toEqual({ track_id: "k-scores", column_index: 1 });   // still Delta, not a different score
    expect(syncDerived(p)).toBe(p);
    p = syncDerived(removeScore(p, "Delta"));
    expect(p.style.gene_order_by).toBeNull();
    // ordering by log2 FC is untouched by score changes
    p = syncDerived({ ...p, style: { ...p.style, gene_order_by: { track_id: "k-log2fc", column_index: 0 } } });
    p = syncDerived(removeScore(p, "Beta"));
    expect(p.style.gene_order_by).toEqual({ track_id: "k-log2fc", column_index: 0 });
  });
});

describe("GeneLookup (v1 migration joins)", () => {
  it("placeholders in the other-symbols cell are not symbols", () => {
    const L = new GeneLookup([["GENEA", "-"], ["GENEB", "-; NA"], ["GENEC", "OLDC, —"]], 0, 1);
    expect(L.find("-")).toBeUndefined();
    expect(L.find("NA")).toBeUndefined();
    expect(L.find("oldc")).toBe(2);
  });
});

describe("Fill from files over the example (§3.3)", () => {
  const filled: CircosTable = {
    id: T_GENES, name: "Genes", role: "genes", columns: [...GENES_FIXED], gene_column: "Gene", alias_column: "Other symbols",
    rows: [["COL6A1", "", "2", "0.001"], ["MYOWN1", "", "-3", "0.0001"]],
  };

  it("the example is cleared first: no made-up scores, Pathways rows, sectors or text are kept; the style is", () => {
    const ex = applySizePreset(exampleProject(), "poster");
    const base = fillBase(ex);
    expect(genes(base).columns).toEqual(GENES_FIXED);                           // the engine gets no example scores
    expect(genes(base).rows).toEqual([]);
    const p = syncDerived(applyFill(ex, filled));
    expect(p.example).toBeUndefined();
    expect(genes(p).columns).toEqual(GENES_FIXED);
    expect(genes(p).rows).toEqual(filled.rows);
    expect(p.tables.find((t) => t.id === "t-pathways")!.rows).toEqual([]);
    expect(p.sectors).toEqual([]);
    expect(p.text.title).not.toBe(ex.text.title);
    expect(p.style).toEqual(ex.style);
    expect(hasContent(p)).toBe(true);
    // a Pathways fill over the example: the example's genes go too
    const pw: CircosTable = { ...p.tables.find((t) => t.id === "t-pathways")!, rows: [["MYOWN1", "My pathway"]] };
    const q = syncDerived(applyFill(ex, pw));
    expect(genes(q).rows).toEqual([]);
    expect(q.sectors.map((s) => s.pathway)).toEqual(["My pathway"]);
  });

  it("over the user's own data only the one table changes", () => {
    const mine = withGenes();
    expect(fillBase(mine)).toBe(mine);
    const pw: CircosTable = { ...mine.tables.find((t) => t.id === "t-pathways")!, rows: [["A1", "P"]] };
    const q = syncDerived(applyFill(mine, pw));
    expect(genes(q)).toEqual(genes(mine));
  });

  it("markEdited: a table edit makes the example the user's; other changes do not", () => {
    const ex = exampleProject();
    const styled = { ...ex, style: { ...ex.style, dpi: 600 } };
    expect(markEdited(ex, styled)).toBe(styled);
    const typed = { ...ex, tables: ex.tables.map((t) => (t.id === T_GENES ? setCell(t, 1, 2, "9") : t)) };
    expect(markEdited(ex, typed).example).toBeUndefined();
    const same = { ...ex, tables: ex.tables.map((t) => ({ ...t })) };       // copies with the same content
    expect(markEdited(ex, same).example).toBe(true);
    expect(markEdited(withGenes(), typed)).toBe(typed);                       // only from the example
  });
});

describe("gene filter", () => {
  const f: GeneFilter = emptyProject().filter;
  it("|log2 FC| ≥ 1 and p-adj ≤ 0.01 by default; missing values are not kept; rows without a gene don't count", () => {
    const t = geneTable();
    expect(t.rows.map((r) => rowKept(t, r, f))).toEqual([true, true, false, true, false, false]);
    t.rows.push(["", "", "5", "0.0001", "", "", "", ""]);
    expect(countKept(t, f)).toEqual({ kept: 3, total: 6 });
    expect(countKept(t, { ...f, enabled: false })).toEqual({ kept: 6, total: 6 });
  });
});

describe("syncDerived (§2.6)", () => {
  it("is idempotent and returns the same object when nothing changes", () => {
    const p = withGenes();
    expect(syncDerived(p)).toBe(p);
    const e = exampleProject();
    expect(syncDerived(e)).toBe(e);
  });

  it("repairs the fixed tables: missing ones, wrong headers, ragged rows, extra tables", () => {
    const p = emptyProject();
    const broken: CircosProject = {
      ...p,
      tables: [
        { id: "t-other1", name: "Other", role: "other", columns: ["A"], rows: [["x"]] },
        { id: "t-genes", name: "Mine", role: "values", columns: ["p-adj", "Gene", "Junk", "Alpha r", "Alpha p"], rows: [["0.01", "G1", "j", "0.5"]] },
      ],
    };
    const q = syncDerived(broken);
    expect(q.tables.map((t) => t.id)).toEqual(["t-genes", "t-pathways", "t-check", "t-panel", "t-links"]);
    expect(genes(q)).toMatchObject({ name: "Genes", role: "genes", columns: [...GENES_FIXED, "Alpha r", "Alpha p"] });
    expect(genes(q).rows).toEqual([["G1", "", "", "0.01", "0.5", ""]]);
  });

  it("the ring height and missing-value key follow the score count only while automatic", () => {
    let p = withGenes();
    let k4 = p.tracks.find((k) => k.id === "k-scores")!;
    expect(k4.ring_height).toBe(0.07);
    expect(k4.na_label).toBe("Not significant (p > 0.05) / not reported");
    p = syncDerived(ok(addScore(p, "Gamma")));
    k4 = p.tracks.find((k) => k.id === "k-scores")!;
    expect(k4.ring_height).toBe(0.04);
    p = syncDerived({ ...p, tracks: p.tracks.map((k) => (k.id === "k-scores" ? { ...k, na_label: "Not shown here", ring_height: 0.05 } : k)) });
    p = syncDerived(removeScore(removeScore(p, "Gamma"), "Beta"));
    k4 = p.tracks.find((k) => k.id === "k-scores")!;
    expect(k4).toMatchObject({ na_label: "Not shown here", ring_height: 0.05 });
  });

  it("co-correlation columns are remapped when scores go; an empty list becomes all", () => {
    let p = ok(addScore(withGenes(), "Gamma"));
    p = syncDerived(p);
    p = syncDerived({ ...p, links: p.links.map((l) => (l.rule.kind === "co_association" ? { ...l, rule: { ...l.rule, columns: [1, 2] } } : l)) });
    p = syncDerived(removeScore(p, "Alpha"));
    const co = p.links.find((l) => l.id === "l-coscore")!;
    expect(co.rule).toMatchObject({ track_id: "k-scores", columns: "all" }); // [0, 1] of 2 = every column
    p = syncDerived(ok(addScore(p, "Delta")));
    p = syncDerived({ ...p, links: p.links.map((l) => (l.rule.kind === "co_association" ? { ...l, rule: { ...l.rule, columns: [0] } } : l)) });
    p = syncDerived(ok(renameScore(p, "Beta", "B2")));
    expect(p.links.find((l) => l.id === "l-coscore")!.rule).toMatchObject({ columns: [0] });
    p = syncDerived(removeScore(p, "B2"));
    expect(p.links.find((l) => l.id === "l-coscore")!.rule).toMatchObject({ columns: "all" });
  });

  it("other tracks and layers are dropped; link styling is kept; the shared-gene direction is Ring 3", () => {
    const p = withGenes();
    const q = syncDerived({
      ...p,
      tracks: [...p.tracks, { ...p.tracks[0], id: "k-extra01" }],
      links: [{ ...p.links[0], colour: "#123456", alpha: 0.2, rule: { kind: "shared_gene", direction: null, pairs: "chain" } }, p.links[1], { ...coScoreLayer(), id: "l-extra01" }],
    });
    expect(q.tracks.map((k) => k.id)).toEqual(["k-log2fc", "k-scores"]);
    expect(q.links.map((l) => l.id)).toEqual(["l-shared", "l-coscore"]);
    expect(q.links[0]).toMatchObject({ colour: "#123456", alpha: 0.2, rule: { kind: "shared_gene", direction: { track_id: "k-log2fc", column_index: 0 }, pairs: "chain" } });
  });

  it("the rings keep a user order", () => {
    const p = withGenes();
    const q = syncDerived({ ...p, tracks: [p.tracks[1], p.tracks[0]] });
    expect(q.tracks.map((k) => k.id)).toEqual(["k-scores", "k-log2fc"]);
  });

  it("the Links layer appears with the first Links row and stays", () => {
    let p = withGenes();
    p = syncDerived({ ...p, tables: p.tables.map((t) => (t.id === "t-links" ? { ...t, rows: [["GENEA", "GENEB", "x"]] } : t)) });
    expect(p.links.find((l) => l.id === "l-table")).toMatchObject({ rule: { kind: "table", table_id: "t-links", group_column: "Group" } });
    p = syncDerived({ ...p, tables: p.tables.map((t) => (t.id === "t-links" ? { ...t, rows: [] } : t)) });
    expect(p.links.some((l) => l.id === "l-table")).toBe(true);
  });

  it("panel genes and the pathway check are referenced when their tables have rows", () => {
    let p = withGenes();
    expect(p.background).toBeNull();
    expect(p.pathway_check).toBeNull();
    p = syncDerived({
      ...p,
      tables: p.tables.map((t) => (t.id === "t-panel" ? { ...t, rows: [["GENEA"]] } : t.id === "t-check" ? { ...t, rows: [["Pathway A", "10", "4"]] } : t)),
    });
    expect(p.background).toEqual({ table_id: "t-panel", column: "Gene" });
    expect(p.pathway_check).toEqual({ table_id: "t-check", name_column: "Pathway", modulated_column: "Modulated", total_column: "Genes on panel", unaffected_column: "" });
  });

  it("forces the filter columns and keeps the thresholds", () => {
    const p = withGenes();
    const q = syncDerived({ ...p, filter: { enabled: false, fold_change: { column: "x", scale: "log2", min_abs: 0.5 }, p: null, max_genes_per_sector: 5 } });
    expect(q.filter).toEqual({ enabled: false, fold_change: { column: "log2 FC", scale: "log2", min_abs: 0.5 }, p: { column: "p-adj", max: 0.01 }, max_genes_per_sector: 5 });
  });

  it("drops a gene order that points at a sub-ring that is gone", () => {
    let p = withGenes();
    p = syncDerived({ ...p, style: { ...p.style, gene_order_by: { track_id: "k-scores", column_index: 1 } } });
    expect(p.style.gene_order_by).toEqual({ track_id: "k-scores", column_index: 1 });
    p = syncDerived(removeScore(p, "Beta"));
    expect(p.style.gene_order_by).toBeNull();
  });
});

describe("pathway modes (§2.5)", () => {
  const withPathways = (p: CircosProject, rows: string[][]) =>
    syncDerived({ ...p, tables: p.tables.map((t) => (t.id === "t-pathways" ? { ...t, rows } : t)) });

  it("table mode: sectors in first-appearance order, memberships from the rows, duplicates dropped", () => {
    const p = withPathways(withGenes(), [["GENEA", "P one"], ["GENEB", "P two"], ["genea", "P one"], ["GENEB", "P one"], ["", "P three"]]);
    expect(pathwayMode(p)).toBe("table");
    expect(p.pathway_source).toEqual({ kind: "table", table_id: "t-pathways", text: "" });
    expect(p.sectors.map((s) => [s.pathway, s.label, s.full_name, s.colour, s.show])).toEqual([
      ["P one", "P one", "P one", SECTOR_COLOURS[0], true], ["P two", "P two", "P two", SECTOR_COLOURS[1], true],
    ]);
    const id = (pw: string) => p.sectors.find((s) => s.pathway === pw)!.id;
    expect(p.memberships).toEqual([
      { gene: "GENEA", sector_id: id("P one"), matched_as: null },
      { gene: "GENEB", sector_id: id("P two"), matched_as: null },
      { gene: "GENEB", sector_id: id("P one"), matched_as: null },
    ]);
  });

  it("a sector keeps its id, label, colour, show and place while its pathway stays in the table", () => {
    let p = withPathways(withGenes(), [["GENEA", "P one"], ["GENEB", "P two"], ["GENEC", "P three"]]);
    const [s1, s2, s3] = p.sectors;
    p = syncDerived({ ...p, sectors: [{ ...s3, label: "Third", colour: "#000000", show: false }, s1, s2] });
    p = withPathways(p, [["GENEA", "P one"], ["GENEC", "P three"], ["GENED", "P four"]]);
    expect(p.sectors.map((s) => [s.id, s.pathway, s.label, s.show])).toEqual([
      [s3.id, "P three", "Third", false], [s1.id, "P one", "P one", true], [p.sectors[2].id, "P four", "P four", true],
    ]);
    expect(p.sectors[0].colour).toBe("#000000");
  });

  it("emptying the table switches to MSigDB with the previous release and no sectors", () => {
    let p = withPathways(withGenes(), [["GENEA", "P one"]]);
    p = syncDerived({ ...p, pathway_source: { ...p.pathway_source, release: "7.4.1", msigdb_version: "7.4", text: "Reactome via MSigDB 7.4" } });
    p = withPathways(p, []);
    expect(pathwayMode(p)).toBe("msigdbr");
    expect(p.pathway_source).toEqual({ kind: "msigdbr", release: "7.4.1", msigdb_version: "7.4", text: "" });
    expect(p.sectors).toEqual([]);
    expect(p.memberships).toEqual([]);
  });

  it("MSigDB mode: sectors and memberships are left alone", () => {
    let p = withGenes();
    p = addSectors(p, [{ pathway: "REACTOME_A", label: "A" }]).project;
    p = syncDerived({ ...p, memberships: [{ gene: "GENEA", sector_id: p.sectors[0].id, matched_as: null, manual: true }] });
    expect(syncDerived(p)).toBe(p);
  });

  it("Copy into the Pathways table: rows from the memberships (removed ones left out), full names, labels kept, table mode", () => {
    let p = withGenes();
    p = addSectors(p, [{ pathway: "REACTOME_SIGNALING_BY_X", label: "X signalling", full_name: "Signaling by X" }, { pathway: "REACTOME_Y_PATHWAY", label: "Y" }]).project;
    const [a, b] = p.sectors;
    p = syncDerived({
      ...p,
      pathway_source: { kind: "msigdbr", release: "7.4.1", msigdb_version: "7.4", text: "" },
      sectors: [a, { ...b, colour: "#111111", show: false }],
      memberships: [
        { gene: "GENEA", sector_id: a.id, matched_as: null }, { gene: "GENEB", sector_id: a.id, matched_as: null, removed: true },
        { gene: "GENED", sector_id: a.id, matched_as: null, manual: true }, { gene: "GENEB", sector_id: b.id, matched_as: "OLDB" },
      ],
    });
    const r = copyIntoPathwaysTable(p);
    expect(r.rows).toBe(3);
    const q = syncDerived(r.project);
    expect(q.tables.find((t) => t.id === "t-pathways")!.rows).toEqual([["GENEA", "Signaling by X"], ["GENED", "Signaling by X"], ["GENEB", "Y pathway"]]);
    expect(pathwayMode(q)).toBe("table");
    expect(q.pathway_source).toEqual({ kind: "table", table_id: "t-pathways", release: "7.4.1", msigdb_version: "7.4", text: "Reactome via MSigDB 7.4" });
    expect(q.sectors.map((s) => [s.id, s.pathway, s.label, s.colour, s.show])).toEqual([
      [a.id, "Signaling by X", "X signalling", a.colour, true], [b.id, "Y pathway", "Y", "#111111", false],
    ]);
    expect(readablePathway("REACTOME_Y_PATHWAY")).toBe("Y pathway");
  });
});

describe("the bundled example (§9)", () => {
  it("is the made-up data as fixed tables, rings, layers and seven sectors, with the same JSON every time", () => {
    const p = exampleProject();
    expect(p.example).toBe(true);
    expect(p.name).toBe(exampleData.name);
    expect(genes(p).columns).toEqual([...GENES_FIXED, ...exampleData.scores.flatMap((s) => [`${s} r`, `${s} p`])]);
    expect(genes(p).rows).toHaveLength(96);
    expect(p.tables.find((t) => t.id === "t-pathways")!.rows).toHaveLength(111);
    expect(p.sectors.map((s) => [s.label, s.colour])).toEqual(exampleData.sector_labels.map(([, l], i) => [l, SECTOR_COLOURS[i]]));
    expect(p.sectors.map((s) => s.full_name)).toEqual(exampleData.sector_labels.map(([f]) => f));
    expect(p.pathway_source).toEqual({ kind: "table", table_id: "t-pathways", text: "Reactome via MSigDB 7.4" });
    expect(p.text).toMatchObject({ title: exampleData.title, groups: [{ name: "Treated", n: 20 }, { name: "control", n: 20 }], centre: exampleData.centre, show_title: false });
    expect(p.tracks.map((k) => [k.id, k.label, k.columns.length, k.ring_height])).toEqual([
      ["k-log2fc", "log2 FC (treated vs control)", 1, 0.07], ["k-scores", "Correlation with score (r)", 4, 0.04],
    ]);
    expect(p.links.map((l) => l.id)).toEqual(["l-shared", "l-coscore"]);
    expect(countKept(genes(p), p.filter)).toEqual({ kept: 63, total: 96 });
    expect(JSON.stringify(exampleProject())).toBe(JSON.stringify(p));
    expect(hasContent(p)).toBe(false); // the example is not "your data"
  });

  it("Clear tables: empty tables and the empty layout; the size and fonts stay", () => {
    const p = applySizePreset(exampleProject(), "poster");
    const q = clearTables(p);
    expect(q.example).toBeUndefined();
    expect(q.tables.every((t) => t.rows.length === 0)).toBe(true);
    expect(q.style).toEqual(p.style);
    expect(q.sectors).toEqual([]);
  });
});

describe("gene ↔ pathway rows (MSigDB mode)", () => {
  const S = "s-aaaa";
  const T = "s-bbbb";
  const base: Membership[] = [
    { gene: "OTHER", sector_id: T, matched_as: null },
    { gene: "GENEA", sector_id: S, matched_as: null },
    { gene: "GENEB", sector_id: S, matched_as: null, removed: true },
    { gene: "GENEM", sector_id: S, matched_as: null, manual: true },
    { gene: "LAST", sector_id: T, matched_as: null },
  ];

  it("a re-fetch replaces fetched rows, keeps manual rows and removed marks, and keeps the place in the list", () => {
    const out = mergeMemberships(base, S, [{ gene: "GENEA" }, { gene: "GENEB" }, { gene: "GENEC", matched_as: "OLDC" }]);
    expect(out).toEqual([
      { gene: "OTHER", sector_id: T, matched_as: null },
      { gene: "GENEA", sector_id: S, matched_as: null },
      { gene: "GENEB", sector_id: S, matched_as: null, removed: true },
      { gene: "GENEC", sector_id: S, matched_as: "OLDC" },
      { gene: "GENEM", sector_id: S, matched_as: null, manual: true },
      { gene: "LAST", sector_id: T, matched_as: null },
    ]);
  });

  it("remove / restore / add by hand", () => {
    let l = setMembershipRemoved(base, "GENEA", S, true);
    expect(l.find((m) => m.gene === "GENEA")?.removed).toBe(true);
    l = setMembershipRemoved(l, "GENEA", S, false);
    expect(l.find((m) => m.gene === "GENEA")?.removed).toBeUndefined();
    expect(setMembershipRemoved(base, "GENEM", S, true).some((m) => m.gene === "GENEM")).toBe(false);
    expect(addManualMembership(base, "GENEB", S).find((m) => m.gene === "GENEB")).toEqual({ gene: "GENEB", sector_id: S, matched_as: null, manual: true });
    expect(addManualMembership(base, "NEW", T).slice(-1)[0]).toEqual({ gene: "NEW", sector_id: T, matched_as: null, manual: true });
  });

  it("adding sectors uses the default colours in order and skips pathways already there", () => {
    const r = addSectors(emptyProject(), [{ pathway: "A", label: "A" }, { pathway: "B", label: "B" }, { pathway: "A", label: "again" }]);
    expect(r.added.map((s) => [s.pathway, s.colour])).toEqual([["A", SECTOR_COLOURS[0]], ["B", SECTOR_COLOURS[1]]]);
  });
});

describe("pathway key (TS port of the engine's key)", () => {
  it("ignores case, spelling, punctuation and the REACTOME_ prefix", () => {
    expect(pathwayKey("Interferon gamma signalling")).toBe(pathwayKey("Interferon gamma signaling"));
    expect(pathwayKey("REACTOME_TOLL_LIKE_RECEPTOR_CASCADES")).toBe(pathwayKey("Toll-like Receptor Cascades"));
    expect(pathwayKey("TGF-beta receptor signalling")).not.toBe(pathwayKey("Signaling by TGF-beta Receptor Complex"));
    expect(pathwayKey("TLR9 cascade")).toBe(pathwayKey("Toll Like Receptor 9 (TLR9) Cascade"));
    expect(pathwayKey("ESCRT")).toBe(pathwayKey("REACTOME_ENDOSOMAL_SORTING_COMPLEX_REQUIRED_FOR_TRANSPORT_ESCRT"));
    expect(pathwayKey("TCA cycle")).toBe(pathwayKey("Citric acid cycle (TCA cycle)"));
  });
});

describe("small helpers", () => {
  it("naLabelFor says what grey means", () => {
    expect(naLabelFor([{ table_id: "t", column: "a", label: "a", p_column: "p", p_max: 0.05 }])).toBe("Not significant (p > 0.05) / not reported");
    expect(naLabelFor([{ table_id: "t", column: "a", label: "a" }])).toBe("Not reported");
  });

  it("co-correlation legend: an old automatic text becomes automatic, a typed one stays", () => {
    const l = { ...coScoreLayer(), legend_label: coLegend(0.5) };
    const r = l.rule.kind === "co_association" ? l.rule : null!;
    expect(withRule(l, { ...r, min_abs: 0.6 }).legend_label).toBe("");
    expect(withRule({ ...l, legend_label: "Mine" }, { ...r, min_abs: 0.6 }).legend_label).toBe("Mine");
  });

  it("file names, figure chips, summaries, bounded undo", () => {
    expect(fileName('My: "circos"?', "pdf")).toBe("My circos.pdf");
    expect(fileName("", "png")).toBe("Circos plot.png");
    const p = exampleProject();
    const r = resolveFor(p);
    expect(figureCounts(p, r)).toEqual({ pathways: 7, links: 2 });
    expect(figureCounts({ ...p, sectors: p.sectors.map((s, i) => (i === 0 ? { ...s, show: false } : s)) }, r)?.pathways).toBe(6);
    const s = summaries(p, null);
    expect(s.data).toBe("96 genes · 4 scores");
    expect(s.genes).toBe("63 of 96 genes");
    expect(s.pathways).toBe("7 pathways · Pathways table");
    expect(s.text).toBe("Treated vs control");
    expect(pushBounded([1, 2, 3], 4, 3)).toEqual([2, 3, 4]);
  });

  it("size presets", () => {
    const p = applySizePreset(emptyProject(), "poster");
    expect(sizePresetOf(p)).toBe("poster");
    expect(p.text.show_title).toBe(true);
    expect(sizePresetOf(applySizePreset(p, "journal"))).toBe("journal");
  });
});
