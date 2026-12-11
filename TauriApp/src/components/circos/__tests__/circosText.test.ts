import { describe, expect, it } from "vitest";
import { buildCircosText, fmtNum, figLabel, legendTitle } from "../circosText";
import { addSectors, clearPathwaysTable, emptyProject, exampleProject, removeScore, syncDerived } from "../circosModel";
import type { CircosProject, CircosSoftware, ResolveResponse } from "../contract";

const SOFTWARE: CircosSoftware = { app: "0.2.29", r: "4.6.1", circlize: "0.4.18", msigdbr: null, msigdbrdata: null };
const N_GENES = [12, 8, 12, 14, 9, 13, 9];

/** The engine's answer for the bundled example (spec §4.4), written by hand: no engine in this test. */
function exampleResolve(p: CircosProject): ResolveResponse {
  return {
    ok: true, genes_total: 96, genes_kept: 63, genes_on_ring: 58, positions: 77,
    sectors: p.sectors.map((s, i) => ({ id: s.id, label: s.label, n_genes: N_GENES[i], genes: [], set_size: null, in_background: null, check: null })),
    tracks: [
      { id: "k-log2fc", ring: 3, scale: { kind: "diverging", lo: -4, hi: 4, over_lo: false, over_hi: false }, columns: [] },
      { id: "k-scores", ring: 4, scale: { kind: "diverging", lo: -0.8, hi: 0.8, over_lo: false, over_hi: false }, columns: [] },
    ],
    links: [
      { id: "l-shared", n: 20, n_dropped: 0, legend: [], text: "the same gene in two pathways, coloured by whether it is up or down in Treated" },
      { id: "l-coscore", n: 24, n_dropped: 0, legend: [], text: "genes that both have |r| ≥ 0.5 with the same score (pairs in different pathways only; a gene in several pathways is linked from its first one)" },
    ],
    group: "Treated", pathway_text: "Reactome via MSigDB 7.4", warnings: [], footer: "", centre: "",
  };
}

const LEGEND = "Fig. 1 | Example with made-up data: pathways, genes, expression change and score correlations. Circos plot of 58 genes in 7 pathways, with their change in Treated vs control and their correlation with Score A, Score B, Score C and Total score. Rings, from the outside in: 1, pathways (number of genes in brackets); 2, gene names (a gene in several pathways is shown in each); 3, log2 fold change, Treated vs control (blue, lower in Treated; red, higher in Treated; colour scale −4 to 4); 4.1–4.4, correlation (r) with Score A, Score B, Score C and Total score, outer to inner, shown where p ≤ 0.05 (blue, negative; red, positive; colour scale −0.8 to 0.8; light grey, not significant (p > 0.05) / not reported). Links: 20 ribbons join the same gene in two pathways, coloured by whether it is up or down in Treated; 24 lines join genes that both have |r| ≥ 0.5 with the same score (pairs in different pathways only; a gene in several pathways is linked from its first one). Genes shown: fold change at least 2 in either direction and adjusted p ≤ 0.01 (63 of 96 genes); 58 of them are in the pathways shown. Pathways: Reactome via MSigDB 7.4. Full pathway names: TGF-beta receptor signalling = Signaling by TGF-beta Receptor Complex; IL-10 signalling = Interleukin-10 signaling. Samples: Treated, n = 20; control, n = 20.";

const METHODS = "Genes were included when the absolute fold change was at least 2 (|log2 FC| ≥ 1) and the adjusted p value was at most 0.01 (63 of 96 genes). Gene–pathway pairs were taken from Reactome via MSigDB 7.4; genes were matched to them by symbol or by one of their other symbols, and a gene in several pathways is shown in each. Correlation coefficients (r) are shown only where p ≤ 0.05. Ribbons join the same gene in different pathways. Lines join genes that both have |r| ≥ 0.5 with the same score, one end per gene (in its first pathway), and never within one pathway. The figure was drawn with Lab Analysis Suite 0.2.29 in R 4.6.1 with the circlize package 0.4.18.";

