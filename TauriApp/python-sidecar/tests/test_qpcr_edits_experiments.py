"""Hand edits of single wells, experiments (groups of runs), and the bracket
stacking for "All pairs" — synthetic data only.

Run from python-sidecar/:  python -m pytest tests -q
"""

import os
import shutil
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SIDE = os.path.dirname(HERE)
sys.path.insert(0, SIDE)
sys.path.insert(0, HERE)

from eds_synth import make_eds_bytes, make_platemap_text, standard_wells  # noqa: E402

try:
    from fastapi.testclient import TestClient
    import api_server
    import qpcr_library
except Exception:  # noqa: BLE001  (httpx missing)
    TestClient = None

import qpcr  # noqa: E402


def lc_pair(stem="plate1", samples=("Ctrl", "Trt"), genes=("REF", "GENE_A"), cp=None):
    """A LightCycler *_qpcr.txt + plate map, 3 replicates per gene x sample."""
    q = ["Experiment: synthetic", "Include\tColor\tPos\tName\tCp\tConcentration\tStandard\tStatus"]
    p = ["Cell Position\tGene\tSample"]
    i = 0
    for g in genes:
        for s in samples:
            for r in range(3):
                w = f"{'ABCDEFGH'[i // 12]}{i % 12 + 1}"
                i += 1
                v = (cp or {}).get((g, s), 20.0 if g == "REF" else 25.0) + 0.1 * r
                q.append(f"1\t255\t{w}\t{g}_{s}\t{v:.2f}\t\t\tok")
                p.append(f"{w}\t{g}\t{s}")
    return [(f"{stem}_qpcr.txt", "\n".join(q) + "\n"), (f"{stem}_platemap.txt", "\n".join(p) + "\n")]


@unittest.skipIf(TestClient is None, "fastapi TestClient unavailable")
class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="las-qpcr-edit-")
        self.env = mock.patch.dict(os.environ, {"LAS_DATA_DIR": self.tmp})
        self.env.start()
        self.c = TestClient(api_server.app)

    def tearDown(self):
        self.env.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def import_(self, pairs):
        files = [("files", (n, d if isinstance(d, bytes) else d.encode(), "application/octet-stream")) for n, d in pairs]
        r = self.c.post("/api/qpcr/library/import", files=files)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def post(self, path, body, status=200):
        r = self.c.post(path, json=body)
        self.assertEqual(r.status_code, status, r.text)
        return r.json()

    def run_named(self, lib, name):
        return next(r for r in lib["runs"] if r["name"] == name)

    def table(self, run_id):
        return {r["key"]: r for r in self.post("/api/qpcr/library/table", {"run_id": run_id})["rows"]}


