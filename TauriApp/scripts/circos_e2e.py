#!/usr/bin/env python3
"""Circos tool end-to-end check through a running engine's HTTP API (stdlib only).

  python TauriApp/scripts/circos_e2e.py --engine http://127.0.0.1:<port> --out <dir>

Reads the bundled MADE-UP example (src/components/circos/exampleData.json),
builds the version-2 project the UI builds from it (circosModel.exampleProject,
spec §9), then calls /software, /resolve (checks the numbers of spec §4.4),
/fill (the example's Score A / Score B written as a synthetic blocked sheet,
filled into a copy of the Genes table without scores → the same cells) and
/render (preview PNG + export PDF / SVG / PNG / TIFF). Writes
"Example circos plot.*" and "Example circos plot.circos.json" into --out
(the project opens in the UI). Needs R + circlize only (no gene-set download).
"""

import argparse
import base64
import json
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
EXAMPLE = os.path.join(HERE, "..", "src", "components", "circos", "exampleData.json")

GENES_FIXED = ["Gene", "Other symbols", "log2 FC", "p-adj"]
SECTOR_COLOURS = ["#E69F00", "#332288", "#117733", "#882255", "#DDCC77", "#AA4499", "#999933", "#777777",
                  "#A6761D", "#6A3D9A", "#B15928", "#33A02C"]          # the "Circos" palette (spec §2.5)
SCALE = {"kind": "diverging", "low": "#2166AC", "mid": "#FFFFFF", "high": "#B2182B", "limit": "auto",
         "min": "auto", "max": "auto"}
JOURNAL = {"width_in": 7.1, "height_in": 5.9, "dpi": 300, "font_family": "Arial",
           "font": {"title": 9, "sector": 7, "gene": 6.5, "centre": 8, "legend": 6.5, "footer": 6},
           "gap_deg": 3, "start_deg": 90, "sector_ring_height": 0.035, "gene_order": "value",
           "gene_order_by": None, "gene_order_desc": True, "palette": "Circos", "legend": "right",
           "background": "white", "ring_labels": True, "scale_text": False}

# spec §4.4 "Expected for the bundled example" (made-up data: these numbers describe the example only)
EXPECT = {"genes_total": 96, "genes_kept": 63, "genes_on_ring": 58, "positions": 77,
          "sectors": [12, 8, 12, 14, 9, 13, 9], "shared": 20, "coscore": 24,
          "scale_log2fc": 4.0, "scale_scores": 0.8,
          "centre": "Treated vs control\n20 vs 20 samples\n58 genes · 7 pathways",
          "footer": "Rings (outside in): pathway, gene, log2 FC, Correlation with score (Score A/Score B/Score C/"
                    "Total score). Genes |FC| ≥ 2, adj. p ≤ 0.01 (63 of 96). Pathways: Reactome via MSigDB 7.4."}


