"""QuantStudio runs in the qPCR library, per-well omit for every run type, and
the LightCycler path unchanged (synthetic data + the public demo pair only).

Run from python-sidecar/:  python -m pytest tests -q
(needs the engine's requirements; fastapi's TestClient needs httpx).
"""

import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SIDE = os.path.dirname(HERE)
sys.path.insert(0, SIDE)
sys.path.insert(0, HERE)

import numpy as np  # noqa: E402

from eds_synth import make_eds_bytes, make_platemap_text, standard_wells  # noqa: E402

try:
    from fastapi.testclient import TestClient
    import api_server
    import qpcr_library
    import r_bridge
except Exception:  # noqa: BLE001  (httpx missing)
    TestClient = None

DEMO = os.path.join(os.path.dirname(os.path.dirname(SIDE)), "sample-data", "qpcr")


def _files(*pairs):
    return [("files", (name, data if isinstance(data, bytes) else data.encode(), "application/octet-stream"))
            for name, data in pairs]


@unittest.skipIf(TestClient is None, "fastapi TestClient unavailable")
class LibraryTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="las-qpcr-test-")
        self.env = mock.patch.dict(os.environ, {"LAS_DATA_DIR": self.tmp})
        self.env.start()
        self.c = TestClient(api_server.app)

    def tearDown(self):
        self.env.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    # helpers
    def import_(self, *pairs):
        r = self.c.post("/api/qpcr/library/import", files=_files(*pairs))
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def import_qs(self, stem="run1", wells=None, **kw):
        wells = wells or standard_wells()
        return self.import_((f"{stem}_qpcr.eds", make_eds_bytes(wells, **kw)),
                            (f"{stem}_platemap.txt", make_platemap_text(wells)))

    def run_named(self, lib, name):
        return next(r for r in lib["runs"] if r["name"] == name)

    def post(self, path, body, status=200):
        r = self.c.post(path, json=body)
        self.assertEqual(r.status_code, status, r.text)
        return r.json()

    def db(self):
        return sqlite3.connect(os.path.join(self.tmp, "qpcr_library.sqlite3"))