class HandEdits(Case):
    def test_rename_a_sample_well_shows_edited_and_original(self):
        run = self.run_named(self.import_(lc_pair()), "plate1")
        res = self.post("/api/qpcr/library/edit", {"run_id": run["id"], "changes": [{"key": "A1", "sample": "Ctlr"}]})
        new = self.run_named(res, "plate1")
        self.assertNotEqual(new["id"], run["id"])          # analyses of the old id go stale
        self.assertEqual(res["run_id"], new["id"])
        self.assertEqual(new["n_edited"], 1)
        self.assertIn("Ctlr", new["samples"])
        t = self.table(new["id"])
        self.assertEqual(t["A1"]["sample"], "Ctlr")
        self.assertEqual(t["A1"]["orig"]["sample"], "Ctrl")
        self.assertEqual(t["A1"]["edited"], ["sample"])
        self.assertEqual(t["A2"]["edited"], [])
        recs = qpcr_library.load_records([new["id"]])[0]["records"]
        self.assertEqual(next(r for r in recs if r["Well"] == "A1")["Sample"], "Ctlr")

    def test_fixing_a_typo_merges_into_the_matching_sample(self):
        pairs = lc_pair(samples=("Ctrl", "Trt", "Trtt"))
        run = self.run_named(self.import_(pairs), "plate1")
        self.assertEqual(run["samples"], ["Ctrl", "Trt", "Trtt"])
        typo = [k for k, r in self.table(run["id"]).items() if r["sample"] == "Trtt"]
        res = self.post("/api/qpcr/library/edit", {"run_id": run["id"],
                                                   "changes": [{"key": k, "sample": "Trt"} for k in typo]})
        new = self.run_named(res, "plate1")
        self.assertEqual(new["samples"], ["Ctrl", "Trt"])
        cell = next(c for c in new["cells"] if c["gene"] == "GENE_A" and c["sample"] == "Trt")
        self.assertEqual(len(cell["cps"]), 6)

    def test_values_edit_revert_and_bad_input(self):
        run = self.run_named(self.import_(lc_pair()), "plate1")
        res = self.post("/api/qpcr/library/edit", {"run_id": run["id"], "changes": [
            {"key": "A1", "cp": "21.5"}, {"key": "A2", "cp": None}, {"key": "A3", "gene": " REF2 "}]})
        rid = res["run_id"]
        t = self.table(rid)
        self.assertEqual(t["A1"]["cp"], 21.5)
        self.assertEqual(t["A1"]["edited"], ["cp"])
        self.assertIsNone(t["A2"]["cp"])                      # undetermined by hand
        self.assertAlmostEqual(t["A2"]["orig"]["cp"], 20.1, places=3)
        self.assertEqual(t["A3"]["gene"], "REF2")             # trimmed
        self.assertEqual(self.run_named(res, "plate1")["n_undetermined"], 1)
        # giving a well its file value back reverts that field
        res = self.post("/api/qpcr/library/edit", {"run_id": rid, "changes": [{"key": "A1", "cp": 20.0}]})
        rid = res["run_id"]
        self.assertEqual(self.table(rid)["A1"]["edited"], [])
        # revert one well, then all
        res = self.post("/api/qpcr/library/revert", {"run_id": rid, "keys": ["A2"]})
        rid = res["run_id"]
        t = self.table(rid)
        self.assertEqual((t["A2"]["edited"], t["A3"]["edited"]), ([], ["gene"]))
        res = self.post("/api/qpcr/library/revert", {"run_id": rid})
        self.assertEqual(self.run_named(res, "plate1")["n_edited"], 0)
        rid = res["run_id"]
        for bad in ({"key": "A1", "cp": "abc"}, {"key": "A1", "cp": 150}, {"key": "A1", "sample": "  "},
                    {"key": "Z99", "sample": "x"}):
            self.post("/api/qpcr/library/edit", {"run_id": rid, "changes": [bad]}, status=400)
        self.post("/api/qpcr/library/edit", {"run_id": run["id"], "changes": [{"key": "A1", "cp": 1}]}, status=409)

    def test_edits_survive_reimport_unless_the_file_now_agrees(self):
        run = self.run_named(self.import_(lc_pair()), "plate1")
        self.post("/api/qpcr/library/edit", {"run_id": run["id"], "changes": [
            {"key": "A1", "sample": "Fixed"}, {"key": "A7", "cp": 30.0}]})
        # the corrected file: A7 now says 30, A1 still "Ctrl"
        pairs = lc_pair()
        q = pairs[0][1].replace("\tA7\tGENE_A_Ctrl\t25.00", "\tA7\tGENE_A_Ctrl\t30.00")
        self.assertNotEqual(q, pairs[0][1])
        res = self.import_([(pairs[0][0], q), pairs[1]])
        self.assertEqual(res["replaced"], ["plate1"])
        self.assertTrue(any("kept 1 hand-edited well" in n for n in res["notes"]), res["notes"])
        t = self.table(self.run_named(res, "plate1")["id"])
        self.assertEqual(t["A1"]["edited"], ["sample"])
        self.assertEqual(t["A7"]["edited"], [])

    def test_quantstudio_edits_survive_omit_and_reanalysis(self):
        wells = standard_wells()
        res = self.import_([("qs_qpcr.eds", make_eds_bytes(wells)), ("qs_platemap.txt", make_platemap_text(wells))])
        run = self.run_named(res, "qs")
        res = self.post("/api/qpcr/library/edit", {"run_id": run["id"], "changes": [{"key": "A1", "sample": "Renamed"}]})
        rid = res["run_id"]
        res = self.post("/api/qpcr/library/omit", {"run_id": rid, "wells": ["A2"], "omitted": True})
        rid = res["run_id"]
        qc = self.post("/api/qpcr/library/reanalyse", {"run_id": rid, "settings": {}})
        rid = qc["run_id"]
        self.assertEqual(self.table(rid)["A1"]["sample"], "Renamed")
        self.assertIn("Renamed", self.run_named(qc, "qs")["samples"])
        qcw = {w["well"]: w for w in self.post("/api/qpcr/library/qc", {"run_id": rid})["wells"]}
        self.assertEqual((qcw["A1"]["sample"], qcw["A1"]["edited"]), ("Renamed", True))   # as the analysis sees it
        self.assertEqual(self.table(rid)["A1"]["orig"]["sample"], "S1")

    def test_quantstudio_gene_fix_regroups_the_wells_and_qc_shows_the_edits(self):
        wells = standard_wells()
        for w in ("A1", "B1", "C1"):          # S1's REF wells mislabelled in the plate map
            wells[w] = dict(wells[w], gene="REFF")
        res = self.import_([("qs_qpcr.eds", make_eds_bytes(wells)), ("qs_platemap.txt", make_platemap_text(wells))])
        rid = self.run_named(res, "qs")["id"]
        genes0 = {g["gene"] for g in self.post("/api/qpcr/library/qc", {"run_id": rid})["genes"]}
        self.assertIn("REFF", genes0)
        res = self.post("/api/qpcr/library/edit", {"run_id": rid, "changes": [{"key": k, "gene": "REF"} for k in ("A1", "B1", "C1")]})
        rid = res["run_id"]
        qc = self.post("/api/qpcr/library/qc", {"run_id": rid})
        self.assertNotIn("REFF", {g["gene"] for g in qc["genes"]})       # thresholds worked out with REF
        w = {x["well"]: x for x in qc["wells"]}
        self.assertEqual((w["A1"]["gene"], w["A1"]["edited"]), ("REF", True))
        t = self.table(rid)
        self.assertEqual((t["A1"]["orig"]["gene"], t["A1"]["edited"]), ("REFF", ["gene"]))   # the file's name is kept
        # putting it back regroups again
        res = self.post("/api/qpcr/library/revert", {"run_id": rid})
        self.assertIn("REFF", {g["gene"] for g in self.post("/api/qpcr/library/qc", {"run_id": res["run_id"]})["genes"]})

    def test_renamed_manual_plate_keeps_its_own_edits_not_the_overwritten_ones(self):
        recs = [{"Well": "A1", "Sample": "a", "Gene": "G", "Cp": 20}, {"Well": "A2", "Sample": "b", "Gene": "G", "Cp": 21}]
        lib = self.post("/api/qpcr/library/manual", {"name": "P1", "records": recs})
        self.post("/api/qpcr/library/edit", {"run_id": self.run_named(lib, "P1")["id"], "changes": [{"key": "A1", "sample": "FIXED"}]})
        lib = self.post("/api/qpcr/library/manual", {"name": "P2", "records": recs})
        self.post("/api/qpcr/library/edit", {"run_id": self.run_named(lib, "P2")["id"], "changes": [{"key": "A2", "sample": "MINE"}]})
        # P2 renamed to P3: keeps its edit
        res = self.post("/api/qpcr/library/manual", {"name": "P3", "records": recs, "replaces": "P2"})
        self.assertEqual(self.run_named(res, "P3")["samples"], ["MINE", "a"])
        self.assertTrue(any("kept 1 hand-edited well" in n for n in res["notes"]), res["notes"])
        # P3 renamed onto P1's name: P1 is replaced, and P1's edit does not come along
        res = self.post("/api/qpcr/library/manual", {"name": "P1", "records": recs, "replaces": "P3"})
        self.assertEqual(self.run_named(res, "P1")["samples"], ["MINE", "a"])

    def test_older_library_is_upgraded_in_place(self):
        path = os.path.join(self.tmp, "qpcr_library.sqlite3")
        con = sqlite3.connect(path)
        con.executescript(qpcr_library._SCHEMA + qpcr_library._MIGRATION_1)
        con.execute("ALTER TABLE wells ADD COLUMN omitted INTEGER NOT NULL DEFAULT 0")
        con.execute("PRAGMA user_version = 1")
        con.execute("INSERT INTO runs (name, source, added_at) VALUES ('old', 'manual', '2025-01-01T00:00:00')")
        con.execute("INSERT INTO wells (run_id, well, sample, gene, cp) VALUES (1, 'A1', 'S', 'G', 20)")
        con.commit()
        con.close()
        lib = self.c.get("/api/qpcr/library").json()
        self.assertEqual(self.run_named(lib, "old")["n_edited"], 0)
        con = sqlite3.connect(path)
        self.assertEqual(con.execute("PRAGMA user_version").fetchone()[0], 2)
        self.assertEqual(con.execute("SELECT COUNT(*) FROM experiments").fetchone()[0], 0)
        con.close()


