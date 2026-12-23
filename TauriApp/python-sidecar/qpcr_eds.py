"""Read Thermo QuantStudio ".eds" run files (raw curves, no analysis here).

An .eds is a ZIP archive. Only the "SDS v1" layout is read (QuantStudio 3/5
instrument software and Design & Analysis desktop v1; spec 1.3.x): XML under
`apldbio/sds/`. The fluorescence comes from `multicomponentdata.xml`, which is
already dye-separated per well:

* `WellIndex` is 0-based and row-major (0 = A1, 1 = A2, ..., cols = B1).
* `CycleCount` is the number of collection points (amplification + melt), not
  the number of PCR cycles; `CollectionPoints` says which stage/cycle/point
  each one is, and `IDataSelectSettings` in analysis_protocol.xml says which
  stage is the amplification and which is the melt.
* `SampleTemperatures` is well-major: (WellCount, CycleCount).
* Each `SignalData` has one `CycleData` per dye, in that well's `DyeList`
  order (e.g. [ROX,SYBR]).

Ct and Tm are computed elsewhere (qpcr_ct). If the file was analysed in the
desktop software it also carries `analysis_result.txt` (vendor Ct per well);
that is read too, and a failure to read it is reported, not fatal.

Other layouts (Design & Analysis 2 JSON, 7500/StepOne text) are refused with a
plain message. The archive is untrusted: members are size-capped, only named
members are read (never extracted to disk), and XML with a DOCTYPE or ENTITY
declaration is refused before parsing.
"""

from __future__ import annotations

import io
import json
import re
import zipfile
import xml.etree.ElementTree as ET
import xml.parsers.expat as _expat
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import numpy as np


class EdsError(ValueError):
    """A file that can't be read; the message is shown to the user as is."""


MAX_MEMBER = 64 << 20      # bytes, one uncompressed member
MAX_TOTAL = 160 << 20      # bytes, all members read from one file
MAX_MEMBERS = 5000         # entries in the archive
ROWS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
PLATES = {96: (8, 12), 384: (16, 24)}   # the plates supported (decision: 96 and 384 wells)

_PLACEHOLDER_SAMPLE = re.compile(r"^\s*sample\s*\d*\s*$", re.I)
_PLACEHOLDER_TARGET = re.compile(r"^\s*target\s*\d*\s*$", re.I)
_CP_RE = re.compile(r"Stg:(\d+)\s+Cyc:(\d+)\s+Stp:(\d+)\s+Pt:(\d+)")


@dataclass
class EdsRun:
    dialect: str                       # "sds1"
    instrument: str                    # Manifest Implementation-Title
    spec_version: str
    rows: int
    cols: int
    wells: List[str]                   # index -> "A1"
    reporter: str                      # e.g. "SYBR"
    passive: Optional[str]             # e.g. "ROX"; None = no passive reference
    n_cycles: int                      # amplification points
    amp_reporter: np.ndarray           # (n_wells, n_cycles)
    amp_passive: Optional[np.ndarray]  # (n_wells, n_cycles) or None
    melt_temp: Optional[np.ndarray]    # (n_wells, n_melt) or None
    melt_reporter: Optional[np.ndarray]
    file_settings: dict
    run_info: dict
    placeholder_setup: bool
    setup_map: Dict[str, Tuple[str, str]] = field(default_factory=dict)   # well -> (gene, sample)
    vendor: Optional[Dict[str, dict]] = None    # well -> {"ct": float|None, "amp_status": int|None}
    vendor_error: Optional[str] = None
    warnings: List[str] = field(default_factory=list)


# ── Container ───────────────────────────────────────────────────────────────