def load_example(path=EXAMPLE):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def example_project(ex):
    """The version-2 project of the bundled example, as circosModel.exampleProject builds it
    (emptyProject + the example's tables, syncDerived, then labels, colours and text; spec §2.6, §9)."""
    scores = ex["scores"]
    genes_cols = GENES_FIXED + [c for s in scores for c in (f"{s} r", f"{s} p")]
    tables = [
        {"id": "t-genes", "name": "Genes", "role": "genes", "columns": genes_cols,
         "rows": [list(r) for r in ex["genes"]], "gene_column": "Gene", "alias_column": "Other symbols"},
        {"id": "t-pathways", "name": "Pathways", "role": "gene_sets", "columns": ["Gene", "Pathway"],
         "rows": [list(r) for r in ex["pathways"]], "gene_column": "Gene", "second_column": "Pathway"},
        {"id": "t-check", "name": "Pathway check", "role": "pathway_check",
         "columns": ["Pathway", "Genes on panel", "Modulated"], "rows": []},
        {"id": "t-panel", "name": "Panel genes", "role": "background", "columns": ["Gene"], "rows": [],
         "gene_column": "Gene"},
        {"id": "t-links", "name": "Links", "role": "links", "columns": ["Gene 1", "Gene 2", "Group"], "rows": [],
         "gene_column": "Gene 1", "second_column": "Gene 2"},
    ]
    labels = {full: label for full, label in ex["sector_labels"]}
    order = list(dict.fromkeys(p for _, p in ex["pathways"]))
    sectors = [{"id": f"s-ex{i:04d}", "pathway": pw, "label": labels.get(pw, pw), "full_name": pw,
                "colour": SECTOR_COLOURS[i % len(SECTOR_COLOURS)], "show": True} for i, pw in enumerate(order)]
    sid = {s["pathway"]: s["id"] for s in sectors}
    seen, memberships = set(), []
    for g, pw in ex["pathways"]:
        k = (g.strip().upper(), pw)
        if k not in seen:
            seen.add(k)
            memberships.append({"gene": g, "sector_id": sid[pw], "matched_as": None})
    na = "Not significant (p > 0.05) / not reported"
    return {
        "format": "las-circos", "version": 2, "name": ex["name"], "example": True,
        "tables": tables, "genes_table_id": "t-genes",
        "filter": {"enabled": True, "fold_change": {"column": "log2 FC", "scale": "log2", "min_abs": 1},
                   "p": {"column": "p-adj", "max": 0.01}, "max_genes_per_sector": None},
        "background": None, "pathway_check": None,
        "pathway_source": {"kind": "table", "table_id": "t-pathways", "text": ex["pathway_source"]},
        "sectors": sectors, "memberships": memberships,
        "tracks": [
            {"id": "k-log2fc", "label": ex["log2fc_label"], "kind": "heatmap",
             "columns": [{"table_id": "t-genes", "column": "log2 FC", "label": "log2 FC"}],
             "ring_height": 0.07, "scale": dict(SCALE), "na_colour": "#ECEFF1", "cell_border": "#FFFFFF",
             "show": True, "show_legend": True, "legend_title": "", "na_label": ""},
            {"id": "k-scores", "label": ex["scores_label"], "kind": "heatmap",
             "columns": [{"table_id": "t-genes", "column": f"{s} r", "label": s, "p_column": f"{s} p",
                          "p_max": 0.05} for s in scores],
             "ring_height": 0.04 if len(scores) >= 3 else 0.07, "scale": dict(SCALE), "na_colour": "#ECEFF1",
             "cell_border": "#FFFFFF", "show": True, "show_legend": True, "legend_title": "", "na_label": na}],
        "links": [
            {"id": "l-shared", "label": "Same gene in two pathways", "show": True,
             "rule": {"kind": "shared_gene", "direction": {"track_id": "k-log2fc", "column_index": 0},
                      "pairs": "all"},
             "colour": "#C0392B", "colour_down": "#2874A6", "alpha": 0.45, "style": "ribbon", "width": 0.6,
             "max_links": None, "legend_label": ""},
            {"id": "l-coscore", "label": "Both genes correlate with the same score", "show": True,
             "rule": {"kind": "co_association", "track_id": "k-scores", "columns": "all", "min_abs": 0.5,
                      "same_sign": False, "between_sectors_only": True, "endpoint": "first"},
             "colour": "#00796B", "colour_by_column": False, "alpha": 0.8, "style": "line", "width": 2,
             "max_links": 60, "legend_label": ""}],
        "text": {"fig_label": "Fig. 1", "title": ex["title"], "show_title": False, "centre": ex["centre"],
                 "groups": [{"name": g["name"], "n": g["n"]} for g in ex["groups"]],
                 "footer_auto": True, "footer": "", "show_gene_counts": True},
        "style": dict(JOURNAL, font=dict(JOURNAL["font"])),
    }


def blocked_sheet(ex, names=("Score A", "Score B")):
    """A synthetic blocked sheet (one block per score) written from the example's own cells."""
    cols = GENES_FIXED + [c for s in ex["scores"] for c in (f"{s} r", f"{s} p")]
    grid = [["Expression Change", "Gene", "Correlation Coefficient", "p-value"]]
    for s in names:
        j = cols.index(f"{s} r")
        grid.append([s.upper(), "", "", ""])
        for row in ex["genes"]:
            if row[j].strip():
                grid.append(["Up" if not row[j].startswith("-") else "Down", row[0], row[j], row[j + 1]])
    return grid