class ImportQuantStudio(LibraryTestCase):
    def test_import_and_list_fields(self):
        res = self.import_qs()
        self.assertEqual(res["added"], ["run1"])
        self.assertEqual(res["errors"], [])
        self.assertTrue(any("Ct calculated by the app" in n for n in res["notes"]), res["notes"])
        run = self.run_named(res, "run1")
        self.assertEqual(run["source"], "quantstudio")
        self.assertEqual(run["instrument"], "QuantStudio")
        self.assertEqual(run["value_label"], "Ct")
        self.assertIs(run["has_curves"], True)
        self.assertEqual(run["n_cycles"], 40)
        self.assertEqual(run["n_omitted"], 0)
        self.assertEqual(run["settings_summary"], {"threshold_mode": "auto", "baseline_mode": "auto", "custom_genes": 0})
        self.assertEqual(run["ct_source"], "computed")
        self.assertEqual(run["n_wells"], 18)
        self.assertEqual(run["n_undetermined"], 6)              # GENE_B never amplifies
        self.assertEqual(run["genes"], ["GENE_A", "GENE_B", "REF"])
        cell = next(c for c in run["cells"] if c["gene"] == "REF" and c["sample"] == "S2")
        self.assertEqual(len(cell["cps"]), 3)
        self.assertGreater(run["n_flagged"], 0)                  # GENE_B wells: NOAMP / NO_MELT_PRODUCT

    def test_qc_shape(self):
        run = self.run_named(self.import_qs(), "run1")
        qc = self.post("/api/qpcr/library/qc", {"run_id": run["id"]})
        self.assertEqual(set(qc), {"run", "file_settings", "settings", "genes", "wells"})
        r = qc["run"]
        for k in ("id", "name", "instrument", "value_label", "n_cycles", "plate_rows", "plate_cols", "has_melt",
                  "ct_source", "algo_version"):
            self.assertIn(k, r)
        self.assertEqual((r["plate_rows"], r["plate_cols"], r["n_cycles"]), (8, 12, 40))
        self.assertEqual((r["ct_source"], r["algo_version"], r["value_label"]), ("computed", "qs-ct-1", "Ct"))
        self.assertIs(r["has_melt"], True)
        self.assertIs(qc["file_settings"]["smoothing"], True)    # shown, not applied
        self.assertIs(qc["settings"]["smoothing"], False)
        self.assertEqual(set(qc["settings"]), {"baseline_mode", "baseline_start", "baseline_end", "threshold_mode",
                                               "threshold", "smoothing", "keep_inconclusive", "late_ct", "genes"})
        g = next(g for g in qc["genes"] if g["gene"] == "REF")
        for k in ("gene", "threshold", "threshold_mode", "exp_lo", "exp_hi", "n_amp", "tm_ref", "flags", "baseline_mode"):
            self.assertIn(k, g)
        self.assertEqual(len(qc["wells"]), 18)
        w = next(w for w in qc["wells"] if w["well"] == "A1")
        self.assertEqual(set(w), {"well", "gene", "sample", "ct", "ct_raw", "amp_status", "baseline", "tm", "flags",
                                  "omitted", "highsd", "edited"})
        self.assertEqual(w["amp_status"], 1)
        self.assertEqual(len(w["baseline"]), 2)
        self.assertAlmostEqual(w["tm"][0][0], 82.0, delta=0.2)
        self.assertEqual(w["tm"][0][1], 1.0)
        self.assertIs(w["omitted"], False)
        self.assertIs(w["highsd"], False)

    def test_curves_reconstruct_drn_from_stored_baseline(self):
        run = self.run_named(self.import_qs(), "run1")
        qc = self.post("/api/qpcr/library/qc", {"run_id": run["id"]})
        cv = self.post("/api/qpcr/library/curves", {"run_id": run["id"], "genes": ["REF"], "kind": "both"})
        self.assertEqual(cv["cycles"], list(range(1, 41)))
        self.assertEqual(sorted(a["well"] for a in cv["amp"]), ["A1", "B1", "C1", "D1", "E1", "F1"])
        self.assertEqual(set(cv["thresholds"]), {"REF"})
        thr = cv["thresholds"]["REF"]
        ref = next(g for g in qc["genes"] if g["gene"] == "REF")
        self.assertAlmostEqual(thr, ref["threshold"])
        for a in cv["amp"]:
            ct = next(w["ct"] for w in qc["wells"] if w["well"] == a["well"])
            drn_at_ct = float(np.interp(ct, cv["cycles"], a["drn"]))
            self.assertAlmostEqual(drn_at_ct / thr, 1.0, delta=0.08)
            self.assertEqual(len(a["rn"]), 40)
        self.assertEqual(len(cv["melt"]), 6)
        m = cv["melt"][0]
        self.assertEqual(len(m["t"]), len(m["f"]))
        self.assertEqual(len(m["t"]), len(m["d"]))
        self.assertAlmostEqual(m["t"][int(np.argmax(m["d"]))], 82.0, delta=0.3)
        amp_only = self.post("/api/qpcr/library/curves", {"run_id": run["id"], "wells": ["A1"], "kind": "amp"})
        self.assertEqual([a["well"] for a in amp_only["amp"]], ["A1"])
        self.assertEqual(amp_only["melt"], [])

    def test_curves_for_one_gene_is_fast_on_384(self):
        wells = {}
        for i in range(384):
            name = f"{'ABCDEFGHIJKLMNOP'[i // 24]}{i % 24 + 1}"
            col = i % 24
            wells[name] = dict(gene=f"GENE_{col // 2:02d}", sample=f"S{i // 48 + 1}", ct0=18.0 + col * 0.5, tm=80.0 + col * 0.2)
        data = make_eds_bytes(wells, plate=(16, 24), melt_points=155)
        t0 = time.perf_counter()
        res = self.import_(("big.eds", data), ("big_platemap.txt", make_platemap_text(wells)))
        took = time.perf_counter() - t0
        self.assertEqual(res["added"], ["big"])
        self.assertLess(took, 5.0)
        run = self.run_named(res, "big")
        self.assertEqual(run["n_wells"], 384)
        t0 = time.perf_counter()
        cv = self.post("/api/qpcr/library/curves", {"run_id": run["id"], "genes": ["GENE_03"], "kind": "both"})
        self.assertLess(time.perf_counter() - t0, 1.0)
        self.assertEqual(len(cv["amp"]), 32)