class _Zip:
    def __init__(self, data: bytes):
        if not isinstance(data, (bytes, bytearray)) or not bytes(data[:4]) == b"PK\x03\x04":
            raise EdsError("This isn't a QuantStudio .eds file (it is not a zip archive).")
        try:
            self.z = zipfile.ZipFile(io.BytesIO(data))
            infos = self.z.infolist()
        except (zipfile.BadZipFile, zipfile.LargeZipFile, ValueError, OSError) as e:
            raise EdsError(f"The .eds file is damaged and can't be opened ({e}).") from e
        if len(infos) > MAX_MEMBERS:
            raise EdsError("The .eds file has too many entries to be a QuantStudio run file.")
        self.infos = {i.filename: i for i in infos if not i.is_dir()}
        self.lower = {n.lower(): n for n in self.infos}
        self.total = 0

    def names(self) -> List[str]:
        return list(self.lower)

    def find(self, fname: str) -> Optional[str]:
        """The member `apldbio/sds/<fname>` (case-insensitive), if present."""
        want = "apldbio/sds/" + fname.lower()
        if want in self.lower:
            return self.lower[want]
        for low, real in self.lower.items():
            if low.endswith("/" + want):
                return real
        return None

    def read(self, member: str) -> bytes:
        info = self.infos[member]
        if info.file_size > MAX_MEMBER:
            raise EdsError(f"The .eds file is too large to read ({member.rsplit('/', 1)[-1]} is over "
                           f"{MAX_MEMBER >> 20} MB).")
        if self.total + info.file_size > MAX_TOTAL:
            raise EdsError(f"The .eds file is too large to read (over {MAX_TOTAL >> 20} MB uncompressed).")
        try:
            with self.z.open(info) as fh:
                data = fh.read(MAX_MEMBER + 1)   # never trust the header's size alone
        except (zipfile.BadZipFile, RuntimeError, NotImplementedError, OSError, EOFError) as e:
            raise EdsError(f"The .eds file is damaged ({member.rsplit('/', 1)[-1]}: {e}).") from e
        if len(data) > MAX_MEMBER:
            raise EdsError(f"The .eds file is too large to read ({member.rsplit('/', 1)[-1]}).")
        self.total += len(data)
        if self.total > MAX_TOTAL:
            raise EdsError(f"The .eds file is too large to read (over {MAX_TOTAL >> 20} MB uncompressed).")
        return data

    def read_opt(self, fname: str) -> Optional[bytes]:
        m = self.find(fname)
        return self.read(m) if m else None


_DTD = re.compile(rb"<!\s*(DOCTYPE|ENTITY)", re.I)


class _DtdFound(Exception):
    pass


def _refuse_dtd(*_args) -> None:
    raise _DtdFound()


def _xml(data: bytes, what: str) -> ET.Element:
    """Parse untrusted XML: anything with a DOCTYPE/ENTITY declaration is
    refused first (no entity expansion, no external references).

    The byte regex only catches ASCII-compatible encodings, so a first pass
    with expat itself (which decodes UTF-16 etc. exactly as the real parse
    will) stops at the start of any DOCTYPE, before an entity is declared or
    expanded, whatever the encoding."""
    refused = f"The .eds file's {what} contains a DOCTYPE or ENTITY declaration, which isn't allowed."
    if _DTD.search(data):
        raise EdsError(refused)
    p = _expat.ParserCreate()
    p.StartDoctypeDeclHandler = _refuse_dtd
    p.EntityDeclHandler = _refuse_dtd
    p.UnparsedEntityDeclHandler = _refuse_dtd
    p.NotationDeclHandler = _refuse_dtd
    p.ExternalEntityRefHandler = _refuse_dtd
    try:
        p.SetParamEntityParsing(_expat.XML_PARAM_ENTITY_PARSING_NEVER)
    except AttributeError:          # very old expat bindings
        pass
    try:
        p.Parse(data, True)
    except _DtdFound:
        raise EdsError(refused) from None
    except _expat.ExpatError as e:
        raise EdsError(f"The .eds file's {what} is damaged ({e}).") from e
    try:
        return ET.fromstring(data)
    except ET.ParseError as e:
        raise EdsError(f"The .eds file's {what} is damaged ({e}).") from e