class Experiments(Case):
    def test_create_update_delete_and_run_membership_by_name(self):
        lib = self.import_(lc_pair("p1") + lc_pair("p2"))
        e = self.post("/api/qpcr/experiments/create", {"name": "  Passage   study ", "x": 40, "y": 60, "runs": ["p1", "p2", "p1"]})
        eid = e["id"]
        ex = next(x for x in e["experiments"] if x["id"] == eid)
        self.assertEqual((ex["name"], ex["x"], ex["y"], ex["runs"]), ("Passage study", 40, 60, ["p1", "p2"]))
        e2 = self.post("/api/qpcr/experiments/create", {"name": "Other", "runs": ["p1"]})
        # a run can be in several experiments; per-experiment prefs are kept as given
        prefs = {"sample_names": {"Ctrl": "Vehicle"}, "v": 1}
        out = self.post("/api/qpcr/experiments/update", {"id": eid, "prefs": prefs, "x": 10})
        ex = next(x for x in out["experiments"] if x["id"] == eid)
        self.assertEqual((ex["prefs"], ex["x"], ex["y"]), (prefs, 10, 60))
        other = next(x for x in out["experiments"] if x["id"] == e2["id"])
        self.assertEqual(other["prefs"], {})
        # re-importing a run (new id) keeps it in its experiments
        self.import_(lc_pair("p1"))
        ex = next(x for x in self.c.get("/api/qpcr/experiments").json()["experiments"] if x["id"] == eid)
        self.assertEqual(ex["runs"], ["p1", "p2"])
        # removing a run from the library removes it from every experiment
        p1 = self.run_named(self.c.get("/api/qpcr/library").json(), "p1")
        self.post("/api/qpcr/library/delete", {"run_id": p1["id"]})
        exps = {x["id"]: x for x in self.c.get("/api/qpcr/experiments").json()["experiments"]}
        self.assertEqual((exps[eid]["runs"], exps[e2["id"]]["runs"]), (["p2"], []))
        # errors
        self.post("/api/qpcr/experiments/create", {"name": "   "}, status=400)
        self.post("/api/qpcr/experiments/update", {"id": 999, "name": "x"}, status=404)
        out = self.post("/api/qpcr/experiments/delete", {"id": eid})
        self.assertEqual([x["id"] for x in out["experiments"]], [e2["id"]])
        self.assertIn("p2", [r["name"] for r in self.c.get("/api/qpcr/library").json()["runs"]])
        self.assertTrue(lib["runs"])

    def test_renamed_manual_plate_stays_in_its_experiments_and_stays_unticked(self):
        recs = [{"Well": "A1", "Sample": "S", "Gene": "G", "Cp": 20}]
        self.post("/api/qpcr/library/manual", {"name": "Plate A", "records": recs})
        e = self.post("/api/qpcr/experiments/create", {"name": "E", "runs": ["Plate A"], "prefs": {"off": ["Plate A"], "v": 1}})
        self.post("/api/qpcr/library/manual", {"name": "Plate B", "records": recs, "replaces": "Plate A"})
        ex = next(x for x in self.c.get("/api/qpcr/experiments").json()["experiments"] if x["id"] == e["id"])
        self.assertEqual((ex["runs"], ex["prefs"]["off"]), (["Plate B"], ["Plate B"]))

    def test_a_run_taken_out_or_deleted_comes_back_ticked(self):
        self.import_(lc_pair("p1") + lc_pair("p2"))
        e = self.post("/api/qpcr/experiments/create", {"name": "E", "runs": ["p1", "p2"], "prefs": {"off": ["p1", "p2"]}})
        eid = e["id"]
        out = self.post("/api/qpcr/experiments/update", {"id": eid, "runs": ["p2"]})
        self.assertEqual(next(x for x in out["experiments"] if x["id"] == eid)["prefs"]["off"], ["p2"])
        p2 = self.run_named(self.c.get("/api/qpcr/library").json(), "p2")
        self.post("/api/qpcr/library/delete", {"run_id": p2["id"]})
        ex = next(x for x in self.c.get("/api/qpcr/experiments").json()["experiments"] if x["id"] == eid)
        self.assertEqual((ex["runs"], ex["prefs"]["off"]), ([], []))

    def test_renamed_plate_keeps_its_own_omitted_wells(self):
        recs = [{"Well": "A1", "Sample": "a", "Gene": "G", "Cp": 20}, {"Well": "A2", "Sample": "b", "Gene": "G", "Cp": 21}]
        lib = self.post("/api/qpcr/library/manual", {"name": "P1", "records": recs})
        self.post("/api/qpcr/library/omit", {"run_id": self.run_named(lib, "P1")["id"], "wells": ["A1"], "omitted": True})
        self.post("/api/qpcr/library/manual", {"name": "P2", "records": recs})
        res = self.post("/api/qpcr/library/manual", {"name": "P1", "records": recs, "replaces": "P2"})
        self.assertEqual(self.run_named(res, "P1")["n_omitted"], 0)

    def test_names_not_in_the_library_are_not_saved_into_an_experiment(self):
        self.import_(lc_pair("p1"))
        e = self.post("/api/qpcr/experiments/create", {"name": "E", "runs": ["p1", "deleted-run"]})
        ex = next(x for x in e["experiments"] if x["id"] == e["id"])
        self.assertEqual(ex["runs"], ["p1"])