class Reanalyse(LibraryTestCase):
    def test_manual_threshold_new_id_changed_cts(self):
        run = self.run_named(self.import_qs(), "run1")
        qc = self.post("/api/qpcr/library/qc", {"run_id": run["id"]})
        s = dict(qc["settings"], threshold_mode="fixed", threshold=1.0)
        dry = self.post("/api/qpcr/library/reanalyse", {"run_id": run["id"], "settings": s, "dry_run": True})
        self.assertEqual(set(dry), {"run", "file_settings", "settings", "genes", "wells"})
        self.assertEqual(dry["settings"]["threshold_mode"], "fixed")
        a1_old = next(w["ct"] for w in qc["wells"] if w["well"] == "A1")
        a1_dry = next(w["ct"] for w in dry["wells"] if w["well"] == "A1")
        self.assertGreater(a1_dry, a1_old + 0.5)
        # dry run saved nothing
        lib = self.c.get("/api/qpcr/library").json()
        self.assertEqual(self.run_named(lib, "run1")["id"], run["id"])
        res = self.post("/api/qpcr/library/reanalyse", {"run_id": run["id"], "settings": s, "dry_run": False})
        self.assertNotEqual(res["run_id"], run["id"])
        self.assertEqual(res["replaced"], ["run1"])
        new = self.run_named(res, "run1")
        self.assertEqual(new["id"], res["run_id"])
        self.assertEqual(new["settings_summary"]["threshold_mode"], "fixed")
        qc2 = self.post("/api/qpcr/library/qc", {"run_id": res["run_id"]})
        self.assertAlmostEqual(next(w["ct"] for w in qc2["wells"] if w["well"] == "A1"), a1_dry)
        self.assertEqual(new["added_at"], run["added_at"])
        # the old id is gone
        self.post("/api/qpcr/library/qc", {"run_id": run["id"]}, status=404)

    def test_same_settings_reproduce_the_import(self):
        run = self.run_named(self.import_qs(), "run1")
        qc = self.post("/api/qpcr/library/qc", {"run_id": run["id"]})
        dry = self.post("/api/qpcr/library/reanalyse", {"run_id": run["id"], "settings": qc["settings"], "dry_run": True})
        self.assertEqual([w["ct"] for w in dry["wells"]], [w["ct"] for w in qc["wells"]])
        self.assertEqual([w["flags"] for w in dry["wells"]], [w["flags"] for w in qc["wells"]])
        self.assertEqual(dry["genes"], qc["genes"])

    def test_bad_settings_are_refused(self):
        run = self.run_named(self.import_qs(), "run1")
        r = self.c.post("/api/qpcr/library/reanalyse", json={"run_id": run["id"], "settings": {"threshold": -1},
                                                             "dry_run": True})
        self.assertEqual(r.status_code, 400)
        self.assertIn("threshold", r.json()["detail"])
        r = self.c.post("/api/qpcr/library/reanalyse", json={"run_id": run["id"], "dry_run": True, "settings": {
            "baseline_mode": "fixed", "baseline_start": 3, "baseline_end": 60}})
        self.assertEqual(r.status_code, 400)
        self.assertIn("last cycle", r.json()["detail"])
        for bad, words in (({"genes": "notadict"}, "per-gene settings"),
                           ({"genes": {"REF": {"baseline_start": "x"}}}, "baseline start for REF must be a number")):
            r = self.c.post("/api/qpcr/library/reanalyse", json={"run_id": run["id"], "settings": bad, "dry_run": True})
            self.assertEqual(r.status_code, 400, r.text)
            self.assertIn(words, r.json()["detail"])

    def test_not_for_lightcycler_runs(self):
        lib = self.import_(("lc_qpcr.txt", open(os.path.join(DEMO, "demo_qpcr.txt"), "rb").read()),
                           ("lc_platemap.txt", open(os.path.join(DEMO, "demo_platemap.txt"), "rb").read()))
        run = self.run_named(lib, "lc")
        r = self.c.post("/api/qpcr/library/reanalyse", json={"run_id": run["id"], "settings": {}, "dry_run": True})
        self.assertEqual(r.status_code, 400)

    def test_reimport_replaces_and_keeps_custom_settings(self):
        run = self.run_named(self.import_qs(), "run1")
        s = {"threshold_mode": "fixed", "threshold": 0.5,
             "genes": {"GENE_A": {"baseline_mode": "fixed", "baseline_start": 3, "baseline_end": 12}}}
        new_id = self.post("/api/qpcr/library/reanalyse", {"run_id": run["id"], "settings": s})["run_id"]
        res = self.import_qs()
        self.assertEqual(res["replaced"], ["run1"])
        self.assertTrue(any("kept your analysis settings" in n for n in res["notes"]), res["notes"])
        run2 = self.run_named(res, "run1")
        self.assertNotIn(run2["id"], (run["id"], new_id))
        self.assertEqual(run2["settings_summary"], {"threshold_mode": "fixed", "baseline_mode": "auto", "custom_genes": 1})
        qc = self.post("/api/qpcr/library/qc", {"run_id": run2["id"]})
        self.assertEqual(qc["settings"]["genes"], s["genes"])
        with self.db() as con:
            for t in ("well_curves", "well_qc", "run_meta", "wells"):
                ids = {r[0] for r in con.execute(f"SELECT run_id FROM {t}")}
                self.assertEqual(ids, {run2["id"]}, t)
            self.assertEqual(con.execute("SELECT COUNT(*) FROM well_curves").fetchone()[0], 18)


