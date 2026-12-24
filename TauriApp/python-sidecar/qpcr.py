"""qPCR ΔΔCt analysis.

Ported from the standalone Streamlit qPCR app: parse paired run files with a
`*_platemap.txt` (well -> Gene + Sample), compute ΔΔCt fold-change, run t-test
or ANOVA+Tukey, and render a ggplot2 chart with error bars + significance
brackets. Run files are LightCycler `*_qpcr.txt` exports (Cp per well) or
Thermo QuantStudio `*_qpcr.eds` / `*.eds` run files (raw curves; Ct and melt
Tm are calculated here by qpcr_ct, unless the file carries the QuantStudio
software's own results). Every run is kept in the run library
(qpcr_library); wells can be omitted from analysis per run.

The default layout puts all genes on a single graph (genes on the x-axis,
bars/violins dodged by sample); a faceted (one panel per gene) layout is also
available. Bracket geometry — including the dodged x-positions for the
grouped layout — is computed here so the R template stays purely
presentational. Internal keys and CSV columns are Cp / dCp / ddCp whatever the
instrument calls them; figures take a `value_label` ("Cp", "Ct" or "Cq").
"""

from __future__ import annotations

import io
import itertools
import math
import os
import re
from typing import Dict, List, Optional

import numpy as np
import pandas as pd
from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool
from scipy.stats import ttest_ind
from statsmodels.stats.multicomp import pairwise_tukeyhsd

import qpcr_ct
import qpcr_eds
import qpcr_library
import r_bridge

router = APIRouter()

# Plate-map cells that mean "unassigned well" — pandas' default NA markers
# minus "NA" and "None", which are plausible sample names.
PLATEMAP_BLANKS = ["", "#N/A", "#N/A N/A", "#NA", "-1.#IND", "-1.#QNAN", "-NaN", "-nan", "1.#IND", "1.#QNAN",
                   "<NA>", "N/A", "n/a", "NULL", "null", "NaN", "nan"]


# ── Parsing ─────────────────────────────────────────────────────────────────

class QpcrFileError(ValueError):
    """A file whose table could not be found; the message is shown as is."""


def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1", errors="replace")


def _cells(line: str) -> List[str]:
    return [c.strip().strip('"').strip().lower() for c in line.split("\t")]


def _table_text(data: bytes, wants: List[set], what: str, expected: str) -> str:
    """The tab-separated table in `data`, from its header row on.

    Exports carry text before the table: the LightCycler's "Experiment: …"
    line, or a block of "#" comment lines from plate-map generators such as
    the OT-2 Config Builder. The header is the first row (within the first
    200 lines) that has a column from every set in `wants`
    (case-insensitive). Blank and "#" lines are skipped."""
    lines = _decode(data).splitlines()
    for i, line in enumerate(lines[:200]):
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        cells = set(_cells(line))
        if all(cells & w for w in wants):
            return "\n".join(lines[i:])
    raise QpcrFileError(f"{what}: couldn't find the table header ({expected}). Is this the right file?")


_POS = {"pos", "cell position", "well", "position", "well position"}


def _rename_like(df: pd.DataFrame, names: set, to: str) -> pd.DataFrame:
    for c in df.columns:
        if str(c).strip().lower() in names:
            return df.rename(columns={c: to})
    return df


def _parse_pair_wells(qpcr_bytes: bytes, platemap_bytes: bytes) -> pd.DataFrame:
    """Every plate-mapped well with its position and Cp (NaN = undetermined),
    unfiltered — what the run library stores."""
    qtext = _table_text(qpcr_bytes, [{"pos"}, {"cp"}], "qPCR file", "Pos and Cp columns")
    dq = pd.read_csv(io.StringIO(qtext), sep="\t", dtype=str, keep_default_na=False)
    dq = _rename_like(_rename_like(dq, {"pos"}, "Pos"), {"cp"}, "Cp")[["Pos", "Cp"]]
    # Plate-map labels are text: read them as such so an all-numeric Sample
    # column doesn't become "1.0" in one run and "1" in another, and a sample
    # literally named "NA" isn't read as missing.
    ptext = _table_text(platemap_bytes, [_POS, {"gene"}, {"sample"}], "Plate map", "Cell Position, Gene and Sample columns")
    dl = pd.read_csv(io.StringIO(ptext), sep="\t", dtype=str, keep_default_na=False, na_values=PLATEMAP_BLANKS)
    dl = _rename_like(_rename_like(_rename_like(dl, _POS, "Pos"), {"gene"}, "Gene"), {"sample"}, "Sample")[["Pos", "Gene", "Sample"]]
    dq["Pos"] = dq["Pos"].astype(str).str.strip()
    dl["Pos"] = dl["Pos"].str.strip()
    merged = pd.merge(dq, dl, on="Pos", how="inner").dropna(subset=["Sample", "Gene"])
    merged["Sample"] = merged["Sample"].str.strip()
    merged["Gene"] = merged["Gene"].str.strip()
    merged = merged[(merged["Sample"] != "") & (merged["Gene"] != "")]
    merged["Cp"] = pd.to_numeric(merged["Cp"], errors="coerce")
    return merged.rename(columns={"Pos": "Well"})[["Well", "Sample", "Gene", "Cp"]].reset_index(drop=True)


def _parse_pair(qpcr_bytes: bytes, platemap_bytes: bytes, drop_high_cp: bool) -> pd.DataFrame:
    df = _parse_pair_wells(qpcr_bytes, platemap_bytes).dropna(subset=["Cp"])
    if drop_high_cp:
        df = df[df["Cp"] < 35]
    return df[["Sample", "Gene", "Cp"]].reset_index(drop=True)


def _records(df: pd.DataFrame) -> List[dict]:
    """DataFrame -> JSON-safe records (NaN/inf -> None; JSON has no NaN, and an
    SD over a single replicate is NaN)."""
    clean = df.replace([np.inf, -np.inf], np.nan)
    return clean.astype(object).where(clean.notna(), None).to_dict("records")


_SUFFIXES = (  # lower-cased suffix -> kind; longest first, so "_qpcr.eds" wins over ".eds"
    ("_platemap.txt", "platemap"),
    ("_qpcr.txt", "lc"),
    ("_qpcr.eds", "eds"),
    (".eds", "eds"),
)


def _classify(name: str):
    """(kind, stem) for an uploaded file name: kind "platemap" | "lc"
    (LightCycler _qpcr.txt) | "eds" (QuantStudio _qpcr.eds or .eds) | None.
    The suffix is matched case-insensitively; the stem keeps its case."""
    base = name.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    low = base.lower()
    for suf, kind in _SUFFIXES:
        if low.endswith(suf) and len(base) > len(suf):
            return kind, base[: -len(suf)]
    return None, base


async def _read_pairs(files: List[UploadFile]):
    """Group uploaded files into run + plate-map pairs by stem. Returns
    ({stem: (kind, run_bytes, platemap_bytes)}, [unpaired file names],
    [errors], {stem: (file name, eds_bytes)} for .eds files without a plate
    map). kind is "lc" (LightCycler) or "eds" (QuantStudio). A stem given twice
    in one drop (e.g. same-named files from two folders), or as both a
    LightCycler and a QuantStudio file, is rejected rather than pairing one
    experiment's values with another's plate map."""
    run_files: Dict[str, tuple] = {}
    plate_files: Dict[str, bytes] = {}
    names: Dict[str, str] = {}
    dupes, mixed = set(), set()
    for f in files:
        data = await f.read()
        name = f.filename or ""
        kind, stem = _classify(name)
        if kind is None:
            continue
        if kind == "platemap":
            if stem in plate_files and plate_files[stem] != data:  # the same file dropped twice is fine
                dupes.add(stem)
            plate_files[stem] = data
            names.setdefault(stem + "\0p", name)
        else:
            prev = run_files.get(stem)
            if prev is not None:
                if prev[0] != kind:
                    mixed.add(stem)
                elif prev[1] != data:
                    dupes.add(stem)
            run_files[stem] = (kind, data)
            names.setdefault(stem + "\0r", name)
    errors = [f"{s}: more than one file with this name in the drop — add them separately"
              for s in sorted(dupes - mixed)]
    errors += [f"{s}: has both a LightCycler _qpcr.txt and a QuantStudio .eds file — add one of them"
               for s in sorted(mixed)]
    bad = dupes | mixed
    paired = {s: (run_files[s][0], run_files[s][1], plate_files[s])
              for s in sorted(set(run_files) & set(plate_files)) if s not in bad}
    eds_only = {s: (names[s + "\0r"], run_files[s][1]) for s in sorted(set(run_files) - set(plate_files))
                if s not in bad and run_files[s][0] == "eds"}
    unpaired = sorted([names[s + "\0r"] for s in set(run_files) - set(plate_files)
                       if s not in bad and run_files[s][0] == "lc"]
                      + [names[s + "\0p"] for s in set(plate_files) - set(run_files) if s not in bad])
    return paired, unpaired, errors, eds_only


def _stem(name: str) -> str:
    return _classify(name)[1]


@router.post("/api/qpcr/upload")
async def upload(files: List[UploadFile] = File(...), drop_high_cp: bool = False):
    """Legacy (unused by the app): LightCycler pairs only, nothing stored."""
    paired, _unpaired, errors, _eds = await _read_pairs(files)
    pairs = []
    for stem, (kind, qb, pb) in paired.items():
        if kind != "lc":
            continue
        try:
            df = _parse_pair(qb, pb, drop_high_cp)
            pairs.append({"name": stem, "records": df.to_dict("records"), "n_rows": len(df)})
        except Exception as e:  # noqa: BLE001
            errors.append(f"{stem}: {e}")

    if not pairs:
        return {"pairs": [], "genes_common": [], "genes_all": [], "samples": [],
                "errors": errors or ["No matching *_qpcr.txt / *_platemap.txt pairs found."]}

    gene_sets = [set(p["records"] and pd.DataFrame(p["records"])["Gene"].unique()) for p in pairs]
    genes_common = sorted(set.intersection(*gene_sets)) if gene_sets else []
    genes_all = sorted(set.union(*gene_sets)) if gene_sets else []
    samples = sorted({r["Sample"] for p in pairs for r in p["records"]})
    return {"pairs": pairs, "genes_common": genes_common, "genes_all": genes_all,
            "samples": samples, "errors": errors}


# ── Run library (persistent; see qpcr_library) ──────────────────────────────

def _library() -> dict:
    return {"runs": qpcr_library.list_runs(), "path": qpcr_library.db_path()}


@router.get("/api/qpcr/library")
def library():
    return _library()


def _norm_well(w) -> Optional[str]:
    """"a01" / "A1 " -> "A1"; None for anything that isn't a plate position."""
    m = _WELL_RE.match(str(w)) if w is not None else None
    return f"{m.group(1).upper()}{int(m.group(2))}" if m else None


def _platemap_layout(platemap_bytes: bytes) -> Dict[str, tuple]:
    """Plate map -> {well ("A1"): (gene, sample)}, read like the LightCycler
    path does (comment lines skipped, labels kept as text, blank wells
    dropped), with well names normalised (A01 -> A1)."""
    ptext = _table_text(platemap_bytes, [_POS, {"gene"}, {"sample"}], "Plate map", "Cell Position, Gene and Sample columns")
    dl = pd.read_csv(io.StringIO(ptext), sep="\t", dtype=str, keep_default_na=False, na_values=PLATEMAP_BLANKS)
    dl = _rename_like(_rename_like(_rename_like(dl, _POS, "Pos"), {"gene"}, "Gene"), {"sample"}, "Sample")[["Pos", "Gene", "Sample"]]
    dl = dl.dropna(subset=["Sample", "Gene"])
    out: Dict[str, tuple] = {}
    bad, twice = [], []
    for pos, gene, sample in dl.itertuples(index=False):
        gene, sample = str(gene).strip(), str(sample).strip()
        if not gene or not sample:
            continue
        w = _norm_well(pos)
        if w is None:
            bad.append(str(pos).strip())
            continue
        if w in out:
            twice.append(w)
        out[w] = (gene, sample)
    if bad:
        raise QpcrFileError(f"Plate map: {', '.join(bad[:5])} {'is' if len(bad) == 1 else 'are'} not a well position.")
    if twice:
        raise QpcrFileError(f"Plate map: well {', '.join(sorted(set(twice))[:5])} is listed more than once.")
    return out


def _f32(a):
    """Round to float32 and back: the analysis sees exactly what is stored,
    so re-analysing a stored run reproduces the import."""
    return None if a is None else np.asarray(a, dtype="<f4").astype(float)


def _r4(x, nd: int = 4):
    """Round to `nd` significant figures (curve payloads)."""
    if x is None:
        return None
    a = np.asarray(x, dtype=float)
    with np.errstate(divide="ignore", invalid="ignore"):
        mag = np.where(a == 0, 0, np.floor(np.log10(np.abs(a))))
    mag = np.nan_to_num(mag)
    scale = 10.0 ** (nd - 1 - mag)
    out = np.round(a * scale) / scale
    return [None if not math.isfinite(v) else float(v) for v in out]


def _qs_analyse(curves: dict, layout: Dict[str, tuple], settings, omitted, vendor_ct: Optional[Dict[str, Optional[float]]],
                ct_source: str, meta_base: dict, curves_by_well: Dict[str, dict],
                file_names: Optional[Dict[str, tuple]] = None):
    """Analyse a QuantStudio run and build what the library stores: (wells
    DataFrame, QsPayload, summary {n_nd, n_flag, n_vendor_missing}).

    `layout` (well -> (gene, sample)) groups the wells for the analysis, with
    hand edits applied (a well whose gene name was corrected gets that gene's
    threshold and settings); `file_names` are the names the file gives, which
    are what is stored (the edits stay separate)."""
    results, genes = qpcr_ct.analyse_run(curves, layout, settings, omitted=omitted)
    om = set(omitted or ())
    rows, qc = [], {}
    n_vendor_missing = 0
    for r in results:
        if ct_source == "vendor":
            if vendor_ct is not None and r.well in vendor_ct:
                cp = vendor_ct[r.well]
            else:
                cp = None
                n_vendor_missing += 1
        else:
            cp = r.ct
        g0, s0 = (file_names or {}).get(r.well, (r.gene, r.sample))
        rows.append({"Well": r.well, "Sample": s0, "Gene": g0, "Cp": np.nan if cp is None else float(cp)})
        qc[r.well] = {"ct_raw": r.ct_raw, "amp_status": r.amp_status, "bl_start": r.baseline[0], "bl_end": r.baseline[1],
                      "bl_slope": r.bl_slope, "bl_intercept": r.bl_intercept, "sigma": r.sigma,
                      "tm": [[round(t, 3), round(rel, 4)] for t, rel in zip(r.tm, r.tm_rel)],
                      "rox_median": r.rox_median, "flags": r.flags,
                      "vendor_ct": (vendor_ct or {}).get(r.well)}
    meta = dict(meta_base)
    meta.update({"ct_source": ct_source, "algo_version": qpcr_ct.ALGO_VERSION, "settings": settings.to_json(),
                 "gene_results": [{"gene": g.gene, "threshold": g.threshold, "threshold_mode": g.threshold_mode,
                                   "exp_lo": g.exp_lo, "exp_hi": g.exp_hi, "n_amp": g.n_amp, "tm_ref": g.tm_ref,
                                   "flags": g.flags, "baseline_mode": g.baseline_mode,
                                   "threshold_auto": g.threshold_auto} for g in genes]})
    wells_df = pd.DataFrame(rows, columns=["Well", "Sample", "Gene", "Cp"])
    payload = qpcr_library.QsPayload(meta=meta, qc=qc, curves={w: curves_by_well[w] for w in qc})
    summary = {"n_nd": int(sum(1 for r in rows if r["Well"] not in om and pd.isna(r["Cp"]))),
               "n_flag": int(sum(1 for w, q in qc.items() if w not in om and q["flags"])),
               "n_vendor_missing": n_vendor_missing}
    return wells_df, payload, summary


def _stack(names: List[str], by_well: Dict[str, dict], key: str):
    arrs = [by_well[w].get(key) for w in names]
    if not arrs or any(a is None for a in arrs):
        return None
    if len({a.size for a in arrs}) != 1:
        return None
    return np.vstack(arrs)


def _qs_stored(run_id: int):
    """A stored QuantStudio run, ready to re-analyse: (run, meta, wells,
    curves dict, layout, curves_by_well, vendor_ct). HTTP errors if it is gone
    or isn't a QuantStudio run."""
    run = qpcr_library.get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="This run is no longer in the library — refresh the list.")
    meta = qpcr_library.get_meta(run_id)
    if run["source"] != "quantstudio" or meta is None:
        raise HTTPException(status_code=400, detail="Only QuantStudio runs have analysis settings.")
    wells = qpcr_library.load_wells(run_id)
    by_well = qpcr_library.load_curves(run_id)
    names = [w["well"] for w in wells if w["well"] in by_well]
    # Grouped as the analysis sees the wells (hand edits applied); the stored
    # names stay the file's (see _qs_analyse's file_names).
    layout = _with_edits({w["well"]: (w["gene"], w["sample"]) for w in wells if w["well"] in by_well},
                         qpcr_library.read_edits(run_id))
    if not names:
        raise HTTPException(status_code=400, detail="This run has no stored curves — import the .eds file again.")
    curves = {"wells": names, "amp_reporter": _stack(names, by_well, "amp_reporter"),
              "amp_passive": _stack(names, by_well, "amp_passive"),
              "melt_temp": _stack(names, by_well, "melt_temp") if meta.get("has_melt") else None,
              "melt_reporter": _stack(names, by_well, "melt_reporter") if meta.get("has_melt") else None}
    if curves["amp_reporter"] is None:
        raise HTTPException(status_code=400, detail="This run's stored curves are damaged — import the .eds file again.")
    qc = qpcr_library.load_qc(run_id)
    vendor_ct = {w: q.get("vendor_ct") for w, q in qc.items()} if meta.get("ct_source") == "vendor" else None
    return run, meta, wells, curves, layout, by_well, vendor_ct


