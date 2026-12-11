"""Circos layout (resolve): filter, positions, order, values, scales, links, check, text, errors.

Synthetic projects and the bundled made-up example only; no R, no gene-set download.
"""

import importlib.util
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import circos_import as ci  # noqa: E402
import circos_layout as cl  # noqa: E402

E2E = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                   "scripts", "circos_e2e.py")


def e2e():
    """scripts/circos_e2e.py as a module: it builds the bundled example's version-2 project."""
    spec = importlib.util.spec_from_file_location("circos_e2e", E2E)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def project():
    genes = {"id": "t-genes1", "name": "DEG", "role": "genes", "gene_column": "Name", "alias_column": "Alias",
             "columns": ["Name", "Alias", "Fold Change", "Log Fold Change", "p-Adj"],
             "rows": [["A1", "", "4", "2", "0.001"],
                      ["B2", "BB", "-3", "-1.58", "0.001"],
                      ["C3", "", "0.25", "-2", "0.001"],      # unsigned linear: 4-fold down
                      ["D4", "", "1.5", "0.58", "0.001"],     # fails FC
                      ["E5", "", "8", "3", "0.5"],            # fails p
                      ["F6", "", "2", "1", "0.01"],
                      ["G7", "", "NA", "", "0.001"]]}
    vals = {"id": "t-vals01", "name": "Scores", "role": "values", "gene_column": "Gene",
            "columns": ["Gene", "S1 r", "S1 p", "S2 r", "S2 p"],
            "rows": [["A1", "0.6", "0.01", "-0.7", "<0.001"], ["BB", "0.55", "0.2", "0.5", "0.01"],
                     ["C3", "-0.62", "0.001", "", ""], ["ZZZ", "0.9", "0.001", "0.9", "0.001"],
                     ["A1", "0.1", "0.1", "0.1", "0.1"], ["F6", "0.7", "0.01", "0.51", "0.01"]]}
    check = {"id": "t-check1", "name": "Pathway check", "role": "pathway_check",
             "columns": ["Column 1", "Unaffected Genes", "Modulated Genes"],
             "rows": [["Pathway one", "10", "3"], ["Signalling by two", "5", "1"]]}
    return {
        "format": "las-circos", "version": 1, "name": "Test",
        "tables": [genes, vals, check], "genes_table_id": "t-genes1",
        "filter": {"enabled": True, "fold_change": {"column": "Fold Change", "scale": "linear", "min_abs": 2},
                   "p": {"column": "p-Adj", "max": 0.01}, "max_genes_per_sector": None},
        "background": None,
        "pathway_check": {"table_id": "t-check1", "name_column": "Column 1", "modulated_column": "Modulated Genes",
                          "unaffected_column": "Unaffected Genes"},
        "pathway_source": {"kind": "table", "table_id": "t-genes1", "caption": ""},
        "sectors": [{"id": "s-one1", "pathway": "P1", "label": "Pathway one", "colour": "#C0392B", "show": True},
                    {"id": "s-two2", "pathway": "P2", "label": "Two", "colour": "nope", "show": True,
                     "check_name": "Signalling by two"},
                    {"id": "s-hid3", "pathway": "P3", "label": "Hidden", "colour": "#123456", "show": False}],
        "memberships": [{"gene": "A1", "sector_id": "s-one1"}, {"gene": "B2", "sector_id": "s-one1"},
                        {"gene": "C3", "sector_id": "s-one1"}, {"gene": "D4", "sector_id": "s-one1"},
                        {"gene": "A1", "sector_id": "s-two2"}, {"gene": "F6", "sector_id": "s-two2"},
                        {"gene": "bb", "sector_id": "s-two2"}, {"gene": "E5", "sector_id": "s-two2"},
                        {"gene": "C3", "sector_id": "s-two2", "removed": True},
                        {"gene": "A1", "sector_id": "s-hid3"}, {"gene": "NOTHERE", "sector_id": "s-one1"}],
        "tracks": [
            {"id": "k-fc01", "label": "log2 FC", "kind": "heatmap",
             "columns": [{"table_id": "t-genes1", "column": "Log Fold Change", "label": "log2 FC"}],
             "ring_height": 0.07, "scale": dict(cl.DEFAULT_SCALE), "na_colour": "#ECEFF1", "cell_border": "#FFFFFF",
             "show": True, "show_legend": True, "legend_title": "", "na_label": ""},
            {"id": "k-sc01", "label": "Pearson r", "kind": "heatmap",
             "columns": [{"table_id": "t-vals01", "column": "S1 r", "label": "S1", "p_column": "S1 p", "p_max": 0.05},
                         {"table_id": "t-vals01", "column": "S2 r", "label": "S2", "p_column": "S2 p", "p_max": 0.05}],
             "ring_height": 0.04, "scale": dict(cl.DEFAULT_SCALE), "na_colour": "#ECEFF1", "cell_border": None,
             "show": True, "show_legend": True, "legend_title": "", "na_label": "No correlation"}],
        "links": [
            {"id": "l-sh01", "label": "gene in two pathways", "show": True,
             "rule": {"kind": "shared_gene", "direction": None, "pairs": "all"},
             "colour": "#C0392B", "colour_down": "#2874A6", "alpha": 0.5, "style": "ribbon", "width": 0.6,
             "max_links": None, "legend_label": ""},
            {"id": "l-co01", "label": "co-correlated", "show": True,
             "rule": {"kind": "co_association", "track_id": "k-sc01", "columns": "all", "min_abs": 0.5,
                      "same_sign": False, "between_sectors_only": True, "endpoint": "first"},
             "colour": "#16A085", "alpha": 0.55, "style": "line", "width": 1, "max_links": None, "legend_label": ""}],
        "text": {"title": "T", "centre": "X\n{genes} genes · {pathways} pathways {positions} {release} {other}",
                 "footer_auto": True, "footer": "", "show_gene_counts": True},
        "style": dict(cl.POSTER_STYLE),
    }


