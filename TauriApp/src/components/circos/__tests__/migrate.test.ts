import { describe, expect, it } from "vitest";
import { GENES_FIXED, emptyProject, exampleProject, migrateProject, syncDerived } from "../circosModel";
import type { CircosProject } from "../contract";

/** A synthetic version-1 file: gene table (linear FC), a blocked values table (Alpha / Beta), a gene-set
 *  table used as the pathway source, a pathway check, panel genes, a samples table, a links table. */
function v1File(): Record<string, unknown> {
  return {
    format: "las-circos",
    version: 1,
    name: "Old plot",
    tables: [
      {
        id: "t-deg00001", name: "Treated vs Control", role: "genes", columns: ["Name", "Alias", "Fold Change", "p-Adj"],
        gene_column: "Name", alias_column: "Alias",
        rows: [["GENEA", "OLDA", "4", "0.001"], ["GENEB", "", "-2", "0.0001"], ["GENEC", "SHARED", "0.25", "0.004"], ["GENED", "SHARED", "1.2", "0.3"]],
      },
      {
        id: "t-corr0001", name: "Correlations", role: "values", columns: ["Gene", "Alpha r", "Alpha p", "Beta r", "Beta p"], gene_column: "Gene",
        rows: [["OLDA", "0.61", "<0.001", "", ""], ["GENEB", "-0.52", "0.01", "0.4", "0.03"], ["SHARED", "0.9", "0.001", "", ""], ["GENEX", "0.3", "0.2", "", ""]],
      },
      {
        id: "t-sets0001", name: "My sets", role: "gene_sets", columns: ["Gene", "Set"], gene_column: "Gene", second_column: "Set",
        rows: [["GENEA", "Set one"], ["GENEB", "Set two"], ["GENEC", "Set one"]],
      },
      { id: "t-check001", name: "Check", role: "pathway_check", columns: ["Name", "Unaffected", "Modulated"], rows: [["Set one", "8", "2"], ["Set two", "x", "1"]] },
      { id: "t-panel001", name: "Panel", role: "background", columns: ["Probe", "Category"], gene_column: "Probe", rows: [["GENEA", "Endogenous"], ["GENEA", "Endogenous"], ["GENEB", "Endogenous"]] },
      { id: "t-samp0001", name: "Samples", role: "samples", columns: ["Sample", "Group"], rows: [["s1", "Treated"], ["s2", "Control"]] },
      { id: "t-link0001", name: "Pairs", role: "links", columns: ["From", "To"], gene_column: "From", second_column: "To", rows: [["GENEA", "GENEB"]] },
    ],
    genes_table_id: "t-deg00001",
    filter: { enabled: true, fold_change: { column: "Fold Change", scale: "linear", min_abs: 2 }, p: { column: "p-Adj", max: 0.01 }, max_genes_per_sector: null },
    background: { table_id: "t-panel001", column: "Probe" },
    pathway_check: { table_id: "t-check001", name_column: "Name", modulated_column: "Modulated", unaffected_column: "Unaffected" },
    pathway_source: { kind: "table", table_id: "t-sets0001", caption: "Pathways: my own sets." },
    sectors: [
      { id: "s-one00001", pathway: "Set one", label: "First set", colour: "#123456", show: true, check_name: "Set one" },
      { id: "s-gone0001", pathway: "Not in the table", label: "Gone", colour: "#654321", show: true },
    ],
    memberships: [{ gene: "GENEA", sector_id: "s-one00001", matched_as: null }],
    tracks: [
      {
        id: "k-ring3001", label: "Fold change (Treated vs Control)", kind: "bars", columns: [{ table_id: "t-deg00001", column: "Fold Change", label: "Fold change" }],
        ring_height: 0.08, scale: { kind: "diverging", low: "#0000FF", mid: "#FFFFFF", high: "#FF0000", limit: 4, min: "auto", max: "auto" },
        na_colour: "#EEEEEE", cell_border: null, show: true, show_legend: true, legend_title: "FC", na_label: "",
      },
      {
        id: "k-ring4001", label: "Pearson r (Correlations)", kind: "heatmap",
        columns: [
          { table_id: "t-corr0001", column: "Alpha r", label: "Alpha", p_column: "Alpha p", p_max: 0.01 },
          { table_id: "t-corr0001", column: "Beta r", label: "Beta", p_column: "Beta p", p_max: 0.01 },
        ],
        ring_height: 0.05, scale: { kind: "diverging", low: "#2166AC", mid: "#FFFFFF", high: "#B2182B", limit: "auto", min: "auto", max: "auto" },
        na_colour: "#ECEFF1", cell_border: "#FFFFFF", show: true, show_legend: true, legend_title: "", na_label: "Grey = nothing",
      },
      {
        id: "k-ring5001", label: "Extra", kind: "heatmap", columns: [{ table_id: "t-deg00001", column: "p-Adj", label: "p" }],
        ring_height: 0.07, scale: { kind: "diverging", low: "#2166AC", mid: "#FFFFFF", high: "#B2182B", limit: "auto", min: "auto", max: "auto" },
        na_colour: "#ECEFF1", cell_border: "#FFFFFF", show: true, show_legend: true, legend_title: "", na_label: "",
      },
    ],
    links: [
      { id: "l-shared01", label: "Shared", show: true, rule: { kind: "shared_gene", direction: { track_id: "k-ring3001", column_index: 0 }, pairs: "all" }, colour: "#AA0000", colour_down: "#0000AA", alpha: 0.3, style: "ribbon", width: 0.5, max_links: null, legend_label: "" },
      { id: "l-coco0001", label: "Co", show: false, rule: { kind: "co_association", track_id: "k-ring4001", columns: [1], min_abs: 0.4, same_sign: true, between_sectors_only: true, endpoint: "first" }, colour: "#00796B", alpha: 0.8, style: "line", width: 2, max_links: 30, legend_label: "" },
      { id: "l-tabl0001", label: "Pairs", show: true, rule: { kind: "table", table_id: "t-link0001" }, colour: "#5D6D7E", alpha: 0.5, style: "line", width: 1.5, max_links: null, legend_label: "" },
      { id: "l-more0001", label: "Another", show: true, rule: { kind: "shared_gene", direction: null, pairs: "chain" }, colour: "#5D6D7E", alpha: 0.5, style: "line", width: 1, max_links: null, legend_label: "" },
    ],
    text: { title: "Old", show_title: false, centre: "Treated vs Control\n20 vs 18 samples\n{genes} genes", footer_auto: true, footer: "", show_gene_counts: true },
    style: { width_in: 7.1, height_in: 5.9, dpi: 300, font_family: "Arial", gene_order: "value", gene_order_by: { track_id: "k-ring4001", column_index: 1 } },
  };
}