def _with_edits(layout: Dict[str, tuple], edits: Dict[str, dict]) -> Dict[str, tuple]:
    """well -> (gene, sample) with hand-edited names applied."""
    out = {}
    for w, (g, smp) in layout.items():
        e = edits.get(w)
        out[w] = ((e["gene"] if e and e["gene"] is not None else g), (e["sample"] if e and e["sample"] is not None else smp))
    return out


def _file_names(wells: List[dict]) -> Dict[str, tuple]:
    return {w["well"]: (w["gene"], w["sample"]) for w in wells if w["well"]}


def _meta_base(meta: dict) -> dict:
    return {k: meta.get(k) for k in ("instrument", "file_kind", "value_label", "n_cycles", "plate_rows", "plate_cols",
                                     "has_melt", "file_settings", "run_info")}


def _import_eds(stem: str, data: bytes, platemap: Optional[bytes], existing: Optional[dict], notes: List[str],
                run: Optional[qpcr_eds.EdsRun] = None) -> bool:
    """Read (unless `run` is given), analyse and store one QuantStudio run.
    Returns True if it replaced a run of the same name. Raises
    QpcrFileError / EdsError."""
    if run is None:
        run = qpcr_eds.read_eds(data)
    if platemap is not None:
        layout = _platemap_layout(platemap)
    else:
        layout = dict(run.setup_map)
        notes.append(f"{stem}: no plate map — gene and sample names were taken from the .eds file.")
    on_plate = set(run.wells)
    unknown = [w for w in layout if w not in on_plate]
    if unknown:
        raise QpcrFileError(f"the plate map names wells that aren't on this {run.rows * run.cols}-well plate "
                            f"({', '.join(unknown[:5])}{'…' if len(unknown) > 5 else ''})")
    names = [w for w in run.wells if w in layout]
    if not names:
        raise QpcrFileError("no wells matched the plate map")
    idx = [run.wells.index(w) for w in names]
    has_melt = run.melt_temp is not None and run.melt_reporter is not None and run.melt_temp.shape[1] > 0
    by_well = {}
    for w, i in zip(names, idx):
        by_well[w] = {"amp_reporter": _f32(run.amp_reporter[i]),
                      "amp_passive": _f32(run.amp_passive[i]) if run.amp_passive is not None else None,
                      "melt_temp": _f32(run.melt_temp[i]) if has_melt else None,
                      "melt_reporter": _f32(run.melt_reporter[i]) if has_melt else None}
    curves = {"wells": names, "amp_reporter": _stack(names, by_well, "amp_reporter"),
              "amp_passive": _stack(names, by_well, "amp_passive"),
              "melt_temp": _stack(names, by_well, "melt_temp") if has_melt else None,
              "melt_reporter": _stack(names, by_well, "melt_reporter") if has_melt else None}

    settings, omitted = None, set()
    if existing is not None:
        if existing["source"] == "quantstudio":
            prev = qpcr_library.get_meta(existing["id"])
            if prev:
                try:
                    ps = qpcr_ct.CtSettings.from_json(prev.get("settings"))
                    if ps.to_json() != qpcr_ct.default_settings(prev.get("file_settings")).to_json():
                        settings = ps
                        notes.append(f"{stem}: kept your analysis settings from the previous import.")
                except ValueError:
                    settings = None
        elif existing["source"] == "lightcycler":
            notes.append(f"{stem}: replaced the LightCycler run of the same name with QuantStudio data.")
        kept = {w["key"] for w in qpcr_library.load_wells(existing["id"]) if w["omitted"]} & set(names)
        if kept:
            omitted |= kept
            notes.append(f"{stem}: kept {len(kept)} omitted well{'s' if len(kept) != 1 else ''} from the previous import.")
    in_file = set(run.file_settings.get("omitted_in_file") or []) & set(names) - omitted
    if in_file:
        omitted |= in_file
        notes.append(f"{stem}: {len(in_file)} well{'s' if len(in_file) != 1 else ''} marked as omitted in the "
                     f"QuantStudio file {'are' if len(in_file) != 1 else 'is'} omitted here too.")
    if settings is None:
        settings = qpcr_ct.default_settings(run.file_settings)

    vendor_ct = None
    ct_source = "computed"
    if run.vendor:
        vendor_ct = {w: v.get("ct") for w, v in run.vendor.items() if w in layout}
        if vendor_ct:
            ct_source = "vendor"
        else:
            vendor_ct = None
    meta_base = {"instrument": run.instrument, "file_kind": "eds-" + run.dialect, "value_label": "Ct",
                 "n_cycles": run.n_cycles, "plate_rows": run.rows, "plate_cols": run.cols, "has_melt": has_melt,
                 "file_settings": run.file_settings, "run_info": run.run_info}
    # The previous import's hand edits carry over (save_run_id), so analyse
    # with them too: a corrected gene name groups its wells with that gene.
    prev_edits = qpcr_library.read_edits(existing["id"]) if existing is not None else {}
    wells_df, payload, summ = _qs_analyse(curves, _with_edits(layout, prev_edits), settings, omitted, vendor_ct, ct_source,
                                          meta_base, by_well, file_names=dict(layout))
    replaced, _new_id = qpcr_library.save_run_id(stem, "quantstudio", wells_df, qs=payload, omitted=omitted, notes=notes)
    if ct_source == "vendor":
        msg = (f"{stem}: Ct taken from the QuantStudio analysis saved in the file; the app's own calculation is "
               f"kept for checking. {summ['n_nd']} undetermined, {summ['n_flag']} wells flagged — see QC curves.")
        if summ["n_vendor_missing"]:
            msg += f" {summ['n_vendor_missing']} wells have no QuantStudio result and are undetermined."
    else:
        why = (f"the QuantStudio results in the file couldn't be read ({run.vendor_error})" if run.vendor_error
               else "the file has no QuantStudio analysis results")
        msg = (f"{stem}: Ct calculated by the app ({why}); {summ['n_nd']} undetermined, "
               f"{summ['n_flag']} wells flagged — see QC curves.")
    notes.append(msg)
    for w in run.warnings:
        notes.append(f"{stem}: {w}.")
    return replaced


def _store_pairs(paired: Dict[str, tuple], eds_only: Optional[Dict[str, tuple]] = None):
    """Store each pair (and each .eds that names its own genes and samples).
    Returns (added, replaced, errors, notes, unpaired file names)."""
    added, replaced, errors, notes, unpaired = [], [], [], [], []
    jobs = [(stem, kind, qb, pb) for stem, (kind, qb, pb) in paired.items()]
    jobs += [(stem, "eds", qb, None) for stem, (_name, qb) in (eds_only or {}).items()]
    for stem, kind, qb, pb in sorted(jobs, key=lambda j: j[0]):
        pre = None
        if kind == "eds" and pb is None:
            # No plate map: usable only if the .eds itself names genes and samples.
            try:
                pre = qpcr_eds.read_eds(qb)
            except Exception as e:  # noqa: BLE001
                errors.append(f"{stem}: {e}")
                continue
            if pre.placeholder_setup or not pre.setup_map:
                unpaired.append(eds_only[stem][0])
                continue
        existing = qpcr_library.find_run(stem)
        if existing and existing["source"] == "manual":
            errors.append(f"{stem}: a manually entered plate already has this name — rename or remove it first")
            continue
        try:
            if kind == "eds":
                rep = _import_eds(stem, qb, pb, existing, notes, run=pre)
            else:
                wells = _parse_pair_wells(qb, pb)
                if wells.empty:
                    errors.append(f"{stem}: no wells matched the plate map")
                    continue
                omitted = set()
                if existing:
                    keys = {qpcr_library.well_key(None if pd.isna(w) else str(w), i)
                            for i, w in enumerate(wells["Well"], start=1)}
                    omitted = {w["key"] for w in qpcr_library.load_wells(existing["id"]) if w["omitted"]} & keys
                    if existing["source"] == "quantstudio":
                        notes.append(f"{stem}: replaced the QuantStudio run of the same name with LightCycler data.")
                    if omitted:
                        notes.append(f"{stem}: kept {len(omitted)} omitted well{'s' if len(omitted) != 1 else ''} "
                                     f"from the previous import.")
                rep = qpcr_library.save_run(stem, "lightcycler", wells, omitted=omitted, notes=notes)
            (replaced if rep else added).append(stem)
        except Exception as e:  # noqa: BLE001
            errors.append(f"{stem}: {e}")
    return added, replaced, errors, notes, unpaired


@router.post("/api/qpcr/library/import")
async def library_import(files: List[UploadFile] = File(...)):
    """Parse LightCycler / QuantStudio run files with their plate maps and
    store them (same run name replaces)."""
    paired, unpaired, errors, eds_only = await _read_pairs(files)
    # Parsing + SQLite writes are blocking; keep them off the event loop so a
    # slow or locked database can't stall /api/health or other requests.
    added, replaced, store_errors, notes, more_unpaired = await run_in_threadpool(_store_pairs, paired, eds_only)
    lib = await run_in_threadpool(_library)
    return {"added": added, "replaced": replaced, "unpaired": sorted(unpaired + more_unpaired),
            "errors": errors + store_errors, "notes": notes, **lib}


class ManualRunRequest(BaseModel):
    name: str
    records: List[dict]             # [{Well?, Sample, Gene, Cp}]
    replaces: Optional[str] = None  # the manual run this plate was saved as (rename)


@router.post("/api/qpcr/library/manual")
def library_manual(body: ManualRunRequest):
    name = body.name.strip()
    if not name:
        return {"error": "Give the plate a name."}
    df = pd.DataFrame(body.records)
    if df.empty:
        return {"error": "No complete wells (each needs Gene + Sample + Cp)."}
    existing = qpcr_library.find_run(name)
    if existing and existing["source"] != "manual":
        return {"error": f"An imported run is already called \"{name}\" — choose another name for this plate."}
    if "Well" not in df.columns:
        df["Well"] = None
    df["Cp"] = pd.to_numeric(df["Cp"], errors="coerce")
    # Keep wells the user omitted on the saved plate (by well name) when the
    # plate is saved again.
    old = (body.replaces or "").strip()
    prev = qpcr_library.find_run(old) if old and old != name else None
    omitted = set()
    # A plate saved under a new name keeps ITS omitted wells, not those of a
    # plate of that name it replaces.
    for src in ((prev,) if prev and prev["source"] == "manual" else (existing,)):
        if src:
            omitted |= {w["well"] for w in qpcr_library.load_wells(src["id"]) if w["omitted"] and w["well"]}
    names = {str(w) for w in df["Well"] if w is not None and not (isinstance(w, float) and math.isnan(w))}
    notes: List[str] = []
    # A plate saved under a new name keeps ITS hand edits (not those of a
    # plate of that name it replaces).
    renaming = prev is not None and prev["source"] == "manual"
    replaced, _new_id = qpcr_library.save_run_id(name, "manual", df, omitted=omitted & names, notes=notes,
                                                 edits_from=prev["id"] if renaming else None)
    # Saved under a new name: that's a rename — drop the old copy so the plate
    # isn't in the library (and ticked) twice.
    renamed_from = None
    if prev and prev["source"] == "manual":
        qpcr_library.rename_run_in_experiments(old, name)   # before the delete, which drops it from experiments
        qpcr_library.delete_run(prev["id"])
        renamed_from = old
    return {"replaced": replaced, "renamed_from": renamed_from, "notes": notes, **_library()}


class DeleteRunRequest(BaseModel):
    run_id: int


@router.post("/api/qpcr/library/delete")
def library_delete(body: DeleteRunRequest):
    qpcr_library.delete_run(body.run_id)
    return _library()


# ── Hand edits (names and values of single wells) ───────────────────────────

class TableRequest(BaseModel):
    run_id: int


@router.post("/api/qpcr/library/table")
def library_table(body: TableRequest):
    """One run's wells for the editor: the values used (hand edits applied),
    what the file said (`orig`) and which fields were edited."""
    run = qpcr_library.get_run(body.run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="This run is no longer in the library — refresh the list.")
    meta = qpcr_library.get_meta(body.run_id) if run["source"] == "quantstudio" else None
    return {"run": {"id": run["id"], "name": run["name"], "source": run["source"],
                    "instrument": qpcr_library.INSTRUMENT_LABEL.get(run["source"], "LightCycler"),
                    "value_label": (meta or {}).get("value_label") or ("Ct" if run["source"] == "quantstudio" else "Cp")},
            "rows": qpcr_library.load_table(body.run_id)}


class EditRequest(BaseModel):
    run_id: int
    changes: List[dict] = []        # [{key, sample?, gene?, cp?}] — the values the wells should have


@router.post("/api/qpcr/library/edit")
def library_edit(body: EditRequest):
    """Correct sample / gene names or values of single wells. The file's
    values are kept (an edit can be reverted any time) and the run gets a NEW
    id, so analyses that used it go stale. Every experiment with the run sees
    the change."""
    if not body.changes:
        raise HTTPException(status_code=400, detail="Nothing to change.")
    try:
        new_id = qpcr_library.set_edits(body.run_id, body.changes)
    except qpcr_library.RunChanged as e:
        raise HTTPException(status_code=409, detail=str(e))
    except qpcr_library.EditError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if any("gene" in c for c in body.changes):
        new_id = _qs_regroup(new_id)
    return {"run_id": new_id, **_library()}


def _qs_regroup(run_id: int) -> int:
    """After gene names of a QuantStudio run (with curves) were edited or put
    back: analyse it again from its curves with its own settings, so every
    well gets the threshold, baseline and settings of the gene it now belongs
    to. Other runs are returned unchanged. The run's NEW id."""
    run = qpcr_library.get_run(run_id)
    if run is None or run["source"] != "quantstudio" or qpcr_library.get_meta(run_id) is None:
        return run_id
    try:
        run, meta, wells, curves, layout, by_well, vendor_ct = _qs_stored(run_id)
    except HTTPException:
        return run_id               # no usable curves: the edit stands, nothing to re-analyse
    try:
        settings = qpcr_ct.CtSettings.from_json(meta.get("settings"))
    except ValueError:
        settings = qpcr_ct.CtSettings()
    omitted = {w["well"] for w in wells if w["omitted"]}
    wells_df, payload, _summ = _qs_analyse(curves, layout, settings, omitted, vendor_ct, meta.get("ct_source") or "computed",
                                           _meta_base(meta), by_well, file_names=_file_names(wells))
    try:
        return qpcr_library.save_run_id(run["name"], "quantstudio", wells_df, qs=payload, omitted=omitted,
                                        added_at=run["added_at"], expect_id=run["id"])[1]
    except qpcr_library.RunChanged as e:
        raise HTTPException(status_code=409, detail=str(e))


class RevertRequest(BaseModel):
    run_id: int
    keys: Optional[List[str]] = None   # wells to revert; None = every edit of the run


@router.post("/api/qpcr/library/revert")
def library_revert(body: RevertRequest):
    """Put wells back to the values from the file (NEW run id)."""
    try:
        new_id = qpcr_library.revert_edits(body.run_id, body.keys)
    except qpcr_library.RunChanged as e:
        raise HTTPException(status_code=409, detail=str(e))
    return {"run_id": _qs_regroup(new_id), **_library()}


# ── Experiments (groups of runs, analysed one at a time) ────────────────────

def _experiments() -> dict:
    return {"experiments": qpcr_library.list_experiments()}


@router.get("/api/qpcr/experiments")
def experiments():
    return _experiments()


class ExperimentCreate(BaseModel):
    name: str
    x: float = 0.0
    y: float = 0.0
    runs: List[str] = []
    prefs: Optional[dict] = None


@router.post("/api/qpcr/experiments/create")
def experiment_create(body: ExperimentCreate):
    try:
        eid = qpcr_library.create_experiment(body.name, body.x, body.y, body.runs, body.prefs)
    except qpcr_library.EditError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"id": eid, **_experiments()}


class ExperimentUpdate(BaseModel):
    id: int
    name: Optional[str] = None
    x: Optional[float] = None
    y: Optional[float] = None
    runs: Optional[List[str]] = None
    prefs: Optional[dict] = None


@router.post("/api/qpcr/experiments/update")
def experiment_update(body: ExperimentUpdate):
    try:
        qpcr_library.update_experiment(body.id, body.name, body.x, body.y, body.runs, body.prefs)
    except KeyError:
        raise HTTPException(status_code=404, detail="This experiment no longer exists — refresh.")
    except qpcr_library.EditError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return _experiments()


class ExperimentDelete(BaseModel):
    id: int


@router.post("/api/qpcr/experiments/delete")
def experiment_delete(body: ExperimentDelete):
    qpcr_library.delete_experiment(body.id)
    return _experiments()


# ── QC: curves, analysis settings, omitted wells ────────────────────────────