class Vendor(LibraryTestCase):
    def test_vendor_ct_used_and_computed_kept(self):
        wells = standard_wells()
        vendor = {w: (None if v["gene"] == "GENE_B" else 10.0 + i) for i, (w, v) in enumerate(wells.items())}
        res = self.import_qs(wells=wells, vendor_ct=vendor)
        self.assertTrue(any("taken from the QuantStudio analysis" in n for n in res["notes"]), res["notes"])
        run = self.run_named(res, "run1")
        qc = self.post("/api/qpcr/library/qc", {"run_id": run["id"]})
        self.assertEqual(qc["run"]["ct_source"], "vendor")
        self.assertEqual(run["ct_source"], "vendor")             # the library list says so too (Overview table)
        a1 = next(w for w in qc["wells"] if w["well"] == "A1")
        self.assertEqual(a1["ct"], vendor["A1"])
        self.assertIsNotNone(a1["ct_raw"])
        self.assertNotAlmostEqual(a1["ct_raw"], vendor["A1"], places=1)
        self.assertIsNone(next(w for w in qc["wells"] if w["well"] == "A3")["ct"])
        # omit keeps the vendor values
        om = self.post("/api/qpcr/library/omit", {"run_id": run["id"], "wells": ["B1"], "omitted": True})
        qc2 = self.post("/api/qpcr/library/qc", {"run_id": om["run_id"]})
        self.assertEqual(qc2["run"]["ct_source"], "vendor")
        self.assertEqual(next(w for w in qc2["wells"] if w["well"] == "A1")["ct"], vendor["A1"])

    def test_unreadable_vendor_falls_back_with_note(self):
        res = self.import_qs(extra_members={"apldbio/sds/analysis_result.txt": b"garbage only\n"})
        self.assertEqual(res["added"], ["run1"])
        self.assertTrue(any("couldn't be read" in n and "calculated by the app" in n for n in res["notes"]), res["notes"])
        run = self.run_named(res, "run1")
        qc = self.post("/api/qpcr/library/qc", {"run_id": run["id"]})
        self.assertEqual(qc["run"]["ct_source"], "computed")


