"""r_packages: the circos manifests (circlize; msigdbr + msigdbrdata on demand) and r-universe packages."""

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import r_packages  # noqa: E402


class Universe(unittest.TestCase):
    def test_manifest(self):
        self.assertEqual(r_packages.MANIFESTS["circos"], {"cran": ["circlize"], "bioc": []})
        m = r_packages.MANIFESTS["circos-msigdbr"]
        self.assertEqual((m["cran"], m["bioc"], m["universe"]), (["msigdbr"], [], ["msigdbrdata"]))
        self.assertNotIn("msigdbdf", str(r_packages.MANIFESTS))
        self.assertEqual(r_packages.UNIVERSE_REPOS, {"msigdbrdata": "https://igordot.r-universe.dev"})
        self.assertEqual(r_packages.OPTIONAL_TABS, {"circos-msigdbr"})

    def test_needed(self):
        n = r_packages.needed("circos")                 # the tool's gate: circlize + common, no msigdbr
        self.assertIn("circlize", n["cran"])
        self.assertIn("svglite", n["cran"])
        self.assertNotIn("msigdbr", n["cran"])
        self.assertEqual(n["universe"], [])
        # MSigDB's current release, on demand: exactly msigdbr + msigdbrdata (no common packages)
        self.assertEqual(r_packages.needed("circos-msigdbr"), {"cran": ["msigdbr"], "bioc": [],
                                                              "universe": ["msigdbrdata"]})
        self.assertEqual(r_packages.list_manifest("circos-msigdbr")["cran"], ["msigdbr"])
        for tab in ("qpcr", "graph", "rnaseq", "nope"):
            self.assertEqual(r_packages.needed(tab)["universe"], [])

    def test_extra_repos_env(self):
        self.assertEqual(r_packages.extra_repos_env(["msigdbrdata"]), "msigdbrdata=https://igordot.r-universe.dev")
        self.assertEqual(r_packages.extra_repos_env(["evil"]), "")
        self.assertEqual(r_packages.extra_repos_env([]), "")

    def _started(self, body):
        with mock.patch.object(r_packages.threading, "Thread") as T:
            out = r_packages.install_packages(body)
        return out, T.call_args.kwargs["args"]

    def test_install_circos_msigdbr_passes_repo(self):
        out, args = self._started(r_packages.InstallRequest(tab="circos-msigdbr"))
        job, pkgs, extra = args
        self.assertEqual(pkgs, ["msigdbr", "msigdbrdata"])     # universe package after the CRAN one
        self.assertEqual(extra, "msigdbrdata=https://igordot.r-universe.dev")
        self.assertEqual(out["n_packages"], 2)
        out, args = self._started(r_packages.InstallRequest(tab="circos"))
        self.assertIn("circlize", args[1])
        self.assertFalse(any("msigdbr" in p for p in args[1]))
        self.assertEqual(args[2], "")

    def test_check_circos_msigdbr_names(self):
        seen = {}

        class R:
            stdout = "msigdbr\t26.1.0\nmsigdbrdata\tMISSING\n"

        def fake_run(cmd, **kw):
            seen.update(kw["env"])
            return R()
        with mock.patch.object(r_packages.r_bridge, "_resolve_rscript", return_value=("/x/Rscript", False)), \
                mock.patch.object(r_packages.subprocess, "run", side_effect=fake_run):
            out = r_packages.check_packages(tab="circos-msigdbr")
        self.assertEqual(seen["LAS_PKGS"], "msigdbr,msigdbrdata")
        self.assertFalse(out["all_installed"])
        self.assertEqual([p["name"] for p in out["packages"] if not p["installed"]], ["msigdbrdata"])

    def test_other_tabs_unchanged(self):
        out, args = self._started(r_packages.InstallRequest(tab="qpcr"))
        self.assertEqual(args[2], "")
        self.assertFalse(any("msigdbr" in p for p in args[1]))
        out, args = self._started(r_packages.InstallRequest(cran=["ggplot2"], universe=["evil", "msigdbrdata"]))
        self.assertEqual(args[1], ["ggplot2", "msigdbrdata"])
        self.assertEqual(args[2], "msigdbrdata=https://igordot.r-universe.dev")

    def test_script_adds_repos_after_cran(self):
        s = r_packages._install_script("x")
        self.assertIn('Sys.getenv("LAS_EXTRA_REPOS")', s)
        self.assertLess(s.index('options(repos = c(P3M = p3m'), s.index("options(repos = c(getOption(\"repos\"), "))
        self.assertIn("install.packages(p, repos = c(unname(extra[p]), getOption(\"repos\")))", s)


if __name__ == "__main__":
    unittest.main()
