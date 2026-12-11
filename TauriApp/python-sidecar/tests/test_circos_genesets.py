"""Circos gene sets: keys, matching, search, memberships, safe tarball reading, cache.

Synthetic data only; no network, no R.
"""

import gzip
import hashlib
import io
import os
import shutil
import sys
import tarfile
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import circos_genesets as cg  # noqa: E402
import circos_import as ci  # noqa: E402

TLR9 = "REACTOME_TOLL_LIKE_RECEPTOR_9_TLR9_CASCADE"
ESCRT = "REACTOME_ENDOSOMAL_SORTING_COMPLEX_REQUIRED_FOR_TRANSPORT_ESCRT"
COLL = "REACTOME_COLLAGEN_FORMATION"
TGFB = "REACTOME_SIGNALING_BY_TGF_BETA_RECEPTOR_COMPLEX"


def collection():
    return cg.Collection([
        (COLL, "Collagen formation", ["COL5A1", "HSP47", "TNC"]),
        (TGFB, "Signaling by TGF-beta Receptor Complex", ["TGFBR2", "SMAD3", "COL5A1"]),
        ("REACTOME_TGF_BETA_RECEPTOR_SIGNALING_ACTIVATES_SMADS", "TGF-beta receptor signaling activates SMADs", ["TGFBR2"]),
        (TLR9, "Toll Like Receptor 9 (TLR9) Cascade", ["TNC", "IRAK4"]),
        (ESCRT, "Endosomal Sorting Complex Required For Transport (ESCRT)", ["VPS4A"]),
        ("REACTOME_COLLAGEN_BIOSYNTHESIS_AND_MODIFYING_ENZYMES", "", ["P4HA1"]),
        ("REACTOME_ELASTIC_FIBRE_FORMATION", "Elastic fibre formation", ["ELN"]),
    ])


def genes_table():
    return {"id": "t-genes1", "name": "DEG", "role": "genes", "columns": ["Name", "Alias", "Fold Change", "p-Adj"],
            "gene_column": "Name", "alias_column": "Alias",
            "rows": [["SERPINH1", "HSP47, CBP2", "12", "0.001"], ["COL5A1", "OLD4", "3", "0.001"],
                     ["TGFBR2", "", "1.5", "0.001"], ["GENEX", "OLD4", "5", "0.5"]]}


class Keys(unittest.TestCase):
    def test_spelling(self):
        self.assertEqual(cg.key("Golgi cisternae pericentriolar stack reorganisation"),
                         cg.key("REACTOME_GOLGI_CISTERNAE_PERICENTRIOLAR_STACK_REORGANIZATION"))
        self.assertEqual(cg.key("Signalling by TGF-beta receptor complex"), "SIGNALINGBYTGFBETARECEPTORCOMPLEX")
        self.assertEqual(cg.key("Elastic fibre formation"), cg.key("Elastic fiber formation"))
        self.assertEqual(cg.key("Haemostasis"), cg.key("Hemostasis"))

    def test_abbreviations(self):
        self.assertEqual(cg.abbr_key("TLR9 cascade"), cg.key(TLR9))
        self.assertEqual(cg.abbr_key("ESCRT"), cg.key(ESCRT))
        self.assertEqual(cg.abbr_key("TCA cycle"), cg.key("Citric acid cycle (TCA cycle)"))
        for k, v in cg.ABBREVIATIONS.items():      # every entry maps a short key to a longer one
            self.assertEqual(cg.key(k), k)
            self.assertGreater(len(v), len(k))

    def test_readable(self):
        self.assertEqual(cg.readable_from_gs_name("REACTOME_INTERLEUKIN_10_SIGNALING"), "Interleukin 10 signaling")
        self.assertEqual(cg.readable_from_gs_name("REACTOME_CELL_CYCLE"), "Cell cycle")