class Pairing(LibraryTestCase):
    def test_bare_eds_and_case_insensitive_suffix(self):
        w = standard_wells()
        res = self.import_(("plateA.EDS", make_eds_bytes(w)), ("plateA_platemap.txt", make_platemap_text(w)),
                           ("plateB_QPCR.eds", make_eds_bytes(w, seed=2)), ("plateB_PlateMap.TXT", make_platemap_text(w)))
        self.assertEqual(sorted(res["added"]), ["plateA", "plateB"])
        self.assertEqual(res["errors"], [])

    def test_txt_and_eds_with_same_stem(self):
        w = standard_wells()
        res = self.import_(("x_qpcr.eds", make_eds_bytes(w)),
                           ("x_qpcr.txt", open(os.path.join(DEMO, "demo_qpcr.txt"), "rb").read()),
                           ("x_platemap.txt", make_platemap_text(w)))
        self.assertEqual(res["added"], [])
        self.assertEqual(len(res["errors"]), 1)
        self.assertIn("both a LightCycler _qpcr.txt and a QuantStudio .eds", res["errors"][0])

    def test_eds_without_platemap(self):
        w = standard_wells()
        res = self.import_(("solo_qpcr.eds", make_eds_bytes(w)))
        self.assertEqual(res["added"], [])
        self.assertEqual(res["unpaired"], ["solo_qpcr.eds"])
        self.assertEqual(res["errors"], [])
        # ...unless the .eds itself names genes and samples
        res = self.import_(("named.eds", make_eds_bytes(w, placeholder=False)))
        self.assertEqual(res["added"], ["named"])
        self.assertTrue(any("taken from the .eds" in n for n in res["notes"]), res["notes"])
        self.assertEqual(self.run_named(res, "named")["genes"], ["GENE_A", "GENE_B", "REF"])

    def test_platemap_without_run(self):
        res = self.import_(("lonely_platemap.txt", make_platemap_text(standard_wells())))
        self.assertEqual(res["unpaired"], ["lonely_platemap.txt"])

    def test_platemap_wells_off_the_plate(self):
        w = standard_wells()
        pm = make_platemap_text(w) + "I1\tREF\tS1\n"
        res = self.import_(("p_qpcr.eds", make_eds_bytes(w)), ("p_platemap.txt", pm))
        self.assertEqual(res["added"], [])
        self.assertIn("aren't on this 96-well plate", res["errors"][0])

    def test_platemap_zero_padded_wells(self):
        w = standard_wells()
        pm = make_platemap_text(w).replace("A1\t", "A01\t")
        res = self.import_(("p_qpcr.eds", make_eds_bytes(w)), ("p_platemap.txt", pm))
        self.assertEqual(res["added"], ["p"])
        self.assertEqual(self.run_named(res, "p")["n_wells"], 18)

    def test_unsupported_variant_is_a_clear_error(self):
        w = standard_wells()
        res = self.import_(("v2_qpcr.eds", make_eds_bytes(w, dialect="json2")), ("v2_platemap.txt", make_platemap_text(w)))
        self.assertEqual(res["added"], [])
        self.assertIn("Design & Analysis 2", res["errors"][0])
        res = self.import_(("junk_qpcr.eds", b"not a zip"), ("junk_platemap.txt", make_platemap_text(w)))
        self.assertIn("not a zip", res["errors"][0])

    def test_manual_name_clash(self):
        self.post("/api/qpcr/library/manual", {"name": "run1", "records": [{"Well": "A1", "Sample": "S1", "Gene": "REF", "Cp": 20}]})
        res = self.import_qs()
        self.assertIn("manually entered plate", res["errors"][0])

    def test_lightcycler_and_quantstudio_replace_each_other(self):
        w = standard_wells()
        lc = (("run1_qpcr.txt", open(os.path.join(DEMO, "demo_qpcr.txt"), "rb").read()),
              ("run1_platemap.txt", open(os.path.join(DEMO, "demo_platemap.txt"), "rb").read()))
        self.import_(*lc)
        res = self.import_qs(wells=w)
        self.assertEqual(res["replaced"], ["run1"])
        self.assertTrue(any("replaced the LightCycler run" in n for n in res["notes"]))
        res = self.import_(*lc)
        self.assertEqual(res["replaced"], ["run1"])
        self.assertTrue(any("replaced the QuantStudio run" in n for n in res["notes"]))
        run = self.run_named(res, "run1")
        self.assertEqual((run["source"], run["value_label"], run["has_curves"]), ("lightcycler", "Cp", False))
        with self.db() as con:
            self.assertEqual(con.execute("SELECT COUNT(*) FROM well_curves").fetchone()[0], 0)