def detect_dialect(names: List[str]) -> str:
    """'sds1' | 'json2' | 'sds7500' | 'sds1-nodata' | 'unknown' from the
    (lower-cased) member names."""
    low = [n.lower() for n in names]

    def has(suffix: str) -> bool:
        return any(n == suffix or n.endswith("/" + suffix) for n in low)

    if has("apldbio/sds/multicomponentdata.xml"):
        return "sds1"
    if has("primary/multicomponent_data.json") or has("setup/plate_setup.json") or has("primary/analysis_result.json"):
        return "json2"
    if has("apldbio/sds/multicomponent_data.txt"):
        return "sds7500"
    if has("apldbio/sds/experiment.xml") or has("apldbio/sds/plate_setup.xml"):
        return "sds1-nodata"
    return "unknown"


def well_name(index: int, cols: int) -> str:
    return f"{ROWS[index // cols]}{index % cols + 1}"


# ── Small XML helpers ───────────────────────────────────────────────────────

def _text(el: Optional[ET.Element], path: str, default: Optional[str] = None) -> Optional[str]:
    if el is None:
        return default
    t = el.findtext(path)
    return t.strip() if t is not None else default


def _int(s, default=None):
    try:
        return int(str(s).strip())
    except (TypeError, ValueError):
        return default


def _float(s, default=None):
    try:
        v = float(str(s).strip())
    except (TypeError, ValueError):
        return default
    return v if np.isfinite(v) else default


def _bool(s, default=None):
    if s is None:
        return default
    t = str(s).strip().lower()
    if t in ("true", "1", "yes"):
        return True
    if t in ("false", "0", "no"):
        return False
    return default


# ── Members ─────────────────────────────────────────────────────────────────

def parse_manifest(data: Optional[bytes]) -> dict:
    out = {}
    if not data:
        return out
    for line in data.decode("utf-8", "replace").splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            out[k.strip()] = v.strip()
    return out


def parse_experiment(data: Optional[bytes]) -> dict:
    if not data:
        return {}
    root = _xml(data, "experiment.xml")
    return {
        "run_state": _text(root, "RunState"),
        "final_analysis": _bool(_text(root, "FinalAnalysisCompleted")),
        "start_ms": _int(_text(root, "RunStartTime")),
        "end_ms": _int(_text(root, "RunEndTime")),
        "chemistry": _text(root, "ChemistryType"),
        "plate_type": _text(root, "PlateTypeID"),
        "block": _text(root, "BlockTypeID"),
        "experiment_type": _text(root, "Type/Id"),
    }


def parse_plate_setup(data: Optional[bytes]) -> dict:
    """{rows, cols, passive, samples: {idx: name}, detectors: {idx: [{name,
    reporter, quencher, task}]}, omitted: [idx]}"""
    out = {"rows": None, "cols": None, "passive": None, "samples": {}, "detectors": {}, "omitted": [],
           "passive_given": False}
    if not data:
        return out
    root = _xml(data, "plate_setup.xml")
    out["rows"] = _int(_text(root, "Rows")) or _int(_text(root, "PlateKind/RowCount"))
    out["cols"] = _int(_text(root, "Columns")) or _int(_text(root, "PlateKind/ColumnCount"))
    if out["rows"] is None or out["cols"] is None:
        m = re.search(r"(\d+)\s*X\s*(\d+)", _text(root, "PlateKind/Type", "") or "", re.I)
        if m:
            out["rows"], out["cols"] = int(m.group(1)), int(m.group(2))
    pr = root.find("PassiveReferenceDye")
    if pr is not None:
        out["passive_given"] = True
        t = (pr.text or "").strip()
        out["passive"] = None if t.upper() in ("", "NULL", "NONE") else t
    for fm in root.findall("FeatureMap"):
        fid = _text(fm, "Feature/Id", "")
        for fv in fm.findall("FeatureValue"):
            idx = _int(_text(fv, "Index"))
            if idx is None:
                continue
            if fid == "sample":
                name = _text(fv, "FeatureItem/Sample/Name")
                if name:
                    out["samples"][idx] = name
            elif fid == "detector-task":
                tasks = []
                for dt in fv.findall("FeatureItem/DetectorTaskList/DetectorTask"):
                    tasks.append({"name": _text(dt, "Detector/Name") or "",
                                  "reporter": _text(dt, "Detector/Reporter") or "",
                                  "quencher": _text(dt, "Detector/Quencher") or "",
                                  "task": _text(dt, "Task") or ""})
                if tasks:
                    out["detectors"][idx] = tasks
    for w in root.findall("Wells/Well"):
        if _bool(_text(w, "IsOmit")):
            idx = _int(_text(w, "Index"))
            if idx is not None:
                out["omitted"].append(idx)
    return out