class Matching(unittest.TestCase):
    def test_levels(self):
        col = collection()
        r = {m["name"]: m for m in cg.match(col, [
            "Signaling by TGF-beta Receptor Complex", "Signalling by TGF-beta receptor complex", "TLR9 cascade",
            "ESCRT", "Collagen biosynthesis", "Nothing at all"])}
        self.assertEqual(r["Signaling by TGF-beta Receptor Complex"]["how"], "exact")
        self.assertEqual(r["Signalling by TGF-beta receptor complex"]["how"], "spelling")
        self.assertEqual(r["Signalling by TGF-beta receptor complex"]["pathway"], TGFB)
        self.assertEqual(r["TLR9 cascade"]["how"], "abbreviation")
        self.assertEqual(r["ESCRT"]["pathway"], ESCRT)
        self.assertEqual(r["Collagen biosynthesis"]["how"], "prefix")
        self.assertIsNone(r["Nothing at all"]["pathway"])
        self.assertLessEqual(len(r["Signalling by TGF-beta receptor complex"]["candidates"]), 5)
        self.assertEqual(r["Signalling by TGF-beta receptor complex"]["candidates"][0]["pathway"], TGFB)

    def test_search_ranking(self):
        col = collection()
        items, total = cg.search(col, "signalling tgf")
        self.assertEqual(items[0]["pathway"], TGFB)
        items, total = cg.search(col, "tgf")
        self.assertEqual(total, 2)
        self.assertEqual(items[0]["name"], "TGF-beta receptor signaling activates SMADs")  # key starts with the query
        ctx = cg.GeneContext(genes_table(), {"enabled": True, "fold_change": {"column": "Fold Change", "scale": "linear",
                                                                               "min_abs": 2},
                                             "p": {"column": "p-Adj", "max": 0.01}})
        items, total = cg.search(col, "", ctx)
        self.assertEqual([i["pathway"] for i in items][:2], [COLL, TGFB])
        coll = items[0]
        self.assertEqual((coll["hits"], coll["hits_kept"]), (2, 2))  # SERPINH1 via HSP47, COL5A1
        tgfb = items[1]
        self.assertEqual((tgfb["hits"], tgfb["hits_kept"]), (2, 1))  # TGFBR2 fails |FC| >= 2

    def test_memberships_alias_aware(self):
        col = collection()
        bg = {"table": {"id": "t-panel1", "columns": ["Symbol"], "rows": [["SERPINH1"], ["TNC"], ["ELN"]],
                        "gene_column": "Symbol"}}
        r = cg.memberships(col, [COLL, TGFB, "NOPE"], genes_table(), bg)
        coll = [m for m in r["memberships"] if m["pathway"] == COLL]
        self.assertEqual(coll, [{"gene": "SERPINH1", "pathway": COLL, "matched_as": "HSP47"},
                                {"gene": "COL5A1", "pathway": COLL, "matched_as": None}])
        tgfb = [m for m in r["memberships"] if m["pathway"] == TGFB]
        self.assertEqual(tgfb[0], {"gene": "COL5A1", "pathway": TGFB, "matched_as": None})
        self.assertEqual(r["missing"], ["NOPE"])
        self.assertEqual(r["names"], {COLL: "Collagen formation", TGFB: "Signaling by TGF-beta Receptor Complex"})
        r2 = cg.memberships(col, ["REACTOME_COLLAGEN_BIOSYNTHESIS_AND_MODIFYING_ENZYMES", "Elastic fiber formation"],
                            genes_table())
        self.assertEqual(r2["names"], {      # no description: made from the gs_name; a saved name by key
            "REACTOME_COLLAGEN_BIOSYNTHESIS_AND_MODIFYING_ENZYMES": "Collagen biosynthesis and modifying enzymes",
            "Elastic fiber formation": "Elastic fibre formation"})
        self.assertEqual(r["sizes"][COLL], {"set_size": 3, "in_background": 2, "hits": 2})  # SERPINH1 (as HSP47), TNC

    def test_alias_not_used_when_own_symbol_is_in_the_sets(self):
        # A gene table may list a gene with an old other name that is now another gene's official symbol
        # (GENEA, other names "OLDA, GENEB"). A set that lists GENEB but not GENEA is not about GENEA, because
        # GENEA is in the release under its own name (spec §2.3).
        col = cg.Collection([
            ("REACTOME_SET_WITH_GENEB", "", ["GENEB", "GENEC", "HSP47"]),
            ("REACTOME_SET_WITH_GENEA", "", ["GENEA", "GENED"]),
        ])
        gt = {"columns": ["Name", "Alias", "Fold Change", "p-Adj"], "gene_column": "Name", "alias_column": "Alias",
              "rows": [["GENEA", "OLDA, GENEB, GA-1", "40", "0.001"], ["GENEC", "", "3", "0.001"],
                       ["SERPINH1", "HSP47", "5", "0.001"]]}
        bg = {"table": {"columns": ["Symbol"], "gene_column": "Symbol", "rows": [["GENEA"], ["GENEC"], ["SERPINH1"]]}}
        r = cg.memberships(col, ["REACTOME_SET_WITH_GENEB"], gt, bg)
        self.assertEqual([(m["gene"], m["matched_as"]) for m in r["memberships"]],
                         [("GENEC", None), ("SERPINH1", "HSP47")])      # SERPINH1 is not in the release: alias kept
        self.assertEqual(r["sizes"]["REACTOME_SET_WITH_GENEB"], {"set_size": 3, "in_background": 2, "hits": 2})
        ctx = cg.GeneContext(gt)
        rec = cg.hit_record(col, "REACTOME_SET_WITH_GENEB", ctx)
        self.assertEqual(rec["hits"], 2)
        items, _ = cg.search(col, "with geneb", ctx)
        self.assertEqual(items[0]["hits"], 2)
        # without a release (no universe) the old rule still applies
        self.assertEqual(len(ctx.rows_in(col.norm["REACTOME_SET_WITH_GENEB"])), 3)

    def test_table_collection(self):
        t = {"columns": ["Gene", "Pathway"], "gene_column": "Gene", "second_column": "Pathway",
             "rows": [["SERPINH1", "COLL"], ["COL5A1", "COLL"], ["TGFBR2", "TGFB"]]}
        col = cg.collection_from_table(t)
        self.assertEqual(len(col), 2)
        r = cg.memberships(col, ["COLL"], genes_table())
        self.assertEqual([m["gene"] for m in r["memberships"]], ["SERPINH1", "COL5A1"])


