"""Every qPCR route is registered on the engine app.

api_server imports the tab routers inside try/except, so an import error in
qpcr.py (or qpcr_eds / qpcr_ct / qpcr_library, or a missing scipy.signal)
would silently remove the whole qPCR API. A helper placed between an
@router decorator and its function would also register the wrong function.

Run from python-sidecar/:  python -m pytest tests -q
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import api_server  # noqa: E402

EXPECTED = {
    ("GET", "/api/qpcr/library"): "library",
    ("POST", "/api/qpcr/upload"): "upload",
    ("POST", "/api/qpcr/library/import"): "library_import",
    ("POST", "/api/qpcr/library/manual"): "library_manual",
    ("POST", "/api/qpcr/library/delete"): "library_delete",
    ("POST", "/api/qpcr/library/qc"): "library_qc",
    ("POST", "/api/qpcr/library/curves"): "library_curves",
    ("POST", "/api/qpcr/library/reanalyse"): "library_reanalyse",
    ("POST", "/api/qpcr/library/omit"): "library_omit",
    ("POST", "/api/qpcr/analyze"): "analyze",
    ("POST", "/api/qpcr/plot"): "plot",
    ("POST", "/api/qpcr/plot-cp"): "plot_cp",
}


class QpcrRoutes(unittest.TestCase):
    def test_modules_import(self):
        import qpcr  # noqa: F401  (an ImportError here is what api_server would hide)
        import qpcr_ct  # noqa: F401
        import qpcr_eds  # noqa: F401
        import qpcr_library  # noqa: F401
        from scipy.signal import find_peaks, savgol_filter  # noqa: F401

    def test_all_qpcr_routes_registered_with_their_handlers(self):
        found = {}
        for r in api_server.app.routes:
            for m in getattr(r, "methods", None) or ():
                found[(m, getattr(r, "path", ""))] = getattr(getattr(r, "endpoint", None), "__name__", None)
        for key, handler in EXPECTED.items():
            self.assertIn(key, found, f"{key} is not registered")
            self.assertEqual(found[key], handler, f"{key} is handled by {found[key]}, not {handler}")


if __name__ == "__main__":
    unittest.main()