def _setting_value(item: Optional[ET.Element]):
    if item is None:
        return None
    typ = (item.get("type") or "").lower()
    child = next(iter(item), None)
    raw = (child.text if child is not None else item.text) or ""
    if typ == "boolean":
        return _bool(raw)
    if typ in ("integer", "int", "long"):
        return _int(raw)
    if typ in ("double", "float"):
        return _float(raw)
    return raw.strip()


def parse_analysis_protocol(data: Optional[bytes]) -> dict:
    """Flatten analysis_protocol.xml into what the app shows and uses:
    {auto_threshold, threshold, auto_baseline, baseline: [s, e], smoothing,
    algorithm, data_select: {stage, step, point, melt_stage}, detectors:
    {name: {...}}, qc_criteria: {code: {enabled, criteria}}}. Missing values
    are None (the analysis then uses its own defaults)."""
    out = {"auto_threshold": None, "threshold": None, "auto_baseline": None, "baseline": None,
           "smoothing": None, "algorithm": None, "data_select": {}, "detectors": {}, "qc_criteria": {}}
    if not data:
        return out
    root = _xml(data, "analysis_protocol.xml")
    blocks: List[Tuple[str, dict]] = []
    for s in root.iter("JaxbAnalysisSettings"):
        typ = (_text(s, "Type", "") or "").rsplit(".", 1)[-1]
        vals = {}
        for v in s.findall("JaxbSettingValue"):
            name = _text(v, "Name")
            if name:
                vals[name] = _setting_value(v.find("JaxbValueItem"))
        blocks.append((typ, vals))
    default_det = None
    for typ, vals in blocks:
        if typ == "ISignalSmoothingSettings":
            out["smoothing"] = vals.get("SignalSmoothing")
        elif typ == "IAlgorithmSelectSettings":
            out["algorithm"] = vals.get("AlgorithmName")
        elif typ == "IDataSelectSettings":
            out["data_select"] = {"stage": vals.get("StageNum"), "step": vals.get("StepNum"),
                                  "point": vals.get("PointNum"), "melt_stage": vals.get("MeltStageNum")}
        elif typ == "IDetectorSettings":
            det = {"auto_threshold": vals.get("AutoCt"), "threshold": vals.get("Threshold"),
                   "auto_baseline": vals.get("AutoBaseline"),
                   "baseline": [vals.get("BaselineStart"), vals.get("BaselineStop")]}
            name = vals.get("ObjectName") or ""
            if name and "DEFAULT_SETTINGS" not in name:
                out["detectors"][name] = det
            elif default_det is None:
                default_det = det
        elif typ == "IWellSettings" and out["baseline"] is None:
            if vals.get("BaselineStart") is not None and vals.get("BaselineStop") is not None:
                out["baseline"] = [vals.get("BaselineStart"), vals.get("BaselineStop")]
    det = default_det or (next(iter(out["detectors"].values())) if out["detectors"] else None)
    if det:
        out["auto_threshold"] = det["auto_threshold"]
        out["threshold"] = det["threshold"]
        out["auto_baseline"] = det["auto_baseline"]
        if None not in det["baseline"]:
            out["baseline"] = det["baseline"]
    for s in root.iter("AnalysisSetting"):
        code = _text(s, "Type")
        if not code:
            continue
        item = {}
        for v in s.findall("SettingValue"):
            name = _text(v, "Name")
            if name in ("enabled", "criteria"):
                item[name] = _bool(_text(v, "BooleanValue")) if name == "enabled" else _text(v, "StringValue")
        out["qc_criteria"][code] = item
    return out


def _floats(text: Optional[str]) -> np.ndarray:
    if not text:
        return np.zeros(0)
    t = text.strip().strip("[]")
    try:
        return np.array([x for x in re.split(r"[,\s]+", t) if x], dtype=float)
    except ValueError as e:
        raise EdsError(f"The .eds file's multicomponent data has a value that isn't a number ({e}).") from e


