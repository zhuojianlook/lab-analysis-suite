"""GET /api/circos/software: versions for the methods text, parsed from a fake Rscript (no R needed)."""

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import circos  # noqa: E402


class FakeRun:
    def __init__(self, stdout):
        self.stdout = stdout
        self.calls = 0

    def __call__(self, cmd, **kw):
        self.calls += 1
        out = self.stdout

        class R:
            stdout = out
        return R()


class Software(unittest.TestCase):
    def setUp(self):
        circos._SW_CACHE.clear()

    def tearDown(self):
        circos._SW_CACHE.clear()

    def run_with(self, stdout, rscript="/fake/Rscript"):
        fake = FakeRun(stdout)
        with mock.patch.object(circos.r_bridge, "_resolve_rscript", return_value=(rscript, False)), \
                mock.patch.object(circos.subprocess, "run", side_effect=fake), \
                mock.patch.object(circos.config, "APP_VERSION", "0.2.29"):
            out = circos.software()
        return out, fake

    def test_parse(self):
        self.assertEqual(circos.parse_software("R\t4.6.1\ncirclize\t0.4.18\nmsigdbr\t26.1.0\nmsigdbrdata\t26.1.0\n"),
                         {"r": "4.6.1", "circlize": "0.4.18", "msigdbr": "26.1.0", "msigdbrdata": "26.1.0"})
        self.assertEqual(circos.parse_software("noise\nR\t4.6.1\ncirclize\tMISSING\nmsigdbr\t1.0; rm -rf\n"),
                         {"r": "4.6.1", "circlize": None, "msigdbr": None, "msigdbrdata": None})
        self.assertEqual(circos.parse_software(""), {"r": None, "circlize": None, "msigdbr": None,
                                                     "msigdbrdata": None})

    def test_all_known_is_cached(self):
        out, fake = self.run_with("R\t4.6.1\ncirclize\t0.4.18\nmsigdbr\t26.1.0\nmsigdbrdata\t26.1.0\n")
        self.assertEqual(out, {"app": "0.2.29", "r": "4.6.1", "circlize": "0.4.18", "msigdbr": "26.1.0",
                               "msigdbrdata": "26.1.0"})
        out2, fake2 = self.run_with("")
        self.assertEqual(out2, out)
        self.assertEqual(fake2.calls, 0)                  # cached per Rscript path

    def test_missing_msigdbr_is_probed_again(self):
        out, _ = self.run_with("R\t4.6.1\ncirclize\t0.4.18\nmsigdbr\tMISSING\nmsigdbrdata\tMISSING\n")
        self.assertEqual((out["r"], out["circlize"], out["msigdbr"], out["msigdbrdata"]),
                         ("4.6.1", "0.4.18", None, None))
        out, fake = self.run_with("R\t4.6.1\ncirclize\t0.4.18\nmsigdbr\t26.1.0\nmsigdbrdata\t26.1.0\n")
        self.assertEqual(fake.calls, 1)                   # installed meanwhile: seen on the next request
        self.assertEqual(out["msigdbr"], "26.1.0")

    def test_no_r_and_failures_never_raise(self):
        with mock.patch.object(circos.r_bridge, "_resolve_rscript", return_value=(None, False)):
            out = circos.software()
        self.assertEqual({k: out[k] for k in ("r", "circlize", "msigdbr", "msigdbrdata")},
                         {"r": None, "circlize": None, "msigdbr": None, "msigdbrdata": None})

        def boom(*a, **k):
            raise OSError("no")
        with mock.patch.object(circos.r_bridge, "_resolve_rscript", return_value=("/fake/Rscript", False)), \
                mock.patch.object(circos.subprocess, "run", side_effect=boom), \
                mock.patch.object(circos.config, "APP_VERSION", "dev build"):
            out = circos.software()
        self.assertEqual(out, {"app": None, "r": None, "circlize": None, "msigdbr": None, "msigdbrdata": None})


if __name__ == "__main__":
    unittest.main()
