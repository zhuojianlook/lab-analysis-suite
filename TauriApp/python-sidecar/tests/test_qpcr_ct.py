"""Ct / melt analysis of QuantStudio curves (synthetic data only).

Run from python-sidecar/:  python -m pytest tests -q
"""

import math
import os
import sys
import unittest

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import qpcr_ct as qc  # noqa: E402
import qpcr_eds as qe  # noqa: E402
from eds_synth import make_eds_bytes, standard_wells  # noqa: E402

TOP, S = 4.0, 1.6     # eds_synth sigmoid plateau and steepness


def analytic_ct(c0: float, thr: float) -> float:
    return c0 + S * math.log(thr / (TOP - thr))


def analyse(wells, settings=None, omitted=(), **kw):
    run = qe.read_eds(make_eds_bytes(wells, **kw))
    layout = {w: (v["gene"], v["sample"]) for w, v in wells.items() if v.get("gene")}
    curves = {"wells": run.wells, "amp_reporter": run.amp_reporter, "amp_passive": run.amp_passive,
              "melt_temp": run.melt_temp, "melt_reporter": run.melt_reporter}
    res, genes = qc.analyse_run(curves, layout, settings or qc.CtSettings(), omitted=omitted)
    return {r.well: r for r in res}, {g.gene: g for g in genes}


def block(gene, sample, rows, col, **w):
    return {f"{r}{col}": dict(gene=gene, sample=sample, **w) for r in rows}