def parse_multicomponent(data: bytes, n_wells_expected: Optional[int] = None) -> dict:
    """{n_wells, n_points, stage_flags, points: (n,4) int [stage, cycle, step,
    point], temps: (n_wells, n_points) or None, dyes: {idx: [dye]},
    signal: {idx: [np.ndarray per dye]}}"""
    root = _xml(data, "multicomponentdata.xml")
    nw = _int(_text(root, "WellCount"))
    npts = _int(_text(root, "CycleCount"))
    if not nw or not npts or nw <= 0 or npts <= 0:
        raise EdsError("The .eds file's multicomponent data has no well or point count — re-save the file after the run finished.")
    if nw not in PLATES:
        raise EdsError(f"This .eds file is for a {nw}-well plate; only 96- and 384-well plates are supported.")
    if n_wells_expected and nw != n_wells_expected:
        raise EdsError(f"The .eds file is inconsistent: {nw} wells of data on a {n_wells_expected}-well plate.")
    cps = _CP_RE.findall(_text(root, "CollectionPoints", "") or "")
    if len(cps) != npts:
        raise EdsError(f"The .eds file is inconsistent: {len(cps)} collection points listed, {npts} expected.")
    points = np.array([[int(a) for a in c] for c in cps], dtype=int)
    flags_txt = _text(root, "TCStageFlags")
    stage_flags = None
    if flags_txt:
        try:
            stage_flags = [int(x) for x in json.loads(flags_txt)]
        except (ValueError, TypeError):
            stage_flags = None
        if stage_flags is not None and len(stage_flags) != npts:
            raise EdsError("The .eds file is inconsistent: the stage list doesn't match the number of points.")
    temps = _floats(_text(root, "SampleTemperatures"))
    if temps.size == 0:
        temps = None
    elif temps.size != nw * npts:
        raise EdsError(f"The .eds file is inconsistent: {temps.size} temperatures for {nw} wells × {npts} points.")
    else:
        temps = temps.reshape(nw, npts)      # well-major
    dyes: Dict[int, List[str]] = {}
    for dd in root.findall("DyeData"):
        w = _int(dd.get("WellIndex"))
        if w is None or not 0 <= w < nw:
            raise EdsError(f"The .eds file is inconsistent: dye list for well index {dd.get('WellIndex')} of {nw}.")
        dyes[w] = [x.strip() for x in (_text(dd, "DyeList", "") or "").strip("[]").split(",") if x.strip()]
    signal: Dict[int, List[np.ndarray]] = {}
    for sd in root.findall("SignalData"):
        w = _int(sd.get("WellIndex"))
        if w is None or not 0 <= w < nw:
            raise EdsError(f"The .eds file is inconsistent: signal for well index {sd.get('WellIndex')} of {nw}.")
        arrs = []
        for cd in sd.findall("CycleData"):
            try:
                a = np.asarray(json.loads(cd.text or "[]"), dtype=float)
            except (ValueError, TypeError):
                a = _floats(cd.text)
            if a.ndim != 1 or a.size != npts:
                raise EdsError(f"The .eds file is inconsistent: well {well_name_safe(w, nw)} has {a.size} "
                               f"readings, {npts} expected.")
            arrs.append(a)
        signal[w] = arrs
    if not signal:
        raise EdsError("The .eds file has no fluorescence data — re-save the file after the run finished.")
    return {"n_wells": nw, "n_points": npts, "stage_flags": stage_flags, "points": points,
            "temps": temps, "dyes": dyes, "signal": signal}


def well_name_safe(index: int, n_wells: int) -> str:
    cols = PLATES.get(n_wells, (None, None))[1]
    return well_name(index, cols) if cols else f"#{index}"