def _plate_dims(wells: List[str]):
    """(rows, cols) of the smallest standard plate holding these wells."""
    rmax = cmax = 0
    for w in wells:
        m = _WELL_RE.match(str(w)) if w else None
        if not m or len(m.group(1)) != 1:
            continue
        rmax = max(rmax, ord(m.group(1).upper()) - 64)
        cmax = max(cmax, int(m.group(2)))
    for r, c in ((8, 12), (16, 24)):
        if 0 < rmax <= r and 0 < cmax <= c:
            return r, c
    return None, None


def _highsd(wells: List[dict]) -> set:
    """Keys of the (not omitted) wells whose gene x sample replicates have an
    SD above qpcr_ct.HIGHSD."""
    groups: Dict[tuple, list] = {}
    for w in wells:
        if not w["omitted"] and w["cp"] is not None and math.isfinite(w["cp"]):
            groups.setdefault((w["gene"], w["sample"]), []).append(w)
    out = set()
    for ws in groups.values():
        if len(ws) >= 2 and float(np.std([w["cp"] for w in ws], ddof=1)) > qpcr_ct.HIGHSD:
            out |= {w["key"] for w in ws}
    return out


def _qc_payload(run: dict, meta: Optional[dict], wells: List[dict], qc: Dict[str, dict]) -> dict:
    """The /qc answer from stored (or freshly computed) rows."""
    hs = _highsd(wells)
    out_wells = []
    for w in wells:
        q = qc.get(w["well"]) if meta else None
        out_wells.append({
            "well": w["key"], "gene": w["gene"], "sample": w["sample"], "ct": w["cp"],
            "ct_raw": q.get("ct_raw") if q else None,
            "amp_status": q.get("amp_status") if q else None,
            "baseline": [q["bl_start"], q["bl_end"]] if q and q.get("bl_start") is not None else None,
            "tm": q.get("tm") or [] if q else [],
            "flags": q.get("flags") or [] if q else [],
            "omitted": bool(w["omitted"]), "highsd": w["key"] in hs, "edited": bool(w.get("edited"))})
    if meta:
        rows, cols = meta.get("plate_rows"), meta.get("plate_cols")
        run_out = {"id": run["id"], "name": run["name"], "instrument": "QuantStudio",
                   "value_label": meta.get("value_label") or "Ct", "n_cycles": meta.get("n_cycles"),
                   "plate_rows": rows, "plate_cols": cols, "has_melt": bool(meta.get("has_melt")),
                   "ct_source": meta.get("ct_source"), "algo_version": meta.get("algo_version"), "has_curves": True}
        genes = [{k: g.get(k) for k in ("gene", "threshold", "threshold_mode", "exp_lo", "exp_hi", "n_amp", "tm_ref",
                                        "flags", "baseline_mode", "threshold_auto")}
                 for g in meta.get("gene_results") or []]
        return {"run": run_out, "file_settings": meta.get("file_settings") or {},
                "settings": meta.get("settings") or qpcr_ct.CtSettings().to_json(), "genes": genes, "wells": out_wells}
    rows, cols = _plate_dims([w["well"] for w in wells])
    run_out = {"id": run["id"], "name": run["name"],
               "instrument": qpcr_library.INSTRUMENT_LABEL.get(run["source"], "LightCycler"), "value_label": "Cp",
               "n_cycles": None, "plate_rows": rows, "plate_cols": cols, "has_melt": False, "ct_source": None,
               "algo_version": None, "has_curves": False}
    return {"run": run_out, "file_settings": {}, "settings": qpcr_ct.CtSettings().to_json(), "genes": [],
            "wells": out_wells}


class RunIdRequest(BaseModel):
    run_id: int


def _qc(run_id: int) -> dict:
    run = qpcr_library.get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="This run is no longer in the library — refresh the list.")
    meta = qpcr_library.get_meta(run_id) if run["source"] == "quantstudio" else None
    # Names, values and the high-SD flag as the analysis sees them (hand edits applied).
    wells = qpcr_library.load_wells(run_id, edited=True)
    qc = qpcr_library.load_qc(run_id) if meta else {}
    return _qc_payload(run, meta, wells, qc)


@router.post("/api/qpcr/library/qc")
async def library_qc(body: RunIdRequest):
    """Per-well QC for one run: Ct, raw crossing, amplification call,
    baseline, melt peaks, flags, omitted, HIGHSD; per-gene thresholds; the
    file's and the applied analysis settings. Runs without curves
    (LightCycler, manual) get their wells with values only."""
    return await run_in_threadpool(_qc, body.run_id)


class CurvesRequest(BaseModel):
    run_id: int
    genes: Optional[List[str]] = None
    wells: Optional[List[str]] = None
    kind: str = "both"              # amp | melt | both


def _curves(body: CurvesRequest) -> dict:
    run = qpcr_library.get_run(body.run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="This run is no longer in the library — refresh the list.")
    meta = qpcr_library.get_meta(body.run_id) if run["source"] == "quantstudio" else None
    if meta is None:
        return {"cycles": [], "amp": [], "thresholds": {}, "melt": []}
    kind = body.kind if body.kind in ("amp", "melt", "both") else "both"
    wells = qpcr_library.load_wells(body.run_id, edited=True)   # genes as the QC view names them
    genes = set(body.genes) if body.genes else None
    want = {_norm_well(w) or str(w) for w in body.wells} if body.wells else None
    sel = [w for w in wells if w["well"] and (genes is None or w["gene"] in genes) and (want is None or w["well"] in want)]
    names = [w["well"] for w in sel]
    gene_of = {w["well"]: w["gene"] for w in sel}
    by_well = qpcr_library.load_curves(body.run_id, names)
    qc = qpcr_library.load_qc(body.run_id)
    try:
        settings = qpcr_ct.CtSettings.from_json(meta.get("settings"))
    except ValueError:
        settings = qpcr_ct.CtSettings()
    n = int(meta.get("n_cycles") or 0)
    thresholds = {g["gene"]: g["threshold"] for g in meta.get("gene_results") or []
                  if g.get("threshold") is not None and g["gene"] in set(gene_of.values())}
    amp, melt = [], []
    for w in names:
        cv = by_well.get(w)
        if cv is None:
            continue
        q = qc.get(w) or {}
        if kind in ("amp", "both") and cv.get("amp_reporter") is not None:
            y, d = qpcr_ct.drn_curve(cv["amp_reporter"], cv.get("amp_passive"), q.get("bl_slope") or 0.0,
                                     q.get("bl_intercept") or 0.0, settings.for_gene(gene_of[w]).smoothing)
            amp.append({"well": w, "rn": _r4(y), "drn": _r4(d)})
            n = n or len(y)
        if kind in ("melt", "both") and meta.get("has_melt") and cv.get("melt_temp") is not None:
            norm = max(q.get("rox_median") or 1.0, 1.0)
            t, f, d = qpcr_ct.melt_derivative(cv["melt_temp"], cv["melt_reporter"] / norm)
            melt.append({"well": w, "t": [round(float(v), 2) for v in t], "f": _r4(f), "d": _r4(d)})
    return {"cycles": list(range(1, n + 1)), "amp": amp, "thresholds": thresholds, "melt": melt}


@router.post("/api/qpcr/library/curves")
async def library_curves(body: CurvesRequest):
    """Amplification (Rn, ΔRn from the stored baseline) and melt (F and
    -dF/dT on a 0.1 °C grid) curves for some wells or genes of one
    QuantStudio run. Empty for runs without curves."""
    return await run_in_threadpool(_curves, body)


class ReanalyseRequest(BaseModel):
    run_id: int
    settings: dict = {}
    dry_run: bool = False


def _reanalyse(body: ReanalyseRequest) -> dict:
    run, meta, wells, curves, layout, by_well, vendor_ct = _qs_stored(body.run_id)
    try:
        settings = qpcr_ct.CtSettings.from_json(body.settings)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Settings: {e}.")
    n_cyc = int(meta.get("n_cycles") or 0)
    for g in [None] + sorted(settings.genes):
        gs = settings.for_gene(g) if g else settings
        if n_cyc and gs.baseline_mode == "fixed" and gs.baseline_end > n_cyc:
            raise HTTPException(status_code=400, detail=f"Settings: the baseline{' for ' + g if g else ''} ends "
                                                        f"after the last cycle ({n_cyc}).")
    omitted = {w["well"] for w in wells if w["omitted"]}
    wells_df, payload, _summ = _qs_analyse(curves, layout, settings, omitted, vendor_ct, meta.get("ct_source") or "computed",
                                           _meta_base(meta), by_well, file_names=_file_names(wells))
    if body.dry_run:
        # Shown as the analysis would see it: edited names and values.
        edits = qpcr_library.read_edits(run["id"])
        rows = []
        for r in wells_df.itertuples(index=False):
            e = edits.get(r.Well)
            g, smp = layout.get(r.Well, (r.Gene, r.Sample))
            cp = None if pd.isna(r.Cp) else float(r.Cp)
            if e and e["cp_set"]:
                cp = e["cp"]
            rows.append({"key": r.Well, "well": r.Well, "sample": smp, "gene": g, "cp": cp, "omitted": r.Well in omitted,
                         "edited": bool(e)})
        return _qc_payload(run, payload.meta, rows, payload.qc)
    try:
        _rep, new_id = qpcr_library.save_run_id(run["name"], "quantstudio", wells_df, qs=payload, omitted=omitted,
                                                added_at=run["added_at"], expect_id=run["id"])
    except qpcr_library.RunChanged as e:
        raise HTTPException(status_code=409, detail=str(e))
    return {"run_id": new_id, "replaced": [run["name"]], **_library()}


@router.post("/api/qpcr/library/reanalyse")
async def library_reanalyse(body: ReanalyseRequest):
    """Re-analyse a QuantStudio run from its stored curves with new settings.
    dry_run: the /qc answer, nothing saved. Otherwise the run is saved under
    the same name with a NEW id (so analyses of the old one go stale)."""
    return await run_in_threadpool(_reanalyse, body)


class OmitRequest(BaseModel):
    run_id: int
    wells: List[str]
    omitted: bool = True


def _omit(body: OmitRequest) -> dict:
    run = qpcr_library.get_run(body.run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="This run is no longer in the library — refresh the list.")
    wells = qpcr_library.load_wells(body.run_id)
    keys = {w["key"] for w in wells}
    asked = {str(w).strip() for w in body.wells}
    asked = {(_norm_well(a) if _norm_well(a) in keys else a) for a in asked}
    if not asked & keys:
        raise HTTPException(status_code=400, detail="None of those wells are in this run.")
    omitted = {w["key"] for w in wells if w["omitted"]}
    omitted = (omitted | (asked & keys)) if body.omitted else (omitted - asked)
    if run["source"] == "quantstudio" and qpcr_library.get_meta(body.run_id) is not None:
        run, meta, wells, curves, layout, by_well, vendor_ct = _qs_stored(body.run_id)
        settings = qpcr_ct.CtSettings.from_json(meta.get("settings"))
        wells_df, payload, _summ = _qs_analyse(curves, layout, settings, omitted, vendor_ct,
                                               meta.get("ct_source") or "computed", _meta_base(meta), by_well,
                                               file_names=_file_names(wells))
        qs = payload
    else:
        wells_df = pd.DataFrame([{"Well": w["well"], "Sample": w["sample"], "Gene": w["gene"],
                                  "Cp": np.nan if w["cp"] is None else w["cp"]} for w in wells],
                                columns=["Well", "Sample", "Gene", "Cp"])
        qs = None
    try:
        _rep, new_id = qpcr_library.save_run_id(run["name"], run["source"], wells_df, qs=qs, omitted=omitted,
                                                added_at=run["added_at"], expect_id=run["id"])
    except qpcr_library.RunChanged as e:
        raise HTTPException(status_code=409, detail=str(e))
    return {"run_id": new_id, **_library()}


@router.post("/api/qpcr/library/omit")
async def library_omit(body: OmitRequest):
    """Omit wells from analysis (or bring them back), for any run. Omitted
    wells stay stored and visible; for QuantStudio runs the run is
    re-analysed without them (thresholds and reference Tm). Saved under the
    same name with a NEW id."""
    return await run_in_threadpool(_omit, body)


# ── ΔΔCt analysis + stats ───────────────────────────────────────────────────

class AnalyzeRequest(BaseModel):
    pairs: List[dict] = []          # ad-hoc data: [{name, records:[{Sample,Gene,Cp}]}]
    run_ids: List[int] = []         # or library runs (used when pairs is empty)
    cp_max: Optional[float] = None  # exclude wells with Cp >= cp_max; None keeps all
    reference_genes: List[str]
    target_genes: List[str]
    control: str
    experimental: List[str]
    method: str = "auto"            # auto | ttest | anova
    best_of_three: bool = False     # gene x sample with >= 4 replicates: keep the 3 closest (see _best_of_three)


def _num(x) -> Optional[float]:
    """float, or None for NaN/inf — JSON has neither, and a test over a single
    replicate or zero variance produces them."""
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) else None


def _star(p: Optional[float], sig: float) -> str:
    """GraphPad Prism (GP) style: * P≤0.05, ** P≤0.01, *** P≤0.001, **** P≤0.0001.
    `sig` (α) only decides what counts as significant — a P above it is "ns" —
    so each asterisk count always means the same P range, as in Prism.
    A missing P (None) or a NaN one reads as "ns"."""
    if p is None or not (p <= sig and p <= 0.05):
        return "ns"
    if p <= 0.0001:
        return "****"
    if p <= 0.001:
        return "***"
    if p <= 0.01:
        return "**"
    return "*"


# ── Best of three ───────────────────────────────────────────────────────────
#
# Where a gene x sample has 4 or more replicates, keep the 3 closest values and
# leave the rest out. Two steps:
#   1. Reference genes, within each run, on Cp — before the run's reference Cp
#      is averaged (each run is normalised to its own plate).
#   2. Target genes, pooled across runs, on dCp — each well already
#      normalised to its own plate's reference genes for that sample, so plates
#      with an offset can be compared. With one run this is the 3 closest Cps.
#      (Reference genes are not trimmed again here: every reference well kept
#      in step 1 was used to normalise its plate.)
# "Closest" = the triple with the smallest range (max - min); ties go to the
# smallest SD, then to the earliest run and well, so the choice is repeatable.

_WELL_RE = re.compile(r"^\s*([A-Za-z]+)\s*0*(\d+)\s*$")


def _well_key(w) -> tuple:
    """Plate order for a well name: A1 < A2 < A10 < B1 < AA1. Other names
    sort after those (as text), missing wells last."""
    if w is None or (isinstance(w, float) and math.isnan(w)):
        return (2, 0, "", 0, "")
    m = _WELL_RE.match(str(w))
    if m:
        row = m.group(1).upper()
        return (0, len(row), row, int(m.group(2)), "")
    return (1, 0, "", 0, str(w))


def _closest_three(values: List[float], order: List[tuple]) -> List[int]:
    """Positions (into `values`) of the 3 values to keep. `order` gives each
    value's (run, well) sort key, used only to break exact ties."""
    n = len(values)
    if n <= 3:
        return list(range(n))
    idx = sorted(range(n), key=lambda i: order[i])
    if n <= 40:
        cands = itertools.combinations(idx, 3)
    else:   # the smallest range is always a window of 3 neighbours in value order
        by_v = sorted(idx, key=lambda i: (values[i], order[i]))
        cands = (tuple(sorted(by_v[k:k + 3], key=lambda i: order[i])) for k in range(n - 2))
    best = None
    for c in cands:
        v = [values[i] for i in c]
        key = (round(max(v) - min(v), 9), round(float(np.std(v, ddof=1)), 9), [order[i] for i in c])
        if best is None or key < best[0]:
            best = (key, c)
    return sorted(best[1])


def _pick_three(df: pd.DataFrame, value: str, by: List[str]) -> pd.Series:
    """Boolean mask over `df`: True for the rows kept by best of three within
    each `by` group (groups of 3 or fewer rows keep everything)."""
    keep = pd.Series(True, index=df.index)
    for _, grp in df.groupby(by, sort=False):
        if len(grp) <= 3:
            continue
        order = list(zip(grp["_run"], grp["Well"].map(_well_key) if "Well" in grp else [()] * len(grp), grp["_pos"]))
        kept = set(_closest_three(grp[value].tolist(), order))
        for i, ix in enumerate(grp.index):
            if i not in kept:
                keep[ix] = False
    return keep


def _complete_samples(ref: pd.DataFrame, refs: List[str]) -> set:
    """Samples for which every reference gene has at least one well."""
    n = ref.groupby("Sample")["Gene"].nunique()
    return set(n[n == len(refs)].index)