class DeltaCt(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.res, cls.genes = analyse(standard_wells())

    def test_delta_ct_between_samples(self):
        for col, gene in ((1, "REF"), (2, "GENE_A")):
            s1 = np.mean([self.res[f"{r}{col}"].ct for r in "ABC"])
            s2 = np.mean([self.res[f"{r}{col}"].ct for r in "DEF"])
            self.assertAlmostEqual(s2 - s1, 2.0, delta=0.1, msg=gene)

    def test_auto_threshold_in_exponential_region(self):
        g = self.genes["REF"]
        self.assertEqual(g.threshold_mode, "auto")
        self.assertTrue(g.exp_lo < g.threshold < g.exp_hi)
        self.assertAlmostEqual(g.threshold, math.sqrt(g.exp_lo * g.exp_hi))
        self.assertEqual(g.n_amp, 6)
        self.assertEqual(g.flags, [])

    def test_no_amplification_gene(self):
        g = self.genes["GENE_B"]
        self.assertIsNone(g.threshold)
        self.assertIn("THOLDFAIL", g.flags)
        for r in "ABCDEF":
            w = self.res[f"{r}3"]
            self.assertIsNone(w.ct)
            self.assertIn("NOAMP", w.flags)
            self.assertEqual(w.amp_status, -1)

    def test_melt_tm(self):
        for r in "ABCDEF":
            self.assertAlmostEqual(self.res[f"{r}1"].tm[0], 82.0, delta=0.2)
            self.assertAlmostEqual(self.res[f"{r}2"].tm[0], 85.0, delta=0.2)
        self.assertAlmostEqual(self.genes["REF"].tm_ref, 82.0, delta=0.2)
        self.assertIn("NO_MELT_PRODUCT", self.res["A3"].flags)


class Threshold(unittest.TestCase):
    def test_fixed_threshold_matches_analytic(self):
        w = block("REF", "S1", "ABC", 1, ct0=20.0, tm=82.0)
        s = qc.CtSettings(threshold_mode="fixed", threshold=0.3)
        res, genes = analyse(w, s)
        self.assertEqual(genes["REF"].threshold, 0.3)
        self.assertEqual(genes["REF"].threshold_mode, "fixed")
        self.assertIsNotNone(genes["REF"].threshold_auto)
        for r in "ABC":
            self.assertAlmostEqual(res[f"{r}1"].ct, analytic_ct(20.0, 0.3), delta=0.15)

    def test_omitted_wells_left_out_of_threshold(self):
        w = block("REF", "S1", "ABC", 1, ct0=20.0, tm=82.0)
        w.update(block("REF", "S2", "DE", 1, ct0=24.0, tm=82.0, top=1.0))   # weak plateau: lower upper bound
        _r, g_all = analyse(w)
        res, g_om = analyse(w, omitted=["D1", "E1"])
        self.assertNotAlmostEqual(g_all["REF"].threshold, g_om["REF"].threshold, places=4)
        self.assertEqual(g_om["REF"].n_amp, 3)
        self.assertIsNotNone(res["D1"].ct)            # still computed for display

    def test_per_gene_override_only_that_gene(self):
        w = block("REF", "S1", "ABC", 1, ct0=20.0, tm=82.0)
        w.update(block("GENE_A", "S1", "ABC", 2, ct0=22.0, tm=85.0))
        s = qc.CtSettings.from_json({"genes": {"GENE_A": {"threshold_mode": "fixed", "threshold": 0.5}}})
        res, genes = analyse(w, s)
        base_res, base_genes = analyse(w)
        self.assertEqual(genes["GENE_A"].threshold, 0.5)
        self.assertAlmostEqual(genes["REF"].threshold, base_genes["REF"].threshold)
        self.assertAlmostEqual(res["A1"].ct, base_res["A1"].ct)
        self.assertNotAlmostEqual(res["A2"].ct, base_res["A2"].ct, places=2)
        self.assertAlmostEqual(res["A2"].ct, analytic_ct(22.0, 0.5), delta=0.15)


class Baseline(unittest.TestCase):
    def test_early_amplifier_auto_vs_fixed_baseline(self):
        w = block("REF", "S1", "ABC", 1, ct0=15.0, tm=82.0)      # rises inside cycles 3-15
        w.update(block("REF", "S2", "DEF", 1, ct0=24.0, tm=82.0))
        thr = 0.2
        auto, _ = analyse(w, qc.CtSettings(threshold_mode="fixed", threshold=thr))
        fixed, _ = analyse(w, qc.CtSettings(threshold_mode="fixed", threshold=thr, baseline_mode="fixed",
                                            baseline_start=3, baseline_end=15))
        want = analytic_ct(15.0, thr)
        for r in "ABC":
            a = auto[f"{r}1"]
            self.assertLess(a.baseline[1], want - 1)              # baseline ends before the rise
            self.assertAlmostEqual(a.ct, want, delta=0.2)
            self.assertGreater(a.ct, 5)
            f = fixed[f"{r}1"]
            self.assertEqual(f.baseline, (3, 15))
            self.assertTrue(f.ct is None or abs(f.ct - want) > 0.3)   # the regression the auto baseline fixes

    def test_blshort_for_very_early_curve(self):
        w = block("REF", "S1", "AB", 1, ct0=10.0, tm=82.0)
        res, _ = analyse(w)
        self.assertIn("BLSHORT", res["A1"].flags)


class WellFlags(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        w = block("REF", "S1", "ABCD", 1, ct0=20.0, tm=82.0)
        w["E1"] = dict(gene="REF", sample="S2")                                  # flat
        w["F1"] = dict(gene="REF", sample="S2", ct0=20.0, tm=82.0, rox=400.0)    # empty well
        w["G1"] = dict(gene="REF", sample="S2", ct0=21.0, tm=82.0, rox_step=(16, 1.3))   # ROX jump at its Ct
        w["H1"] = dict(gene="REF", sample="S2", drift=0.05, tm=82.0)            # linear drifter
        w["A2"] = dict(gene="REF", sample="S3", ct0=41.0, tm=82.0)              # late
        w["B2"] = dict(gene="REF", sample="S3", ct0=23.0, tm=82.0, tm2=75.0, h2=15000.0)   # primer-dimer
        w["C2"] = dict(gene="REF", sample="S3", ct0=24.0, tm=84.5)              # shifted product
        w["D2"] = dict(gene="REF", sample="S3", ct0=24.0)                       # no product
        w["E2"] = dict(gene="REF", sample="S3", ct0=20.0, tm=82.0, rox=40000.0)  # low ROX, still fine
        cls.w = w
        cls.res, cls.genes = analyse(w)

    def test_flat_well(self):
        r = self.res["E1"]
        self.assertIsNone(r.ct)
        self.assertIn("NOAMP", r.flags)
        self.assertEqual(r.amp_status, -1)

    def test_empty_well_nosignal_without_melt_flags(self):
        r = self.res["F1"]
        self.assertIn("NOSIGNAL", r.flags)
        self.assertIn("PRFLOW", r.flags)
        self.assertIsNone(r.ct)
        self.assertEqual(r.amp_status, -1)
        self.assertEqual(r.tm, [])
        for f in ("MTP", "NO_MELT_PRODUCT", "TM_SHIFT", "LOW_TM_PEAK"):
            self.assertNotIn(f, r.flags)

    def test_rox_step_near_ct(self):
        self.assertIn("PRFDROP", self.res["G1"].flags)
        self.assertIsNotNone(self.res["G1"].ct)
        self.assertNotIn("PRFDROP", self.res["A1"].flags)

    def test_linear_drifter_is_inconclusive(self):
        r = self.res["H1"]
        self.assertEqual(r.amp_status, 0)
        self.assertIsNone(r.ct)
        self.assertIsNotNone(r.ct_raw)
        self.assertIn("NOAMP", r.flags)
        res, _ = analyse(self.w, qc.CtSettings(keep_inconclusive=True))
        self.assertAlmostEqual(res["H1"].ct, r.ct_raw)
        self.assertEqual(res["H1"].amp_status, 0)

    def test_late_ct(self):
        r = self.res["A2"]
        self.assertGreater(r.ct, 35)
        self.assertIn("LATE_CT", r.flags)
        res, _ = analyse(self.w, qc.CtSettings(late_ct=38.0))
        self.assertNotIn("LATE_CT", res["A2"].flags)

    def test_melt_flags(self):
        self.assertIn("MTP", self.res["B2"].flags)
        self.assertIn("LOW_TM_PEAK", self.res["B2"].flags)
        self.assertEqual(len(self.res["B2"].tm), 2)
        self.assertAlmostEqual(self.res["B2"].tm[0], 82.0, delta=0.3)
        self.assertIn("TM_SHIFT", self.res["C2"].flags)
        self.assertAlmostEqual(self.res["C2"].tm[0], 84.5, delta=0.2)
        self.assertIn("NO_MELT_PRODUCT", self.res["D2"].flags)
        self.assertEqual(self.res["D2"].tm, [])
        for wname in ("A1", "B1", "C1", "D1"):
            self.assertEqual([f for f in self.res[wname].flags], [], wname)

    def test_low_rox_flag_only(self):
        r = self.res["E2"]
        self.assertIn("PRFLOW", r.flags)
        self.assertNotIn("NOSIGNAL", r.flags)
        self.assertAlmostEqual(r.ct, self.res["A1"].ct, delta=0.2)
        self.assertEqual(r.amp_status, 1)


class Settings(unittest.TestCase):
    def test_default_settings_follow_file_flags(self):
        s = qc.default_settings({"auto_threshold": True, "threshold": 0.2, "auto_baseline": True,
                                 "baseline": [3, 15], "smoothing": True})
        self.assertEqual((s.threshold_mode, s.baseline_mode, s.smoothing), ("auto", "auto", False))
        s = qc.default_settings({"auto_threshold": False, "threshold": 0.35, "auto_baseline": False,
                                 "baseline": [4, 12], "smoothing": True})
        self.assertEqual((s.threshold_mode, s.threshold), ("fixed", 0.35))
        self.assertEqual((s.baseline_mode, s.baseline_start, s.baseline_end), ("fixed", 4, 12))
        self.assertFalse(s.smoothing)
        self.assertEqual(qc.default_settings({}).to_json(), qc.CtSettings().to_json())

    def test_json_round_trip(self):
        d = {"baseline_mode": "fixed", "baseline_start": 2, "baseline_end": 10, "threshold_mode": "fixed",
             "threshold": 0.25, "smoothing": True, "keep_inconclusive": True, "late_ct": 36.0,
             "genes": {"GENE_A": {"threshold_mode": "fixed", "threshold": 0.4}}}
        s = qc.CtSettings.from_json(d)
        self.assertEqual(s.to_json(), d)
        self.assertEqual(s.for_gene("GENE_A").threshold, 0.4)
        self.assertEqual(s.for_gene("REF").threshold, 0.25)
        self.assertEqual(qc.CtSettings.from_json({**d, "extra": 1}).to_json(), d)   # unknown keys ignored

    def test_invalid_settings(self):
        for bad in ({"baseline_mode": "sometimes"}, {"threshold": 0}, {"threshold": -1},
                    {"baseline_start": 0}, {"baseline_start": 10, "baseline_end": 9},
                    {"threshold": "x"}, {"genes": {"G": {"threshold": 0}}}):
            with self.assertRaises(ValueError, msg=str(bad)):
                qc.CtSettings.from_json(bad)

    def test_invalid_settings_have_plain_messages(self):
        cases = [({"genes": "notadict"}, "per-gene settings"),
                 ({"genes": ["REF"]}, "per-gene settings"),
                 ({"genes": {"REF": "fixed"}}, "settings for REF"),
                 ({"genes": {"REF": {"baseline_start": "x"}}}, "baseline start for REF must be a number"),
                 ({"genes": {"REF": {"baseline_end": [1]}}}, "baseline end for REF must be a number"),
                 ({"genes": {"REF": {"threshold": "high"}}}, "threshold for REF must be a number"),
                 ({"baseline_start": float("inf")}, "baseline start must be a number"),
                 ({"genes": {"REF": {"baseline_end": float("inf")}}}, "baseline end for REF must be a number"),
                 ({"smoothing": "maybe"}, "smoothing must be on or off"),
                 ({"keep_inconclusive": 2}, "keep inconclusive must be on or off")]
        for bad, words in cases:
            with self.assertRaises(ValueError, msg=str(bad)) as cm:
                qc.CtSettings.from_json(bad)
            self.assertIn(words, str(cm.exception))
            self.assertNotIn("invalid literal", str(cm.exception))

    def test_yes_no_settings_parse_strictly(self):
        self.assertFalse(qc.CtSettings.from_json({"smoothing": "false"}).smoothing)   # bool("false") was True
        self.assertTrue(qc.CtSettings.from_json({"smoothing": "true"}).smoothing)
        self.assertTrue(qc.CtSettings.from_json({"keep_inconclusive": 1}).keep_inconclusive)
        self.assertFalse(qc.CtSettings.from_json({"keep_inconclusive": False}).keep_inconclusive)
        self.assertEqual(qc.CtSettings.from_json({"genes": None}).genes, {})
        self.assertEqual(qc.CtSettings.from_json({"genes": {"REF": None}}).genes, {})

    def test_smoothing_changes_ct_slightly(self):
        w = block("REF", "S1", "ABC", 1, ct0=20.0, tm=82.0)
        a, _ = analyse(w, qc.CtSettings(threshold_mode="fixed", threshold=0.3))
        b, _ = analyse(w, qc.CtSettings(threshold_mode="fixed", threshold=0.3, smoothing=True))
        self.assertLess(abs(a["A1"].ct - b["A1"].ct), 0.3)


class Building(unittest.TestCase):
    def test_ct_crossing_last_upward(self):
        c = np.arange(1, 11)
        drn = np.array([0.5, 0.1, 0.05, 0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 3.5])   # early noise above threshold
        ct = qc.ct_crossing(c, drn, 0.3)
        self.assertTrue(5 < ct < 6)
        self.assertIsNone(qc.ct_crossing(c, drn * 0.05, 0.3))

    def test_melt_derivative_grid(self):
        T = np.linspace(60, 95, 150)
        F = 1 / (1 + np.exp((T - 80) / 0.8))
        g, f, d = qc.melt_derivative(T, F)
        self.assertAlmostEqual(g[1] - g[0], 0.1, places=6)
        self.assertEqual(len(g), len(f))
        self.assertAlmostEqual(float(g[np.argmax(d)]), 80.0, delta=0.15)


if __name__ == "__main__":
    unittest.main()