const ex = () => exampleProject();
const text = (p: CircosProject, r: ResolveResponse | null = exampleResolve(p), software: Partial<CircosSoftware> | null = SOFTWARE) =>
  buildCircosText({ project: p, resolve: r, software });

describe("figure text for the bundled example (spec §8.3, exact)", () => {
  it("legend, methods and notes", () => {
    const t = text(ex());
    expect(t.legend).toBe(LEGEND);
    expect(t.methods).toBe(METHODS);
    expect(t.notes).toEqual(["These are made-up example data. Replace them with yours before using this text.", "Cite R and circlize as your journal requires."]);
  });
});

describe("figure text: variants", () => {
  it("numbers: ≤ 3 significant digits, real minus", () => {
    expect(fmtNum(-4)).toBe("−4");
    expect(fmtNum(0.8)).toBe("0.8");
    expect(fmtNum(2 ** Math.log2(1.5))).toBe("1.5");
    expect(fmtNum(0.0001)).toBe("0.0001");
    expect(fmtNum(1234)).toBe("1230");
    expect(figLabel("  Figure 2 | ")).toBe("Figure 2");
  });

  it("no groups: plain fold change, a note asks for them; no samples sentence", () => {
    const p = { ...ex(), text: { ...ex().text, groups: [] } };
    const t = text(p);
    expect(t.legend).toContain("Circos plot of 58 genes in 7 pathways, with their fold change and their correlation with");
    expect(t.legend).toContain("; 3, log2 fold change (blue, lower; red, higher; colour scale −4 to 4);");
    expect(t.legend).not.toContain("Samples:");
    expect(t.notes).toContain("Name the two groups in the Text step so the legend can say what the fold change compares.");
  });

  it("a group without n is left out of the samples sentence", () => {
    const p = { ...ex(), text: { ...ex().text, groups: [{ name: "Treated", n: 20 }, { name: "control", n: null }] } };
    expect(text(p).legend).toContain("Samples: Treated, n = 20.");
  });

  it("filter off, and at most N genes per pathway", () => {
    const off = { ...ex(), filter: { ...ex().filter, enabled: false } };
    expect(text(off).legend).toContain("58 of the 96 genes are in the pathways shown.");
    expect(text(off).methods).toMatch(/^All 96 genes of the table were included\./);
    const cap = { ...ex(), filter: { ...ex().filter, max_genes_per_sector: 10 } };
    expect(text(cap).legend).toContain("(63 of 96 genes); at most 10 per pathway, the largest changes first; 58 of them");
    expect(text(cap).methods).toContain("At most 10 genes per pathway were kept, those with the largest change first.");
  });

  it("MSigDB mode: current with msigdbr, archived release, hand edits", () => {
    let p = syncDerived(clearPathwaysTable(ex()));
    p = addSectors(p, [{ pathway: "REACTOME_APOPTOSIS", label: "Apoptosis", full_name: "Apoptosis" }]).project;
    const sid = p.sectors[0].id;
    p = { ...p, memberships: [{ gene: "COL1A2", sector_id: sid, matched_as: null }, { gene: "X", sector_id: sid, matched_as: null, manual: true }, { gene: "Y", sector_id: sid, matched_as: null, removed: true }, { gene: "SERPINH1", sector_id: sid, matched_as: "HSP47" }] };
    const cur = { ...p, pathway_source: { kind: "msigdbr" as const, release: "current" as const, msigdb_version: "2026.2", text: "" } };
    const r = { ...exampleResolve(cur), pathway_text: "Reactome via MSigDB 2026.2" };
    const t1 = text(cur, r, { ...SOFTWARE, msigdbr: "26.1.0" });
    expect(t1.methods).toContain("Pathway gene sets were Reactome sets from MSigDB 2026.2, read with the R package msigdbr 26.1.0. Genes were matched to the gene sets by symbol, and by their other symbols only when a gene's own symbol is in none of the sets; 1 gene–pathway pair was added and 1 removed by hand.");
    expect(t1.legend).toContain("Pathways: Reactome via MSigDB 2026.2.");
    expect(t1.notes).toContain("1 gene is in a pathway under another symbol: SERPINH1 as HSP47. Check it in the Gene ↔ pathway tab.");
    const arch = { ...p, pathway_source: { kind: "msigdbr" as const, release: "7.4.1" as const, text: "" } };
    expect(text(arch, { ...exampleResolve(arch), pathway_text: "Reactome via MSigDB 7.4" }).methods)
      .toContain("Pathway gene sets were Reactome sets from MSigDB 7.4 (data of the R package msigdbr 7.4.1).");
  });

  it("table mode without a pathway source text: the table is named and a note asks for the source", () => {
    const p = { ...ex(), pathway_source: { ...ex().pathway_source, text: "" } };
    const t = text(p, { ...exampleResolve(p), pathway_text: "" });
    expect(t.legend).toContain("Pathways and their genes as listed in the Pathways table.");
    expect(t.methods).toContain("Gene–pathway pairs were taken from a gene–pathway list; genes were matched to them by symbol or by one of their other symbols, and a gene in several pathways is shown in each.");
    expect(t.notes).toContain("Add where the pathways come from (Pathways step → Pathway source) so readers know.");
  });

  it("hidden rings and an empty score ring are left out", () => {
    const p = ex();
    const hidden = { ...p, tracks: p.tracks.map((k) => (k.id === "k-scores" ? { ...k, show: false } : k)) };
    const r = { ...exampleResolve(hidden), tracks: [exampleResolve(hidden).tracks[0], { ...exampleResolve(hidden).tracks[1], ring: null, scale: null }] };
    const t = text(hidden, r);
    expect(t.legend).toContain("with their change in Treated vs control.");
    expect(t.legend).not.toContain("4.1");
    expect(t.methods).not.toContain("Correlation coefficients");
    let none = p;
    for (const s of ["Score A", "Score B", "Score C", "Total score"]) none = syncDerived(removeScore(none, s));
    expect(text(none, r).legend).not.toContain("correlation (r)");
  });

  it("one score: a single sub-ring number", () => {
    let p = ex();
    for (const s of ["Score B", "Score C", "Total score"]) p = syncDerived(removeScore(p, s));
    expect(text(p).legend).toContain("; 4, correlation (r) with Score A, shown where p ≤ 0.05 (");
  });

  it("a user ring label replaces the default wording; non-default colours are not described", () => {
    const p = ex();
    const q = { ...p, tracks: p.tracks.map((k) => (k.id === "k-log2fc" ? { ...k, label: "Expression change (log2)", scale: { ...k.scale, low: "#00FF00" } } : k)) };
    expect(text(q).legend).toContain("; 3, Expression change, Treated vs control (colour scale −4 to 4);");
    const r4 = { ...p, tracks: p.tracks.map((k) => (k.id === "k-scores" ? { ...k, label: "Pearson r with clinical score" } : k)) };
    expect(text(r4).legend).toContain("; 4.1–4.4, Pearson r with clinical score (Score A, Score B, Score C and Total score), outer to inner, shown where p ≤ 0.05 (");
  });

  it("values beyond the scale ends are mentioned", () => {
    const p = ex();
    const r = exampleResolve(p);
    r.tracks[0].scale = { kind: "diverging", lo: -3, hi: 3, over_lo: false, over_hi: true };
    expect(text(p, r).legend).toContain("colour scale −3 to 3, values beyond shown at the ends)");
  });

  it("Pathway check: differences, or all matching", () => {
    const p = { ...ex(), pathway_check: { table_id: "t-check", name_column: "Pathway", modulated_column: "Modulated", total_column: "Genes on panel", unaffected_column: "" } };
    const r = exampleResolve(p);
    r.sectors = r.sectors.map((s, i) => ({ ...s, check: { name: s.label, modulated: i === 0 ? 10 : s.n_genes, total: 30, same: i !== 0 } }));
    expect(text(p, r).legend).toContain("Gene counts differ from the Pathway check for Collagen formation (12 here, 10 in the check).");
    r.sectors = r.sectors.map((s) => ({ ...s, check: { name: s.label, modulated: s.n_genes, total: 30, same: true } }));
    expect(text(p, r).legend).toContain("Gene counts match the Pathway check.");
  });

  it("table links with groups; typed legend texts come through the engine's text", () => {
    const p = syncDerived({ ...ex(), tables: ex().tables.map((t) => (t.id === "t-links" ? { ...t, rows: [["COL1A2", "IL10", "A"]] } : t)) });
    const r = exampleResolve(p);
    r.links.push({ id: "l-table", n: 1, n_dropped: 0, legend: [], text: "the gene pairs listed in the Links table (coloured by group: A)" });
    const t = text(p, r);
    expect(t.legend).toContain("; 1 line joins the gene pairs listed in the Links table (coloured by group: A).");
    expect(t.methods).toContain("Lines join the gene pairs listed in the Links table.");
  });

  it("title: left out when empty, the default, or only the start of the first sentence", () => {
    const what = "Circos plot of 4 genes in 3 pathways, with their fold change";
    expect(legendTitle("", what)).toBe("");
    expect(legendTitle("Circos plot", what)).toBe("");
    expect(legendTitle(" circos plot. ", what)).toBe("");
    expect(legendTitle("Circos plot of 4 genes", what)).toBe("");
    expect(legendTitle("Circos", what)).toBe("");
    expect(legendTitle("Circos plots of my study", what)).toBe("Circos plots of my study.");
    expect(legendTitle("Circ", what)).toBe("Circ.");
    expect(legendTitle("Genes and pathways", what)).toBe("Genes and pathways.");
    // a new empty project with typed data: the legend starts with the figure, not "Circos plot. Circos plot of …"
    const p = { ...ex(), text: { ...emptyProject().text } };
    expect(p.text.title).toBe("Circos plot");
    expect(text(p).legend).toMatch(/^Fig\. 1 \| Circos plot of 58 genes in 7 pathways, with their fold change/);
  });

  it("Pathways table rows written with another symbol are named (engine alias_rows)", () => {
    const p = ex();
    const r = { ...exampleResolve(p), alias_rows: [{ gene: "TGFB1", as: "CED", sector_id: p.sectors[0].id }, { gene: "TGFB1", as: "CED", sector_id: p.sectors[1].id }] };
    expect(text(p, r).notes).toContain("1 gene is in a pathway under another symbol: TGFB1 as CED. Check it in the Pathways table.");
    const hidden = { ...p, sectors: p.sectors.map((s, i) => (i < 2 ? { ...s, show: false } : s)) };
    expect(text(hidden, r).notes.some((n) => n.includes("another symbol"))).toBe(false);
    const many = { ...exampleResolve(p), alias_rows: ["A", "B", "C", "D", "E", "F", "G"].map((g) => ({ gene: g, as: `${g}X`, sector_id: p.sectors[0].id })) };
    expect(text(p, many).notes).toContain("7 genes are in a pathway under another symbol: A as AX, B as BX, C as CX, D as DX, E as EX, F as FX and more. Check them in the Pathways table.");
  });

  it("no figure label; missing software; a resolve error", () => {
    const p = { ...ex(), text: { ...ex().text, fig_label: "" } };
    const t = text(p, exampleResolve(p), null);
    expect(t.legend.startsWith("Example with made-up data")).toBe(true);
    expect(t.methods).toContain("The figure was drawn with Lab Analysis Suite in R with the circlize package.");
    expect(t.notes).toContain("Software versions are not available yet.");
    const bad = text(p, { ...exampleResolve(p), ok: false, error: "No genes are on the ring." });
    expect(bad).toEqual({ legend: "", methods: "", notes: ["No genes are on the ring."] });
    expect(text(emptyProject(), null)).toEqual({ legend: "", methods: "", notes: ["The text appears when the figure can be drawn."] });
  });
});