@router.post("/api/qpcr/analyze")
def analyze(body: AnalyzeRequest):
    refs = list(dict.fromkeys(body.reference_genes))
    if not refs:
        return {"error": "Choose at least one reference gene."}
    frames = []
    for p in body.pairs or qpcr_library.load_records(body.run_ids):
        df = pd.DataFrame(p.get("records") or [])
        if df.empty:
            continue
        df["Cp"] = pd.to_numeric(df["Cp"], errors="coerce")
        # Where each well came from (run order, row in the run): best of three
        # breaks ties with it and reports left-out wells by run. Dropped below.
        df["_run"], df["_runname"], df["_pos"] = len(frames), p.get("name", ""), range(len(df))
        measured = df.dropna(subset=["Cp"])          # undetermined wells
        kept = measured[measured["Cp"] < body.cp_max] if body.cp_max is not None else measured
        frames.append((p.get("name", ""), measured, kept))
    if not frames:
        return {"error": "No data."}

    keep_samples = [body.control] + body.experimental
    # Fold change for the reference genes too: with a single reference it is ~1
    # by construction, but the figure can show it on request. (Not tested.)
    fc_genes = list(dict.fromkeys(body.target_genes + refs))

    warnings = []
    combined = pd.DataFrame()
    left_out = []            # best of three: DataFrames of the wells left out
    trimmed_groups = set()   # (Gene, Sample) that had more than 3 replicates
    for run_name, measured, df in frames:
        ref_dropped = None
        if body.best_of_three:
            # Step 1: reference genes, within this run, on Cp.
            is_ref = df["Gene"].isin(refs)
            keep = _pick_three(df[is_ref], "Cp", ["Gene", "Sample"])
            if not keep.all():
                ref_dropped = df.loc[keep[~keep].index].copy()
                trimmed_groups.update(zip(ref_dropped["Gene"], ref_dropped["Sample"]))
                df = df.drop(index=ref_dropped.index)
        ref = df[df["Gene"].isin(refs)]
        # Normalise a sample only if EVERY reference gene was measured for it in
        # this run; pooling runs normalised to different reference sets gives a
        # false fold change.
        complete = _complete_samples(ref, refs)
        incomplete = sorted(s for s in set(df.loc[df["Gene"].isin(fc_genes), "Sample"]) - complete if s in keep_samples)
        if incomplete:
            measured_ok = _complete_samples(measured[measured["Gene"].isin(refs)], refs)
            by_limit = [s for s in incomplete if s in measured_ok]
            for group, why in (([s for s in incomplete if s not in measured_ok], "measured"),
                               (by_limit, f"below the Cp limit ({body.cp_max:g})" if body.cp_max is not None else "measured")):
                if group:
                    warnings.append(f"{run_name}: {', '.join(group)} left out — not every reference gene "
                                    f"({', '.join(refs)}) was {why} for {'it' if len(group) == 1 else 'them'} in this run.")
        # Reference Cp per sample = mean of the per-gene means, so a reference
        # gene that lost a replicate isn't under-weighted (a well-pooled mean
        # shifted the fold change whenever replicate counts differed).
        avg_ref = (ref[ref["Sample"].isin(complete)].groupby(["Sample", "Gene"])["Cp"].mean()
                   .groupby("Sample").mean().reset_index().rename(columns={"Cp": "Average_Ref_Cp"}))
        tar = df[df["Gene"].isin(fc_genes)]
        m = pd.merge(tar, avg_ref, on="Sample")
        m["dCp"] = m["Cp"] - m["Average_Ref_Cp"]
        combined = pd.concat([combined, m], ignore_index=True)
        if ref_dropped is not None:
            d = pd.merge(ref_dropped, avg_ref, on="Sample", how="left")
            d["dCp"] = d["Cp"] - d["Average_Ref_Cp"]
            d["Step"] = "reference"
            left_out.append(d)

    if body.best_of_three and not combined.empty:
        # Step 2: target genes, pooled across runs, on dCp. Reference genes were
        # trimmed in step 1 only: every reference well kept there normalised its
        # plate, so dropping it again here would misreport what was used.
        tgt = ~combined["Gene"].isin(refs)
        keep = _pick_three(combined[tgt], "dCp", ["Gene", "Sample"]).reindex(combined.index, fill_value=True).astype(bool)
        if not keep.all():
            d = combined[~keep].copy()
            d["Step"] = "replicates"
            left_out.append(d)
            trimmed_groups.update(zip(d["Gene"], d["Sample"]))
            combined = combined[keep].reset_index(drop=True)

    if combined.empty:
        return {"error": "No target/reference data after matching genes.", "warnings": warnings}
    if body.control not in set(combined["Sample"]):
        return {"error": f"The control sample {body.control} has no usable data (check the reference genes and the Cp limit).",
                "warnings": warnings}

    ctrl = combined[combined["Sample"] == body.control].groupby("Gene")["dCp"].mean().reset_index()
    ctrl = ctrl.rename(columns={"dCp": "Control_dCp"})
    combined = pd.merge(combined, ctrl, on="Gene")
    combined["ddCp"] = combined["dCp"] - combined["Control_dCp"]
    combined["Fold_Change"] = 2 ** (-combined["ddCp"])

    grouped = combined.groupby(["Sample", "Gene"])["Fold_Change"]
    combined["SD"] = grouped.transform("std")
    combined["SEM"] = grouped.transform(lambda x: np.std(x, ddof=1) / np.sqrt(len(x)) if len(x) > 1 else 0.0)

    final = combined[combined["Sample"].isin(keep_samples)].copy()
    present = set(final["Sample"])
    not_compared = [s for s in body.experimental if s not in present]
    if not_compared and len(not_compared) == len(body.experimental):
        return {"error": "None of the samples to compare has usable data (check the reference genes and the Cp limit).",
                "warnings": warnings}
    if not_compared:
        warnings.append(f"{', '.join(not_compared)} {'has' if len(not_compared) == 1 else 'have'} no usable data "
                        f"and {'is' if len(not_compared) == 1 else 'are'} not compared.")

    # stats — target genes only (a reference gene's fold change is ~1 by construction)
    n_groups = len(body.experimental) + 1
    do_ttest = body.method == "ttest" or (body.method == "auto" and n_groups == 2)
    do_anova = body.method == "anova" or (body.method == "auto" and n_groups > 2)

    ttest_results = []
    if do_ttest:
        for gene in body.target_genes:
            cvals = final[(final["Sample"] == body.control) & (final["Gene"] == gene)]["Fold_Change"]
            for exp in body.experimental:
                evals = final[(final["Sample"] == exp) & (final["Gene"] == gene)]["Fold_Change"]
                if not (len(cvals) and len(evals)):
                    continue
                # Welch's t needs >= 2 replicates per side; report the comparison either way.
                t = p = None
                if len(cvals) > 1 and len(evals) > 1:
                    t, p = (_num(v) for v in ttest_ind(cvals, evals, equal_var=False))
                    if t is None:  # zero variance on both sides: t is inf/NaN and scipy's p=0 means nothing
                        p = None
                ttest_results.append({"Gene": gene, "Control": body.control, "Experimental": exp,
                                      "n_control": int(len(cvals)), "n_experimental": int(len(evals)),
                                      "T_Statistic": t, "p_val": p})

    anova_tukey_results = []
    if do_anova:
        for gene in body.target_genes:
            sub = final[final["Gene"] == gene]
            if sub["Sample"].nunique() < 2:
                continue
            # No within-group variance anywhere (e.g. every well at the Cp cap, or
            # one well per sample): Tukey's P is 0 or NaN, which means nothing.
            if sub.groupby("Sample")["Fold_Change"].var(ddof=1).fillna(0).eq(0).all():
                means = sub.groupby("Sample")["Fold_Change"].mean()
                for g1, g2 in itertools.combinations(sorted(means.index), 2):
                    anova_tukey_results.append({"Gene": gene, "Group1": str(g1), "Group2": str(g2),
                                                "Mean_Diff": _num(means[g2] - means[g1]), "p_val": None,
                                                "Significant": False})
                continue
            try:
                tuk = pairwise_tukeyhsd(endog=sub["Fold_Change"], groups=sub["Sample"], alpha=0.05)
                # The summary table rounds p-adj to 4 dp (7.8e-05 -> 0.0001), which
                # would put P just above 0.0001 into "****"; use the exact values
                # (same row order as the summary).
                for row, p_exact in zip(tuk.summary().data[1:], tuk.pvalues):
                    g1, g2, md, padj, lo, hi, rej = row
                    anova_tukey_results.append({"Gene": gene, "Group1": str(g1), "Group2": str(g2),
                                                "Mean_Diff": _num(md), "p_val": _num(p_exact),
                                                "Significant": bool(rej)})
            except Exception:  # noqa: BLE001
                pass

    # per (Gene, Sample) summary for plotting
    summ = (final.groupby(["Gene", "Sample"])
            .agg(mean=("Fold_Change", "mean"), sd=("SD", "mean"), sem=("SEM", "mean"),
                 n=("Fold_Change", "size")).reset_index())

    per_well = final.drop(columns=[c for c in ("Average_Ref_Cp", "_run", "_pos") if c in final])
    if body.best_of_three:
        # Kept wells from several plates share well names: say which run each
        # came from, next to the well (as the left-out list does). Only with
        # best of three, so the output without it is unchanged.
        per_well = per_well.rename(columns={"_runname": "Run"})
        cols = [c for c in per_well.columns if c != "Run"]
        at = cols.index("Well") + 1 if "Well" in cols else 0
        per_well = per_well[cols[:at] + ["Run"] + cols[at:]]
    else:
        per_well = per_well.drop(columns=["_runname"])
    out = {
        "analysis_data": _records(per_well),
        "summary": _records(summ),
        "ttest_results": ttest_results,
        "anova_tukey_results": anova_tukey_results,
        "warnings": warnings,
    }
    if body.best_of_three:
        out.update(_best_of_three_report(left_out, trimmed_groups, keep_samples))
    return out


def _best_of_three_report(left_out: List[pd.DataFrame], groups: set, samples: List[str]) -> dict:
    """The wells best of three left out (for the samples in the analysis) and
    a one-line note saying how many."""
    keep = set(samples)
    rows = []
    for d in left_out:
        for r in d.to_dict("records"):
            if r["Sample"] not in keep:
                continue
            rows.append({"Gene": r["Gene"], "Sample": r["Sample"], "Run": r["_runname"],
                         "Well": None if pd.isna(r.get("Well")) else str(r.get("Well")),
                         "Cp": _num(r["Cp"]), "dCp": _num(r.get("dCp")), "Step": r["Step"],
                         "_k": (r["_run"], _well_key(r.get("Well")), r["_pos"])})
    rows.sort(key=lambda r: (r["Gene"], r["Sample"], r["_k"]))
    for r in rows:
        del r["_k"]
    n_groups = len({g for g in groups if g[1] in keep})
    if rows:
        note = (f"Best of three: {len(rows)} well{'s' if len(rows) != 1 else ''} left out "
                f"({n_groups} gene × sample group{'s' if n_groups != 1 else ''} had more than 3 replicates).")
    else:
        note = "Best of three: no gene × sample has more than 3 replicates, so no wells were left out."
    return {"excluded_wells": rows, "best_of_three_note": note}


# ── Plot (ggplot2 via the R bridge) ─────────────────────────────────────────

class PlotRequest(BaseModel):
    points: List[dict] = []                   # per-replicate [{Gene, Sample, value}]
    summary: List[dict] = []                  # fallback [{Gene,Sample,mean,sd,sem,n}]
    ttest_results: List[dict] = []
    anova_tukey_results: List[dict] = []
    gene_order: List[str]
    sample_order: List[str]
    colors: Dict[str, str] = {}               # sample -> hex
    labels: Dict[str, str] = {}               # sample -> legend label
    error_type: str = "SD"                    # SD | SEM
    layout: str = "grouped"                   # grouped (one graph, genes on x, dodged by sample) | faceted (one panel per gene)
    plot_type: str = "bar"                    # bar | violin | box | dot
    show_points: bool = True                  # overlay individual replicate points
    point_size: float = 1.0
    bar_width: float = 0.7
    theme: str = "prism"                      # prism | classic | minimal
    significance_level: float = 0.05
    hide_ns: bool = True
    brackets: str = "all"                     # all | control (only comparisons with the control)
    control: Optional[str] = None             # the control sample; None = the first in sample_order (older callers)
    sample_labels: bool = False               # faceted: sample names under each panel (the legend names them otherwise)
    auto_height: bool = False                 # faceted: make the figure taller (never shorter) when the panels need it
    title: str = "Fold change per gene"
    xlabel: str = "Sample"
    ylabel: str = "Fold change"
    font_size: int = 14
    width: int = 1200
    height: int = 800
    dpi: int = 150
    export_format: str = "png"                 # png | tiff (publication export)
    transparent: bool = False                  # transparent background on export
    value_label: str = "Cp"                    # Cp | Ct | Cq: what the runs call their values (no Cp/Ct text in this figure today)