class Omit(LibraryTestCase):
    def _lc(self):
        lib = self.import_(("lc_qpcr.txt", open(os.path.join(DEMO, "demo_qpcr.txt"), "rb").read()),
                           ("lc_platemap.txt", open(os.path.join(DEMO, "demo_platemap.txt"), "rb").read()))
        return self.run_named(lib, "lc")

    def _analyze(self, rid):
        return self.post("/api/qpcr/analyze", {"run_ids": [rid], "reference_genes": ["GAPDH"],
                                               "target_genes": ["IL6", "MYC"], "control": "Ctrl",
                                               "experimental": ["Treat"]})

    def test_lightcycler_omit_and_back(self):
        run = self._lc()
        n0 = run["n_wells"]
        res = self.post("/api/qpcr/library/omit", {"run_id": run["id"], "wells": ["A1"], "omitted": True})
        self.assertNotEqual(res["run_id"], run["id"])
        new = self.run_named(res, "lc")
        self.assertEqual(new["id"], res["run_id"])
        self.assertEqual((new["n_omitted"], new["n_wells"]), (1, n0 - 1))
        qc = self.post("/api/qpcr/library/qc", {"run_id": new["id"]})
        self.assertIs(qc["run"]["has_curves"], False)
        self.assertEqual(qc["run"]["value_label"], "Cp")
        self.assertEqual(qc["run"]["instrument"], "LightCycler")
        self.assertEqual((qc["run"]["plate_rows"], qc["run"]["plate_cols"]), (8, 12))
        a1 = next(w for w in qc["wells"] if w["well"] == "A1")
        self.assertIs(a1["omitted"], True)
        self.assertEqual((a1["ct_raw"], a1["amp_status"], a1["baseline"], a1["tm"], a1["flags"]), (None, None, None, [], []))
        ana = self._analyze(new["id"])
        self.assertNotIn("A1", [r["Well"] for r in ana["analysis_data"]])
        # bring it back
        back = self.post("/api/qpcr/library/omit", {"run_id": new["id"], "wells": ["A1"], "omitted": False})
        run3 = self.run_named(back, "lc")
        self.assertEqual((run3["n_omitted"], run3["n_wells"]), (0, n0))
        self.assertEqual(self._analyze(run3["id"]), self._analyze(run3["id"]))
        self.assertIn("A1", [r["Well"] for r in self._analyze(run3["id"])["analysis_data"]])

    def test_omit_survives_reimport(self):
        run = self._lc()
        self.post("/api/qpcr/library/omit", {"run_id": run["id"], "wells": ["A2"], "omitted": True})
        res = self._lc_reimport()
        self.assertEqual(self.run_named(res, "lc")["n_omitted"], 1)
        self.assertTrue(any("kept 1 omitted well" in n for n in res["notes"]))

    def _lc_reimport(self):
        return self.import_(("lc_qpcr.txt", open(os.path.join(DEMO, "demo_qpcr.txt"), "rb").read()),
                            ("lc_platemap.txt", open(os.path.join(DEMO, "demo_platemap.txt"), "rb").read()))

    def test_manual_run_omit(self):
        lib = self.post("/api/qpcr/library/manual", {"name": "m", "records": [
            {"Well": "A1", "Sample": "S1", "Gene": "G", "Cp": 20.0}, {"Well": "A2", "Sample": "S1", "Gene": "G", "Cp": 21.0}]})
        run = self.run_named(lib, "m")
        res = self.post("/api/qpcr/library/omit", {"run_id": run["id"], "wells": ["a02"], "omitted": True})
        new = self.run_named(res, "m")
        self.assertEqual((new["source"], new["instrument"], new["n_omitted"]), ("manual", "Manual entry", 1))
        self.assertEqual(new["cells"][0]["cps"], [20.0])
        # saving the plate again keeps the omit
        lib = self.post("/api/qpcr/library/manual", {"name": "m", "records": [
            {"Well": "A1", "Sample": "S1", "Gene": "G", "Cp": 20.5}, {"Well": "A2", "Sample": "S1", "Gene": "G", "Cp": 21.0}]})
        self.assertEqual(self.run_named(lib, "m")["n_omitted"], 1)

    def test_quantstudio_omit_reanalyses(self):
        w = standard_wells()
        w["A2"] = dict(w["A2"], top=0.8)     # a weak curve that pulls GENE_A's threshold
        run = self.run_named(self.import_qs(wells=w), "run1")
        qc = self.post("/api/qpcr/library/qc", {"run_id": run["id"]})
        thr0 = next(g["threshold"] for g in qc["genes"] if g["gene"] == "GENE_A")
        res = self.post("/api/qpcr/library/omit", {"run_id": run["id"], "wells": ["A2"], "omitted": True})
        new = self.run_named(res, "run1")
        self.assertEqual(new["n_omitted"], 1)
        qc2 = self.post("/api/qpcr/library/qc", {"run_id": res["run_id"]})
        self.assertTrue(next(w for w in qc2["wells"] if w["well"] == "A2")["omitted"])
        g = next(g for g in qc2["genes"] if g["gene"] == "GENE_A")
        self.assertEqual(g["n_amp"], 5)
        self.assertNotAlmostEqual(g["threshold"], thr0, places=4)
        cv = self.post("/api/qpcr/library/curves", {"run_id": res["run_id"], "wells": ["A2"], "kind": "amp"})
        self.assertEqual(len(cv["amp"]), 1)                       # omitted wells still have curves

    def test_highsd(self):
        w = standard_wells()
        w["B1"] = dict(w["B1"], ct0=21.0)                         # one replicate 3 cycles late
        run = self.run_named(self.import_qs(wells=w), "run1")
        qc = self.post("/api/qpcr/library/qc", {"run_id": run["id"]})
        hs = {x["well"] for x in qc["wells"] if x["highsd"]}
        self.assertEqual(hs, {"A1", "B1", "C1"})
        res = self.post("/api/qpcr/library/omit", {"run_id": run["id"], "wells": ["B1"], "omitted": True})
        qc2 = self.post("/api/qpcr/library/qc", {"run_id": res["run_id"]})
        self.assertEqual({x["well"] for x in qc2["wells"] if x["highsd"]}, set())

    def test_unknown_wells_and_runs(self):
        run = self._lc()
        r = self.c.post("/api/qpcr/library/omit", json={"run_id": run["id"], "wells": ["Z99"], "omitted": True})
        self.assertEqual(r.status_code, 400)
        r = self.c.post("/api/qpcr/library/omit", json={"run_id": 99999, "wells": ["A1"], "omitted": True})
        self.assertEqual(r.status_code, 404)
        r = self.c.post("/api/qpcr/library/qc", json={"run_id": 99999})
        self.assertEqual(r.status_code, 404)

    def test_cp_plot_draws_omitted_wells_grey_and_value_label(self):
        run = self._lc()
        res = self.post("/api/qpcr/library/omit", {"run_id": run["id"], "wells": ["A1"], "omitted": True})
        seen = []
        with mock.patch.object(r_bridge, "run_r", lambda req: seen.append(req) or {"success": True, "plots": []}):
            self.post("/api/qpcr/plot-cp", {"run_ids": [res["run_id"]], "gene_order": ["GAPDH", "IL6", "MYC"],
                                            "sample_order": ["Ctrl", "Treat"], "value_label": "Ct"})
        code, csv = seen[0].code, seen[0].data_csv
        self.assertIn('y="Ct"', code)
        self.assertIn('title="Raw Ct values"', code)
        self.assertIn('sprintf("Ct %g"', code)
        self.assertIn("Grey diamonds: wells you omitted", code)
        self.assertIn("om", csv.splitlines()[0].split(","))
        self.assertEqual(sum(1 for line in csv.splitlines()[1:] if line.split(",")[csv.splitlines()[0].split(",").index("om")] == "1"), 1)


