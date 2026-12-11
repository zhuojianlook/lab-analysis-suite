"""Circos "Fill from files…" (POST /api/circos/fill): a sheet → one complete fixed table (spec §3.3).

Synthetic data only; no R.
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import circos_import as ci  # noqa: E402

FIXED = ["Gene", "Other symbols", "log2 FC", "p-adj"]


def genes_table(scores=()):
    """A Genes table (t-genes) with optional score pairs: scores = [(name, {gene: (r, p)})]."""
    rows = [["SERPINH1", "HSP47, CBP2", "3.1", "5e-9"], ["COL5A1", "", "1.63", "0.001"],
            ["TLR5", "TIL3", "-1.4", "0.004"], ["NOTCH1", "", "1.1", "0.002"]]
    cols = list(FIXED)
    for name, vals in scores:
        cols += [f"{name} r", f"{name} p"]
        for r in rows:
            r += list(vals.get(r[0], ("", "")))
    return {"id": "t-genes", "name": "Genes", "role": "genes", "columns": cols, "rows": rows,
            "gene_column": "Gene", "alias_column": "Other symbols"}


def blocked_grid():
    return [["Expression Change", "Gene", "Correlation Coefficient*", "p-value"],
            ["ALPHA SCORE", "", "", ""],
            ["Up", "HSP47", "0.45", "0.003"],           # SERPINH1's other symbol
            ["Down", "TLR5", "−0.5", "<0.001"],
            ["Up", "SERPINH1", "0.9", "0.5"],              # SERPINH1 again (as itself): the first row wins
            ["BETA SCORE", "", "", ""],
            ["Up", "NOTCH", "-0.31", "0.03"],          # not in the table: NOTCH1?
            ["Up", "COL5A1", "0.57", "<0.001"],
            ["XYZ1", "", "", ""],                      # a block header (only the first cell filled)
            ["Up", "COL5A1", "0.3", "0.04"]]


def fill(**kw):
    req = dict({"header_row": 0}, **kw)
    return ci.fill(req)


class Genes(unittest.TestCase):
    def grid(self):
        return [["Name", "Alias", "Fold Change", "Log Fold Change", "p-Adj"],
                ["SERPINH1", "HSP47", "9.8", "3.1", "5e-9"],
                ["COL5A1", "", "0.25", "-2", "0.001"],
                ["TLR5", "", "-4", "-2", "0.004"],
                ["serpinh1", "", "2", "1", "0.5"],          # listed twice: the first row is used
                ["GENEX", "", "0", "", "0.2"],
                ["", "", "3", "1.6", "0.1"]]

    def test_log2(self):
        r = fill(target="genes", grid=self.grid(), genes=genes_table(), gene_column="Name", alias_column="Alias",
                 fc_column="Log Fold Change", fc_scale="log2", p_column="p-Adj", file="genes.xlsx", sheet="S1")
        t = r["table"]
        self.assertEqual((t["id"], t["name"], t["role"], t["columns"]), ("t-genes", "Genes", "genes", FIXED))
        self.assertEqual((t["gene_column"], t["alias_column"]), ("Gene", "Other symbols"))
        self.assertEqual(t["rows"], [["SERPINH1", "HSP47", "3.1", "5e-9"], ["COL5A1", "", "-2", "0.001"],
                                     ["TLR5", "", "-2", "0.004"], ["GENEX", "", "", "0.2"]])
        self.assertEqual(r["summary"], "4 genes.")
        self.assertIn("1 gene is listed twice; the first row is used: serpinh1.", r["warnings"])
        self.assertEqual(t["source"]["kind"], "genes")
        self.assertEqual((t["source"]["file"], t["source"]["sheet"]), ("genes.xlsx", "S1"))

    def test_linear_to_log2_and_scores_kept(self):
        old = genes_table([("Alpha", {"SERPINH1": ("0.5", "0.01"), "NOTCH1": ("0.7", "<0.001")})])
        r = fill(target="genes", grid=self.grid(), genes=old, gene_column="Name", fc_column="Fold Change",
                 fc_scale="linear")
        t = r["table"]
        self.assertEqual(t["columns"], FIXED + ["Alpha r", "Alpha p"])
        rows = {x[0]: x for x in t["rows"]}
        self.assertEqual(rows["SERPINH1"], ["SERPINH1", "", "3.2928", "", "0.5", "0.01"])   # log2(9.8)
        self.assertEqual(rows["COL5A1"][2], "-2.0000")      # unsigned 0.25 = 4-fold down
        self.assertEqual(rows["TLR5"][2], "-2.0000")        # signed −4 = 4-fold down
        self.assertEqual(rows["GENEX"][2:], ["", "", "", ""])
        self.assertEqual(r["summary"], "4 genes. Score values kept for 1 of them.")
        self.assertIn("1 gene with score values is no longer in the table; their score values were left out.",
                      r["warnings"])
        self.assertIn("1 fold change is not a number (or 0).", r["warnings"])
        self.assertEqual(ci._lin_to_log2(1), "0.0000")
        self.assertIsNone(ci._lin_to_log2(0))

    def test_errors(self):
        with self.assertRaises(ci.ImportError_) as e:
            fill(target="genes", grid=self.grid(), gene_column="Symbol", fc_column="Fold Change")
        self.assertEqual((str(e.exception), e.exception.code), ("The column “Symbol” is not in this sheet.",
                                                                 "bad_request"))
        with self.assertRaises(ci.ImportError_) as e:
            fill(target="genes", grid=self.grid(), gene_column="Name")
        self.assertEqual(str(e.exception), "Choose the fold change column.")
        for bad in ({"target": "nope", "grid": []}, {"target": "genes", "grid": "x"}, "x",
                    {"target": "genes", "grid": []}):
            with self.assertRaises(ci.ImportError_):
                ci.fill(bad)


class Scores(unittest.TestCase):
    def test_blocked_alias_aware(self):
        r = fill(target="scores", grid=blocked_grid(), genes=genes_table(), layout="blocked", gene_column="Gene",
                 r_column="Correlation Coefficient*", score_p_column="p-value", file="scores.xlsx")
        t = r["table"]
        self.assertEqual(t["id"], "t-genes")
        self.assertEqual(t["columns"], FIXED + ["Alpha r", "Alpha p", "Beta r", "Beta p", "Xyz1 r", "Xyz1 p"])
        rows = {x[0]: x[4:] for x in t["rows"]}
        self.assertEqual(rows["SERPINH1"], ["0.45", "0.003", "", "", "", ""])     # via HSP47; first row wins
        self.assertEqual(rows["TLR5"], ["−0.5", "<0.001", "", "", "", ""])    # cells kept as written
        self.assertEqual(rows["COL5A1"], ["", "", "0.57", "<0.001", "0.3", "0.04"])
        self.assertEqual(rows["NOTCH1"], [""] * 6)
        self.assertEqual(r["summary"], "3 scores: Alpha 2, Beta 1, Xyz1 1 genes.")
        self.assertEqual(r["unmatched"], ["NOTCH"])
        self.assertEqual(r["suggest"], {"NOTCH": "NOTCH1"})
        self.assertIn("1 gene is not in the Genes table: NOTCH (NOTCH1?).", r["warnings"])
        self.assertIn("1 gene is listed twice for a score; the first row is used: SERPINH1 (Alpha).", r["warnings"])
        self.assertEqual(t["source"]["kind"], "blocked")

    def test_names_replace_and_limit(self):
        old = genes_table([("alpha", {"TLR5": ("0.1", "0.9")}), ("Keep", {"SERPINH1": ("0.2", "0.5")})])
        r = fill(target="scores", grid=blocked_grid(), genes=old, gene_column="Gene",
                 r_column="Correlation Coefficient*",
                 score_names={"BETA SCORE": "Alpha r", "XYZ1": "  Beta   score  p "})
        t = r["table"]
        # "ALPHA SCORE" → "Alpha" replaces the old "alpha" in place; "Alpha r" → "Alpha" again → "Alpha (2)";
        # names lose " r" / " p" endings; no p column chosen → blank p cells
        self.assertEqual(t["columns"], FIXED + ["Alpha r", "Alpha p", "Keep r", "Keep p", "Alpha (2) r",
                                                "Alpha (2) p", "Beta score r", "Beta score p"])
        rows = {x[0]: x[4:] for x in t["rows"]}
        self.assertEqual(rows["TLR5"][:2], ["−0.5", ""])
        self.assertEqual(rows["SERPINH1"][2:4], ["0.2", "0.5"])                  # other scores untouched
        many = genes_table([(f"S{i}", {}) for i in range(11)])
        r = fill(target="scores", grid=blocked_grid(), genes=many, gene_column="Gene",
                 r_column="Correlation Coefficient*")
        self.assertEqual(len(ci.genes_scores(r["table"])), 12)
        self.assertIn("Only 12 scores fit on the figure; the rest were left out.", r["warnings"])
        self.assertEqual(ci.clean_score_name("x" * 60 + " r"), "x" * 40)
        self.assertEqual(ci.clean_score_name("  \t "), "Score")

    def test_flat(self):
        grid = [["Symbol", "A cor", "A pval", "B cor"], ["SERPINH1", "0.5", "0.01", "0.2"], ["TIL3", "-0.6", "0.001", ""]]
        r = fill(target="scores", grid=grid, genes=genes_table(), layout="flat", gene_column="Symbol",
                 score_pairs=[{"name": "A", "r_column": "A cor", "p_column": "A pval"},
                              {"name": "B", "r_column": "B cor"}])
        t = r["table"]
        self.assertEqual(t["columns"], FIXED + ["A r", "A p", "B r", "B p"])
        rows = {x[0]: x[4:] for x in t["rows"]}
        self.assertEqual(rows["TLR5"], ["-0.6", "0.001", "", ""])            # TIL3 is TLR5's other symbol
        self.assertEqual(rows["SERPINH1"], ["0.5", "0.01", "0.2", ""])
        self.assertEqual(r["summary"], "2 scores: A 2, B 1 genes.")

    def test_needs_genes(self):
        empty = dict(genes_table(), rows=[])
        for g in (None, empty):
            with self.assertRaises(ci.ImportError_) as e:
                fill(target="scores", grid=blocked_grid(), genes=g, gene_column="Gene", r_column="p-value")
            self.assertEqual(str(e.exception), "Fill the Genes table first.")


class OtherTables(unittest.TestCase):
    def test_pathways_long_grouped(self):
        grid = [["Symbol", "Set"], ["A", "P1"], ["B", "P2"], ["C", "P1"], ["A", "P1"], ["D", "P2"]]
        r = fill(target="pathways", grid=grid, genes=genes_table(), gene_column="Symbol", pathway_column="Set")
        t = r["table"]
        self.assertEqual((t["id"], t["name"], t["role"], t["columns"]), ("t-pathways", "Pathways", "gene_sets",
                                                                       ["Gene", "Pathway"]))
        self.assertEqual(t["rows"], [["A", "P1"], ["C", "P1"], ["B", "P2"], ["D", "P2"]])
        self.assertEqual(r["summary"], "2 pathways, 4 gene ↔ pathway rows.")
        self.assertIn("None of these genes are in the Genes table.", r["warnings"])

    def test_pathways_wide(self):
        grid = [["Gene", "COLL", "IL10"], ["SERPINH1", "x", ""], ["COL5A1", "x", "x"]]
        r = fill(target="pathways", grid=grid, pathways_layout="wide", gene_column="Gene")
        self.assertEqual(r["table"]["rows"], [["SERPINH1", "COLL"], ["COL5A1", "COLL"], ["COL5A1", "IL10"]])
        grid = [["COLL", "IL10"], ["SERPINH1", "COL5A1"], ["COL5A1", ""]]
        r = fill(target="pathways", grid=grid, pathways_layout="wide", gene_column="")
        self.assertEqual(r["table"]["rows"], [["SERPINH1", "COLL"], ["COL5A1", "COLL"], ["COL5A1", "IL10"]])
        self.assertEqual(r["warnings"], [])
        with self.assertRaises(ci.ImportError_):
            fill(target="pathways", grid=grid, pathways_layout="wide", mark_columns=["Nope"])

    def test_pathway_check(self):
        grid = [["", "Unaffected Genes", "Modulated Genes"], ["Interleukin-10 signalling", "15", "3"],
                ["Collagen formation", "", "3"]]
        r = fill(target="pathway_check", grid=grid, name_column="Column 1", modulated_column="Modulated Genes",
                 unaffected_column="Unaffected Genes")
        t = r["table"]
        self.assertEqual((t["id"], t["columns"]), ("t-check", ["Pathway", "Genes on panel", "Modulated"]))
        self.assertEqual(t["rows"], [["Interleukin-10 signalling", "18", "3"], ["Collagen formation", "", "3"]])
        self.assertIn("1 pathway has no gene counts: Collagen formation.", r["warnings"])
        grid = [["Pathway", "Total", "Hits"], ["A", "12", "4"]]
        r = fill(target="pathway_check", grid=grid, name_column="Pathway", modulated_column="Hits",
                 total_column="Total")
        self.assertEqual(r["table"]["rows"], [["A", "12", "4"]])
        with self.assertRaises(ci.ImportError_):
            fill(target="pathway_check", grid=grid, name_column="Pathway", modulated_column="Hits")

    def test_panel(self):
        grid = [["Symbol", "Category"], ["ACTB", "Housekeeping"], ["COL5A1", "Endogenous"], ["col5a1", "Endogenous"],
                ["TNC", "Endogenous"]]
        r = fill(target="panel", grid=grid, gene_column="Symbol", filter_column="Category",
                 filter_values=["Endogenous"])
        t = r["table"]
        self.assertEqual((t["id"], t["name"], t["role"], t["columns"]), ("t-panel", "Panel genes", "background",
                                                                       ["Gene"]))
        self.assertEqual(t["rows"], [["COL5A1"], ["TNC"]])
        self.assertEqual(t["gene_column"], "Gene")

    def test_links(self):
        grid = [["From", "To", "Kind"], ["SERPINH1", "COL5A1", "Binding"], ["TIL3", "NOTCH", ""], ["", "", "x"]]
        r = fill(target="links", grid=grid, genes=genes_table(), from_column="From", to_column="To",
                 group_column="Kind")
        t = r["table"]
        self.assertEqual((t["id"], t["columns"], t["gene_column"], t["second_column"]),
                         ("t-links", ["Gene 1", "Gene 2", "Group"], "Gene 1", "Gene 2"))
        self.assertEqual(t["rows"], [["SERPINH1", "COL5A1", "Binding"], ["TIL3", "NOTCH", ""]])
        self.assertEqual(r["summary"], "2 links.")
        self.assertIn("1 gene is not in the Genes table: NOTCH (NOTCH1?).", r["warnings"])
        r = fill(target="links", grid=grid, from_column="From", to_column="To")
        self.assertEqual(r["table"]["rows"][0], ["SERPINH1", "COL5A1", ""])


class Helpers(unittest.TestCase):
    def test_genes_scores(self):
        t = {"columns": FIXED + ["A r", "A p", "odd", "B r", "B p", "C r"]}
        self.assertEqual(ci.genes_scores(t), [("A", 4, 5), ("B", 7, 8)])
        self.assertEqual(ci.genes_scores(None), [])

    def test_split_blocks(self):
        rows = [["x", "A", "1"], ["BLOCK", "", ""], ["y", "B", "2"], ["z", "", "3"]]
        self.assertEqual(ci.split_blocks(rows, 1, [2]), [("", [("A", ["1"])]), ("BLOCK", [("B", ["2"])])])


if __name__ == "__main__":
    unittest.main()