def _resc(s: str) -> str:
    return (str(s).replace("\\", "\\\\").replace('"', '\\"')
            .replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t"))


def _r_vec(items: List[str]) -> str:
    return "c(" + ", ".join(f'"{_resc(i)}"' for i in items) + ")"


def _theme_layer(theme: str, font_size: float) -> str:
    fs = f"{float(font_size):.2f}"
    if theme == "classic":
        return f'p <- p + ggplot2::theme_classic(base_size={fs})\n'
    if theme == "minimal":
        return f'p <- p + ggplot2::theme_minimal(base_size={fs})\n'
    # ggprism may fail to build its theme on a ggplot2 it doesn't support:
    # classic then, rather than no figure.
    return (f'p <- p + tryCatch(if (requireNamespace("ggprism", quietly=TRUE)) ggprism::theme_prism(base_size={fs}) '
            f'else ggplot2::theme_classic(base_size={fs}), error=function(e) ggplot2::theme_classic(base_size={fs}))\n')


def _transparent_layer(transparent: bool) -> str:
    if not transparent:
        return ""
    return ("p <- p + ggplot2::theme(plot.background=ggplot2::element_rect(fill='transparent', colour=NA), "
            "panel.background=ggplot2::element_rect(fill='transparent', colour=NA), "
            "legend.background=ggplot2::element_rect(fill='transparent', colour=NA), "
            "legend.key=ggplot2::element_rect(fill='transparent', colour=NA))\n")


def _build_comparisons(body: PlotRequest):
    out = []
    rows = [(r["Gene"], r["Control"], r["Experimental"], r.get("p_val")) for r in body.ttest_results]
    rows += [(r["Gene"], r["Group1"], r["Group2"], r.get("p_val")) for r in body.anova_tukey_results]
    control = body.control or (body.sample_order[0] if body.sample_order else None)
    for gene, s1, s2, p in rows:
        if p is None:            # untestable (single replicate / zero variance) — draw nothing
            continue
        if body.brackets == "control" and control not in (s1, s2):
            continue
        st = _star(p, body.significance_level)
        if body.hide_ns and st == "ns":
            continue
        out.append((gene, s1, s2, p, st))
    return out


def _indexed(df: pd.DataFrame, genes: List[str], samples: List[str]) -> pd.DataFrame:
    """Swap Gene/Sample names for 1-based indices into `genes`/`samples` before
    the CSV goes to R: R's read.csv would turn a sample called "01" into 1 and
    one called "NA" into a missing value. R rebuilds the factors from the index."""
    gi = {g: i + 1 for i, g in enumerate(genes)}
    si = {s: i + 1 for i, s in enumerate(samples)}
    out = df.copy()
    out["gi"] = out.pop("Gene").map(gi)
    out["si"] = out.pop("Sample").map(si)
    return out


# ── Figure geometry (computed here so the R code stays presentational) ──────

_LABEL_BREAK = re.compile(r"(?<=[_\- /])")


def _wrap_label(s: str, width: int) -> str:
    """Wrap a sample name onto lines of at most `width` characters, breaking
    after "_", "-", "/" or spaces (a run longer than a line is hard-broken).
    Nothing is dropped, so the full name is always shown."""
    s = str(s)
    width = max(4, int(width))
    if len(s) <= width:
        return s
    toks: List[str] = []
    for t in _LABEL_BREAK.split(s):
        # A separator stays with the text before it ("20251210_" is not split
        # into "20251210" + a lone "_"): a line may run one character over.
        while len(t.rstrip("_-/ ")) > width:
            toks.append(t[:width])
            t = t[width:]
        if t:
            toks.append(t)
    lines: List[str] = []
    cur = ""
    for t in toks:
        if cur and len(cur) + len(t.rstrip("_-/ ")) > width:
            lines.append(cur)
            cur = t
        else:
            cur += t
    if cur:
        lines.append(cur)
    return "\n".join(ln.strip() for ln in lines if ln.strip())


def _shorten(s: str, width: int, head: Optional[int] = None) -> str:
    """`s` cut to `width` characters by dropping its middle ("start…end");
    `head` = characters kept at the start (default: half)."""
    if len(s) <= width:
        return s
    head = width // 2 if head is None else max(1, min(head, width - 1))
    tail = width - 1 - head
    return s[:head] + "…" + (s[len(s) - tail:] if tail > 0 else "")


def _shorten_all(names: List[str], width: int) -> List[str]:
    """_shorten for a set of names, moving the cut so that different names
    stay different where possible (the part that differs is often mid-name)."""
    for head in sorted(range(1, width), key=lambda h: abs(h - width // 2)):
        out = [_shorten(n, width, head) for n in names]
        if len(set(out)) == len(set(names)):
            return out
    return [_shorten(n, width) for n in names]


def _drop_common_prefix(names: List[str]) -> List[str]:
    """`names` without the start they all share, cut after a separator
    ("_" or a space; "-" or "/" unless a digit comes before it — never inside
    a number such as "0.5" or a date such as "2024-10-01") and only when at
    least 4 characters go and the rest stay different and non-empty; else
    `names` unchanged."""
    if len(names) < 2:
        return list(names)
    cp = os.path.commonprefix(list(names))
    cut = 0
    for i, c in enumerate(cp):
        if c in "_ " or (c in "-/" and not (i > 0 and cp[i - 1].isdigit())):
            cut = i + 1
    if cut < 4:
        return list(names)
    rest = [n[cut:] for n in names]
    if any(not r.strip() for r in rest) or len(set(rest)) != len(set(names)):
        return list(names)
    return rest


def _lines(s: str) -> List[str]:
    return str(s).split("\n")


def _bracket_levels(brackets: List[tuple], label_half: Optional[List[float]] = None,
                    star_x: Optional[List[float]] = None) -> List[int]:
    """Stack level (1 = lowest) per bracket: within a gene, shorter brackets go
    lower and brackets that don't overlap share a level (Prism-like), instead
    of one level per comparison. brackets = [(gene, x1, x2, ...)];
    label_half = half the width of each bracket's star, in x units, so stars
    on one level don't run into each other; star_x = where each star is drawn
    (default: the bracket's middle).

    With stars (label_half), a bracket also never sits directly above another
    whose star is under one of its end ticks (the tick would cut through the
    star, and with "All pairs" a staircase of such brackets made it unclear
    which star belonged to which line): it goes a level higher instead."""
    levels = [0] * len(brackets)
    by_gene: Dict[str, List[int]] = {}
    for i, b in enumerate(brackets):
        by_gene.setdefault(b[0], []).append(i)

    def ends(i):
        return sorted((brackets[i][1], brackets[i][2]))

    def star_span(i):
        lo, hi = ends(i)
        mid = star_x[i] if star_x else (lo + hi) / 2.0
        hw = label_half[i] if label_half else 0.0
        pad = 0.25 * hw
        return mid - hw - pad, mid + hw + pad

    def tick_on_star(upper, lower):
        a, b = star_span(lower)
        return any(a <= x <= b for x in ends(upper))

    for idx in by_gene.values():
        used: List[List[int]] = []          # per level: the brackets on it
        for i in sorted(idx, key=lambda i: (abs(brackets[i][2] - brackets[i][1]), min(brackets[i][1], brackets[i][2]))):
            lo, hi = ends(i)
            if label_half:
                mid = star_x[i] if star_x else (lo + hi) / 2.0
                lo, hi = min(lo, mid - label_half[i]), max(hi, mid + label_half[i])

            def span(j):
                a, b = ends(j)
                if label_half:
                    m = star_x[j] if star_x else (a + b) / 2.0
                    a, b = min(a, m - label_half[j]), max(b, m + label_half[j])
                return a, b

            lv = -1
            while True:     # always ends: a level two above the top is empty with nothing under it
                lv += 1
                here = used[lv] if lv < len(used) else []
                # touching ends would merge two brackets into one line: keep a gap
                if not all(hi < span(j)[0] - 1e-6 or lo > span(j)[1] + 1e-6 for j in here):
                    continue
                if label_half:
                    below = used[lv - 1] if 1 <= lv <= len(used) else []
                    above = used[lv + 1] if lv + 1 < len(used) else []
                    if any(tick_on_star(i, j) for j in below) or any(tick_on_star(j, i) for j in above):
                        continue
                while lv >= len(used):
                    used.append([])
                used[lv].append(i)
                break
        # A bracket that had to skip a level can leave an empty one: close it
        # up wherever the levels that come together don't clash.
        lv = 0
        while lv < len(used):
            if not used[lv] and (lv == 0 or lv + 1 >= len(used) or not label_half or not (
                    any(tick_on_star(u, d) for u in used[lv + 1] for d in used[lv - 1]))):
                del used[lv]
                continue
            lv += 1
        for k, on in enumerate(used):
            for i in on:
                levels[i] = k + 1
    return levels


class _Px:
    """Rough text metrics in device pixels (bold sans), for layout decisions."""

    def __init__(self, dpi: int):
        self.ppt = dpi / 72.0

    def char(self, pt: float) -> float:
        return 0.6 * pt * self.ppt

    def line(self, pt: float) -> float:
        return 1.2 * pt * self.ppt

    def text_w(self, s: str, pt: float) -> float:
        return max(len(ln) for ln in _lines(s)) * self.char(pt)


def _legend_box(labels: List[str], wrap: int, ncol: int, pt: float, px: _Px):
    """Wrapped labels and the (width, height) in px of a legend with `ncol` columns."""
    wrapped = [_wrap_label(lb, wrap) for lb in labels]
    key = 1.15 * pt * px.ppt
    ew = key + 0.5 * pt * px.ppt + max(px.text_w(w, pt) for w in wrapped) + 1.0 * pt * px.ppt
    # Wrapped entries get a gap between them (_legend_layer), so the lines of
    # one name don't run into the next.
    gap = _LEGEND_GAP * pt * px.ppt if any("\n" in w for w in wrapped) else 0.35 * pt * px.ppt
    eh = max(key, max(len(_lines(w)) for w in wrapped) * px.line(pt)) + gap
    nrow = math.ceil(len(labels) / ncol)
    return wrapped, ncol * ew + 10, nrow * eh + 10


def _choose_grid(n: int, w: float, h: float, n_samples: int, strip: float, xaxis, yaxis: float,
                 sp_x: float, sp_y: float, min_pw: float = 0.0, min_ph: float = 0.0, ncol_only: Optional[int] = None):
    """(ncol, nrow, panel_w, panel_h): the grid whose panels are closest to a
    pleasant aspect ratio (wider when a panel holds more samples). `xaxis` is
    the height of the x axis, or a function of the panel width and row count
    returning (height, penalty) — sample names wrap differently in narrow
    panels, and each row has a share of the height for them. Every
    panel has its own x axis (see _facet_wrap_r), so it costs its height once
    per row. Panels narrower than `min_pw` (the gene name) or shorter than
    `min_ph` (room for the significance brackets) are penalised. `ncol_only`
    = use that many columns (when fitting the height, which must not
    reshuffle the grid)."""
    target = min(1.6, max(0.95, 0.85 + 0.09 * n_samples))
    best = None
    for ncol in ([max(1, min(n, ncol_only))] if ncol_only else range(1, n + 1)):
        nrow = math.ceil(n / ncol)
        if (nrow - 1) * ncol >= n:            # a wholly empty row
            continue
        pw = (w - ncol * yaxis - (ncol - 1) * sp_x) / ncol
        xa, penalty = xaxis(pw, nrow) if callable(xaxis) else (xaxis, 0.0)
        ph = (h - nrow * (strip + xa) - (nrow - 1) * sp_y) / nrow
        if pw <= 10 or ph <= 10:
            continue
        score = abs(math.log((pw / ph) / target)) + 0.05 * (nrow * ncol - n) + penalty
        if pw / ph < 0.35:                     # sliver panels (one long row) read badly
            score += 2.0 * (0.35 / (pw / ph) - 1)
        if pw < min_pw:
            score += 1.0 + 2.0 * (min_pw / pw - 1)
        if ph < min_ph:
            score += 5.0 * (min_ph / ph - 1)   # strongly: else brackets get left out
        if best is None or score < best[0]:
            best = (score, ncol, nrow, pw, ph)
    if best is None:
        if ncol_only:                         # that many columns can't fit: say so
            return None
        # Absurdly small figure: one row, with the sizes R will really draw.
        pw = (w - n * yaxis - (n - 1) * sp_x) / n
        xa = xaxis(max(10.0, pw), 1)[0] if callable(xaxis) else xaxis
        return n, 1, max(10.0, pw), max(10.0, h - strip - xa)
    return best[1], best[2], best[3], best[4]


# Significance brackets: a level is _BRACKET_STEP star heights (a star sits
# just above its own line with clear room under the next), plus a gap below the
# lowest and the star above the highest; together at most _BRACKET_FMAX of a
# panel's height (the data keep the rest). Stars shrink to _STAR_MIN of their
# size (not below _STAR_MIN_PT) before brackets that still don't fit are left out.
_BRACKET_FMAX = 0.72
_BRACKET_STEP = 1.0
_STAR_MIN = 0.5
_STAR_MIN_PT = 6.0


def _bracket_need(levels: int, star_px: float) -> float:
    """Height (px) that `levels` stacked brackets with their stars take."""
    return (0.4 + _BRACKET_STEP * max(0, levels - 1) + 0.75) * star_px


def _fit_strip(genes: List[str], pw: float, fs: float, px: _Px):
    """Gene names for the panel titles, wrapped at spaces / separators to the
    panel width, and the font size (shrunk, down to 65%, when one word is still
    too wide). Returns (labels, pt, lines)."""
    pt = fs
    names = [str(g) for g in genes] or [""]
    # A word is never split ("BIGLY/CAN"): the font shrinks instead, and a word
    # still too wide at 65% runs a little into the gap beside its panel.
    longest_word = max(len(t.strip(" _-/")) for g in names for t in _LABEL_BREAK.split(g) or [g])
    for _ in range(8):
        chars = max(4, int(pw * 0.96 / px.char(pt)))
        if longest_word <= chars or pt <= fs * 0.65 + 1e-6:
            break
        pt = max(fs * 0.65, pt * 0.9)
    width = max(chars, longest_word)
    wrapped = [_wrap_label(g, width) if len(g) > width else g for g in names]
    lines = max(len(_lines(w)) for w in wrapped)
    return wrapped, pt, lines


class _NoGrid(Exception):
    """The fixed column count doesn't fit the figure."""


def _facet_layout(n: int, labels: List[str], body: PlotRequest, n_levels: int = 0,
                  height: Optional[float] = None, ncol: Optional[int] = None,
                  fs_fixed: Optional[float] = None, cap_h: Optional[float] = None) -> dict:
    """Grid, font scale, legend placement and label wrapping for the panel-per-
    gene figure, from the panel count, the samples, the figure size (`height`
    overrides body.height) and how many significance-bracket levels a panel
    must hold (`n_levels`). `ncol` fixes the number of columns and `fs_fixed`
    the font size (when fitting the height, which only adds height); `cap_h`
    = the tallest the figure may grow (for "could the names fit")."""
    ncol_fixed = ncol
    px = _Px(body.dpi)
    W, H = float(body.width), float(height if height is not None else body.height)
    S = max(1, len(labels))
    fs0 = float(body.font_size)
    genes = [str(g) for g in body.gene_order]

    def frame(fs: float):
        has_title, has_x = bool(body.title.strip()), bool(body.xlabel.strip())
        top = (px.line(fs * 1.25) + 0.6 * fs * px.ppt) if has_title else 0.5 * fs * px.ppt
        left = (px.line(fs) + 0.4 * fs * px.ppt) if body.ylabel.strip() else 0.3 * fs * px.ppt
        bottom = (px.line(fs) + 0.4 * fs * px.ppt) if has_x else 0.3 * fs * px.ppt
        return W - left - 0.6 * fs * px.ppt, H - top - bottom

    def parts(fs: float):
        strip = px.line(fs) + 0.5 * fs * px.ppt
        yaxis = 4.2 * px.char(fs * 0.85) + 0.5 * fs * px.ppt
        # Rows are kept well apart, so a gene's title never sits on the x axis
        # of the panel above it.
        return strip, yaxis, 1.1 * fs * px.ppt, 1.2 * fs * px.ppt   # strip, y axis, spacing x, spacing y

    def name_w(fs: float) -> float:
        """Width a gene title wants: the longest name, but one very long name
        is wrapped / shrunk rather than forcing a grid of narrow columns."""
        ws = sorted(px.text_w(g, fs) for g in genes) or [0.0]
        return min(ws[-1], 1.5 * ws[len(ws) // 2]) * 1.05 + 0.6 * fs * px.ppt

    def bracket_ph(fs: float) -> float:
        """Panel height the brackets need at the smallest star size."""
        if n_levels <= 0:
            return 0.0
        star_px = max(_STAR_MIN_PT, _STAR_MIN * fs * 1.15) * px.ppt
        return _bracket_need(n_levels, star_px) / _BRACKET_FMAX

    # Font scale from a first guess at the panel size: a 12-panel figure at
    # 1200 x 800 px keeps readable (not oversized) text; a physically small
    # figure (high dpi, few pixels) scales further down, to about 5 pt.
    if fs_fixed:
        fs = float(fs_fixed)
    else:
        fw, fh = frame(fs0)
        strip, yaxis, spx, spy = parts(fs0)
        _, _, pw0, ph0 = _choose_grid(n, fw * 0.85, fh, S, strip, 0.3 * fs0 * px.ppt, yaxis, spx, spy, name_w(fs0))
        cell_in = math.sqrt(max(1.0, pw0) * max(1.0, ph0)) / body.dpi
        k = min(1.0, max(0.42, 0.45 + 0.32 * cell_in))
        fs = min(fs0, max(5.0, fs0 * k))
    k = fs / fs0
    fw, fh = frame(fs)
    strip, yaxis, spx, spy = parts(fs)
    leg_pt = fs * 0.9
    tick_pt = fs * 0.85
    min_pw = name_w(fs)
    min_ph = bracket_ph(fs)

    def x_labels_for(pw: float, names: List[str], nrow: int, budget: Optional[float] = None):
        """(names as drawn, rotated 90°?, axis height px, font pt, fits?)
        for the names under the panels of a grid with `nrow` rows — None when
        they are off or can't be drawn at all (the legend names the samples).
        Horizontal (wrapped) when the slots are wide enough, at any of three
        font sizes; otherwise vertical, on one line if it fits, else wrapped
        onto as many lines as a slot holds, so neighbouring names never
        overlap (45° names run into the next one)."""
        if not body.sample_labels:
            return None, False, 0.3 * fs * px.ppt, tick_pt, True
        slot = pw / (S + 0.2)                     # the discrete scale pads 0.6 slot each side
        # Names go under every panel, so once per row: at most this tall per
        # row (less when brackets need the room, and less with more rows).
        if budget is None:
            budget = (0.2 if n_levels > 3 else 0.3) * H * (1.0 if nrow <= 1 else 1.5 / nrow)
        pad = 0.6 * fs * px.ppt
        names = [str(lb) for lb in names]
        longest = max(len(lb) for lb in names)
        # Short names on 3+ stacked lines ("2024-" / "10-" / "01") read worse
        # than one vertical line.
        max_h_lines = 2 if longest <= 14 else (5 if S <= 3 else 3)
        def words_fit(chars: int) -> bool:
            """Every name fits whole, or wraps at separators without breaking a word."""
            return all(len(lb) <= chars or max(len(t.strip(" _-/")) for t in _LABEL_BREAK.split(lb)) <= chars - 1
                       for lb in names)
        sizes = (tick_pt, tick_pt * 0.85, tick_pt * 0.72)
        for tp in sizes:
            # Room for the name plus a gap, so neighbours never touch ("P6SF").
            chars = int((slot * 0.92 - 0.6 * px.char(tp)) / px.char(tp))
            # Wrapped only at separators: a word is never broken ("Contr/ol").
            if chars >= min(5, longest) and words_fit(chars):
                # wrapped one short of the slot: a separator may run one over
                wrapped = [lb if len(lb) <= chars else _wrap_label(lb, chars - 1) for lb in names]
                n_lines = max(len(_lines(w)) for w in wrapped)
                height = n_lines * px.line(tp) + pad
                if n_lines <= max_h_lines and height <= budget:
                    return wrapped, False, height, tp, True
        # A rotated line needs about 0.8 em of slot width.
        vsizes = sizes + (tick_pt * 0.6,)
        def whole_words(width: int) -> bool:
            return all(len(t.strip(" _-/")) <= width for lb in names for t in _LABEL_BREAK.split(lb))

        # Words kept whole at every size first; breaking one is the last resort.
        for strict in (True, False):
            for tp in vsizes:
                # n lines at lineheight 0.9 stack to about (0.8 + 0.9 (n - 1)) x the font size
                room = slot * 0.95 / (tp * px.ppt)
                max_lines = int((room - 0.8) / 0.9) + 1 if room >= 0.8 else 0
                if max_lines < 1:
                    continue
                # The widest wrap (one line if possible) that fits the height.
                for width in range(max(8, longest), 7, -1):
                    if strict and not whole_words(width):
                        break
                    wrapped = [_wrap_label(lb, width) for lb in names]
                    if max(len(_lines(w)) for w in wrapped) > max_lines:
                        break
                    height = max(px.text_w(w, tp) for w in wrapped) + pad
                    if height <= budget:
                        return wrapped, True, height, tp, True
        tp = vsizes[-1]
        if slot * 0.95 < 0.8 * tp * px.ppt:
            # Not even one vertical line per slot: names would overprint, so
            # none are drawn (the legend names every sample).
            return None, False, 0.3 * fs * px.ppt, tick_pt, False
        # Doesn't fit: the smallest font, vertical, one line per name, the
        # names too long for the height shortened in the middle — the legend
        # still names every sample in full. (Wrapped names would overlap.)
        chars = max(6, int((budget - pad) / px.char(tp)))
        # Not for a character or two ("Seru…free" saves one).
        short = names if longest <= chars + 2 else _shorten_all(names, chars)
        return short, True, max(px.text_w(w, tp) for w in short) + pad, tp, False

    full_names = [str(lb) for lb in labels]
    # Names the user typed for the figures are shown as typed: the shared
    # start is only dropped from the run's own names, and not when what is
    # left would be bare numbers ("Day 0" ... -> "0" ...).
    order = [str(s) for s in body.sample_order]
    own = ([i for i, s in enumerate(order) if full_names[i] == s] if len(order) == len(full_names)
           else list(range(len(full_names))))
    trimmed = list(full_names)
    if len(own) >= 2:
        cut = _drop_common_prefix([full_names[i] for i in own])
        # not when what is left would be bare numbers
        if not all(re.fullmatch(r"[\d.,]+", t.strip()) for t in cut):
            for i, t in zip(own, cut):
                trimmed[i] = t

    def x_labels(pw: float, nrow: int, budget: Optional[float] = None):
        """x_labels_for the sample names — or, when that is clearly shorter
        (or the full names don't fit), without the start they all share
        ("LAB_20240101_P0" ... -> "P0" ...): the legend still names every
        sample in full."""
        full = x_labels_for(pw, full_names, nrow, budget)
        if not body.sample_labels or trimmed == full_names:
            return full
        short = x_labels_for(pw, trimmed, nrow, budget)
        # Shorter when it reads clearly better: fits where the full names
        # don't, lies flat, takes much less height, or can be drawn larger.
        if short[4] and (not full[4] or (full[1] and not short[1]) or short[2] < 0.75 * full[2]
                         or short[3] > 1.1 * full[3]):
            return short
        if not full[4] and not short[4] and short[0] is not None:
            return short
        return full

    def grid(w: float, h: float):
        def xaxis(pw: float, nrow: int):
            xl = x_labels(pw, nrow)
            # Graded: shortened names cost less than none at all.
            return xl[2], 0.0 if xl[4] else (1.0 if xl[0] is not None else 1.5)
        g = _choose_grid(n, w, h, S, strip, xaxis, yaxis, spx, spy, min_pw, min_ph, ncol_only=ncol_fixed)
        if g is None:
            return None
        xl, ang, xa, tp, fits = x_labels(g[2], g[1])
        return g, xl, ang, xa, tp, fits

    def score(g, fits: bool = True) -> float:
        """Bigger panels are better; panels too short for their brackets, or
        sample names that run into each other, much less so."""
        pw, ph = g[2], g[3]
        return pw * ph * (min(1.0, ph / min_ph) ** 2 if min_ph else 1.0) * (1.0 if fits else 0.25)

    options = []
    # 1) In the empty cells of the last row — costs no space at all. (Every
    # panel draws its x axis, names included, inside its own row.)
    g1 = grid(fw, fh)
    if g1:
        g, xl, ang, xa, tp, fits = g1
        nc1, nr1, pw, ph = g
        empty = nc1 * nr1 - n
    if g1 and empty > 0:
        reg_w = empty * (pw + yaxis + spx) - spx
        reg_h = ph + strip + xa
        for wrap in (22, 18, 15, 12):
            lcols = max(1, min(S, int(reg_w * 0.95 // max(1.0, _legend_box(labels, wrap, 1, leg_pt, px)[1]))))
            wrapped, lw, lh = _legend_box(labels, wrap, lcols, leg_pt, px)
            # With names under the panels, keep clear of the row above's names.
            if lw <= reg_w * 0.98 and lh <= reg_h * (0.75 if body.sample_labels else 0.95):
                options.append(dict(pos="inside", wrapped=wrapped, lcols=lcols, grid=g, xl=xl, ang=ang, xa=xa, tp=tp,
                                    inside=(1 - empty / (2.0 * nc1), 0.5 / nr1), score=score(g, fits) * 1.15))
                break
    # 2) Right: one column of wrapped labels (two if very tall).
    for wrap in (20, 16, 13):
        for lcols in (1, 2):
            wrapped, lw, lh = _legend_box(labels, wrap, lcols, leg_pt, px)
            if lh <= fh * 0.92 and lw <= W * 0.3:
                g2 = grid(fw - lw, fh)
                if g2:
                    options.append(dict(pos="right", wrapped=wrapped, lcols=lcols, grid=g2[0], xl=g2[1], ang=g2[2],
                                    xa=g2[3], tp=g2[4], score=score(g2[0], g2[5])))
                break
        else:
            continue
        break
    # 3) Bottom: as many columns as fit across the figure.
    for wrap in (24, 18, 14):
        one = _legend_box(labels, wrap, 1, leg_pt, px)[1]
        lcols = max(1, min(S, int((W * 0.96) // max(1.0, one))))
        wrapped, lw, lh = _legend_box(labels, wrap, lcols, leg_pt, px)
        if lh <= fh * 0.3 or wrap == 14:
            g3 = grid(fw, fh - lh)
            if g3:
                options.append(dict(pos="bottom", wrapped=wrapped, lcols=lcols, grid=g3[0], xl=g3[1], ang=g3[2],
                                xa=g3[3], tp=g3[4], score=score(g3[0], g3[5])))
            break
    if not options:                           # the fixed column count fits nowhere
        raise _NoGrid()
    best = max(options, key=lambda o: o["score"])
    ncol, nrow, pw, ph = best["grid"]
    # Gene titles: wrapped / shrunk to the panel width. Extra title lines come
    # out of the panel height.
    strip_labels, strip_pt, strip_lines = _fit_strip(genes, pw, fs, px)
    ph -= (strip_lines - 1) * px.line(strip_pt) + (strip_pt - fs) * 1.2 * px.ppt
    # Fewer y ticks in short panels, so their labels don't run together.
    ph_pt = ph / px.ppt
    y_breaks = 4 if ph_pt >= 7 * tick_pt else 3     # n=2 can leave a panel with one label
    # What a comfortable panel needs (for fitting the height): every bracket
    # level at the full star size, and not much flatter than the target shape.
    need_ph = _bracket_need(n_levels, fs * 1.15 * px.ppt) / _BRACKET_FMAX if n_levels > 0 else 0.0
    target = min(1.6, max(0.95, 0.85 + 0.09 * S))
    # Sample names: do they fit, and could more height make them fit (not
    # when the slot width is what limits them)?
    xl_fits = bool(best["xl"] is None and not body.sample_labels) or x_labels(pw, nrow)[4]
    cap_budget = (0.2 if n_levels > 3 else 0.3) * float(cap_h or H) * (1.0 if nrow <= 1 else 1.5 / nrow)
    could_fit = xl_fits or x_labels(pw, nrow, budget=cap_budget)[4]
    return dict(fs=fs, k=k, ncol=ncol, nrow=nrow, panel_h=max(20.0, ph), panel_w=max(20.0, pw), legend=best, tick_pt=tick_pt,
                leg_pt=leg_pt, spx=spx / px.ppt, spy=spy / px.ppt, strip_labels=strip_labels, strip_pt=strip_pt,
                y_breaks=y_breaks, height=H, need_ph=need_ph, target=target, labels_fit=xl_fits,
                labels_could_fit=could_fit, names_hidden=bool(body.sample_labels and best["xl"] is None))


# Fitting the height: the figure grows to at most this many times the height
# asked for (and never past 3x its width or the 8000 px the app allows);
# brackets that still need more room get smaller stars, as at a fixed height.
_AUTO_H_MAX_RATIO = 2.0
_AUTO_PANEL_IN = 1.6     # inches: a panel at least this tall is never "squashed"


def _facet_layout_fit(n: int, labels: List[str], body: PlotRequest, n_levels: int = 0) -> dict:
    """_facet_layout at the figure's height, or — with auto_height — at the
    smallest height (not below the one asked for) where every panel is
    comfortable: tall enough for its brackets at full size, not squashed
    flatter than its target shape, and sample names that fit (when the
    tallest allowed figure could make them fit). Text keeps the size it has at
    the height asked for and the grid its columns (or one more or fewer when
    that gets there with clearly less height): fitting only makes rows taller,
    and never trades shown sample names for hidden ones or panels for slivers.
    When nothing gets there, the figure grows only as far as that helps the
    brackets (or not at all)."""
    h0 = float(body.height)
    if not body.auto_height:
        return _facet_layout(n, labels, body, n_levels, h0)
    cap = max(h0, min(8000.0, _AUTO_H_MAX_RATIO * h0, 3.0 * float(body.width)))
    fl0 = _facet_layout(n, labels, body, n_levels, h0, cap_h=cap)
    ratio0 = fl0["panel_w"] / fl0["panel_h"]

    def safe(f: dict) -> bool:
        """No worse than the layout at the height asked for."""
        if f["names_hidden"] and not fl0["names_hidden"]:
            return False
        if fl0["labels_fit"] and not f["labels_fit"]:
            return False
        return f["panel_w"] / f["panel_h"] >= min(0.35, ratio0)

    def comfy(f: dict) -> bool:
        # The target shape (5% slack) only up to _AUTO_PANEL_IN tall: a panel
        # that big reads well, however wide it is.
        shape_ph = min(f["panel_w"] / f["target"], _AUTO_PANEL_IN * float(body.dpi)) * 0.95
        names_ok = bool(f["labels_fit"]) or not f["labels_could_fit"]
        return f["panel_h"] >= f["need_ph"] and f["panel_h"] >= shape_ph and names_ok

    if comfy(fl0):
        return fl0
    c0 = fl0["ncol"]
    results = {}
    for c in (c0, c0 + 1, c0 - 1):
        if c < 1 or c > n or (math.ceil(n / c) - 1) * c >= n:   # no wholly empty row
            continue
        h, steps = h0, []
        try:
            fl = fl0 if c == c0 else _facet_layout(n, labels, body, n_levels, h0, c, fl0["fs"], cap)
            while True:
                if safe(fl):
                    steps.append((h, fl))
                if (safe(fl) and comfy(fl)) or h >= cap:
                    break
                h = min(cap, math.ceil(h * 1.05 + 10))
                fl = _facet_layout(n, labels, body, n_levels, h, c, fl0["fs"], cap)
        except _NoGrid:
            pass
        results[c] = steps
    # The first height where the panels are comfortable, per column count.
    done = {c: st[-1] for c, st in results.items() if st and comfy(st[-1][1])}

    def shape_off(f: dict) -> float:
        return abs(math.log((f["panel_w"] / f["panel_h"]) / f["target"]))

    def area(f: dict) -> float:
        return f["panel_w"] * f["panel_h"]

    # Another column count only when its panels are no smaller than at the
    # height asked for and no worse in shape (not wide strips turned into
    # tall slivers just to save height).
    ref = done[c0][1] if c0 in done else fl0
    alt = {c: v for c, v in done.items() if c != c0 and area(v[1]) >= 0.9 * area(fl0)
           and shape_off(v[1]) <= shape_off(ref) + 0.15}
    if c0 in done:
        h_c0 = done[c0][0]
        quicker = [v for v in alt.values() if v[0] <= 0.9 * h_c0]   # clearly less height
        return min(quicker, key=lambda v: v[0])[1] if quicker else done[c0][1]
    if alt:
        return min(alt.values(), key=lambda v: v[0])[1]
    # Nothing gets there: grow only while it gives the brackets more room
    # (the smallest safe height that holds them, else the most room), keeping
    # the columns. Names that won't fit at any height are no reason to grow.
    steps = results.get(c0) or [(h0, fl0)]
    room = [v for v in steps if v[1]["panel_h"] >= v[1]["need_ph"]]
    if room:
        return room[0][1]
    if fl0["need_ph"] > fl0["panel_h"]:
        return max(steps, key=lambda v: v[1]["panel_h"])[1]
    return fl0


def _facet_wrap_r(ncol: int) -> str:
    """facet_wrap with an x axis (line, and the sample names when shown) under
    every panel, not only the bottom one of each column — the default, which
    leaves the panels above without a baseline. ggplot2 >= 3.5 does this with
    `axes`; older versions through free x scales (drop=FALSE on the x scale
    keeps every sample's slot, so the panels still line up)."""
    lab = "labeller=ggplot2::as_labeller(.strip)"
    return (f'(if (utils::packageVersion("ggplot2") >= "3.5.0") '
            f'ggplot2::facet_wrap(~Gene, scales="free_y", ncol={int(ncol)}, {lab}, axes="all_x", axis.labels="all_x") '
            f'else ggplot2::facet_wrap(~Gene, scales="free", ncol={int(ncol)}, {lab}))')


def _grouped_legend(labels: List[str], body: PlotRequest) -> dict:
    """Legend for the single graph: on the right as before, with long sample
    names wrapped; below the graph when even wrapped they'd take too much width."""
    px = _Px(body.dpi)
    pt = float(body.font_size) * 0.9
    W, H = float(body.width), float(body.height)
    if max((len(str(lb)) for lb in labels), default=0) <= 24:   # short names: the legend as it always was
        return dict(pos="right", wrapped=[str(lb) for lb in labels], lcols=1)
    for wrap in (24, 20, 16):
        wrapped, lw, lh = _legend_box(labels, wrap, 1, pt, px)
        if lw <= W * 0.3 and lh <= H * 0.8:
            return dict(pos="right", wrapped=wrapped, lcols=1)
    for wrap in (24, 18):
        one = _legend_box(labels, wrap, 1, pt, px)[1]
        lcols = max(1, min(len(labels), int((W * 0.96) // max(1.0, one))))
        wrapped, lw, lh = _legend_box(labels, wrap, lcols, pt, px)
        if lh <= H * 0.3:
            break
    return dict(pos="bottom", wrapped=wrapped, lcols=lcols)


_LEGEND_GAP = 0.6   # space between wrapped legend entries, in units of the legend font size


def _legend_layer(leg: dict, text_pt: Optional[float], key_pt: Optional[float], override: str = "",
                  base_pt: Optional[float] = None) -> str:
    """Legend position/columns as ggplot code. An 'inside' legend needs
    ggplot2 >= 3.5 (legend.position.inside); older versions put it below.
    `override` = extra guide_legend() arguments (e.g. bigger dot-plot keys).
    When a name is wrapped, entries get a gap between them (`base_pt` = the
    legend font size when `text_pt` isn't set)."""
    guide = (f'p <- p + ggplot2::guides(fill=ggplot2::guide_legend(ncol={int(leg["lcols"])}, byrow=TRUE{override}))\n')
    size = f"size={text_pt:.2f}, " if text_pt else ""
    key = f'legend.key.size=ggplot2::unit({key_pt:.2f}, "pt"), ' if key_pt else ""
    gap_pt = _LEGEND_GAP * float(text_pt or base_pt or 11.0)
    # ggplot2 >= 3.5 spaces keys with legend.key.spacing.y; older versions only
    # through the text margins.
    spaced = any("\n" in str(w) for w in leg.get("wrapped", []))
    spacing = ('if (utils::packageVersion("ggplot2") >= "3.5.0") p <- p + ggplot2::theme('
               f'legend.key.spacing.y=ggplot2::unit({gap_pt:.2f}, "pt")) '
               'else p <- p + ggplot2::theme(legend.text=ggplot2::element_text('
               f'margin=ggplot2::margin(t={gap_pt / 2:.2f}, b={gap_pt / 2:.2f}, l={0.4 * gap_pt:.2f})))\n') if spaced else ""
    style = (f'p <- p + ggplot2::theme(legend.text=ggplot2::element_text({size}lineheight=0.9), '
             f'{key}legend.title=ggplot2::element_blank())\n'
             'if (utils::packageVersion("ggplot2") >= "3.5.0") p <- p + ggplot2::theme(legend.key.justification="left")\n'
             + spacing)
    if leg["pos"] == "inside":
        x, y = leg["inside"]
        pos = ('if (utils::packageVersion("ggplot2") >= "3.5.0") p <- p + ggplot2::theme(legend.position="inside", '
               f'legend.position.inside=c({x:.4f}, {y:.4f}), legend.justification.inside=c(0.5, 0.5)) '
               'else p <- p + ggplot2::theme(legend.position="bottom")\n')
    else:
        pos = f'p <- p + ggplot2::theme(legend.position="{leg["pos"]}")\n'
    return guide + style + pos


@router.post("/api/qpcr/plot")
def plot(body: PlotRequest):
    # Per-replicate points drive the plot (needed for points/violin/box); the
    # summary (mean/err) for bars + brackets is computed in R from them.
    pts = pd.DataFrame(body.points)
    if pts.empty and body.summary:
        s = pd.DataFrame(body.summary)
        pts = s[["Gene", "Sample"]].copy()
        pts["value"] = s["mean"]
    if pts.empty or "value" not in pts.columns:
        return {"success": False, "stderr": "No per-replicate data to plot.", "plots": []}
    pts = pts[["Gene", "Sample", "value"]].dropna()
    # Only what was asked for: analyze also returns reference-gene rows, which
    # must not appear unless they are in gene_order.
    pts = pts[pts["Gene"].isin(body.gene_order) & pts["Sample"].isin(body.sample_order)]
    if pts.empty:
        return {"success": False, "stderr": "No data for the selected genes and samples.", "plots": []}

    sample_idx = {s: i + 1 for i, s in enumerate(body.sample_order)}
    gene_idx = {g: i + 1 for i, g in enumerate(body.gene_order)}
    n_samples = max(1, len(body.sample_order))

    colors = [body.colors.get(s, "#888888") for s in body.sample_order]
    labels = [body.labels.get(s, s) for s in body.sample_order]
    export_fmt = "tiff" if str(body.export_format).lower() in ("tiff", "tif") else "png"
    bg = "transparent" if body.transparent else "white"
    ptype = body.plot_type if body.plot_type in ("bar", "violin", "box", "dot") else "bar"
    faceted = str(body.layout).lower() == "faceted"
    bw = min(1.0, max(0.05, float(body.bar_width)))
    show_pts = body.show_points or ptype == "dot"
    angle = 'p <- p + ggplot2::theme(axis.text.x=ggplot2::element_text(angle=45, hjust=1, vjust=1))\n'
    px = _Px(body.dpi)
    # Dot plots: the legend shows the (coloured) points; make its keys readable.
    key_override = f", override.aes=list(size={max(2.5, float(body.point_size) * 1.3):.2f})" if ptype == "dot" else ""

    comps = _build_comparisons(body)
    notes: List[str] = []
    # Violins need 2+ values; a single replicate is drawn as a point instead.
    violin_single = ('.vd <- dat %>% dplyr::group_by(Gene, Sample) %>% dplyr::filter(dplyr::n() >= 2) %>% dplyr::ungroup()\n'
                     '.v1 <- dat %>% dplyr::group_by(Gene, Sample) %>% dplyr::filter(dplyr::n() < 2) %>% dplyr::ungroup()\n')
    single_pt = f'size={max(2.2, float(body.point_size) * 1.5):.2f}, shape=23, colour="black", stroke=0.4, show.legend=FALSE'

    if faceted:
        n_panels = len([g for g in body.gene_order if g in set(pts["Gene"])])
        # How high the brackets stack (before star widths are known), so the
        # layout leaves panels tall enough for them.
        # Stars are taken as about a third of a sample slot per 2 asterisks
        # (their real width is known only once the panel size is).
        est = [(cg, sample_idx[s1], sample_idx[s2]) for (cg, s1, s2, _p, _st) in comps
               if cg in gene_idx and s1 in sample_idx and s2 in sample_idx]
        est_half = [0.15 * (len(st) * 0.5 + 0.3) for (cg, s1, s2, _p, st) in comps
                    if cg in gene_idx and s1 in sample_idx and s2 in sample_idx]
        n_est = max(_bracket_levels(est, est_half), default=0)
        fl = _facet_layout_fit(max(1, n_panels), labels, body, n_est)
        # Now the panel width is known: the stars' real widths may stack higher
        # than estimated; lay out again for that (once).
        if est:
            u_px = max(1.0, fl["panel_w"]) / (n_samples + 0.2)
            hw_real = [0.5 * (len(st) * 0.5 + 0.3) * fl["fs"] * 1.15 * px.ppt / u_px for (cg, s1, s2, _p, st) in comps
                       if cg in gene_idx and s1 in sample_idx and s2 in sample_idx]

            def _clamped(b, hw):
                mid = (b[1] + b[2]) / 2.0
                lo, hi = 0.4 + hw, n_samples + 0.6 - hw
                return min(max(mid, lo), hi) if lo <= hi else mid
            n_real = max(_bracket_levels(est, hw_real, [_clamped(b, h) for b, h in zip(est, hw_real)]), default=0)
            if n_real > n_est:
                fl = _facet_layout_fit(max(1, n_panels), labels, body, n_real)
        fs = fl["fs"]
        leg = fl["legend"]
        legend_labels = leg["wrapped"]
        star_pt = fs * 1.15
        panel_h = fl["panel_h"]
        fig_h = int(round(fl["height"]))
        if fl.get("names_hidden"):
            notes.append("The sample names didn't fit under the panels, so only the legend names the samples. "
                         "Make the figure wider, or give the samples shorter names (Colours & names).")
        # One panel per gene; the x-axis inside each panel is Sample. drop=FALSE
        # keeps every sample's slot so bracket positions (sample index) hold.
        if ptype == "bar":
            geom = (f'p <- p + ggplot2::geom_col(data=summ, ggplot2::aes(Sample, mean, fill=Sample), width={bw}, colour="black", linewidth=0.3) + '
                    'ggplot2::geom_errorbar(data=summ, ggplot2::aes(Sample, ymin=pmax(0, mean-err), ymax=mean+err), width=0.25, linewidth=0.4)\n')
        elif ptype == "violin":
            geom = (violin_single +
                    f'p <- p + ggplot2::geom_violin(data=.vd, ggplot2::aes(Sample, value, fill=Sample), width={max(bw, 0.5)}, trim=TRUE, scale="width", colour="black", linewidth=0.3, alpha=0.85)\n'
                    f'if (nrow(.v1) > 0) p <- p + ggplot2::geom_point(data=.v1, ggplot2::aes(Sample, value, fill=Sample), {single_pt})\n')
        elif ptype == "box":
            geom = f'p <- p + ggplot2::geom_boxplot(data=dat, ggplot2::aes(Sample, value, fill=Sample), width={bw}, outlier.shape=NA, colour="black", linewidth=0.3, alpha=0.85)\n'
        else:  # dot (flat crossbar at the mean)
            geom = f'p <- p + ggplot2::geom_crossbar(data=summ, ggplot2::aes(Sample, y=mean, ymin=mean, ymax=mean), width={min(0.8, bw)}, linewidth=0.4, colour="black")\n'
        # Dot plots colour the points by sample (they are the only thing that
        # carries the colour); over bars/boxes/violins the points stay white.
        pfill = "fill=Sample" if ptype == "dot" else ""
        pconst = "" if ptype == "dot" else 'fill="white", '
        points_layer = (
            f'p <- p + ggplot2::geom_point(data=dat, ggplot2::aes(Sample, value{", " + pfill if pfill else ""}), position=ggplot2::position_jitter(width={0.18 * bw:.3f}, height=0, seed=1), size={body.point_size}, shape=21, {pconst}colour="black", stroke=0.4)\n'
            if show_pts else ""
        )
        xl = fl["legend"]["xl"]
        x_scale = (f'ggplot2::scale_x_discrete(drop=FALSE, labels={_r_vec(xl)})' if xl
                   else 'ggplot2::scale_x_discrete(drop=FALSE)')
        # Fold change is never negative: start the axis at 0 (flush for bars /
        # dots); few, clean ticks per panel ("2.5", not "2.50").
        # Violins and boxes show a distribution: their axis fits the data.
        zero = ptype in ("bar", "dot")
        lo = "0" if zero else "0.04"
        # Gene titles wrapped / shrunk to the panel width (by index, like the data).
        strip = _r_vec(fl["strip_labels"])
        layout_layer = (
            f'.strip <- {strip}; names(.strip) <- .genes\n'
            f'p <- p + {_facet_wrap_r(fl["ncol"])} + {x_scale} + '
            f'ggplot2::scale_y_continuous(expand=ggplot2::expansion(mult=c({lo}, 0.04)), breaks=scales::breaks_extended(n={fl["y_breaks"]}), labels=.num)'
            + (' + ggplot2::expand_limits(y=0)\n' if zero else '\n')
        )
        if not xl:
            x_text = 'axis.text.x=ggplot2::element_blank(), axis.ticks.x=ggplot2::element_blank()'
        elif fl["legend"]["ang"]:
            x_text = f'axis.text.x=ggplot2::element_text(size={fl["legend"]["tp"]:.2f}, angle=90, hjust=1, vjust=0.5, lineheight=0.9)'
        else:
            x_text = f'axis.text.x=ggplot2::element_text(size={fl["legend"]["tp"]:.2f}, lineheight=0.9)'
        xangle_layer = (
            'p <- p + ggplot2::theme('
            f'plot.title=ggplot2::element_text(size={fs * 1.25:.2f}, face="bold", hjust=0.5), '
            f'axis.title=ggplot2::element_text(size={fs:.2f}), '
            f'axis.text.y=ggplot2::element_text(size={fl["tick_pt"]:.2f}), {x_text}, '
            'strip.background=ggplot2::element_blank(), '
            f'strip.text=ggplot2::element_text(size={fl["strip_pt"]:.2f}, face="bold", lineheight=0.9, margin=ggplot2::margin(b={0.35 * fs:.1f})), '
            f'panel.spacing.x=ggplot2::unit({fl["spx"]:.1f}, "pt"), panel.spacing.y=ggplot2::unit({fl["spy"]:.1f}, "pt"))\n'
        ) + _legend_layer(leg, fl["leg_pt"], fl["leg_pt"] * 1.15, key_override)
        theme_fs = fs
    else:
        star_pt = max(2, body.font_size // 3) * 2.845
        gl = _grouped_legend(labels, body)
        legend_labels = gl["wrapped"]
        # Single graph: genes on the x-axis, one fixed lane per sample. Every
        # layer is drawn at the lane centre xp — the same position _dx() gives
        # the brackets — so a gene missing a sample leaves a gap rather than
        # shifting bars/points under the wrong significance star (position
        # dodges re-pack per gene and disagree with each other).
        # position="identity" everywhere: geom_boxplot otherwise defaults to
        # dodge2, which re-packs touching boxes off their lanes.
        if ptype == "bar":
            geom = ('p <- p + ggplot2::geom_col(data=summ, ggplot2::aes(xp, mean, fill=Sample), position="identity", width=.w, colour="black", linewidth=0.3) + '
                    'ggplot2::geom_errorbar(data=summ, ggplot2::aes(xp, ymin=pmax(0, mean-err), ymax=mean+err), position="identity", width=.w * 0.35, linewidth=0.4)\n')
        elif ptype == "violin":
            geom = (violin_single +
                    'p <- p + ggplot2::geom_violin(data=.vd, ggplot2::aes(xp, value, fill=Sample, group=interaction(Gene, Sample)), position="identity", width=.w, trim=TRUE, scale="width", colour="black", linewidth=0.3, alpha=0.85)\n'
                    f'if (nrow(.v1) > 0) p <- p + ggplot2::geom_point(data=.v1, ggplot2::aes(xp, value, fill=Sample), {single_pt})\n')
        elif ptype == "box":
            geom = 'p <- p + ggplot2::geom_boxplot(data=dat, ggplot2::aes(xp, value, fill=Sample, group=interaction(Gene, Sample)), position="identity", width=.w, outlier.shape=NA, colour="black", linewidth=0.3, alpha=0.85)\n'
        else:  # dot (flat crossbar at the mean)
            geom = 'p <- p + ggplot2::geom_crossbar(data=summ, ggplot2::aes(xp, y=mean, ymin=mean, ymax=mean), position="identity", width=.w * 0.9, linewidth=0.4, colour="black")\n'
        pfill = ", fill=Sample" if ptype == "dot" else ""
        pconst = "" if ptype == "dot" else 'fill="white", '
        points_layer = (
            f'p <- p + ggplot2::geom_point(data=dat, ggplot2::aes(xp, value{pfill}), position=ggplot2::position_jitter(width=.w * 0.22, height=0, seed=1), size={body.point_size}, shape=21, {pconst}colour="black", stroke=0.4)\n'
            if show_pts else ""
        )
        layout_layer = ('p <- p + ggplot2::scale_x_continuous(breaks=seq_along(.genes), labels=.genes, expand=c(0, 0)) + '
                        'ggplot2::coord_cartesian(xlim=c(0.5, length(.genes) + 0.5))\n')
        # The legend keeps the theme's look; only wrapped / moved legends change.
        restyle = gl["pos"] != "right" or any("\n" in w for w in legend_labels)
        xangle_layer = (angle if len(body.gene_order) > 8 else "") + (
            _legend_layer(gl, None, None, key_override, base_pt=body.font_size * 0.9) if restyle else
            f'p <- p + ggplot2::guides(fill=ggplot2::guide_legend({key_override.lstrip(", ")}))\n' if key_override else "")
        # The plotting area, roughly: what's left of the figure after the
        # title, the gene labels and a bottom legend.
        panel_h = float(body.height) * (0.62 if len(body.gene_order) > 8 else 0.72)
        theme_fs = body.font_size
        fig_h = int(body.height)

    theme_layer = _theme_layer(body.theme, theme_fs)
    transparent_theme = _transparent_layer(body.transparent)

    # Significance brackets. Faceted layout uses integer Sample positions within
    # each panel; grouped layout uses the lane centres: gene g (1-based) with S
    # samples places sample j (1-based) at g + bw*((2j-1-S)/(2S)), exactly the
    # xp computed in R.
    if faceted:
        brackets = [(cg, sample_idx[s1], sample_idx[s2], star)
                    for (cg, s1, s2, _p, star) in comps
                    if cg in gene_idx and s1 in sample_idx and s2 in sample_idx]
    else:
        def _dx(gi: int, j: int) -> float:
            return round(gi + bw * ((2 * j - 1 - n_samples) / (2.0 * n_samples)), 5)
        brackets = [(cg, _dx(gene_idx[cg], sample_idx[s1]), _dx(gene_idx[cg], sample_idx[s2]), star)
                    for (cg, s1, s2, _p, star) in comps
                    if cg in gene_idx and s1 in sample_idx and s2 in sample_idx]

    if brackets:
        # Star widths in x units (faceted: S slots plus the discrete scale's
        # 0.6 padding each side; grouped: one unit per gene).
        if faceted:
            unit_px = max(1.0, fl["panel_w"]) / (n_samples + 0.2)
        else:
            unit_px = float(body.width) * (0.62 if gl["pos"] == "right" else 0.85) / max(1, len(body.gene_order))
        # Star positions: centred on the bracket, but kept inside the panel
        # (a wide star over a short first bracket ran over the y axis).
        def _xm(b) -> float:
            mid = (b[1] + b[2]) / 2.0
            if not faceted:
                return round(mid, 5)
            hw = 0.5 * (len(b[3]) * 0.5 + 0.3) * star_pt * px.ppt / unit_px
            lo, hi = 0.4 + hw, n_samples + 0.6 - hw
            return round(min(max(mid, lo), hi) if lo <= hi else mid, 5)

        def _stack():
            half = [0.5 * (len(b[3]) * 0.5 + 0.3) * star_pt * px.ppt / unit_px for b in brackets]
            return _bracket_levels(brackets, half, [_xm(b) for b in brackets])
        # Vertical geometry as fractions of the panel height, so a bracket
        # level is always a little taller than its star whatever the panel's
        # y range: R puts the top of the axis at D = top / (1 - space needed).
        # Too many levels for the panel height: smaller stars (down to
        # _STAR_MIN) first — narrower stars can also share levels, so the
        # stack is worked out again — and brackets that still don't fit are
        # left out (and the figure says so) rather than squeezed until the
        # stars overlap.
        levels = _stack()
        room = _BRACKET_FMAX * panel_h
        floor_pt = min(star_pt, max(_STAR_MIN_PT, _STAR_MIN * star_pt))
        for _ in range(4):
            need = _bracket_need(max(levels), star_pt * px.ppt)
            if need <= room:
                break
            new_pt = max(floor_pt, star_pt * room / need)
            if new_pt >= star_pt - 1e-6:
                break
            star_pt = new_pt
            levels = _stack()
        n_lv = max(levels)
        star_px = star_pt * px.ppt
        cap = max(1, int((room - _bracket_need(1, star_px)) / (_BRACKET_STEP * star_px) + 1e-9) + 1)
        if n_lv > cap:
            keep = [lv <= cap for lv in levels]
            dropped = sorted({b[0] for b, k in zip(brackets, keep) if not k}, key=lambda g: gene_idx[g])
            n_drop = keep.count(False)
            brackets = [b for b, k in zip(brackets, keep) if k]
            levels = [lv for lv, k in zip(levels, keep) if k]
            more = (" Choose “Vs control only”, or make the figure taller." if body.brackets != "control"
                    else " Make the figure taller, or use fewer panels.")
            notes.append(f"{n_drop} significance bracket{'s' if n_drop != 1 else ''} didn't fit and "
                         f"{'are' if n_drop != 1 else 'is'} not drawn ({', '.join(map(str, dropped))}).{more} "
                         "All results are in the Results tab.")
        frac = lambda v: max(0.0, v / max(20.0, panel_h))  # noqa: E731
        gap_f, step_f, txt_f, tick_f = frac(0.4 * star_px), frac(_BRACKET_STEP * star_px), frac(0.75 * star_px), frac(0.2 * star_px)
        bxm = "c(" + ", ".join(str(_xm(b)) for b in brackets) + ")"
        bgi = "c(" + ", ".join(str(gene_idx[b[0]]) for b in brackets) + ")"
        bx1 = "c(" + ", ".join(str(b[1]) for b in brackets) + ")"
        bx2 = "c(" + ", ".join(str(b[2]) for b in brackets) + ")"
        blv = "c(" + ", ".join(str(lv) for lv in levels) + ")"
        blabels = _r_vec([b[3] for b in brackets])
        # The highest thing drawn for a gene: error bar tops, and the points
        # when they are shown (a replicate can sit above the error bar).
        if ptype == "bar":
            top_expr = ('dplyr::full_join(summ %>% dplyr::group_by(Gene) %>% dplyr::summarise(t1=max(mean+err, na.rm=TRUE), .groups="drop"), '
                        f'dat %>% dplyr::group_by(Gene) %>% dplyr::summarise(t2={"max(value, na.rm=TRUE)" if show_pts else "-Inf"}, .groups="drop"), by="Gene") %>% '
                        'dplyr::mutate(top=pmax(t1, t2, na.rm=TRUE)) %>% dplyr::select(Gene, top)')
        else:   # violins are trimmed to the data, so their top is the highest value too
            top_expr = 'dat %>% dplyr::group_by(Gene) %>% dplyr::summarise(top=max(value, na.rm=TRUE), .groups="drop")'
        shared_d = "" if faceted else 'bdf$D <- max(c(bdf$D, topdf$top), na.rm=TRUE)\n  '
        blank = ('p <- p + ggplot2::geom_blank(data=unique(bdf[c("Gene", "D")]), ggplot2::aes(y=D), inherit.aes=FALSE)'
                 if faceted else 'p <- p + ggplot2::expand_limits(y=max(bdf$D))')
        bracket_block = (
            f'bdf <- data.frame(Gene=factor(.genes[{bgi}], levels=.genes), x1={bx1}, x2={bx2}, xm={bxm}, lv={blv}, label={blabels}, stringsAsFactors=FALSE)\n'
            f'topdf <- as.data.frame({top_expr})\n'
            # left-join + drop brackets whose gene has no plotted data (else a
            # 0-row bdf would crash geom_segment with "x1 not found").
            'bdf <- merge(bdf, topdf, by="Gene", all.x=TRUE)\n'
            'bdf <- bdf[is.finite(bdf$top), , drop=FALSE]\n'
            'if (nrow(bdf) > 0) {\n'
            f'  .gap <- {gap_f:.5f}; .step <- {step_f:.5f}; .txt <- {txt_f:.5f}; .tick <- {tick_f:.5f}; .fmax <- 0.72\n'
            '  bdf$top <- pmax(bdf$top, 0)\n'
            '  .L <- ave(bdf$lv, bdf$Gene, FUN=max)\n'
            # Too many levels for the panel: squeeze the step rather than push
            # the data into a sliver at the bottom.
            '  .stp <- ifelse(.L > 1, pmin(.step, (.fmax - .gap - .txt) / pmax(.L - 1, 1)), .step)\n'
            '  .fr <- pmin(.gap + (.L - 1) * .stp + .txt, .fmax)\n'
            '  bdf$D <- ifelse(bdf$top > 0, bdf$top / (1 - .fr), 1)\n'
            f'  {shared_d}bdf$y <- bdf$top + (.gap + (bdf$lv - 1) * .stp) * bdf$D\n'
            '  bdf$yt <- bdf$y - .tick * bdf$D\n'
            '  bdf$vj <- ifelse(bdf$label == "ns", -0.2, 0.3)\n'
            '  p <- p + ggplot2::geom_segment(data=bdf, ggplot2::aes(x=x1, xend=x2, y=y, yend=y), inherit.aes=FALSE, linewidth=0.4) + '
            'ggplot2::geom_segment(data=bdf, ggplot2::aes(x=x1, xend=x1, y=y, yend=yt), inherit.aes=FALSE, linewidth=0.4) + '
            'ggplot2::geom_segment(data=bdf, ggplot2::aes(x=x2, xend=x2, y=y, yend=yt), inherit.aes=FALSE, linewidth=0.4) + '
            # "ns" is letters, not asterisks: smaller and resting on its line,
            # so it doesn't reach the line above
            f'ggplot2::geom_text(data=bdf[bdf$label != "ns", , drop=FALSE], ggplot2::aes(x=xm, y=y, label=label, vjust=vj), inherit.aes=FALSE, size={star_pt / 2.845:.2f}) + '
            f'ggplot2::geom_text(data=bdf[bdf$label == "ns", , drop=FALSE], ggplot2::aes(x=xm, y=y, label=label, vjust=vj), inherit.aes=FALSE, size={0.72 * star_pt / 2.845:.2f})\n'
            f'  {blank}\n'
            '}\n'
        )
    else:
        bracket_block = ""

    xlab = f'"{_resc(body.xlabel)}"' if body.xlabel.strip() else "NULL"
    ylab = f'"{_resc(body.ylabel)}"' if body.ylabel.strip() else "NULL"
    code = f"""
suppressMessages({{ library(ggplot2); library(dplyr) }})
.genes <- {_r_vec(body.gene_order)}
.samples <- {_r_vec(body.sample_order)}
dat <- data
dat$Gene <- factor(.genes[dat$gi], levels=.genes)
dat$Sample <- factor(.samples[dat$si], levels=.samples)
.cols <- {_r_vec(colors)}; names(.cols) <- .samples
.labs <- {_r_vec(legend_labels)}
.num <- function(x) {{ out <- format(x, trim=TRUE, scientific=FALSE, drop0trailing=TRUE); out[is.na(x)] <- NA; out }}
.S <- length(.samples); .bw <- {bw}; .w <- .bw / .S
.lane <- function(g, s) as.integer(g) + .bw * ((2 * as.integer(s) - 1 - .S) / (2 * .S))
summ <- dat %>% dplyr::group_by(Gene, Sample) %>% dplyr::summarise(mean=mean(value), sd=sd(value), sem=sd(value)/sqrt(dplyr::n()), .groups="drop")
summ$err <- {'summ$sem' if body.error_type.upper() == 'SEM' else 'summ$sd'}
summ$err[is.na(summ$err)] <- 0
summ$xp <- .lane(summ$Gene, summ$Sample)
dat$xp <- .lane(dat$Gene, dat$Sample)
p <- ggplot2::ggplot()
{geom}{points_layer}{layout_layer}p <- p + ggplot2::scale_fill_manual(values=.cols, labels=.labs, drop=FALSE) + ggplot2::labs(title="{_resc(body.title)}", x={xlab}, y={ylab}, fill=NULL)
{theme_layer}{xangle_layer}{bracket_block}{transparent_theme}mpfig_render(p, width={int(body.width)}, height={fig_h}, res={int(body.dpi)}, format="{export_fmt}", bg="{bg}")
mpfig_data(dplyr::select(summ, -xp), "qpcr_summary")
"""
    data = _indexed(pts, body.gene_order, body.sample_order)
    res = r_bridge.run_r(r_bridge.RunRRequest(code=code, data_csv=data.to_csv(index=False), timeout_sec=120))
    if notes and isinstance(res, dict):
        res["notes"] = notes
    if isinstance(res, dict):
        res["size"] = {"width": int(body.width), "height": fig_h}   # the height may have been fitted
    return res


# ── Raw Cp plot (QC: reference-gene stability + detection limit) ────────────

class CpPlotRequest(BaseModel):
    run_ids: List[int] = []                   # library runs (or pairs, as for analyze)
    pairs: List[dict] = []
    gene_order: List[str]
    sample_order: List[str]
    reference_genes: List[str] = []           # labelled "(ref)" on the axis
    cp_limit: float = 35.0                    # dotted line; Cp at/above = not detected
    colors: Dict[str, str] = {}
    labels: Dict[str, str] = {}
    theme: str = "prism"
    point_size: float = 1.0
    font_size: int = 14
    title: Optional[str] = None               # None (or the old fixed default) -> "Raw <value_label> values"
    width: int = 1200
    height: int = 800
    dpi: int = 150
    export_format: str = "png"
    transparent: bool = False
    # Wells best of three left out of the analysis ({Run, Well, Gene, Sample,
    # Cp} as /analyze returned them): drawn hollow and grey, not in the mean.
    excluded_wells: List[dict] = []
    value_label: str = "Cp"                   # Cp | Ct | Cq: axis title, limit label and caption


def _value_label(v) -> str:
    v = str(v or "").strip()
    return v if v in ("Cp", "Ct", "Cq") else "Cp"


def _mark_excluded(df: pd.DataFrame, excluded: List[dict]) -> pd.Series:
    """1 for the rows of `df` (Run, Well, Gene, Sample, Cp) that are in
    `excluded`, else 0. Each listed well marks one row, so two wells with the
    same identity and Cp are counted right."""
    def key(run, well, gene, sample, cp):
        cp = None if cp is None or (isinstance(cp, float) and math.isnan(cp)) else round(float(cp), 4)
        well = None if well is None or (isinstance(well, float) and math.isnan(well)) else str(well)
        return (str(run), well, str(gene), str(sample), cp)
    want: Dict[tuple, int] = {}
    for e in excluded:
        k = key(e.get("Run"), e.get("Well"), e.get("Gene"), e.get("Sample"), e.get("Cp"))
        want[k] = want.get(k, 0) + 1
    out = []
    for run, well, gene, sample, cp in df[["Run", "Well", "Gene", "Sample", "Cp"]].itertuples(index=False):
        k = key(run, well, gene, sample, cp)
        if want.get(k, 0) > 0:
            want[k] -= 1
            out.append(1)
        else:
            out.append(0)
    return pd.Series(out, index=df.index, dtype=int)


@router.post("/api/qpcr/plot-cp")
def plot_cp(body: CpPlotRequest):
    """Raw Cp per gene x sample, reference genes included, with a dotted line at
    the Cp limit so genes near or past detection are easy to spot and exclude.
    Undetermined wells (no Cp) are drawn at the limit as crosses. Wells the
    user omitted are drawn as grey diamonds and left out of the means."""
    vl = _value_label(body.value_label)
    title = f"Raw {vl} values" if body.title is None or body.title.strip() == "Raw Cp values" else body.title
    rows = [(r.get("Gene"), r.get("Sample"), r.get("Cp"), p.get("name", ""), r.get("Well"), 1 if r.get("Omitted") else 0)
            for p in body.pairs or qpcr_library.load_records(body.run_ids, include_omitted=True)
            for r in p.get("records") or []]
    df = pd.DataFrame(rows, columns=["Gene", "Sample", "Cp", "Run", "Well", "om"])
    df["Cp"] = pd.to_numeric(df["Cp"], errors="coerce")
    df = df[df["Gene"].isin(body.gene_order) & df["Sample"].isin(body.sample_order)].copy()
    has_om = bool(df["om"].any())
    if not has_om:
        df = df.drop(columns=["om"])
    marked = bool(body.excluded_wells)
    if marked:
        df["bo"] = _mark_excluded(df, body.excluded_wells)
    df = df.drop(columns=["Run", "Well"])
    if df.empty:
        return {"success": False, "stderr": "No wells for the selected genes and samples.", "plots": []}

    lim = float(body.cp_limit)
    present_genes, present_samples = set(df["Gene"]), set(df["Sample"])
    genes = [g for g in body.gene_order if g in present_genes]
    refs = [g for g in genes if g in set(body.reference_genes)]
    genes = refs + [g for g in genes if g not in set(refs)]          # references first
    samples = [s for s in body.sample_order if s in present_samples]
    angled = len(genes) > 8
    # A two-line "(ref)" label collides with its neighbours once labels are angled.
    xlabels = [(f"{g} (ref)" if angled else f"{g}\n(ref)") if g in refs else g for g in genes]
    colors = [body.colors.get(s, "#888888") for s in samples]
    labels = [body.labels.get(s, s) for s in samples]
    export_fmt = "tiff" if str(body.export_format).lower() in ("tiff", "tif") else "png"
    bg = "transparent" if body.transparent else "white"
    divider = (f'p <- p + ggplot2::geom_vline(xintercept={len(refs) + 0.5}, colour="grey75", linewidth=0.4)\n'
               if 0 < len(refs) < len(genes) else "")
    xangle = ('p <- p + ggplot2::theme(axis.text.x=ggplot2::element_text(angle=45, hjust=1, vjust=1))\n'
              if angled else "")
    df["nd"] = df["Cp"].isna().astype(int)
    df["Cp"] = df["Cp"].fillna(lim)
    und_txt = f"× undetermined well (no {vl}), drawn at the limit"
    # Best of three: left-out wells are drawn hollow and grey and kept out of
    # the mean, so the bar shows what the analysis used.
    if marked:
        bo_split = 'dat$bo[is.na(dat$bo)] <- 0\nbo <- dat[dat$bo == 1, , drop=FALSE]\ndet <- dat[dat$nd == 0 & dat$bo == 0, , drop=FALSE]\n'
        bo_layer = (f'if (nrow(bo) > 0) p <- p + ggplot2::geom_point(data=bo, ggplot2::aes(x, Cp), shape=21, fill="white", colour="grey55", '
                    f'stroke=0.7, size={body.point_size}, position=ggplot2::position_jitter(width=.w * 0.22, height=0, seed=3))\n')
        caption = (f'.cap <- c(if (nrow(und) > 0) "{und_txt}", '
                   'if (nrow(bo) > 0) "Hollow grey dots: wells left out by best of three (not in the mean)")\n'
                   '.cap <- if (length(.cap)) paste(.cap, collapse="\\n") else NULL\n')
        bo_summ = ", n_left_out=sum(bo)"
        used = "nd == 0 & bo == 0"
    else:
        bo_split = bo_layer = bo_summ = ""
        used = "nd == 0"
        caption = f'.cap <- if (nrow(und) > 0) "{und_txt}" else NULL\n'
    # Omitted wells (only when there are any, so other figures are unchanged):
    # grey diamonds, out of the means, the undetermined crosses and the summary.
    om_split = om_layer = om_cap = ""
    if has_om:
        om_split = ('om <- dat[dat$om == 1, , drop=FALSE]\ndet <- det[det$om == 0, , drop=FALSE]\n'
                    'und <- und[und$om == 0, , drop=FALSE]\n')
        om_layer = (f'if (nrow(om) > 0) p <- p + ggplot2::geom_point(data=om, ggplot2::aes(x, Cp), shape=23, fill="grey88", '
                    f'colour="grey60", stroke=0.5, size={body.point_size}, position=ggplot2::position_jitter(width=.w * 0.22, height=0, seed=4))\n')
        om_cap = ('.cap <- c(.cap, if (nrow(om) > 0) "Grey diamonds: wells you omitted (not used)")\n'
                  '.cap <- if (length(.cap)) paste(.cap, collapse="\\n") else NULL\n')
        used = f"om == 0 & {used}"
        bo_summ += ", n_omitted=sum(om)"

    # One fixed lane per sample (as in the grouped fold-change plot), so the
    # mean bars always sit on their own wells even when a gene lacks a sample.
    code = f"""
suppressMessages({{ library(ggplot2); library(dplyr) }})
.genes <- {_r_vec(genes)}
.samples <- {_r_vec(samples)}
dat <- data
dat$Gene <- factor(.genes[dat$gi], levels=.genes)
dat$Sample <- factor(.samples[dat$si], levels=.samples)
.cols <- {_r_vec(colors)}; names(.cols) <- .samples
.lim <- {lim}
.S <- length(.samples); dw <- 0.8; .w <- dw / .S
dat$x <- as.integer(dat$Gene) + dw * ((2 * as.integer(dat$Sample) - 1 - .S) / (2 * .S))
det <- dat[dat$nd == 0, , drop=FALSE]
{bo_split}und <- dat[dat$nd == 1, , drop=FALSE]
{om_split}{caption}{om_cap}mn <- det %>% dplyr::group_by(Gene, Sample, x) %>% dplyr::summarise(m=mean(Cp), .groups="drop")
p <- ggplot2::ggplot()
p <- p + ggplot2::annotate("rect", xmin=-Inf, xmax=Inf, ymin=.lim, ymax=Inf, fill="#c1666b", alpha=0.08)
{divider}p <- p + ggplot2::geom_crossbar(data=mn, ggplot2::aes(x=x, y=m, ymin=m, ymax=m), width=.w * 0.9, linewidth=0.3, colour="black")
p <- p + ggplot2::geom_point(data=det, ggplot2::aes(x, Cp, fill=Sample), shape=21, colour="black", stroke=0.3, size={body.point_size}, position=ggplot2::position_jitter(width=.w * 0.22, height=0, seed=1))
if (nrow(und) > 0) p <- p + ggplot2::geom_point(data=und, ggplot2::aes(x, Cp), shape=4, colour="#c1666b", stroke=0.9, size={body.point_size * 1.1:.2f}, position=ggplot2::position_jitter(width=.w * 0.22, height=0, seed=2))
{bo_layer}{om_layer}p <- p + ggplot2::geom_hline(yintercept=.lim, linetype="dotted", colour="#c1666b", linewidth=0.8)
p <- p + ggplot2::annotate("text", x=Inf, y=.lim, label=sprintf("{vl} %g", .lim), hjust=1.05, vjust=-0.6, colour="#c1666b", size={max(3, body.font_size / 3.5):.2f})
p <- p + ggplot2::expand_limits(y=.lim + 1)
p <- p + ggplot2::scale_fill_manual(values=.cols, labels={_r_vec(labels)}, drop=FALSE)
p <- p + ggplot2::scale_x_continuous(breaks=seq_along(.genes), labels={_r_vec(xlabels)}, expand=c(0, 0)) + ggplot2::coord_cartesian(xlim=c(0.5, length(.genes) + 0.5))
p <- p + ggplot2::labs(title="{_resc(title)}", x=NULL, y="{vl}", fill=NULL, caption=.cap)
{_theme_layer(body.theme, body.font_size)}{xangle}{_transparent_layer(body.transparent)}mpfig_render(p, width={int(body.width)}, height={int(body.height)}, res={int(body.dpi)}, format="{export_fmt}", bg="{bg}")
summ <- dat %>% dplyr::group_by(Gene, Sample) %>% dplyr::summarise(
  mean_Cp=if (any({used})) mean(Cp[{used}]) else NA_real_, sd=sd(Cp[{used}]), n_wells=dplyr::n(),
  n_undetermined=sum({"nd & om == 0" if has_om else "nd"}), n_at_or_above_limit=sum({"nd == 0 & om == 0" if has_om else "nd == 0"} & Cp >= .lim){bo_summ}, .groups="drop")
mpfig_data(summ, "qpcr_cp_summary")
"""
    data = _indexed(df, genes, samples)
    return r_bridge.run_r(r_bridge.RunRRequest(code=code, data_csv=data.to_csv(index=False), timeout_sec=120))
