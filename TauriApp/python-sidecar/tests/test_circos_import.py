"""Circos import: numbers, headers, guesses, conversions (synthetic data only).

Run from python-sidecar/:  python -m pytest tests -q
"""

import io
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import circos_import as ci  # noqa: E402


def deg_grid():
    rows = [["Name", "Description", "Gene ID", "Alias", "Fold Change", "Log Fold Change", "p-Value", "p-Adj",
             "Average Log2 Expression", "Direction"],
            ["SERPINH1", "serpin family H member 1", "871", "HSP47, CBP2", "9.8", "3.1", "2e-11", "5e-9", "3.4", "up"],
            ["COL5A1", "collagen", "1289", "OLD4", "3.1", "1.63", "0.0001", "0.001", "5", "up"],
            ["TLR5", "toll like receptor 5", "7100", "TIL3, SLEB1", "-2.5", "-1.4", "0.001", "0.004", "2", "down"],
            ["GENEX", "x", "1", "OLD4", "1.2", "0.26", "0.2", "0.5", "1", "up"]]
    return rows


def corr_grid():
    g = [["Expression Change", "Gene", "Correlation Coefficient*", "p-value"],
         ["ALPHA SCORE", "", "", ""],
         ["Up", "SERPINH1", "0.45", "0.003"],
         ["Down", "TLR5", "−0.5", "<0.001"],
         ["BETA SCORE", "", "", ""],
         ["Up", "SERPINH1", "0.57", "<0.001"],
         ["Up", "NOTCH", "-0.31", "0.03"],
         ["Up", "SERPINH1", "0.99", "0.5"],
         ["GAMMA SCORE", "", "", ""],
         ["Up", "COL5A1", "0.3", "0.04"],
         ["TOTAL SCORE", "", "", ""],
         ["Up", "HSP47", "0.6", "0.001"]]
    return g