class Filter(unittest.TestCase):
    def test_linear_signed_unsigned(self):
        p = project()
        keep, _ = cl.apply_filter(p["tables"][0], p["filter"])
        self.assertEqual(keep, [True, True, True, False, False, True, False])

    def test_log2(self):
        p = project()
        keep, _ = cl.apply_filter(p["tables"][0], {"enabled": True, "p": None,
                                                    "fold_change": {"column": "Log Fold Change", "scale": "log2",
                                                                    "min_abs": 1.58}})
        self.assertEqual(keep, [True, True, True, False, True, False, False])

    def test_disabled_and_default(self):
        p = project()
        self.assertEqual(cl.apply_filter(p["tables"][0], {"enabled": False})[0], [True] * 7)
        d = cl.default_filter(p["tables"][0])
        self.assertTrue(d["enabled"])
        self.assertEqual(d["fold_change"], {"column": "Fold Change", "scale": "linear", "min_abs": 2})
        self.assertEqual(d["p"], {"column": "p-Adj", "max": 0.01})
        d2 = cl.default_filter({"columns": ["gene", "log2FoldChange", "padj"], "rows": []})
        self.assertFalse(d2["enabled"])
        self.assertEqual(d2["fold_change"]["scale"], "log2")
        self.assertEqual(d2["p"]["max"], 0.05)