class Migration(LibraryTestCase):
    def test_version_0_database_migrates_and_keeps_runs(self):
        path = os.path.join(self.tmp, "qpcr_library.sqlite3")
        con = sqlite3.connect(path)
        con.executescript("""
            CREATE TABLE runs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, source TEXT NOT NULL, added_at TEXT NOT NULL);
            CREATE TABLE wells (run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE, well TEXT, sample TEXT NOT NULL, gene TEXT NOT NULL, cp REAL);
            CREATE INDEX wells_run ON wells(run_id);
            INSERT INTO runs (name, source, added_at) VALUES ('old', 'lightcycler', '2025-01-01T00:00:00');
            INSERT INTO wells VALUES (1, 'A1', 'S1', 'REF', 20.0), (1, 'A2', 'S1', 'REF', NULL);
        """)
        con.commit()
        con.close()
        lib = self.c.get("/api/qpcr/library").json()
        run = self.run_named(lib, "old")
        self.assertEqual((run["n_wells"], run["n_undetermined"], run["instrument"], run["value_label"]),
                         (2, 1, "LightCycler", "Cp"))
        self.assertEqual((run["has_curves"], run["n_omitted"], run["n_flagged"], run["settings_summary"], run["ct_source"]),
                         (False, 0, 0, None, None))
        with self.db() as con:
            self.assertEqual(con.execute("PRAGMA user_version").fetchone()[0], qpcr_library.SCHEMA_VERSION)
            self.assertIn("omitted", {r[1] for r in con.execute("PRAGMA table_info(wells)")})
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            self.assertTrue({"run_meta", "well_qc", "well_curves", "well_edits", "experiments", "experiment_runs"} <= tables)
        # migrating twice is harmless
        with self.db() as con:
            qpcr_library._migrate(con)
        self.assertEqual(self.c.get("/api/qpcr/library").json()["runs"][0]["n_wells"], 2)

    def test_delete_cascades(self):
        run = self.run_named(self.import_qs(), "run1")
        self.post("/api/qpcr/library/delete", {"run_id": run["id"]})
        with self.db() as con:
            for t in ("runs", "wells", "run_meta", "well_qc", "well_curves"):
                self.assertEqual(con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0], 0, t)