class Numbers(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(ci.parse_num("<0.001"), (0.001, "below"))
        self.assertEqual(ci.parse_num("< 0.001"), (0.001, "below"))
        self.assertEqual(ci.parse_num("≤0.001"), (0.001, "below"))
        self.assertEqual(ci.parse_num(">0.999"), (0.999, "above"))
        self.assertEqual(ci.parse_num("−1.5"), (-1.5, ""))
        self.assertEqual(ci.parse_num(" 1e-5 "), (1e-5, ""))
        for s in ("NA", "N/A", "-", "—", "", None):
            self.assertEqual(ci.parse_num(s)[0], None)
        self.assertEqual(ci.parse_num("1,234.5"), (None, "comma"))
        self.assertEqual(ci.parse_num("1,5"), (None, "comma"))
        self.assertEqual(ci.parse_num("up"), (None, "text"))

    def test_cell_text(self):
        import datetime
        self.assertEqual(ci.cell_text(3.0), "3")
        self.assertEqual(ci.cell_text(0.1 + 0.2), "0.3")
        self.assertEqual(ci.cell_text(datetime.datetime(2026, 1, 2)), "2026-01-02")
        self.assertEqual(ci.cell_text(float("nan")), "")
        self.assertEqual(ci.cell_text(None), "")


class Headers(unittest.TestCase):
    def test_header_detection(self):
        g = [["My study", "", ""], ["", "", ""], ["Gene", "logFC", "padj"], ["A", "1", "0.1"]]
        self.assertEqual(ci.detect_header(g), 2)
        self.assertEqual(ci.detect_header([["x", ""], ["a", "b"], ["c", "d"]]), 1)

    def test_titles(self):
        self.assertEqual(ci.make_titles(["p-value", "p-value", "", "P-Value"]),
                         ["p-value", "p-value (2)", "Column 3", "P-Value (3)"])

    def test_empty_rows_cols_dropped(self):
        cols, rows = ci.table_from_grid([["a", "", "b"], ["1", "", "2"], ["", "", ""], ["3", "", "4"]], 0)
        self.assertEqual(cols, ["a", "b"])
        self.assertEqual(rows, [["1", "2"], ["3", "4"]])


class Guess(unittest.TestCase):
    def test_gene_table(self):
        g = ci.guess(deg_grid())
        self.assertEqual(g["kind"], "genes")
        self.assertEqual(g["confidence"], "high")
        self.assertEqual(g["options"]["gene_column"], "Name")
        self.assertEqual(g["options"]["alias_column"], "Alias")
        self.assertEqual(g["note"], "Looks like a gene table (4 genes).")

    def test_blocked(self):
        g = ci.guess(corr_grid())
        self.assertEqual(g["kind"], "blocked")
        self.assertEqual(g["confidence"], "high")
        self.assertEqual(g["options"]["gene_column"], "Gene")
        self.assertEqual(g["options"]["block_value_columns"], ["Correlation Coefficient*", "p-value"])
        self.assertEqual(g["options"]["block_value_names"], ["r", "p"])

    def test_pathway_check(self):
        g = ci.guess([["", "Unaffected Genes", "Modulated Genes"], ["Interleukin-10 signalling", "15", "3"],
                      ["Collagen formation", "31", "9"]])
        self.assertEqual(g["kind"], "pathway_check")
        self.assertEqual(g["options"]["name_column"], "Column 1")
        self.assertEqual(g["confidence"], "high")
        self.assertEqual(g["note"], "Looks like a gene set analysis export (2 pathways).")

    def test_background(self):
        g = ci.guess([["Symbol", "Category", "S1"], ["ACTB", "Housekeeping", "5"], ["COL5A1", "Endogenous", "4"],
                      ["POS_A", "Positive", "1"]])
        self.assertEqual(g["kind"], "background")
        self.assertEqual(g["options"]["filter_column"], "Category")
        self.assertEqual(g["options"]["filter_values"], ["Endogenous"])

    def test_samples(self):
        g = ci.guess([["Sample Name", "Description", "Disease"], ["s1", "", "Treated"], ["s2", "", "Control"]])
        self.assertEqual(g["kind"], "samples")
        self.assertEqual(g["options"]["group_column"], "Disease")

    def test_gene_sets_long_and_wide(self):
        long = [["Gene", "Pathway"]] + [[g, "Collagen formation"] for g in ("A", "B", "C")] + \
               [[g, "Interleukin-10 signalling pathway"] for g in ("A", "D")]
        self.assertEqual(ci.guess(long)["kind"], "gene_sets_long")
        wide = [["Gene", "P1", "P2", "P3"], ["A", "x", "", "x"], ["B", "", "x", ""], ["C", "x", "x", ""]]
        self.assertEqual(ci.guess(wide)["kind"], "gene_sets_wide")

    def test_plain(self):
        self.assertEqual(ci.guess([["a", "b"], ["1", "2"]])["kind"], "plain")
        self.assertEqual(ci.guess([])["kind"], "plain")


class Convert(unittest.TestCase):
    def genes(self):
        g = ci.guess(deg_grid())
        return ci.convert(deg_grid(), "genes", g["options"], name="Treated vs control")["table"]

    def test_genes(self):
        r = ci.convert(deg_grid(), "genes", {"header_row": 0, "gene_column": "Name", "alias_column": "Alias"},
                       file="x/My genes.xlsx", sheet="Sheet1")
        t = r["table"]
        self.assertEqual(t["role"], "genes")
        self.assertEqual(len(t["columns"]), 10)
        self.assertEqual(len(t["rows"]), 4)
        self.assertEqual(t["name"], "My genes")
        self.assertRegex(t["id"], r"^t-[0-9a-z]{4,40}$")
        self.assertEqual(t["source"]["kind"], "genes")
        self.assertIn("1 other symbol belongs to more than one gene, so it is not used to match genes: OLD4. "
                      "Nothing needs to be done.", r["warnings"])         # OLD4 is listed for two genes

    def test_blocked(self):
        g = ci.guess(corr_grid())
        r = ci.convert(corr_grid(), "blocked", g["options"], name="Score correlations", genes_table=self.genes())
        t = r["table"]
        self.assertEqual(t["role"], "values")
        self.assertEqual(t["columns"], ["Gene", "Alpha r", "Alpha p", "Beta r", "Beta p",
                                        "Gamma r", "Gamma p", "Total r", "Total p"])
        self.assertEqual(r["summary"], "4 blocks: Alpha 2, Beta 2, Gamma 1, Total 1 genes.")
        serpinh1 = next(row for row in t["rows"] if row[0] == "SERPINH1")
        self.assertEqual(serpinh1[3:5], ["0.57", "<0.001"])  # first occurrence in the block wins
        self.assertIn("1 gene is not in the gene table: NOTCH.", r["warnings"])
        self.assertTrue(any("twice" in w for w in r["warnings"]))
        # HSP47 is SERPINH1's alias: matched, not reported
        self.assertFalse(any("HSP47" in w for w in r["warnings"]))

    def test_blocked_values_before_first_block(self):
        g = [["Gene", "r"], ["A", "0.1"], ["B BLOCK", ""], ["A", "0.2"]]
        r = ci.convert(g, "blocked", {"header_row": 0, "gene_column": "Gene", "block_value_columns": ["r"],
                                      "block_value_names": ["r"], "block_name_style": "as_is"})
        self.assertEqual(r["table"]["columns"], ["Gene", "Values r", "B BLOCK r"])

    def test_gene_sets_long(self):
        g = [["Symbol", "Set"], ["A", "P1"], ["B", "P1"], ["A", "P1"], ["C", "P2"]]
        t = ci.convert(g, "gene_sets_long", {"header_row": 0, "gene_column": "Symbol", "pathway_column": "Set"})["table"]
        self.assertEqual(t["role"], "gene_sets")
        self.assertEqual(t["rows"], [["A", "P1"], ["B", "P1"], ["C", "P2"]])
        self.assertEqual((t["gene_column"], t["second_column"]), ("Gene", "Pathway"))

    def test_gene_sets_wide(self):
        g = [["Gene", "COLL", "IL10", "TLR"], ["A", "x", "0", "+"], ["B", "", "yes", "no"], ["C", "1", "N", "-"]]
        t = ci.convert(g, "gene_sets_wide", {"header_row": 0, "gene_column": "Gene"})["table"]
        self.assertEqual(t["rows"], [["A", "COLL"], ["A", "TLR"], ["B", "IL10"], ["C", "COLL"]])

    def test_gene_sets_wide_transposed(self):
        g = [["COLL", "IL10"], ["A", "B"], ["C", ""], ["", "D"]]
        t = ci.convert(g, "gene_sets_wide", {"header_row": 0, "gene_column": ""})["table"]
        self.assertEqual(t["rows"], [["A", "COLL"], ["C", "COLL"], ["B", "IL10"], ["D", "IL10"]])

    def test_background_filter(self):
        g = [["Symbol", "Category"], ["ACTB", "Housekeeping"], ["COL5A1", "Endogenous"], ["col5a1", "Endogenous"],
             ["TNC", "Endogenous"]]
        r = ci.convert(g, "background", {"header_row": 0, "gene_column": "Symbol", "filter_column": "Category",
                                         "filter_values": ["Endogenous"]})
        self.assertEqual(r["table"]["rows"], [["COL5A1"], ["TNC"]])
        self.assertEqual(r["summary"], "2 genes.")

    def test_samples(self):
        g = [["Sample Name", "Disease"], ["a", "Treated"], ["b", "Control"], ["c", "Treated"]]
        r = ci.convert(g, "samples", {"header_row": 0, "group_column": "Disease"})
        self.assertEqual(r["groups"], [{"name": "Treated", "n": 2}, {"name": "Control", "n": 1}])

    def test_pathway_check(self):
        g = [["", "Unaffected Genes", "Modulated Genes"], ["Interleukin-10 signalling", "15", "3"]]
        r = ci.convert(g, "pathway_check", {"header_row": 0, "name_column": "Column 1",
                                            "modulated_column": "Modulated Genes",
                                            "unaffected_column": "Unaffected Genes"})
        self.assertEqual(r["table"]["role"], "pathway_check")
        self.assertEqual(r["summary"], "1 pathways.")

    def test_bad_options(self):
        with self.assertRaises(ci.ImportError_):
            ci.convert(deg_grid(), "genes", {"header_row": 0, "gene_column": "Nope"})
        with self.assertRaises(ci.ImportError_):
            ci.convert(deg_grid(), "bogus", {})


class Aliases(unittest.TestCase):
    def test_alias_rule(self):
        idx = ci.GeneIndex(["SERPINH1", "COL5A1", "GENEX", "TLR5"],
                           ["HSP47, CBP2", "OLD4; COL5A1", "OLD4 | TLR5", "TIL3"])
        self.assertEqual(idx.lookup("serpinh1"), (0, None))
        self.assertEqual(idx.lookup("HSP47"), (0, "HSP47"))
        self.assertEqual(idx.lookup("OLD4"), (None, None))       # shared by two rows: ignored
        self.assertEqual(idx.lookup("TLR5"), (3, None))         # another row's primary wins
        self.assertEqual(idx.lookup("TLR5*"), (3, None))
        self.assertIn("OLD4", idx.ignored)
        # placeholders ("-", "NA", "—") in the other-symbols cell are not symbols, so never "shared"
        idx = ci.GeneIndex(["GENEA", "GENEB", "GENEC"], ["-", "- ; NA", "—, OLDC"])
        self.assertEqual(idx.ignored, [])
        self.assertEqual(idx.lookup("-"), (None, None))
        self.assertEqual(idx.lookup("OLDC"), (2, "OLDC"))
        self.assertEqual(ci.split_aliases("HSP47, -, NA; CBP2 | ?"), ["HSP47", "CBP2"])


class Files(unittest.TestCase):
    def test_xlsx_round_trip(self):
        import openpyxl
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "t.xlsx")
            wb = openpyxl.Workbook()
            ws = wb.active
            ws.title = "Genes"
            for r in deg_grid():
                ws.append([float(c) if c.replace(".", "", 1).replace("-", "", 1).isdigit() else c for c in r])
            hidden = wb.create_sheet("Hidden")
            hidden.append(["a", "b"])
            hidden.sheet_state = "hidden"
            first = wb.create_sheet("Other", 0)
            first.append(["x", "y"])
            wb.save(p)
            with open(p, "rb") as f:
                sheets = ci.read_file("t.xlsx", f.read())
        self.assertEqual([s["name"] for s in sheets], ["Other", "Genes", "Hidden"])
        g = sheets[1]
        self.assertEqual(g["grid"][1][2], "871")
        self.assertEqual(g["grid"][1][4], "9.8")
        self.assertEqual(ci.guess(g["grid"])["kind"], "genes")

    def test_csv_delimiters_and_encoding(self):
        data = "Gene;logFC;padj\nA;1.5;0.01\nB;-2;0.02\n".encode("cp1252")
        s = ci.read_file("x.csv", data)[0]
        self.assertEqual(s["grid"][0], ["Gene", "logFC", "padj"])
        tsv = "Gene\tlogFC\nA\t1\n".encode("utf-8-sig")
        self.assertEqual(ci.read_file("x.tsv", tsv)[0]["grid"][0], ["Gene", "logFC"])
        q = 'Gene,Note\nA,"has, comma"\n'.encode()
        self.assertEqual(ci.read_file("x.txt", q)[0]["grid"][1], ["A", "has, comma"])

    def test_limits(self):
        with self.assertRaises(ci.ImportError_):
            ci.read_file("x.pdf", b"%PDF")
        with self.assertRaises(ci.ImportError_) as e:
            ci.read_file("x.csv", b"a" * (ci.MAX_FILE_BYTES + 1))
        self.assertEqual(e.exception.code, "too_large")
        big = ("g,v\n" + "".join(f"G{i},{i}\n" for i in range(ci.MAX_ROWS + 5))).encode()
        s = ci.read_file("big.csv", big)[0]
        self.assertTrue(s["truncated"])
        self.assertEqual(s["n_rows"], ci.MAX_ROWS)
        with self.assertRaises(ci.ImportError_):
            ci.read_file("x.xlsx", b"not a zip")


if __name__ == "__main__":
    unittest.main()