class BracketStacking(unittest.TestCase):
    """All pairs of 6 samples: no end tick may land on a star directly below
    it, brackets on one level may not touch, and every bracket gets a level."""

    def test_no_tick_through_a_star_and_no_overlap(self):
        n = 6
        br = [("G", i, j, "****") for i in range(1, n + 1) for j in range(i + 1, n + 1)]
        half = [0.35] * len(br)
        lv = qpcr._bracket_levels(br, half)
        self.assertTrue(all(v >= 1 for v in lv))
        for a in range(len(br)):
            for b in range(len(br)):
                if a == b:
                    continue
                lo_a, hi_a = br[a][1], br[a][2]
                lo_b, hi_b = br[b][1], br[b][2]
                mid_b = (lo_b + hi_b) / 2
                if lv[a] == lv[b]:
                    sa = (min(lo_a, (lo_a + hi_a) / 2 - 0.35), max(hi_a, (lo_a + hi_a) / 2 + 0.35))
                    sb = (min(lo_b, mid_b - 0.35), max(hi_b, mid_b + 0.35))
                    self.assertTrue(sa[1] < sb[0] or sb[1] < sa[0], (br[a], br[b]))
                if lv[a] == lv[b] + 1:     # a directly above b: a's ticks clear of b's star
                    for x in (lo_a, hi_a):
                        self.assertFalse(mid_b - 0.35 <= x <= mid_b + 0.35, (br[a], br[b]))

    def test_an_empty_level_is_left_only_where_a_tick_would_hit_a_star(self):
        def clash(up, down):
            mid = (down[1] + down[2]) / 2
            return any(mid - 0.3 - 0.075 <= x <= mid + 0.3 + 0.075 for x in (up[1], up[2]))
        cases = [
            [("G", 1, 3, "*"), ("G", 2, 4, "*"), ("G", 3, 5, "*"), ("G", 1, 5, "**")],
            [("G", 1, 2, "*"), ("G", 3, 4, "*"), ("G", 1, 4, "*"), ("G", 2, 3, "*")],
            [("G", i, j, "*") for i in range(1, 5) for j in range(i + 1, 5)],
        ]
        for br in cases:
            lv = qpcr._bracket_levels(br, [0.3] * len(br))
            for e in set(range(1, max(lv) + 1)) - set(lv):
                below = [b for b, v in zip(br, lv) if v == e - 1]
                above = [b for b, v in zip(br, lv) if v == e + 1]
                self.assertTrue(any(clash(u, d) for u in above for d in below), (br, lv, e))

    def test_without_star_widths_levels_are_unchanged(self):
        br = [("G", 1, 2), ("G", 2, 3), ("G", 1, 3)]
        self.assertEqual(qpcr._bracket_levels(br), [1, 2, 3])


if __name__ == "__main__":
    unittest.main()