def select_stages(points: np.ndarray, data_select: dict) -> Tuple[np.ndarray, np.ndarray, str]:
    """Indices (into the collection points) of the amplification reads, one
    per cycle in cycle order, and of the melt reads in point order. Uses the
    file's IDataSelectSettings (StageNum/StepNum/PointNum, MeltStageNum) when
    they are consistent with the points, else the points' structure: the
    stage that steps through cycles is the amplification, a stage with many
    points in one cycle is the melt. Returns (amp_idx, melt_idx, how)."""
    stg, cyc, stp, pt = points[:, 0], points[:, 1], points[:, 2], points[:, 3]

    def amp_from(stage, step=None, point=None):
        m = stg == stage
        if not m.any() or len(np.unique(cyc[m])) < 2:
            return None
        if step is not None and len(np.unique(stp[m])) > 1 and (m & (stp == step)).any():
            m = m & (stp == step)
        if point is not None and (m & (pt == point)).any():
            # one read per cycle: if a step reads more than one point, keep the asked one
            per = np.bincount(cyc[m]).max()
            if per > 1:
                m = m & (pt == point)
        idx = np.where(m)[0]
        # one point per cycle (first if repeated), in cycle order
        seen, keep = set(), []
        for i in sorted(idx, key=lambda i: (cyc[i], i)):
            if cyc[i] not in seen:
                seen.add(cyc[i])
                keep.append(i)
        return np.array(keep, dtype=int) if len(keep) >= 2 else None

    def melt_from(stage, exclude):
        if stage is None or stage == exclude:
            return None
        m = stg == stage
        if m.sum() < 2 or len(np.unique(cyc[m])) > 1:
            return None
        return np.where(m)[0]

    ds = data_select or {}
    how = "file"
    amp = amp_from(ds.get("stage"), ds.get("step"), ds.get("point")) if ds.get("stage") is not None else None
    amp_stage = ds.get("stage") if amp is not None else None
    if amp is None:
        how = "structure"
        best = None
        for s in np.unique(stg):
            n = len(np.unique(cyc[stg == s]))
            if n >= 2 and (best is None or n > best[0]):
                best = (n, s)
        if best is None:
            raise EdsError("The .eds file has no amplification data (no stage with cycle-by-cycle reads).")
        amp_stage = int(best[1])
        amp = amp_from(amp_stage, ds.get("step"), ds.get("point"))
        if amp is None:
            raise EdsError("The .eds file has no amplification data (no stage with cycle-by-cycle reads).")
    melt = melt_from(ds.get("melt_stage"), amp_stage)
    if melt is None:
        best = None
        for s in np.unique(stg):
            if s == amp_stage:
                continue
            m = stg == s
            if len(np.unique(cyc[m])) == 1 and m.sum() >= 10 and (best is None or m.sum() > best[0]):
                best = (int(m.sum()), int(s))
        melt = np.where(stg == best[1])[0] if best else np.zeros(0, dtype=int)
        if ds.get("melt_stage") is not None:
            how = "structure"
    return amp, melt, how


def _undetermined_ct(s: str, n_cycles: int) -> Optional[float]:
    v = _float(s)
    if v is None or v <= 0 or v >= n_cycles:
        return None
    return v


def parse_vendor_results(txt: bytes, n_cycles: int) -> Dict[int, dict]:
    """analysis_result.txt (Design & Analysis desktop v1): {0-based Well:
    {"ct": float|None, "amp_status": int|None, "sample", "detector"}}. The
    header row starts with "Well"; record rows start with the well number;
    continuation rows ("Rn values", "Delta Rn values", "DDCT Values") are
    skipped. Ct "Undetermined", or Ct >= the number of cycles (how these
    instruments write undetermined), is None."""
    text = txt.decode("utf-8-sig", "replace") if isinstance(txt, (bytes, bytearray)) else str(txt)
    header = None
    out: Dict[int, dict] = {}
    for line in text.splitlines():
        cells = [c.strip() for c in line.split("\t")]
        if not cells or not cells[0]:
            continue
        if header is None:
            if cells[0].lower() == "well":
                header = [c.lower() for c in cells]
            continue
        if not cells[0].isdigit():
            continue
        row = dict(zip(header, cells))
        ct_key = next((k for k in header if k in ("ct", "cт", "cq", "c\u0442")), None)
        if ct_key is None:
            raise EdsError("analysis_result.txt has no Ct column.")
        well = int(cells[0])
        if well in out:      # one record per well x detector; multiplex isn't supported
            continue
        amp = _int(row.get("amp status"))
        out[well] = {"ct": _undetermined_ct(row.get(ct_key, ""), n_cycles), "amp_status": amp,
                     "sample": row.get("sample name", ""), "detector": row.get("detector", "")}
    if header is None:
        raise EdsError("analysis_result.txt has no results table (no row starting with Well).")
    return out