def make_tar(members, path):
    with tarfile.open(path, "w:gz") as tf:
        for name, data, kind in members:
            info = tarfile.TarInfo(name)
            if kind == "sym":
                info.type = tarfile.SYMTYPE
                info.linkname = "/etc/passwd"
                tf.addfile(info)
            else:
                info.size = len(data)
                tf.addfile(info, io.BytesIO(data))


class Tarball(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.payload = b"RDX3\n" + os.urandom(5000)
        self.sha = hashlib.sha256(self.payload).hexdigest()

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def run_extract(self, members, sha=None):
        tp = os.path.join(self.d, "p.tar.gz")
        make_tar(members, tp)
        dest = os.path.join(self.d, "sysdata.rda")
        return cg.extract_sysdata(tp, dest, sha or self.sha), dest

    def test_good(self):
        h, dest = self.run_extract([("msigdbr/DESCRIPTION", b"Package: msigdbr", "f"),
                                    ("msigdbr/R/sysdata.rda", self.payload, "f"),
                                    ("msigdbr/R/functions.R", b"system('x')", "f")])
        self.assertEqual(h, self.sha)
        with open(dest, "rb") as f:
            self.assertEqual(f.read(), self.payload)
        self.assertEqual(sorted(os.listdir(self.d)), ["p.tar.gz", "sysdata.rda"])  # nothing else written

    def assertBad(self, members, sha=None):
        with self.assertRaises(cg.GeneSetError) as e:
            self.run_extract(members, sha)
        self.assertEqual(e.exception.code, "bad_download")
        self.assertFalse(os.path.exists(os.path.join(self.d, "sysdata.rda")))

    def test_wrong_hash(self):
        self.assertBad([("msigdbr/R/sysdata.rda", self.payload, "f")], sha="0" * 64)

    def test_wrong_member(self):
        self.assertBad([("msigdbr/R/other.rda", self.payload, "f")])

    def test_path_tricks(self):
        self.assertBad([("msigdbr/R/../R/sysdata.rda", self.payload, "f")])
        self.assertBad([("/msigdbr/R/sysdata.rda", self.payload, "f")])
        self.assertBad([("msigdbr/R/sysdata.rda", b"", "sym")])

    def test_duplicate_member(self):
        self.assertBad([("msigdbr/R/sysdata.rda", self.payload, "f"), ("msigdbr/R/sysdata.rda", self.payload, "f")])

    def test_not_gzip(self):
        p = os.path.join(self.d, "x.tar.gz")
        with open(p, "wb") as f:
            f.write(b"<html>not found</html>" * 20)
        with self.assertRaises(cg.GeneSetError):
            cg.extract_sysdata(p, os.path.join(self.d, "o"), self.sha)
        with open(p, "wb") as f:
            f.write(gzip.compress(b"garbage" * 100))
        with self.assertRaises(cg.GeneSetError):
            cg.extract_sysdata(p, os.path.join(self.d, "o"), self.sha)


class Cache(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.old = os.environ.get("LAS_DATA_DIR")
        os.environ["LAS_DATA_DIR"] = self.d
        cg._LOADED.clear()

    def tearDown(self):
        if self.old is None:
            os.environ.pop("LAS_DATA_DIR", None)
        else:
            os.environ["LAS_DATA_DIR"] = self.old
        cg._LOADED.clear()
        shutil.rmtree(self.d, ignore_errors=True)

    def test_not_ready_then_load(self):
        with self.assertRaises(cg.GeneSetError) as e:
            cg.load("7.4.1")
        self.assertEqual(e.exception.code, "not_ready")
        self.assertFalse(cg.release_info("7.4.1")["ready"])
        items = [("REACTOME_A", "A pathway", ["X", "Y"]), ("REACTOME_B", "B\tpathway", ["Y"])]
        meta = cg.write_cache("7.4.1", items, {"msigdb_version": "7.4"})
        self.assertEqual(meta["n_pathways"], 2)
        self.assertEqual(meta["n_genes"], 2)
        self.assertTrue(os.path.isfile(os.path.join(self.d, "circos", "genesets", "reactome-7.4.1.tsv")))
        col = cg.load("7.4.1")
        self.assertEqual(col.names["REACTOME_B"], "B pathway")
        self.assertEqual(col.genes["REACTOME_A"], ["X", "Y"])
        self.assertTrue(cg.release_info("7.4.1")["ready"])

    def test_tiny_tsv(self):
        items = cg.parse_tsv("pathway\tname\tgenes\nREACTOME_X\tX set\tA|B||C\n\n")
        self.assertEqual(items, [("REACTOME_X", "X set", ["A", "B", "C"])])

    def test_release_table(self):
        rel = {r["id"]: r for r in cg.releases()}
        self.assertEqual(list(rel), ["current", "7.4.1", "7.5.1", "7.2.1", "7.0.1"])
        self.assertEqual(rel["7.4.1"]["label"], "Reactome · MSigDB 7.4 (2021)")
        self.assertEqual(rel["7.4.1"]["note"], "An older release some analysis tools still use.")
        self.assertEqual(cg.MSG_MISSING_PKG, "MSigDB's current release needs the R packages msigdbr and msigdbrdata.")
        self.assertTrue(rel["7.4.1"]["recommended"])
        self.assertEqual(sum(1 for r in rel.values() if r["recommended"]), 1)
        self.assertEqual(rel["7.2.1"]["label"], "Reactome · MSigDB 7.2 (2020)")
        self.assertEqual(rel["7.0.1"]["msigdb_version"], "7.0")
        self.assertIsNone(rel["current"]["msigdb_version"])
        for r in cg.RELEASES:
            if r["id"] != "current":
                self.assertRegex(r["sha256"], r"^[0-9a-f]{64}$")
        self.assertTrue(all(u.startswith("https://") and "{v}" in u for u in cg.CRAN_ARCHIVE_URLS))

    def test_prepare_unknown_release(self):
        with self.assertRaises(cg.GeneSetError):
            cg.prepare("../../etc")

    def test_r_cache_dir(self):
        old = os.environ.pop("R_USER_CACHE_DIR", None)
        try:
            d, own = cg.r_cache_dir()
            self.assertTrue(own)
            self.assertTrue(d.startswith(self.d))
            os.environ["R_USER_CACHE_DIR"] = "/somewhere/else"
            self.assertEqual(cg.r_cache_dir(), ("/somewhere/else", False))
        finally:
            if old is None:
                os.environ.pop("R_USER_CACHE_DIR", None)
            else:
                os.environ["R_USER_CACHE_DIR"] = old


class Jobs(unittest.TestCase):
    """Job error mapping with R mocked out (no network)."""

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.old = os.environ.get("LAS_DATA_DIR")
        os.environ["LAS_DATA_DIR"] = self.d

    def tearDown(self):
        if self.old is None:
            os.environ.pop("LAS_DATA_DIR", None)
        else:
            os.environ["LAS_DATA_DIR"] = self.old
        shutil.rmtree(self.d, ignore_errors=True)

    def run_job(self, fake_run):
        from unittest import mock
        jid = "testjob" + os.urandom(3).hex()
        cg._JOBS[jid] = {"status": "queued", "stage": "queued", "progress": 0.0, "message": "", "error": None}
        with mock.patch.object(cg, "_rscript", return_value=("/bin/false", {})), \
                mock.patch.object(cg, "_run_r", side_effect=fake_run):
            cg._job_archive(jid, "7.4.1")
        return cg.status(jid)

    def test_offline(self):
        st = self.run_job(lambda code, env, work, timeout, poll=None: (4, "@@ERROR:download\n"))
        self.assertEqual((st["status"], st["code"]), ("error", "offline"))
        self.assertIn("internet", st["error"])
        self.assertFalse(cg.release_info("7.4.1")["ready"])

    def test_tampered_download(self):
        def fake(code, env, work, timeout, poll=None):
            make_tar([("msigdbr/R/sysdata.rda", b"RDX3 tampered" * 50, "f")], env["LAS_DEST"])
            return 0, "@@DONE\n"
        st = self.run_job(fake)
        self.assertEqual((st["status"], st["code"]), ("error", "bad_download"))
        self.assertEqual(st["error"], cg.MSG_BAD_DOWNLOAD)
        self.assertIsNone(cg.read_meta("7.4.1"))

    def test_urls_are_constants(self):
        seen = {}

        def fake(code, env, work, timeout, poll=None):
            seen.update(env)
            return 4, "@@ERROR:download\n"
        self.run_job(fake)
        self.assertEqual(seen["LAS_URL1"],
                         "https://cloud.r-project.org/src/contrib/Archive/msigdbr/msigdbr_7.4.1.tar.gz")
        self.assertEqual(seen["LAS_URL2"],
                         "https://cran.r-project.org/src/contrib/Archive/msigdbr/msigdbr_7.4.1.tar.gz")


if __name__ == "__main__":
    unittest.main()
