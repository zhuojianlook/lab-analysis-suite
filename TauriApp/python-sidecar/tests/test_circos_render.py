"""Circos R script: escaping, allowlists, and (when R + circlize are present) real renders."""

import base64
import os
import re
import shutil
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import circos_layout as cl  # noqa: E402
import circos_plot as cp  # noqa: E402
import r_bridge  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_circos_layout import e2e, project  # noqa: E402


def _has_circlize() -> bool:
    rs, bundled = r_bridge._resolve_rscript()
    if not rs:
        return False
    try:
        r = subprocess.run([rs, "-e", 'cat(requireNamespace("circlize", quietly=TRUE))'], capture_output=True,
                           text=True, timeout=60, env=r_bridge._r_env(rs, bundled))
        return "TRUE" in r.stdout
    except Exception:  # noqa: BLE001
        return False


class Escaping(unittest.TestCase):
    def test_resc(self):
        self.assertEqual(cp._resc('a"b\\c'), 'a\\"b\\\\c')
        self.assertEqual(cp._resc("x\ny\x00z"), "x\\u000ayz")
        self.assertEqual(cp._resc("→ · ≥"), "\\u2192 \\u00b7 \\u2265")
        self.assertEqual(cp._resc("\U0001F600"), "\\U{1f600}")
        self.assertEqual(cp._resc("\ud800"), "\\ufffd")
        inj = '"); system("x'
        self.assertEqual(cp._r_str(inj), '"\\"); system(\\"x"')

    def test_nums_cols(self):
        self.assertEqual(cp._r_num(float("nan")), "NA")
        self.assertEqual(cp._r_num("1; system('x')"), "NA")
        self.assertEqual(cp._r_nums([1, None, 2.5]), "c(1.0, NA, 2.5)")
        self.assertEqual(cp._r_col('#fff"); system("x'), '"#000000"')
        self.assertEqual(cp._r_col("#A1B2C3"), '"#A1B2C3"')
        self.assertEqual(cp._r_ints([]), "integer(0)")

    def test_file_name(self):
        self.assertEqual(cp.safe_file_name('a/b:c*?"<>|d', "pdf"), "abcd.pdf")
        self.assertEqual(cp.safe_file_name("", "svg"), "Circos plot.svg")

    def test_script_is_ascii_and_escaped(self):
        p = project()
        p["text"]["title"] = 'Evil "); system("touch /tmp/x"); ("  → β'
        p["sectors"][0]["label"] = "Line\nbreak \\ back"
        p["tables"][0]["rows"][0][0] = 'A1'
        p["style"]["font_family"] = "Comic Sans"
        p["sectors"][1]["colour"] = '#123"); q("'
        lay = cl.resolve(p, need_layout=True)["layout"]
        for fmt, purpose in (("png", "preview"), ("pdf", "export"), ("svg", "export"), ("tiff", "export")):
            s = cp.build_script(lay, fmt, purpose)
            s.encode("ascii")  # pure ASCII
            self.assertNotIn('system("touch', s)
            self.assertIn('\\"); system(\\"touch /tmp/x\\"); (\\"  \\u2192 \\u03b2', s)
            self.assertIn('.font <- "Arial"', s)
            self.assertNotIn("Comic", s)
            self.assertNotIn('#123"', s)
            self.assertIsNone(re.search(r"(^|[^.\w])bg\s*<-", s))  # never an R variable named bg
            self.assertIn("Sys.setlocale", s)
        self.assertIn(".res <- 140.0", cp.build_script(lay, "png", "preview", 1680))
        self.assertIn(".res <- 300", cp.build_script(lay, "pdf", "export"))

    def test_figure_review_2_script(self):
        p = project()
        p["links"][0]["rule"]["direction"] = {"track_id": "k-fc01", "column_index": 0}
        p["links"] = [p["links"][1], p["links"][0]]          # line layer first in the project...
        lay = cl.resolve(p, need_layout=True)["layout"]
        s = cp.build_script(lay, "pdf", "export")
        self.assertNotIn("draw.sector", s)                  # no disc behind the centre text (it veiled the links)
        i_rib = s.index('.links[[length(.links) + 1]] <- list(style = "ribbon"')
        i_line = s.index('.links[[length(.links) + 1]] <- list(style = "line"')
        self.assertLess(i_rib, i_line)                      # ...but drawn after (on top of) the ribbons
        # legend keys keep the layer order; line swatches at full colour and the plotted width (>= 2)
        self.assertRegex(s, r'link_leg_labels <- c\("Both genes \|r\| \\u2265 0.5 in the same column \(different\\u00a0pathways\)"')
        self.assertIn("link_leg_alpha <- c(1.0, 0.5, 0.5); link_leg_lwd <- c(2.0, 5.0, 5.0)", s)
        self.assertIn('note = "only p \\u2264 0.05"', s)
        self.assertIn('na_label = "No correlation"', s)
        self.assertIn("\\u001fGenes |FC| \\u2265 2, adj. p \\u2264 0.01 (4\\u00a0of\\u00a07).", s)
        self.assertEqual(cp.keep_together("Not significant (p > 0.05) / not reported"),
                         "Not significant (p\u00a0>\u00a00.05) / not reported")
        self.assertEqual(cp.keep_together("x (a very long bracket that may wrap anywhere)"),
                         "x (a very long bracket that may wrap anywhere)")

    def test_figure_review_3_script(self):
        lay = cl.resolve(project(), need_layout=True)["layout"]
        s = cp.build_script(lay, "pdf", "export")
        # centre text: drawn after the links, on a white rounded box (85 % opaque, text + 1 mm)
        self.assertLess(s.index("circos.link(pos_sector[a]"), s.index(".rrect(-.bw"))
        self.assertLess(s.index(".rrect(-.bw"), s.index("text(0, 0, .centre"))
        self.assertIn('adjustcolor("white", alpha.f = 0.85)', s)
        self.assertIn(".cpad <- 1 / 25.4", s)
        self.assertIn("over_hi = FALSE, over_lo = FALSE", s)
        p = project()
        p["tracks"][1]["scale"]["limit"] = 0.5
        s = cp.build_script(cl.resolve(p, need_layout=True)["layout"], "pdf", "export")
        self.assertIn("lo = -0.5, hi = 0.5, over_hi = TRUE, over_lo = TRUE", s)

    def test_table_link_groups_in_legend(self):
        p = project()
        p["tables"].append({"id": "t-links", "name": "Links", "role": "links", "columns": ["Gene 1", "Gene 2", "Group"],
                            "gene_column": "Gene 1", "second_column": "Gene 2",
                            "rows": [["A1", "F6", "Binding"], ["F6", "C3", "Signal"]]})
        p["links"].append({"id": "l-table", "label": "Links table", "show": True,
                           "rule": {"kind": "table", "table_id": "t-links", "group_column": "Group"},
                           "colour": "#5D6D7E", "alpha": 0.5, "style": "line", "width": 1, "max_links": None,
                           "legend_label": ""})
        s = cp.build_script(cl.resolve(p, need_layout=True)["layout"], "pdf", "export")
        self.assertRegex(s, r'link_leg_labels <- c\(.*"Binding", "Signal"\)')
        self.assertIn('"#5D6D7E", "#8E44AD")', s)               # groups skip the co-correlation teal

    def test_bad_requests(self):
        r = cp.render(project(), "jpg", "export")
        self.assertEqual(r["code"], "bad_request")
        r = cp.render(project(), "pdf", "preview")
        self.assertEqual(r["code"], "bad_request")
        p = project()
        p["genes_table_id"] = None
        self.assertEqual(cp.render(p, "png", "preview")["code"], "nothing_to_draw")