describe("migrateProject: version 1 → 2 (§7)", () => {
  const r = migrateProject(JSON.stringify(v1File()));
  if (!r.ok) throw new Error(r.error);
  const p = r.project;
  const t = (id: string) => p.tables.find((x) => x.id === id)!;

  it("Genes: symbols, other symbols, linear FC → log2, p-adj, and the score pairs joined alias-aware", () => {
    expect(p.version).toBe(2);
    expect(t("t-genes").columns).toEqual([...GENES_FIXED, "Alpha r", "Alpha p", "Beta r", "Beta p", "p r", "p p"]);
    expect(t("t-genes").rows).toEqual([
      ["GENEA", "OLDA", "2", "0.001", "0.61", "<0.001", "", "", "0.001", ""],          // OLDA is GENEA's other symbol
      ["GENEB", "", "-1", "0.0001", "-0.52", "0.01", "0.4", "0.03", "0.0001", ""],
      ["GENEC", "SHARED", "-2", "0.004", "", "", "", "", "0.004", ""],                  // SHARED is ambiguous: ignored
      ["GENED", "SHARED", "0.263", "0.3", "", "", "", "", "0.3", ""],
    ]);
  });

  it("the filter becomes |log2 FC| ≥ 1 (linear 2 → log2) with the p threshold kept", () => {
    expect(p.filter).toEqual({ enabled: true, fold_change: { column: "log2 FC", scale: "log2", min_abs: 1 }, p: { column: "p-adj", max: 0.01 }, max_genes_per_sector: null });
  });

  it("Pathways (table mode): only the sectors' pathways, with the gene ↔ pathway pairs the old figure used", () => {
    // v1 drew GENEA in "Set one" (its membership rows); "Set two" was in the gene-set table but not a sector
    expect(t("t-pathways").rows).toEqual([["GENEA", "Set one"]]);
    expect(p.pathway_source).toEqual({ kind: "table", table_id: "t-pathways", text: "my own sets" });
    expect(p.sectors.map((s) => [s.id, s.pathway, s.label, s.colour, s.check_name ?? null])).toEqual([
      ["s-one00001", "Set one", "First set", "#123456", "Set one"],
    ]);
    expect(p.memberships).toHaveLength(1);
  });

  it("a gene-set library with a few chosen sectors: no extra sectors; removed pairs stay out, added pairs stay in", () => {
    const f = v1File();
    const sets = (f.tables as { id: string; rows: string[][] }[]).find((x) => x.id === "t-sets0001")!;
    for (let i = 1; i <= 40; i++) sets.rows.push(["GENEA", `Library set ${i}`], ["GENEB", `Library set ${i}`]);
    f.sectors = [
      { id: "s-one00001", pathway: "Set one", label: "First set", colour: "#123456", show: true },
      { id: "s-two00001", pathway: "Set two", label: "Second set", colour: "#654321", show: false },
    ];
    f.memberships = [
      { gene: "GENEB", sector_id: "s-two00001", matched_as: null },
      { gene: "GENEA", sector_id: "s-one00001", matched_as: null },
      { gene: "GENEC", sector_id: "s-one00001", matched_as: null, removed: true },
      { gene: "GENED", sector_id: "s-one00001", matched_as: null, manual: true },
    ];
    const m = migrateProject(f);
    if (!m.ok) throw new Error(m.error);
    const rows = m.project.tables.find((x) => x.id === "t-pathways")!.rows;
    expect(rows).toEqual([["GENEA", "Set one"], ["GENED", "Set one"], ["GENEB", "Set two"]]);
    expect(m.project.sectors.map((s) => [s.id, s.label, s.show])).toEqual([["s-one00001", "First set", true], ["s-two00001", "Second set", false]]);
    expect(m.note).toContain("40 pathways of the gene-set table that were not on the plot");
    // genes never fetched in v1: the gene-set table's rows of the sectors' pathways, removed pairs left out
    f.memberships = [{ gene: "GENEC", sector_id: "s-one00001", matched_as: null, removed: true }];
    const m2 = migrateProject(f);
    if (!m2.ok) throw new Error(m2.error);
    expect(m2.project.tables.find((x) => x.id === "t-pathways")!.rows).toEqual([["GENEA", "Set one"], ["GENEB", "Set two"]]);
    expect(m2.project.sectors).toHaveLength(2);
  });

  it("Pathway check (total = unaffected + modulated), Panel genes (unique), Links", () => {
    expect(t("t-check").rows).toEqual([["Set one", "10", "2"], ["Set two", "", "1"]]);
    expect(t("t-panel").rows).toEqual([["GENEA"], ["GENEB"]]);
    expect(t("t-links").rows).toEqual([["GENEA", "GENEB", ""]]);
    expect(p.pathway_check).toMatchObject({ table_id: "t-check", total_column: "Genes on panel" });
    expect(p.background).toEqual({ table_id: "t-panel", column: "Gene" });
  });

  it("rings and layers keep their styling; indexes are remapped; extras are dropped with a note", () => {
    expect(p.tracks.map((k) => k.id)).toEqual(["k-log2fc", "k-scores"]);
    const k3 = p.tracks[0], k4 = p.tracks[1];
    expect(k3).toMatchObject({ label: "Fold change (Treated vs Control)", kind: "bars", ring_height: 0.08, legend_title: "FC", cell_border: null });
    expect(k3.scale.limit).toBe(4);
    expect(k3.columns).toEqual([{ table_id: "t-genes", column: "log2 FC", label: "Fold change" }]);
    expect(k4.columns.map((c) => [c.column, c.label, c.p_max])).toEqual([["Alpha r", "Alpha", 0.01], ["Beta r", "Beta", 0.01], ["p r", "p", 0.01]]);
    expect(k4).toMatchObject({ ring_height: 0.05, na_label: "Grey = nothing" });
    expect(p.links.map((l) => l.id)).toEqual(["l-shared", "l-coscore", "l-table"]);
    expect(p.links[0]).toMatchObject({ colour: "#AA0000", alpha: 0.3, rule: { direction: { track_id: "k-log2fc", column_index: 0 } } });
    expect(p.links[1]).toMatchObject({ show: false, max_links: 30, rule: { track_id: "k-scores", columns: [1], min_abs: 0.4, same_sign: true } });
    expect(p.links[2]).toMatchObject({ width: 1.5, rule: { kind: "table", table_id: "t-links", group_column: "Group" } });
    expect(p.style.gene_order_by).toEqual({ track_id: "k-scores", column_index: 1 });
    expect(r.ok && r.note).toBe("Opened a plot from an older version and moved it to the new tables. Left out: 1 table (Samples), 1 ring, 1 link layer, 1 pathway of the gene-set table that was not on the plot.");
  });

  it("groups from “A vs B” in the gene table name and n from the centre text; fig label added", () => {
    expect(p.text.groups).toEqual([{ name: "Treated", n: 20 }, { name: "Control", n: 18 }]);
    expect(p.text.fig_label).toBe("Fig. 1");
    expect(p.text.centre).toBe("Treated vs Control\n20 vs 18 samples\n{genes} genes");
  });

  it("an MSigDB project keeps its sectors and memberships; the caption becomes the text", () => {
    const f = v1File();
    f.pathway_source = { kind: "msigdbr", release: "7.4.1", msigdb_version: "7.4", caption: "Pathways: Reactome via MSigDB 7.4." };
    f.sectors = [{ id: "s-ms000001", pathway: "REACTOME_X", label: "X", colour: "#123456", show: true }];
    f.memberships = [{ gene: "GENEA", sector_id: "s-ms000001", matched_as: null, manual: true }];
    const m = migrateProject(f);
    if (!m.ok) throw new Error(m.error);
    expect(m.project.pathway_source).toEqual({ kind: "msigdbr", release: "7.4.1", msigdb_version: "7.4", text: "Reactome via MSigDB 7.4" });
    expect(m.project.tables.find((x) => x.id === "t-pathways")!.rows).toEqual([]);
    expect(m.project.sectors.map((s) => s.id)).toEqual(["s-ms000001"]);
    expect(m.project.memberships).toEqual([{ gene: "GENEA", sector_id: "s-ms000001", matched_as: null, manual: true }]);
  });
});

