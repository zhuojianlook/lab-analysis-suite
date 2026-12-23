"""QuantStudio .eds reading (synthetic files only; see tests/eds_synth.py).

Run from python-sidecar/:  python -m pytest tests -q
"""

import io
import os
import re
import sys
import unittest
import zipfile
from unittest import mock

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import qpcr_eds as qe  # noqa: E402
from eds_synth import (analysis_protocol_xml, analysis_result_txt, make_eds_bytes,  # noqa: E402
                       standard_wells)


def _rezip(data: bytes, replace: dict = None, drop: tuple = ()) -> bytes:
    """Copy a zip, replacing or dropping members."""
    src = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
        for n in src.namelist():
            if n in drop:
                continue
            z.writestr(n, (replace or {}).get(n, src.read(n)))
        for n, v in (replace or {}).items():
            if n not in src.namelist():
                z.writestr(n, v)
    return out.getvalue()


MC = "apldbio/sds/multicomponentdata.xml"


class WellNames(unittest.TestCase):
    def test_96_and_384(self):
        self.assertEqual(qe.well_name(0, 12), "A1")
        self.assertEqual(qe.well_name(11, 12), "A12")
        self.assertEqual(qe.well_name(12, 12), "B1")
        self.assertEqual(qe.well_name(95, 12), "H12")
        self.assertEqual(qe.well_name(0, 24), "A1")
        self.assertEqual(qe.well_name(23, 24), "A24")
        self.assertEqual(qe.well_name(24, 24), "B1")
        self.assertEqual(qe.well_name(383, 24), "P24")