@unittest.skipUnless(_has_circlize(), "Rscript with circlize not available")
class RealRender(unittest.TestCase):
    def test_formats(self):
        magic = {"png": b"\x89PNG", "pdf": b"%PDF", "tiff": (b"II*\x00", b"MM\x00*")}
        p = project()
        p["text"]["title"] = "Pathway → gene · r ≥ 0.5"
        p["style"].update(width_in=6, height_in=5, dpi=100)
        for fmt, purpose in (("png", "preview"), ("pdf", "export"), ("svg", "export"), ("png", "export"),
                             ("tiff", "export")):
            r = cp.render(p, fmt, purpose, 600)
            self.assertTrue(r["ok"], (fmt, r.get("error"), r.get("r_log")))
            data = base64.b64decode(r["b64"])
            self.assertEqual(r["file_name"], f"Test.{fmt}")
            self.assertEqual(r["mime"], cp.MIME[fmt])
            if fmt == "svg":
                self.assertIn(b"<svg", data[:400])
                self.assertIn("→".encode(), data)
            elif fmt == "tiff":
                self.assertIn(data[:4], magic["tiff"])
            else:
                self.assertTrue(data.startswith(magic[fmt]))
            if fmt == "png" and purpose == "preview":
                w = int.from_bytes(data[16:20], "big")
                self.assertEqual(w, 600)
            if fmt == "png" and purpose == "export":
                self.assertEqual(int.from_bytes(data[16:20], "big"), 600)  # 6 in x 100 dpi

    def test_fit_warning_and_journal(self):
        p = project()
        p["sectors"][0]["label"] = "A very long pathway name that needs several lines " * 3
        p["style"].update(width_in=4, height_in=4, dpi=60, scale_text=False)
        p["style"]["font"] = dict(p["style"]["font"], sector=20, centre=30)
        r = cp.render(p, "png", "export")
        self.assertTrue(r["ok"], (r.get("error"), r.get("r_log")))
        self.assertIn(cl.FIT_WARNING, r["warnings"])
        p = project()
        p["style"] = dict(cl.JOURNAL_STYLE, dpi=60)
        p["text"]["show_title"] = False
        r = cp.render(p, "png", "export")
        self.assertTrue(r["ok"], (r.get("error"), r.get("r_log")))
        self.assertNotIn(cl.FIT_WARNING, r["warnings"])

    def test_journal_ring_numbers_and_centre(self):
        p = project()
        p["style"] = dict(cl.JOURNAL_STYLE, dpi=60)
        r = cp.render(p, "png", "export")
        self.assertTrue(r["ok"], (r.get("error"), r.get("r_log")))
        self.assertNotIn(cp.RING_LABEL_WARNING, r["warnings"])   # ring numbers fit at the journal size
        self.assertNotIn(cp.CENTRE_WARNING, r["warnings"])
        p["tracks"][1]["ring_height"] = 0.01                   # rings too thin for numbers: said, not silent
        p["text"]["centre"] = "A centre text that is far too long for the small inner circle, " * 3 + "\nand a second line"
        r = cp.render(p, "png", "export")
        self.assertTrue(r["ok"], (r.get("error"), r.get("r_log")))
        self.assertIn(cp.RING_LABEL_WARNING, r["warnings"])
        self.assertIn(cp.CENTRE_WARNING, r["warnings"])

    def test_script_options(self):
        p = project()
        p["text"]["show_title"] = False
        p["style"].update(ring_labels=False)
        s = cp.build_script(cl.resolve(p, True)["layout"], "png", "export")
        self.assertIn(".show_title <- FALSE; .ring_labels <- FALSE; .scale_text <- TRUE", s)
        self.assertIn('na_label = "No correlation"', s)
        self.assertNotIn("parse(", s)     # log2 subscripts are built from pieces, never parsed

    def test_r_helpers(self):
        """Colour-bar ticks always include both ends; balanced wraps (footer breaks before "Genes")."""
        body = cp.R_BODY
        helpers = body[body.index("# balanced wrap"):body.index('# "log2" -> log')] + \
            body[body.index(".num_lab <- function"):body.index(".dark <- function")]
        code = helpers + r"""
pdf(NULL, width = 7, height = 7)
cat("T1", .ticks(-3, 3, 7), "\n")
cat("T2", .ticks(-0.6, 0.6, 7), "\n")
cat("T3", .ticks(-3.5, 3.5, 7), "\n")
cat("T4", .ticks(0, 1, 7), "\n")
cat("T5", .ticks(-3, 3, 5), "\n")
cat("L1", .num_lab(c(-0.6, 0, 1e-17, 2.5)), "\n")
f <- .wrap_in(paste("Rings (outside in): pathway, gene, log2 FC, Correlation with score (Score A/Score B/Score C/Total score).",
                    "Genes |FC| >= 2, adj. p <= 0.01 (63 of 96).", "Pathways: Reactome via MSigDB 7.4.", sep = "\037"),
              0.5, 6.6, sep = "\037", join = " ")
cat("F", length(f), substr(f[2], 1, 5), "\n")
w <- .wrap_in("Interleukin-10 signalling", 7 / 12, strwidth("Interleukin-10 signalling", units = "inches", cex = 7 / 12) + 0.01)
cat("W1", length(w), "\n")
w <- .wrap_in("aa bb cc dd ee ff", 1, strwidth("aa bb cc dd ee", units = "inches"))
cat("W2", paste(w, collapse = "|"), "\n")
"""
        rs, bundled = r_bridge._resolve_rscript()
        r = subprocess.run([rs, "--vanilla", "-e", code], capture_output=True, text=True, timeout=60,
                           env=r_bridge._r_env(rs, bundled))
        out = {ln.split(" ", 1)[0]: ln.split(" ", 1)[1].strip() for ln in r.stdout.splitlines() if " " in ln}
        self.assertEqual(out.get("T1"), "-3 -2 -1 0 1 2 3", r.stderr)
        self.assertEqual(out["T2"], "-0.6 -0.4 -0.2 0 0.2 0.4 0.6")
        self.assertEqual(out["T3"], "-3.5 -1.75 0 1.75 3.5")       # an odd limit: ends, halves and 0
        self.assertEqual(out["T4"], "0 0.2 0.4 0.6 0.8 1")
        self.assertEqual(out["T5"], "-3 -1.5 0 1.5 3")
        self.assertEqual(out["L1"], "-0.6 0 0 2.5")
        self.assertEqual(out["F"], "2 Genes")                       # balanced: the break comes before "Genes"
        self.assertEqual(out["W1"], "1")
        self.assertEqual(out["W2"], "aa bb cc|dd ee ff")              # 2 lines, balanced (greedy: "aa bb cc dd ee|ff")

    def test_bundled_example_at_journal_size(self):
        mod = e2e()
        p = mod.example_project(mod.load_example())
        r = cp.render(p, "png", "preview", 900)
        self.assertTrue(r["ok"], (r.get("error"), r.get("r_log")))
        self.assertEqual(r["warnings"], [])                 # nothing clipped, ring numbers and centre fit
        self.assertEqual(r["summary"]["positions"], 77)
        self.assertEqual(r["file_name"], "Example circos plot.png")

    def test_bars_points_and_no_legend(self):
        p = project()
        p["tracks"][0]["kind"] = "bars"
        p["tracks"][1]["kind"] = "points"
        p["style"].update(width_in=5, height_in=5, legend="none", background="transparent")
        p["text"]["footer_auto"] = False
        p["text"]["footer"] = ""
        r = cp.render(p, "png", "export")
        self.assertTrue(r["ok"], (r.get("error"), r.get("r_log")))


if __name__ == "__main__":
    unittest.main()