class LightCyclerUnchanged(LibraryTestCase):
    """The demo pair imports and analyses exactly as before QuantStudio support
    (golden output recorded from that version)."""

    def test_demo_pair_golden(self):
        golden = json.load(open(os.path.join(HERE, "data", "qpcr_lc_demo_golden.json")))
        pair = (("demo_qpcr.txt", open(os.path.join(DEMO, "demo_qpcr.txt"), "rb").read()),
                ("demo_platemap.txt", open(os.path.join(DEMO, "demo_platemap.txt"), "rb").read()))
        res = self.import_(*pair)
        self.assertEqual((res["added"], res["unpaired"], res["errors"], res["notes"]), (["demo"], [], [], []))
        res = self.import_(*pair)
        self.assertEqual(res["replaced"], ["demo"])
        lib = self.c.get("/api/qpcr/library").json()
        keep = ("name", "source", "n_wells", "n_undetermined", "genes", "samples", "cells")
        self.assertEqual([{k: r[k] for k in keep} for r in lib["runs"]], golden["library"])
        run = lib["runs"][0]
        got = []
        for bo in (False, True):
            for cp_max in (None, 35.0, 20.5):
                got.append(self.post("/api/qpcr/analyze", {
                    "run_ids": [run["id"]], "reference_genes": ["GAPDH"],
                    "target_genes": [g for g in run["genes"] if g != "GAPDH"], "control": run["samples"][0],
                    "experimental": run["samples"][1:], "best_of_three": bo, "cp_max": cp_max}))
        self.assertEqual(json.loads(json.dumps(got)), golden["analyze"])


if __name__ == "__main__":
    unittest.main()