class ReadSds1(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.wells = standard_wells()
        cls.eds = qe.read_eds(make_eds_bytes(cls.wells))

    def test_geometry_and_shapes(self):
        r = self.eds
        self.assertEqual((r.rows, r.cols), (8, 12))
        self.assertEqual(len(r.wells), 96)
        self.assertEqual(r.n_cycles, 40)
        self.assertEqual(r.amp_reporter.shape, (96, 40))
        self.assertEqual(r.amp_passive.shape, (96, 40))
        self.assertEqual(r.melt_temp.shape, (96, 120))
        self.assertEqual(r.reporter, "SYBR")
        self.assertEqual(r.passive, "ROX")
        self.assertEqual(r.instrument, "QuantStudio 3 and 5 Software")

    def test_placeholder_setup(self):
        self.assertTrue(self.eds.placeholder_setup)
        self.assertEqual(self.eds.setup_map, {})

    def test_file_settings_flattened(self):
        fs = self.eds.file_settings
        self.assertIs(fs["auto_threshold"], True)
        self.assertEqual(fs["threshold"], 0.2)
        self.assertIs(fs["auto_baseline"], True)
        self.assertEqual(fs["baseline"], [3, 15])
        self.assertIs(fs["smoothing"], True)
        self.assertEqual(fs["data_select"], {"stage": 2, "step": 2, "point": 1, "melt_stage": 3})
        self.assertEqual(fs["qc_criteria"]["NHC"], {"enabled": True, "criteria": "LESS_THAN 35.0"})
        self.assertNotIn("serial", str(self.eds.run_info).lower())

    def test_rn_is_reporter_over_rox(self):
        r = self.eds
        i = r.wells.index("A1")
        rn = r.amp_reporter[i] / r.amp_passive[i]
        self.assertAlmostEqual(rn[0], 0.902, delta=0.01)       # base 0.9 + slope
        self.assertGreater(rn[-1], 4.5)                         # plateau ~ +4

    def test_vendor_absent(self):
        self.assertIsNone(self.eds.vendor)
        self.assertIsNone(self.eds.vendor_error)


class Layouts(unittest.TestCase):
    def test_temperatures_are_well_major(self):
        # A distinct offset per well must come back on that well.
        w = {f"{'ABCDEFGH'[i // 12]}{i % 12 + 1}": dict(temp_offset=i * 0.01) for i in range(96)}
        r = qe.read_eds(make_eds_bytes(w))
        for name in ("A1", "A12", "B1", "H12", "D7"):
            i = r.wells.index(name)
            self.assertAlmostEqual(r.melt_temp[i, 0], 60.0 + i * 0.01, places=3)

    def test_384_plate(self):
        w = {"P24": dict(gene="REF", sample="S1", ct0=20.0, tm=82.0)}
        r = qe.read_eds(make_eds_bytes(w, plate=(16, 24), melt_points=40))
        self.assertEqual((r.rows, r.cols), (16, 24))
        self.assertEqual(r.wells[383], "P24")
        rn = r.amp_reporter[383] / r.amp_passive[383]
        self.assertGreater(rn[-1] - rn[0], 3.5)
        self.assertLess(r.amp_reporter[0][-1] / r.amp_passive[0][-1], 1.2)   # A1 flat

    def test_dye_order_swapped(self):
        w = {"A1": dict(ct0=20.0)}
        r = qe.read_eds(make_eds_bytes(w, dye_order=("SYBR", "ROX")))
        self.assertAlmostEqual(float(np.median(r.amp_passive[0])), 1e5, delta=2e3)
        self.assertGreater(r.amp_reporter[0][-1] / r.amp_passive[0][-1], 4.5)

    def test_stage_numbers_shifted_by_a_preread(self):
        w = {"A1": dict(ct0=20.0, tm=82.0)}
        r = qe.read_eds(make_eds_bytes(w, stages=(3, 4)))
        self.assertEqual(r.n_cycles, 40)
        self.assertEqual(r.melt_temp.shape[1], 120)
        self.assertEqual(r.file_settings["data_select"]["stage"], 3)

    def test_stage_structure_fallback(self):
        # No IDataSelectSettings: amplification = the stage stepping through cycles.
        r = qe.read_eds(make_eds_bytes({"A1": dict(ct0=20.0)}, stages=(5, 7), data_select=False))
        self.assertEqual(r.n_cycles, 40)
        self.assertEqual(r.melt_temp.shape[1], 120)

    def test_inconsistent_data_select_falls_back(self):
        data = make_eds_bytes({"A1": dict(ct0=20.0)}, stages=(3, 4), data_select=False)
        data = _rezip(data, {"apldbio/sds/analysis_protocol.xml": analysis_protocol_xml(data_select=(2, 2, 1, 3))})
        r = qe.read_eds(data)
        self.assertEqual(r.n_cycles, 40)
        self.assertEqual(r.melt_temp.shape[1], 120)

    def test_no_melt_stage(self):
        r = qe.read_eds(make_eds_bytes({"A1": dict(ct0=20.0)}, melt=False))
        self.assertEqual(r.n_cycles, 40)
        self.assertIsNone(r.melt_temp)

    def test_real_setup_names(self):
        w = standard_wells()
        r = qe.read_eds(make_eds_bytes(w, placeholder=False))
        self.assertFalse(r.placeholder_setup)
        self.assertEqual(r.setup_map["A1"], ("REF", "S1"))
        self.assertEqual(r.setup_map["D2"], ("GENE_A", "S2"))
        self.assertNotIn("H12", r.setup_map)

    def test_omitted_in_file(self):
        r = qe.read_eds(make_eds_bytes(standard_wells(), omitted_in_file=["B2"]))
        self.assertEqual(r.file_settings["omitted_in_file"], ["B2"])

    def test_no_passive_reference(self):
        r = qe.read_eds(make_eds_bytes({"A1": dict(ct0=20.0)}, passive="NULL"))
        self.assertIsNone(r.passive)
        self.assertIsNone(r.amp_passive)


class Refusals(unittest.TestCase):
    def assertRefused(self, data, *words):
        with self.assertRaises(qe.EdsError) as cm:
            qe.read_eds(data)
        msg = str(cm.exception)
        for w in words:
            self.assertIn(w.lower(), msg.lower())
        return msg

    def test_not_a_zip(self):
        self.assertRefused(b"Experiment: a LightCycler text file\n", "not a zip")

    def test_damaged_zip(self):
        self.assertRefused(b"PK\x03\x04garbage" + b"\0" * 100, "damaged")

    def test_json_v2(self):
        self.assertRefused(make_eds_bytes({}, dialect="json2"), "Design & Analysis 2", "isn't supported")

    def test_7500(self):
        self.assertRefused(make_eds_bytes({}, dialect="sds7500"), "7500", "isn't supported")

    def test_no_data(self):
        data = _rezip(make_eds_bytes({}), drop=(MC,))
        self.assertRefused(data, "no fluorescence data", "re-save")

    def test_unknown_zip(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("hello.txt", "hi")
        self.assertRefused(buf.getvalue(), "doesn't look like")

    def test_member_over_cap(self):
        data = make_eds_bytes({"A1": dict(ct0=20.0)})
        with mock.patch.object(qe, "MAX_MEMBER", 1000):
            self.assertRefused(data, "too large")

    def test_total_over_cap(self):
        data = make_eds_bytes({"A1": dict(ct0=20.0)})
        with mock.patch.object(qe, "MAX_TOTAL", 5000):
            self.assertRefused(data, "too large")

    def test_too_many_members(self):
        data = make_eds_bytes({"A1": dict(ct0=20.0)})
        with mock.patch.object(qe, "MAX_MEMBERS", 3):
            self.assertRefused(data, "too many entries")

    def test_doctype_and_entity_refused(self):
        bomb = ('<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]>'
                '<MulticomponentData><WellCount>&lol2;</WellCount></MulticomponentData>')
        data = _rezip(make_eds_bytes({}), {MC: bomb})
        self.assertRefused(data, "DOCTYPE or ENTITY")
        data = _rezip(make_eds_bytes({}), {"apldbio/sds/plate_setup.xml": '<!ENTITY x "y"><Plate/>'})
        self.assertRefused(data, "DOCTYPE or ENTITY")

    def test_doctype_in_utf16_refused(self):
        # The byte check alone misses UTF-16 ('<\0!\0D\0...'); expat still
        # decodes it, so the guard must hold whatever the encoding.
        data = make_eds_bytes({"A1": dict(ct0=20.0)})
        ps = zipfile.ZipFile(io.BytesIO(data)).read("apldbio/sds/plate_setup.xml").decode()
        body = ps.split("?>", 1)[1]
        evil = ('<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa">]>'
                + body.replace("<Rows>", "<Rows>&a;", 1))
        for enc in ("utf-16", "utf-16-le", "utf-16-be"):
            raw = evil.encode(enc)
            if enc != "utf-16":
                raw = ("\ufeff" + evil).encode(enc)
            self.assertRefused(_rezip(data, {"apldbio/sds/plate_setup.xml": raw}), "DOCTYPE or ENTITY")

    def test_entity_bomb_in_utf16_refused_directly(self):
        ents = '<!ENTITY a0 "aaaaaaaaaa">' + "".join(
            f'<!ENTITY a{i} "{("&a%d;" % (i - 1)) * 10}">' for i in range(1, 7))
        doc = f'<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE x [{ents}]><x>&a6;</x>'.encode("utf-16")
        with self.assertRaises(qe.EdsError) as cm:
            qe._xml(doc, "plate_setup.xml")
        self.assertIn("DOCTYPE or ENTITY", str(cm.exception))

    def test_plain_utf16_member_still_reads(self):
        data = make_eds_bytes(standard_wells(), placeholder=False)
        ps = zipfile.ZipFile(io.BytesIO(data)).read("apldbio/sds/plate_setup.xml").decode()
        u16 = ('<?xml version="1.0" encoding="UTF-16"?>' + ps.split("?>", 1)[1]).encode("utf-16")
        r = qe.read_eds(_rezip(data, {"apldbio/sds/plate_setup.xml": u16}))
        self.assertEqual(r.setup_map["A1"], ("REF", "S1"))

    def test_unsupported_plate_geometry_refused_before_allocating(self):
        # 26 x 20000 = 520000 "wells" in an 80 KB file: refused at the well
        # count, before any (wells x points) array exists.
        data = make_eds_bytes({"A1": dict(ct0=20.0)})
        zf = zipfile.ZipFile(io.BytesIO(data))
        ps = zf.read("apldbio/sds/plate_setup.xml").decode()
        mc = zf.read(MC).decode()
        ps = ps.replace("<Rows>8</Rows><Columns>12</Columns>", "<Rows>26</Rows><Columns>20000</Columns>")
        mc = mc.replace("<WellCount>96</WellCount>", "<WellCount>520000</WellCount>")
        mc = re.sub(r"<SampleTemperatures>.*?</SampleTemperatures>", "", mc, flags=re.S)
        self.assertRefused(_rezip(data, {"apldbio/sds/plate_setup.xml": ps, MC: mc}),
                           "520000-well plate", "only 96- and 384-well")
        # 96 wells laid out as 6 x 16 is not a supported plate either
        ps2 = zf.read("apldbio/sds/plate_setup.xml").decode().replace(
            "<Rows>8</Rows><Columns>12</Columns>", "<Rows>6</Rows><Columns>16</Columns>")
        self.assertRefused(_rezip(data, {"apldbio/sds/plate_setup.xml": ps2}), "6×16", "only 96- and 384-well")

    def test_48_well_refused(self):
        data = make_eds_bytes({"A1": dict(ct0=20.0)}, plate=(6, 8))
        self.assertRefused(data, "48-well", "only 96- and 384-well")

    def _mc(self, edit):
        data = make_eds_bytes({"A1": dict(ct0=20.0)})
        xml = zipfile.ZipFile(io.BytesIO(data)).read(MC).decode()
        return _rezip(data, {MC: edit(xml)})

    def test_cycledata_length_mismatch(self):
        data = self._mc(lambda x: x.replace("<CycleData>[", "<CycleData>[1.0,", 1))
        self.assertRefused(data, "readings")

    def test_wellindex_out_of_range(self):
        data = self._mc(lambda x: x.replace('<SignalData WellIndex="5">', '<SignalData WellIndex="96">', 1))
        self.assertRefused(data, "well index 96")

    def test_temperature_count_mismatch(self):
        data = self._mc(lambda x: x.replace("<SampleTemperatures>", "<SampleTemperatures>60.0 ", 1))
        self.assertRefused(data, "temperatures")

    def test_multiplex(self):
        self.assertRefused(make_eds_bytes({"A1": dict(ct0=20.0)}, multiplex_well="A1"), "multiplex")

    def test_broken_xml(self):
        data = self._mc(lambda x: x[: len(x) // 2])
        self.assertRefused(data, "damaged")


class VendorResults(unittest.TestCase):
    def test_parse_zero_based_and_undetermined(self):
        txt = analysis_result_txt((8, 12), {"A1": 21.5, "A2": None, "H12": "max", "B1": 30.25}, cycles=40)
        res = qe.parse_vendor_results(txt.encode(), 40)
        self.assertEqual(sorted(res), [0, 1, 12, 95])          # A1, A2, B1, H12 (0-based)
        self.assertAlmostEqual(res[0]["ct"], 21.5)
        self.assertIsNone(res[1]["ct"])                         # "Undetermined"
        self.assertIsNone(res[95]["ct"])                        # Ct == cycles means undetermined
        self.assertAlmostEqual(res[12]["ct"], 30.25)
        self.assertEqual(res[0]["amp_status"], 1)

    def test_vendor_read_from_file(self):
        w = standard_wells()
        r = qe.read_eds(make_eds_bytes(w, vendor_ct={"A1": 18.4, "D1": None}))
        self.assertEqual(r.vendor["A1"]["ct"], 18.4)
        self.assertIsNone(r.vendor["D1"]["ct"])
        self.assertIsNone(r.vendor_error)

    def test_unreadable_vendor_is_reported_not_fatal(self):
        data = make_eds_bytes(standard_wells(), extra_members={"apldbio/sds/analysis_result.txt": b"nonsense\n"})
        r = qe.read_eds(data)
        self.assertIsNone(r.vendor)
        self.assertIn("no results table", r.vendor_error)
        self.assertEqual(r.amp_reporter.shape, (96, 40))


class Dialect(unittest.TestCase):
    def test_detect(self):
        self.assertEqual(qe.detect_dialect(["apldbio/sds/multicomponentdata.xml"]), "sds1")
        self.assertEqual(qe.detect_dialect(["primary/multicomponent_data.json"]), "json2")
        self.assertEqual(qe.detect_dialect(["apldbio/sds/multicomponent_data.txt"]), "sds7500")
        self.assertEqual(qe.detect_dialect(["apldbio/sds/experiment.xml"]), "sds1-nodata")
        self.assertEqual(qe.detect_dialect(["x.txt"]), "unknown")
        # SDS data wins when a file carries both (D&A 2 setup run on older firmware).
        self.assertEqual(qe.detect_dialect(["setup/plate_setup.json", "apldbio/sds/multicomponentdata.xml"]), "sds1")


if __name__ == "__main__":
    unittest.main()