class Resolve(unittest.TestCase):
    def test_positions_and_order(self):
        s = cl.resolve(project(), need_layout=True)
        self.assertEqual(s["genes_total"], 7)
        self.assertEqual(s["genes_kept"], 4)
        lay = s.pop("layout")
        one, two, hid = s["sectors"]
        self.assertEqual(one["genes"], ["A1", "B2", "C3"])          # log2 FC 2, -1.58, -2 -> desc
        self.assertEqual(two["genes"], ["A1", "F6", "B2"])          # 'bb' alias of B2; C3 removed; E5 filtered
        self.assertEqual(hid["n_genes"], 0)
        self.assertEqual(s["positions"], 6)
        self.assertEqual(s["genes_on_ring"], 4)
        self.assertEqual([p["x"] for p in lay["positions"]], [1, 2, 3, 1, 2, 3])
        self.assertTrue(any("NOTHERE" in w for w in s["warnings"]))
        self.assertTrue(any("colour" in w for w in s["warnings"]))
        self.assertEqual(lay["sectors"][1]["colour"], cl.SECTOR_COLOURS[1])

    def test_order_name_and_as_entered_and_limit(self):
        p = project()
        p["style"]["gene_order"] = "name"
        self.assertEqual(cl.resolve(p)["sectors"][1]["genes"], ["A1", "B2", "F6"])
        p["style"]["gene_order"] = "as_entered"
        self.assertEqual(cl.resolve(p)["sectors"][1]["genes"], ["A1", "F6", "B2"])
        p["style"]["gene_order"] = "value"
        p["style"]["gene_order_desc"] = False
        self.assertEqual(cl.resolve(p)["sectors"][0]["genes"], ["C3", "B2", "A1"])
        p["filter"]["max_genes_per_sector"] = 2
        self.assertEqual(cl.resolve(p)["sectors"][0]["genes"], ["C3", "A1"])  # |2|, |-2| strongest

    def test_values_na_p_max_unmatched(self):
        s = cl.resolve(project(), need_layout=True)
        lay = s.pop("layout")
        tr = lay["tracks"][1]
        genes = [p["gene"] for p in lay["positions"]]
        s1 = dict(zip(genes, tr["columns_r"][0]["values"]))
        s2 = dict(zip(genes, tr["columns_r"][1]["values"]))
        self.assertEqual(s1["A1"], 0.6)        # first row wins over the duplicate
        self.assertIsNone(s1["B2"])            # p 0.2 > 0.05
        self.assertEqual(s2["B2"], 0.5)        # via alias BB
        self.assertEqual(s2["A1"], -0.7)       # "<0.001" read as 0.001
        self.assertIsNone(s2["C3"])            # blank
        cols = s["tracks"][1]["columns"]
        self.assertEqual(cols[0]["unmatched"], ["ZZZ"])
        self.assertEqual(cols[0]["n_values"], 3)
        self.assertTrue(any("twice" in w for w in s["warnings"]))
        self.assertTrue(any("ZZZ" in w for w in s["warnings"]))

    def test_unmatched_only_where_the_column_has_a_value(self):
        # the values table lists NOTCH with an S2 value only: the note belongs to that sub-ring
        p = project()
        p["tables"][0]["rows"].append(["NOTCH1", "", "1", "0", "0.9"])
        p["tables"][1]["rows"].append(["NOTCH", "", "", "0.6", "0.01"])
        s = cl.resolve(p)
        cols = s["tracks"][1]["columns"]
        self.assertEqual((cols[0]["unmatched"], cols[0]["suggest"]), (["ZZZ"], {}))
        self.assertEqual((cols[1]["unmatched"], cols[1]["suggest"]), (["ZZZ", "NOTCH"], {"NOTCH": "NOTCH1"}))

    def test_auto_limits(self):
        self.assertEqual(cl.nice_ceiling(0.61), 0.65)
        self.assertEqual(cl.nice_ceiling(3.7), 4.0)
        self.assertEqual(cl.nice_ceiling(0.65), 0.65)
        self.assertEqual(cl.nice_ceiling(0), 1.0)
        # the automatic limit is a value the colour bar labels (nice_ceiling gave ±3.5 for 3.07, end unlabelled)
        for m, lim in ((3.07, 3.0), (0.61, 0.6), (0.58, 0.6), (3.7, 4.0), (1.9, 2.0), (0.45, 0.5), (0.7, 0.8),
                       (2.0, 2.0), (9, 10.0), (0, 1.0)):
            self.assertEqual(cl.nice_limit(m), lim, m)
        self.assertEqual(cl.nice_range(0.123, 0.987), (0.0, 1.0))
        self.assertEqual(cl.nice_range(2, 47), (0.0, 50.0))
        lay = cl.resolve(project(), need_layout=True)["layout"]
        self.assertEqual(lay["tracks"][0]["scale_r"]["breaks"], [-2.0, 0.0, 2.0])
        self.assertEqual(lay["tracks"][1]["scale_r"]["breaks"], [-0.8, 0.0, 0.8])
        self.assertFalse(lay["tracks"][1]["scale_r"]["over_hi"])
        p = project()
        p["tracks"][1]["scale"]["limit"] = 0.5          # values beyond a set limit: the bar's ends read ≥ / ≤
        sc = cl.resolve(p, True)["layout"]["tracks"][1]["scale_r"]
        self.assertTrue(sc["over_hi"] and sc["over_lo"])
        p = project()
        p["tracks"][1]["scale"]["limit"] = 1
        self.assertEqual(cl.resolve(p, True)["layout"]["tracks"][1]["scale_r"]["hi"], 1.0)
        p["tracks"][1]["scale"]["kind"] = "sequential"
        sc = cl.resolve(p, True)["layout"]["tracks"][1]["scale_r"]
        self.assertEqual((sc["lo"], sc["hi"]), (-0.75, 0.75))     # data range -0.7..0.7 widened to nice ends

    def test_shared_links(self):
        s = cl.resolve(project(), need_layout=True)
        lay = s["layout"]
        sh = lay["links"][0]["items"]
        self.assertEqual(s["links"][0]["n"], 2)                      # A1 and B2 in both sectors
        pos = lay["positions"]
        self.assertEqual({(pos[a]["gene"], c) for a, b, c, *_ in sh}, {("A1", "#C0392B"), ("B2", "#2874A6")})
        p = project()
        p["links"][0]["max_links"] = 1
        r = cl.resolve(p)
        self.assertEqual((r["links"][0]["n"], r["links"][0]["n_dropped"]), (1, 1))

    def test_hard_link_cap(self):
        # "at most" off (max_links None) or above the cap: each layer still stops at MAX_LINKS_PER_LAYER
        old = cl.MAX_LINKS_PER_LAYER
        cl.MAX_LINKS_PER_LAYER = 1
        try:
            p = project()
            r = cl.resolve(p, need_layout=True)
            self.assertEqual((r["links"][0]["n"], r["links"][0]["n_dropped"]), (1, 1))
            self.assertEqual(r["layout"]["links"][0]["items"][0][3], 2.0)          # A1 |log2 FC| 2 beats B2 1.58
            self.assertIn("Only the 1 strongest links of “gene in two pathways” are drawn (of 2); "
                          "more would take too long to draw.", r["warnings"])
            p["links"][0]["max_links"] = 5
            self.assertEqual(cl.resolve(p)["links"][0]["n"], 1)
            p["links"][0]["show"] = False                                          # hidden layer: no warning
            self.assertFalse(any("strongest links of “gene in two" in w for w in cl.resolve(p)["warnings"]))
        finally:
            cl.MAX_LINKS_PER_LAYER = old
        self.assertEqual(cl.MAX_LINKS_PER_LAYER, 2000)

    def test_chain(self):
        p = project()
        p["sectors"][2]["show"] = True
        p["memberships"].append({"gene": "F6", "sector_id": "s-hid3"})
        p["links"][0]["rule"]["pairs"] = "chain"
        self.assertEqual(cl.resolve(p)["links"][0]["n"], 4)   # A1: 3 positions -> 2, B2 -> 1, F6 -> 1
        p["links"][0]["rule"]["pairs"] = "all"
        self.assertEqual(cl.resolve(p)["links"][0]["n"], 5)   # A1 -> 3, B2 -> 1, F6 -> 1

    def test_co_association(self):
        s = cl.resolve(project(), need_layout=True)
        # S1 |r|>=0.5: A1 0.6, C3 -0.62, F6 0.7 (B2 masked) -> first positions A1(one), C3(one), F6(two)
        # pairs between sectors: A1-F6, C3-F6 ; S2: A1 -0.7, B2 0.5, F6 0.51 -> A1-B2 same sector, A1-F6, B2-F6
        self.assertEqual(s["links"][1]["n"], 4)
        p = project()
        p["links"][1]["rule"]["same_sign"] = True
        self.assertEqual(cl.resolve(p)["links"][1]["n"], 2)   # A1-F6 (S1), B2-F6 (S2)
        p["links"][1]["rule"]["between_sectors_only"] = False
        self.assertEqual(cl.resolve(p)["links"][1]["n"], 2)   # same-sector pairs differ in sign here
        p["links"][1]["rule"]["same_sign"] = False
        self.assertEqual(cl.resolve(p)["links"][1]["n"], 6)   # 3 pairs per score
        p = project()
        p["links"][1]["rule"]["endpoint"] = "all"
        self.assertGreater(cl.resolve(p)["links"][1]["n"], 4)
        p["links"][1]["max_links"] = 2
        r = cl.resolve(p, True)
        self.assertEqual(r["links"][1]["n"], 2)
        self.assertEqual(sorted(x[3] for x in r["layout"]["links"][1]["items"]), [0.6, 0.62])  # strongest kept

    def test_check_and_text(self):
        s = cl.resolve(project())
        one, two, _ = s["sectors"]
        self.assertEqual(one["check"], {"name": "Pathway one", "modulated": 3, "total": 13, "same": True})
        self.assertEqual(two["check"]["modulated"], 1)
        self.assertFalse(two["check"]["same"])
        self.assertEqual(s["centre"], "X\n4 genes · 2 pathways 6  {other}")
        # one plain footer line on the figure; the figure legend is written by the UI (no caption here)
        self.assertEqual(s["footer"], "Rings (outside in): pathway, gene, log2 FC, Pearson r (S1/S2). "
                                      "Genes |FC| ≥ 2, adj. p ≤ 0.01 (4 of 7).")   # table mode, no pathway text
        self.assertNotIn("caption", s)
        self.assertEqual(s["pathway_text"], "")
        self.assertNotIn("|", s["footer"].replace("|FC|", ""))     # no pipes
        lay = cl.resolve(project(), True)["layout"]
        self.assertEqual(lay["footer_parts"][0], "Rings (outside in): pathway, gene, log2 FC, Pearson r (S1/S2).")
        p = project()
        p["pathway_source"] = {"kind": "msigdbr", "release": "7.4.1", "msigdb_version": "7.4", "text": ""}
        p["text"]["centre"] = "{release}"
        s = cl.resolve(p)
        self.assertTrue(s["footer"].endswith("Pathways: Reactome via MSigDB 7.4."))
        self.assertEqual(s["pathway_text"], "Reactome via MSigDB 7.4")
        self.assertEqual(s["centre"], "MSigDB 7.4")
        p["pathway_source"]["text"] = "My curated sets."               # typed text wins, one full stop
        s = cl.resolve(p)
        self.assertTrue(s["footer"].endswith("Pathways: My curated sets."))
        self.assertEqual(s["pathway_text"], "My curated sets")
        p = project()
        p["pathway_source"] = {"kind": "table", "table_id": "t-genes1", "text": "Reactome via MSigDB 7.4",
                               "msigdb_version": "7.4", "release": "7.4.1"}
        p["text"]["centre"] = "{release}\n{genes}"
        s = cl.resolve(p)
        self.assertTrue(s["footer"].endswith(" (4 of 7). Pathways: Reactome via MSigDB 7.4."))
        self.assertEqual(s["centre"], "MSigDB 7.4\n4")

    def test_check_total_column(self):
        p = project()
        p["tables"][2] = {"id": "t-check1", "name": "Pathway check", "role": "pathway_check",
                          "columns": ["Pathway", "Genes on panel", "Modulated"],
                          "rows": [["Pathway one", "13", "3"], ["Signalling by two", "6", "1"], ["", "", ""]]}
        p["pathway_check"] = {"table_id": "t-check1", "name_column": "Pathway", "modulated_column": "Modulated",
                              "total_column": "Genes on panel", "unaffected_column": ""}
        one, two, _ = cl.resolve(p)["sectors"]
        self.assertEqual(one["check"], {"name": "Pathway one", "modulated": 3, "total": 13, "same": True})
        self.assertEqual((two["check"]["total"], two["check"]["same"]), (6, False))

    def test_groups_and_centre_tokens(self):
        p = project()
        p["text"]["groups"] = [{"name": "Treated", "n": 20}, {"name": "control", "n": 18}]
        p["text"]["centre"] = "{comparison}\n{samples}\n{genes} genes · {pathways} pathways"
        p["links"][0]["rule"]["direction"] = {"track_id": "k-fc01", "column_index": 0}
        s = cl.resolve(p)
        self.assertEqual(s["centre"], "Treated vs control\n20 vs 18 samples\n4 genes · 2 pathways")
        self.assertEqual(s["group"], "Treated")
        self.assertEqual([e["label"] for e in s["links"][0]["legend"]],
                         ["Shared gene, up in Treated", "Shared gene, down in Treated"])
        p["text"]["groups"][1]["n"] = None                              # a sample size missing: no samples line
        self.assertEqual(cl.resolve(p)["centre"], "Treated vs control\n4 genes · 2 pathways")
        p["text"]["groups"] = [{"name": "Treated", "n": 3}]             # one group: no comparison either
        self.assertEqual(cl.resolve(p)["centre"], "4 genes · 2 pathways")
        p["text"]["groups"] = [{"name": "", "n": "x"}, "bad", {"name": "B", "n": 0.5}]
        s = cl.resolve(p)
        self.assertEqual(s["centre"], "4 genes · 2 pathways")
        self.assertEqual(s["group"], "")
        self.assertIn("whether it goes up or down", s["links"][0]["text"])

    def test_tracks_ring_and_scale(self):
        p = project()
        s = cl.resolve(p)
        t3, t4 = s["tracks"]
        self.assertEqual((t3["ring"], t4["ring"]), (3, 4))
        self.assertEqual(t3["scale"], {"kind": "diverging", "lo": -2.0, "hi": 2.0, "over_lo": False, "over_hi": False})
        self.assertEqual((t4["scale"]["lo"], t4["scale"]["hi"]), (-0.8, 0.8))
        p["tracks"][0]["show"] = False
        p["tracks"][1]["scale"]["limit"] = 0.5
        t3, t4 = cl.resolve(p)["tracks"]
        self.assertEqual((t3["ring"], t4["ring"]), (None, 3))           # hidden ring: no number
        self.assertTrue(t4["scale"]["over_hi"] and t4["scale"]["over_lo"])
        p["tracks"][1]["columns"] = []                                  # no values: no scale
        p["tracks"][0]["show"] = True
        t3, t4 = cl.resolve(p)["tracks"]
        self.assertEqual((t4["ring"], t4["scale"]), (None, None))

    def test_link_legends(self):
        D = " (different pathways)"     # automatic note: same-pathway pairs are left out (figure review 3)
        p = project()
        p["tables"][0]["name"] = "Treated vs control"                 # version 1: the group from the table name
        p["links"][0]["rule"]["direction"] = {"track_id": "k-fc01", "column_index": 0}
        r = cl.resolve(p, True)
        sh, co = r["layout"]["links"]
        self.assertEqual([t for t, _ in sh["legend_entries"]],
                         ["Shared gene, up in Treated", "Shared gene, down in Treated"])
        self.assertEqual(co["legend_entries"], [("Both genes |r| ≥ 0.5 in the same column (different pathways)", "#16A085")])  # S1 and S2
        self.assertEqual(r["links"][1]["legend"],
                         [{"label": "Both genes |r| ≥ 0.5 in the same column (different pathways)", "colour": "#16A085"}])
        self.assertEqual(r["links"][1]["text"], "genes that both have |r| ≥ 0.5 in the same column (pairs in different "
                                                "pathways only; a gene in several pathways is linked from its first one)")
        p["links"][1]["rule"]["columns"] = [1]
        r = cl.resolve(p, True)
        self.assertEqual(r["layout"]["links"][1]["legend_entries"], [("Both genes |r| ≥ 0.5 with S2 (different pathways)", "#16A085")])
        p["tracks"][1]["label"] = "Pearson r with clinical score"
        r = cl.resolve(p, True)
        self.assertEqual(r["layout"]["links"][1]["legend_entries"][0][0], "Both genes |r| ≥ 0.5 with S2 score" + D)
        self.assertEqual(r["links"][0]["text"],
                         "the same gene in two pathways, coloured by whether it is up or down in Treated")
        self.assertTrue(r["links"][1]["text"].startswith("genes that both have |r| ≥ 0.5 with S2 score (pairs in"))
        p["links"][1]["legend_label"] = "Co-correlated with the same score (|r| ≥ 0.50)"   # old automatic text
        r = cl.resolve(p, True)
        self.assertEqual(r["layout"]["links"][1]["legend_entries"][0][0], "Both genes |r| ≥ 0.5 with S2 score" + D)
        p["links"][1]["legend_label"] = "Same score (|r| ≥ 0.50)"                           # typed by the user
        r = cl.resolve(p, True)
        self.assertEqual(r["layout"]["links"][1]["legend_entries"], [("Same score (|r| ≥ 0.50): S2", "#16A085")])
        self.assertTrue(r["links"][1]["text"].startswith("Same score (|r| ≥ 0.50): S2 (pairs in different"))
        p["links"][1]["colour_by_column"] = True
        p["links"][1]["rule"]["columns"] = "all"
        ent = cl.resolve(p, True)["layout"]["links"][1]["legend_entries"]
        self.assertEqual([t for t, _ in ent], ["Same score (|r| ≥ 0.50): S1", "Same score (|r| ≥ 0.50): S2"])
        p["tracks"][1]["label"] = "Spearman rho"
        p["links"][1]["legend_label"] = ""
        ent = cl.resolve(p, True)["layout"]["links"][1]["legend_entries"]
        self.assertEqual([t for t, _ in ent], ["Both genes |r| ≥ 0.5 with S1" + D, "Both genes |r| ≥ 0.5 with S2" + D])
        p["tracks"][1]["label"] = "Protein level"
        ent = cl.resolve(p, True)["layout"]["links"][1]["legend_entries"]
        self.assertEqual(ent[0][0], "Both genes |value| ≥ 0.5 with S1" + D)
        p["links"][1]["rule"]["between_sectors_only"] = False     # pairs in one pathway too: no note
        r = cl.resolve(p, True)
        self.assertEqual(r["layout"]["links"][1]["legend_entries"][0][0], "Both genes |value| ≥ 0.5 with S1")
        self.assertNotIn("different pathways", r["links"][1]["text"])
        p["links"][1]["show"] = False                              # hidden: no legend, no text
        r = cl.resolve(p)
        self.assertEqual((r["links"][1]["legend"], r["links"][1]["text"]), ([], ""))
        p["links"][0]["rule"]["direction"] = None
        p["links"][0]["legend_label"] = ""
        self.assertEqual(cl.resolve(p)["links"][0]["text"], "the same gene in two pathways")
        p["links"][0]["legend_label"] = "Gene in two pathways"
        self.assertEqual(cl.resolve(p)["links"][0]["text"], "Gene in two pathways")
        self.assertEqual(cl._group_name({"name": "Genes"}, [{"label": "log2 FC (KO vs WT)"}]), "KO")
        self.assertEqual(cl._group_name({"name": "Genes"}, [{"label": "log2 FC"}]), "")
        self.assertEqual(cl._group_name({"name": "A vs B"}, [], [{"name": "Treated", "n": None}]), "Treated")

    def test_table_links_with_groups(self):
        p = project()
        links = {"id": "t-links", "name": "Links", "role": "links", "columns": ["Gene 1", "Gene 2", "Group"],
                 "gene_column": "Gene 1", "second_column": "Gene 2",
                 "rows": [["A1", "F6", "Binding"], ["C3", "bb", "Binding"], ["A1", "C3", ""],
                          ["A1", "NOPE", "Other"], ["F6", "C3", "Signal"], ["", "", ""]]}
        p["tables"].append(links)
        p["links"].append({"id": "l-table", "label": "Links table", "show": True,
                           "rule": {"kind": "table", "table_id": "t-links", "group_column": "Group"},
                           "colour": "#5D6D7E", "alpha": 0.5, "style": "line", "width": 1, "max_links": None,
                           "legend_label": ""})
        r = cl.resolve(p, True)
        lt = r["links"][2]
        self.assertEqual(lt["n"], 4)
        # colours per group in first appearance over the whole table: Binding, Other, Signal; the
        # palette skips the co-correlation teal, so Other gets purple and Signal orange
        self.assertEqual(lt["legend"], [{"label": "Links table", "colour": "#5D6D7E"},
                                        {"label": "Binding", "colour": "#5D6D7E"},
                                        {"label": "Signal", "colour": cl.LINK_COLUMN_COLOURS[2]}])
        self.assertEqual(lt["text"], "the gene pairs listed in the Links table (coloured by group: Binding, Signal)")
        self.assertIn("1 link in “Links” has a gene that is not on the ring.", r["warnings"])
        cols = [i[2] for i in r["layout"]["links"][2]["items"]]
        self.assertEqual(cols, ["#5D6D7E", "#5D6D7E", "#5D6D7E", cl.LINK_COLUMN_COLOURS[2]])
        self.assertNotIn(cl.LINK_TEAL, cols)
        p["links"][2]["rule"].pop("group_column")                  # no groups: one colour, one entry
        lt = cl.resolve(p)["links"][2]
        self.assertEqual((lt["legend"], lt["text"]), ([{"label": "Links table", "colour": "#5D6D7E"}],
                                                      "the gene pairs listed in the Links table"))
        p["links"][2]["legend_label"] = "Known interactions"
        self.assertEqual(cl.resolve(p)["links"][2]["text"], "Known interactions")

    def test_footer_notes(self):
        p = project()
        p["filter"]["enabled"] = False
        s = cl.resolve(p)
        self.assertNotIn("Genes", s["footer"])
        p["filter"] = {"enabled": True, "fold_change": {"column": "Log Fold Change", "scale": "log2", "min_abs": 1},
                       "p": {"column": "p-Value", "max": 0.05}, "max_genes_per_sector": 2}
        p["tables"][0]["columns"][4] = "p-Value"
        s = cl.resolve(p)
        # a log2 threshold is printed as the fold change (spec §2.9)
        self.assertIn("Genes |FC| ≥ 2, p ≤ 0.05 (4 of 7).", s["footer"])
        p["filter"]["fold_change"]["min_abs"] = 0.5849625007211562       # log2(1.5)
        self.assertIn("Genes |FC| ≥ 1.5, p ≤ 0.05", cl.resolve(p)["footer"])
        p["filter"]["fold_change"]["min_abs"] = 0.5
        self.assertIn("Genes |FC| ≥ 1.41, p ≤ 0.05", cl.resolve(p)["footer"])
        self.assertEqual(cl._filter_rule({"enabled": True, "fold_change": {"column": "x", "scale": "log2",
                                                                           "min_abs": 10}}), ["|FC| ≥ 1020"])

    def test_greyish(self):
        self.assertTrue(cl._is_greyish("#ECEFF1"))
        self.assertFalse(cl._is_greyish("#FFCC00"))
        self.assertFalse(cl._is_greyish("#555555"))
        self.assertFalse(cl._is_greyish("bad"))

    def test_default_filter_v2(self):
        d = cl.default_filter({"columns": ["Gene", "Other symbols", "log2 FC", "p-adj"], "rows": []})
        self.assertEqual(d, {"enabled": True, "fold_change": {"column": "log2 FC", "scale": "log2", "min_abs": 1},
                             "p": {"column": "p-adj", "max": 0.01}, "max_genes_per_sector": None})

    def test_gene_suggestions(self):
        p = project()
        p["tables"][1]["rows"].append(["F", "0.6", "0.01", "", ""])     # "F" too short to suggest
        p["tables"][0]["rows"][2][1] = "CCC1"                            # C3 has the alias CCC1
        p["tables"][1]["rows"].append(["CCC", "0.6", "0.01", "", ""])   # → C3 (via its alias)
        s = cl.resolve(p)
        cols = s["tracks"][1]["columns"][0]
        self.assertEqual(cols["suggest"], {"CCC": "C3"})
        self.assertTrue(any("CCC (C3?)" in w for w in s["warnings"]))
        idx = ci.GeneIndex(["NOTCH1", "NOTCH2", "SERPINH1"], ["", "", "HSP47"])
        self.assertIsNone(idx.suggest("NOTCH"))         # two candidates
        self.assertEqual(ci.GeneIndex(["NOTCH1"]).suggest("NOTCH"), "NOTCH1")
        self.assertIsNone(idx.suggest("SERPINH1"))          # matches already

    def test_default_size_is_journal(self):
        self.assertIs(cl.DEFAULT_STYLE, cl.JOURNAL_STYLE)
        p = project()
        del p["style"]
        st = cl.resolve(p, True)["layout"]["style"]
        self.assertEqual((st["width_in"], st["height_in"], st["scale_text"], st["font"]["gene"]), (7.1, 5.9, False, 6.5))
        self.assertTrue(all(v >= 6 for v in cl.JOURNAL_STYLE["font"].values()))
        self.assertEqual((cl.POSTER_STYLE["width_in"], cl.POSTER_STYLE["height_in"]), (12.0, 10.0))

    def test_alias_placement_warnings(self):
        p = project()
        gs = {"id": "t-sets01", "name": "My sets", "role": "gene_sets", "gene_column": "Gene",
              "second_column": "Pathway", "columns": ["Gene", "Pathway"],
              "rows": [["A1", "P1"], ["BB", "P1"], ["F6", "P2"]]}
        p["tables"].append(gs)
        p["pathway_source"] = {"kind": "table", "table_id": "t-sets01", "caption": ""}
        p["memberships"][1]["matched_as"] = "BB"                       # B2 in “Pathway one” as BB
        s = cl.resolve(p)
        self.assertIn("B2 is in “Pathway one” because the pathway lists BB, one of B2's other names; "
                      "check it in the gene ↔ pathway table.", s["warnings"])
        gs["rows"].append(["B2", "P2"])                                 # the sets list B2 itself: BB is another gene
        s = cl.resolve(p)
        w = [x for x in s["warnings"] if x.startswith("B2 is in")]
        self.assertEqual(len(w), 1)
        self.assertIn("so this is probably a different gene. Press Fetch genes under Pathways", w[0])
        p["memberships"][1]["removed"] = True
        self.assertFalse(any(x.startswith("B2 is in") for x in cl.resolve(p)["warnings"]))

    def test_alias_rows_and_shared_symbols(self):
        # a gene ↔ pathway row written with another symbol ("bb" for B2) is reported for genes on the ring
        p = project()
        s = cl.resolve(p)
        self.assertEqual(s["alias_rows"], [{"gene": "B2", "as": "bb", "sector_id": "s-two2"}])
        self.assertEqual(s["info"], [])
        p["sectors"][1]["show"] = False                                 # not on the figure: not reported
        self.assertEqual(cl.resolve(p)["alias_rows"], [])
        # other symbols listed for more than one gene: a neutral note naming them, not a warning
        p = project()
        p["tables"][0]["rows"][0][1] = "SHR"                            # A1
        p["tables"][0]["rows"][2][1] = "SHR, F6"                        # C3 (F6 is another gene's symbol)
        p["tables"][0]["rows"][3][1] = "-"                              # placeholders are not symbols
        p["tables"][0]["rows"][4][1] = "-; NA"
        s = cl.resolve(p)
        self.assertEqual(s["info"], ["2 other symbols belong to more than one gene, so they are not used to match "
                                     "genes: F6, SHR. Nothing needs to be done."])
        self.assertFalse(any("other symbol" in w for w in s["warnings"]))
        self.assertEqual(cl.ignored_sentence(["X"]), "1 other symbol belongs to more than one gene, so it is not "
                                                     "used to match genes: X. Nothing needs to be done.")
        self.assertTrue(cl.ignored_sentence([f"S{i}" for i in range(10)]).endswith("S7 and more. Nothing needs to be done."))

    def test_panel_only_match(self):
        p = project()
        p["tables"][0]["rows"].append(["NOTCH1", "", "1", "0", "0.9"])
        p["tables"][1]["rows"].append(["NOTCH", "0.6", "0.01", "", ""])
        panel = {"id": "t-panel1", "name": "Panel", "role": "background", "gene_column": "Symbol",
                 "columns": ["Symbol"], "rows": [["NOTCH1"], ["A1"], ["C3"]]}
        p["tables"].append(panel)
        p["background"] = {"table_id": "t-panel1", "column": "Symbol"}
        s = cl.resolve(p)
        col = s["tracks"][1]["columns"][0]
        self.assertEqual((col["suggest"], col["suggest_sure"]), ({"NOTCH": "NOTCH1"}, ["NOTCH"]))
        self.assertTrue(any("NOTCH (NOTCH1? the only match in the panel)" in w for w in s["warnings"]))
        panel["rows"].append(["NOTCH2"])                    # two NOTCH genes on the panel: only a guess
        s = cl.resolve(p)
        self.assertEqual(s["tracks"][1]["columns"][0]["suggest_sure"], [])
        self.assertTrue(any("NOTCH (NOTCH1?)" in w for w in s["warnings"]))

    def test_gene_pt_estimate_uses_label_radius(self):
        st = dict(cl.POSTER_STYLE)
        big = cl.estimate_gene_pt(st, 77, 7, 8)
        self.assertEqual(big, 9)
        small = cl.estimate_gene_pt(dict(st, width_in=7.2, height_in=6.0, scale_text=False), 77, 7, 8)
        self.assertLess(small, 6.5)       # the old 0.93·r estimate said 7.1 pt here
        self.assertLess(cl.estimate_gene_pt(st, 77, 7, 20), cl.estimate_gene_pt(st, 77, 7, 4) + 1e-9)
        journal = cl.estimate_gene_pt(dict(cl.JOURNAL_STYLE), 77, 7, 8)
        self.assertGreaterEqual(journal, 5)

    def test_new_style_fields(self):
        p = project()
        p["style"].update(ring_labels=False, scale_text=0)
        p["text"]["show_title"] = False
        lay = cl.resolve(p, True)["layout"]
        self.assertFalse(lay["style"]["ring_labels"])
        self.assertTrue(lay["style"]["scale_text"])       # only False turns it off
        self.assertFalse(lay["show_title"])
        self.assertTrue(all(c not in ("#C0392B", "#2874A6", "#16A085") for c in cl.SECTOR_COLOURS[:8]))

    def test_clamps(self):
        p = project()
        p["style"].update(width_in=100, dpi=5, font_family="Comic Sans", gap_deg=-1)
        p["style"]["font"] = dict(p["style"]["font"], gene=2)
        lay = cl.resolve(p, True)["layout"]
        st = lay["style"]
        self.assertEqual((st["width_in"], st["dpi"], st["font_family"], st["gap_deg"], st["font"]["gene"]),
                         (30.0, 72, "Arial", 0.5, 4.0))

    def test_errors(self):
        p = project()
        p["genes_table_id"] = None
        with self.assertRaises(cl.LayoutError) as e:
            cl.resolve(p)
        self.assertEqual(e.exception.code, "nothing_to_draw")
        p = project()
        p["filter"]["p"]["max"] = 0.0
        with self.assertRaises(cl.LayoutError) as e:
            cl.resolve(p)
        self.assertEqual(e.exception.code, "nothing_to_draw")
        p = project()
        p["sectors"][0]["id"] = "s-BAD!"
        with self.assertRaises(cl.LayoutError) as e:
            cl.resolve(p)
        self.assertEqual(e.exception.code, "bad_request")
        p = project()
        p["tables"][0]["rows"] = [[f"G{i}", "", "4", "2", "0.001"] for i in range(400)]
        p["memberships"] = [{"gene": f"G{i}", "sector_id": "s-one1"} for i in range(400)]
        with self.assertRaises(cl.LayoutError) as e:
            cl.resolve(p)
        self.assertEqual(e.exception.code, "too_many_genes")
        p["tables"][0]["rows"] = [["x"] * 5] * 70000
        with self.assertRaises(cl.LayoutError) as e:
            cl.resolve(p)
        self.assertEqual(e.exception.code, "too_large")