# ── Whole file ──────────────────────────────────────────────────────────────

def _is_placeholder(samples: Dict[int, str], detectors: Dict[int, list]) -> bool:
    names_s = set(samples.values())
    names_t = {t["name"] for ts in detectors.values() for t in ts if t.get("name")}
    if not names_s and not names_t:
        return True
    return (all(_PLACEHOLDER_SAMPLE.match(s) for s in names_s)
            and all(_PLACEHOLDER_TARGET.match(t) for t in names_t))


def read_eds(data: bytes) -> EdsRun:
    z = _Zip(data)
    dialect = detect_dialect(z.names())
    if dialect == "json2":
        raise EdsError("This .eds was saved by QuantStudio Design & Analysis 2, which isn't supported yet — "
                       "please share an example file so it can be added.")
    if dialect == "sds7500":
        raise EdsError("This .eds is from a 7500 / StepOne-style instrument, which isn't supported yet — "
                       "please share an example file so it can be added.")
    if dialect == "sds1-nodata":
        raise EdsError("This .eds has no fluorescence data — re-save the file after the run finished.")
    if dialect != "sds1":
        raise EdsError("This doesn't look like a QuantStudio .eds file (no apldbio/sds data inside).")

    manifest = parse_manifest(z.read_opt("Manifest.mf"))
    exp = parse_experiment(z.read_opt("experiment.xml"))
    setup = parse_plate_setup(z.read_opt("plate_setup.xml"))
    proto = parse_analysis_protocol(z.read_opt("analysis_protocol.xml"))
    mc = parse_multicomponent(z.read(z.find("multicomponentdata.xml")))
    nw = mc["n_wells"]

    rows, cols = setup["rows"], setup["cols"]
    if not rows or not cols:
        m = re.search(r"(\d+)\s*X\s*(\d+)", exp.get("plate_type") or "", re.I)
        if m:
            rows, cols = int(m.group(1)), int(m.group(2))
    if not rows or not cols:
        rows, cols = PLATES.get(nw, (None, None))
    if rows and cols and (rows, cols) not in PLATES.values():
        raise EdsError(f"This .eds file is for a {rows}×{cols} plate; only 96- and 384-well plates are supported.")
    if not rows or not cols or rows * cols != nw or rows > len(ROWS):
        raise EdsError(f"The .eds file's plate layout ({rows}×{cols}) doesn't match its {nw} wells of data.")
    wells = [well_name(i, cols) for i in range(nw)]

    # Dyes: the passive reference from the setup; the reporter per well from
    # its detector (target), else the one dye that isn't the passive one.
    all_dyes = {d for ds in mc["dyes"].values() for d in ds}
    passive = setup["passive"] if setup["passive_given"] else ("ROX" if "ROX" in all_dyes else None)
    if passive is not None and passive not in all_dyes:
        passive = None
    for idx, tasks in setup["detectors"].items():
        if len({t["reporter"] for t in tasks if t["reporter"]}) > 1 or len(tasks) > 1:
            raise EdsError("Multiplex .eds files (more than one target per well) aren't supported yet.")
    n_pts = mc["n_points"]
    reporter_of: Dict[int, str] = {}
    for i in range(nw):
        dl = mc["dyes"].get(i)
        if dl is None or i not in mc["signal"]:
            continue
        rep = None
        tasks = setup["detectors"].get(i)
        if tasks and tasks[0]["reporter"] in dl:
            rep = tasks[0]["reporter"]
        else:
            others = [d for d in dl if d != passive]
            if len(others) == 1:
                rep = others[0]
            elif len(others) > 1:
                raise EdsError("Multiplex .eds files (more than one reporter dye per well) aren't supported yet.")
        if rep is None:
            raise EdsError(f"The .eds file has no reporter dye for well {wells[i]}.")
        if len(mc["signal"][i]) != len(dl):
            raise EdsError(f"The .eds file is inconsistent: well {wells[i]} lists {len(dl)} dyes but has "
                           f"{len(mc['signal'][i])} signal rows.")
        reporter_of[i] = rep
    if not reporter_of:
        raise EdsError("The .eds file has no fluorescence data — re-save the file after the run finished.")

    amp_idx, melt_idx, _how = select_stages(mc["points"], proto.get("data_select") or {})
    n_cycles = len(amp_idx)
    full_rep = np.zeros((nw, n_pts))
    full_pas = np.zeros((nw, n_pts)) if passive else None
    for i, rep in reporter_of.items():
        dl = mc["dyes"][i]
        full_rep[i] = mc["signal"][i][dl.index(rep)]
        if passive and passive in dl:
            full_pas[i] = mc["signal"][i][dl.index(passive)]
    amp_reporter = full_rep[:, amp_idx]
    amp_passive = full_pas[:, amp_idx] if full_pas is not None else None
    if len(melt_idx) and mc["temps"] is not None:
        melt_temp = mc["temps"][:, melt_idx]
        melt_reporter = full_rep[:, melt_idx]
    else:
        melt_temp = melt_reporter = None

    placeholder = _is_placeholder(setup["samples"], setup["detectors"])
    setup_map: Dict[str, Tuple[str, str]] = {}
    if not placeholder:
        for i in range(nw):
            s = (setup["samples"].get(i) or "").strip()
            t = setup["detectors"].get(i)
            g = (t[0]["name"] if t else "").strip()
            if s and g:
                setup_map[wells[i]] = (g, s)

    warnings: List[str] = []
    if exp.get("run_state") and exp["run_state"].upper() != "COMPLETE":
        warnings.append(f"the run didn't finish (run state {exp['run_state']})")
    missing = [wells[i] for i in range(nw) if i not in reporter_of]
    if missing:
        warnings.append(f"{len(missing)} well(s) have no data ({', '.join(missing[:5])}{'…' if len(missing) > 5 else ''})")

    vendor = vendor_error = None
    res = z.find("analysis_result.txt")
    if res:
        try:
            raw = parse_vendor_results(z.read(res), n_cycles)
            vendor = {wells[k]: v for k, v in raw.items() if 0 <= k < nw}
            if not vendor:
                raise EdsError("analysis_result.txt lists no wells.")
        except EdsError as e:
            vendor, vendor_error = None, str(e)
        except Exception as e:  # noqa: BLE001
            vendor, vendor_error = None, f"analysis_result.txt couldn't be read ({e})"

    file_settings = {
        "software": manifest.get("Implementation-Title") or "",
        "auto_threshold": proto["auto_threshold"], "threshold": proto["threshold"],
        "auto_baseline": proto["auto_baseline"], "baseline": proto["baseline"],
        "smoothing": proto["smoothing"], "algorithm": proto["algorithm"],
        "data_select": proto["data_select"], "qc_criteria": proto["qc_criteria"],
        "reporter": ",".join(sorted(set(reporter_of.values()))), "passive": passive,
        "omitted_in_file": [wells[i] for i in setup["omitted"] if 0 <= i < nw],
    }
    run_info = {k: exp.get(k) for k in ("run_state", "final_analysis", "start_ms", "end_ms", "chemistry", "block",
                                        "experiment_type")}
    return EdsRun(
        dialect="sds1",
        instrument=manifest.get("Implementation-Title") or "QuantStudio",
        spec_version=manifest.get("Specification-Version") or "",
        rows=rows, cols=cols, wells=wells,
        reporter=file_settings["reporter"], passive=passive, n_cycles=n_cycles,
        amp_reporter=amp_reporter, amp_passive=amp_passive,
        melt_temp=melt_temp, melt_reporter=melt_reporter,
        file_settings=file_settings, run_info=run_info,
        placeholder_setup=placeholder, setup_map=setup_map,
        vendor=vendor, vendor_error=vendor_error, warnings=warnings,
    )