describe("migrateProject: version 2 and refusals", () => {
  it("refuses files that are not circos projects, and newer versions", () => {
    expect(migrateProject("not json")).toEqual({ ok: false, error: "This file isn't a circos plot from this app." });
    expect(migrateProject({ format: "las-graph", version: 2 })).toMatchObject({ ok: false });
    expect(migrateProject({ format: "las-circos", version: 3 })).toEqual({
      ok: false, error: "This circos plot was saved by a newer version of the app. Update the app to open it.",
    });
  });

  it("Save → Open gives the same project (example and empty)", () => {
    for (const p of [exampleProject(), emptyProject()]) {
      const r = migrateProject(JSON.stringify(p, null, 1));
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.project).toEqual(p);
        expect(r.repaired).toBe(0);
        expect(r.note).toBeUndefined();
      }
    }
  });

  it("repairs a hand-edited file: missing tables, a column that is not a score pair, bad ids", () => {
    const p = exampleProject();
    const raw = JSON.parse(JSON.stringify(p)) as CircosProject & Record<string, unknown>;
    const g = raw.tables[0];
    g.columns = [...g.columns, "Notes"];
    g.rows = g.rows.map((r) => [...r, "x"]);
    raw.tables = [g];
    raw.sectors[0].id = "bad id";
    const r = migrateProject(raw);
    if (!r.ok) throw new Error(r.error);
    expect(r.project.tables.map((t) => t.id)).toEqual(["t-genes", "t-pathways", "t-check", "t-panel", "t-links"]);
    expect(r.project.tables[0].columns).toEqual(p.tables[0].columns);
    expect(r.note).toBe("Left out 1 column of the Genes table that is not part of a score pair: Notes.");
    expect(r.repaired).toBeGreaterThan(0);
    // The Pathways table was missing: MSigDB mode; the sectors stay (the bad id is replaced).
    expect(r.project.pathway_source.kind).toBe("msigdbr");
    expect(r.project.sectors.map((s) => s.label)).toEqual(p.sectors.map((s) => s.label));
    expect(r.project.sectors[0].id).not.toBe("bad id");
    expect(syncDerived(r.project)).toBe(r.project);
  });
});