class Example(unittest.TestCase):
    """The bundled made-up example (exampleData.json) as the UI builds it: the numbers of spec §4.4."""

    def test_example_resolve(self):
        mod = e2e()
        s = cl.resolve(mod.example_project(mod.load_example()))
        problems = []
        mod.check_resolve(s, lambda ok, msg: ok or problems.append(msg))
        self.assertEqual(problems, [])
        links = {x["id"]: x for x in s["links"]}
        self.assertEqual(links["l-shared"]["text"],
                         "the same gene in two pathways, coloured by whether it is up or down in Treated")
        self.assertEqual(links["l-coscore"]["text"],
                         "genes that both have |r| ≥ 0.5 with the same score (pairs in different pathways only; "
                         "a gene in several pathways is linked from its first one)")
        self.assertEqual(links["l-shared"]["legend"],
                         [{"label": "Shared gene, up in Treated", "colour": "#C0392B"},
                          {"label": "Shared gene, down in Treated", "colour": "#2874A6"}])

    def test_version_1_and_2_are_both_accepted(self):
        mod = e2e()
        p = mod.example_project(mod.load_example())
        p["version"] = 1
        p["pathway_source"] = {"kind": "table", "table_id": "t-pathways", "caption": "Pathways: Reactome via MSigDB 7.4."}
        s = cl.resolve(p)
        self.assertEqual(s["pathway_text"], "Reactome via MSigDB 7.4")
        self.assertTrue(s["footer"].endswith("(63 of 96). Pathways: Reactome via MSigDB 7.4."))


if __name__ == "__main__":
    unittest.main()