def check_resolve(s, need):
    for k in ("genes_total", "genes_kept", "genes_on_ring", "positions"):
        need(s[k] == EXPECT[k], f"{k} {s[k]} != {EXPECT[k]}")
    need([x["n_genes"] for x in s["sectors"]] == EXPECT["sectors"], f"sector counts {[x['n_genes'] for x in s['sectors']]}")
    links = {x["id"]: x for x in s["links"]}
    need(links["l-shared"]["n"] == EXPECT["shared"], f"shared-gene links {links['l-shared']['n']}")
    need(links["l-coscore"]["n"] == EXPECT["coscore"] and links["l-coscore"]["n_dropped"] == 0,
         f"co-score links {links['l-coscore']}")
    tracks = {t["id"]: t for t in s["tracks"]}
    need(tracks["k-log2fc"]["ring"] == 3 and tracks["k-scores"]["ring"] == 4, "ring numbers")
    for tid, lim in (("k-log2fc", EXPECT["scale_log2fc"]), ("k-scores", EXPECT["scale_scores"])):
        sc = tracks[tid]["scale"]
        need(sc and (sc["lo"], sc["hi"], sc["over_lo"], sc["over_hi"]) == (-lim, lim, False, False),
             f"{tid} scale {sc}")
    need(s["centre"] == EXPECT["centre"], f"centre {s['centre']!r}")
    need(s["footer"] == EXPECT["footer"], f"footer {s['footer']!r}")
    need(s["group"] == "Treated" and s["pathway_text"] == "Reactome via MSigDB 7.4", "group / pathway text")
    need(not s["warnings"], f"warnings {s['warnings']}")
    need("caption" not in s, "the engine no longer writes a caption")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--engine", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--example", default=EXAMPLE)
    a = ap.parse_args()
    base = a.engine.rstrip("/")

    def call(path, obj=None):
        req = urllib.request.Request(base + path, data=None if obj is None else json.dumps(obj).encode(),
                                     headers={"content-type": "application/json"})
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.load(r)

    def need(cond, msg):
        if not cond:
            sys.exit(f"FAILED: {msg}")

    ex = load_example(a.example)
    project = example_project(ex)

    sw = call("/api/circos/software")
    print("software:", sw)
    need(set(sw) >= {"app", "r", "circlize", "msigdbr", "msigdbrdata"}, "software fields")

    s = call("/api/circos/resolve", {"project": project})
    need(s.get("ok"), f"resolve: {s.get('error')}")
    for x in s["sectors"]:
        print(f"  {x['n_genes']:3d}  {x['label']}")
    print("links:", [(x["id"], x["n"], x["text"]) for x in s["links"]])
    print("footer:", s["footer"])
    check_resolve(s, need)
    print("CHECK: resolve matches spec 4.4")

    # Fill from files: the example's Score A / Score B as a blocked sheet → the same cells
    genes = project["tables"][0]
    bare = dict(genes, columns=GENES_FIXED, rows=[r[:4] for r in genes["rows"]])
    f = call("/api/circos/fill", {"target": "scores", "grid": blocked_sheet(ex), "header_row": 0, "genes": bare,
                                  "layout": "blocked", "gene_column": "Gene", "r_column": "Correlation Coefficient",
                                  "score_p_column": "p-value",
                                  "score_names": {"SCORE A": "Score A", "SCORE B": "Score B"},
                                  "file": "scores.csv"})
    need(f.get("ok"), f"fill: {f.get('error')}")
    t = f["table"]
    need(t["columns"] == GENES_FIXED + ["Score A r", "Score A p", "Score B r", "Score B p"], f"fill columns {t['columns']}")
    need([r[:8] for r in t["rows"]] == [r[:8] for r in genes["rows"]], "filled score cells differ")
    print("fill:", f["summary"], f["warnings"])
    print("CHECK: fill gives the same cells")

    os.makedirs(a.out, exist_ok=True)
    for fmt, purpose in (("png", "preview"), ("pdf", "export"), ("svg", "export"), ("png", "export"),
                         ("tiff", "export")):
        r = call("/api/circos/render", {"project": project, "format": fmt, "purpose": purpose, "preview_px": 1400})
        need(r.get("ok"), f"render {fmt}: {r.get('error')}\n{r.get('r_log', '')}")
        need(not r["warnings"], f"render {fmt} warnings: {r['warnings']}")
        name = r["file_name"] if purpose == "export" else "Example circos plot preview.png"
        with open(os.path.join(a.out, name), "wb") as fh:
            fh.write(base64.b64decode(r["b64"]))
        print(f"wrote {name}")
    with open(os.path.join(a.out, "Example circos plot.circos.json"), "w", encoding="utf-8") as fh:
        json.dump(project, fh, ensure_ascii=False, indent=1)
    print("wrote Example circos plot.circos.json")


if __name__ == "__main__":
    main()
