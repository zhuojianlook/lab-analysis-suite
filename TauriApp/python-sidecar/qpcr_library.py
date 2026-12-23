"""Persistent qPCR run library — a small SQLite database in the app-data dir.

Every imported run (LightCycler `_qpcr.txt`, QuantStudio `.eds`, or a manually
entered plate) is stored once with ALL of its plate-mapped wells, including
late and undetermined (no Cp/Ct) wells, so the library grows across sessions
and survives app updates. Filters such as the Cp limit are applied at analysis
time, never at import, so changing them never needs a re-import. A run is
identified by its name (the file stem); importing the same name again
replaces it.

QuantStudio runs also keep their raw curves (float32), the analysis settings
used, per-well QC (baseline, Tm, flags) and per-gene results in three side
tables, so a run can be re-analysed without the file. A well the user omits
(any run type) stays stored and visible but is left out of analysis.

Schema versions (PRAGMA user_version): 0 = runs + wells only; 1 = + run_meta,
well_qc, well_curves and wells.omitted. Older app versions ignore the extra
tables/column; deletes still cascade (the foreign keys are on the children).
"""

from __future__ import annotations

import datetime
import json
import os
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Tuple

import numpy as np
import pandas as pd

import r_settings

_SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT NOT NULL UNIQUE,
    source   TEXT NOT NULL,          -- 'lightcycler' | 'manual' | 'quantstudio'
    added_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wells (
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    well   TEXT,
    sample TEXT NOT NULL,
    gene   TEXT NOT NULL,
    cp     REAL                       -- NULL = undetermined
);
CREATE INDEX IF NOT EXISTS wells_run ON wells(run_id);
"""

SCHEMA_VERSION = 1

_MIGRATION_1 = """
CREATE TABLE IF NOT EXISTS run_meta (
    run_id        INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    instrument    TEXT NOT NULL,        -- software that wrote the file, e.g. 'QuantStudio 3 and 5 Software'
    file_kind     TEXT NOT NULL,        -- 'eds-sds1'
    value_label   TEXT NOT NULL,        -- 'Ct'
    ct_source     TEXT NOT NULL,        -- 'computed' | 'vendor'
    algo_version  TEXT NOT NULL,        -- 'qs-ct-1'
    n_cycles      INTEGER,
    plate_rows    INTEGER,
    plate_cols    INTEGER,
    has_melt      INTEGER NOT NULL DEFAULT 0,
    file_settings TEXT NOT NULL,        -- JSON from analysis_protocol.xml (display only)
    settings      TEXT NOT NULL,        -- JSON CtSettings actually used
    gene_results  TEXT NOT NULL,        -- JSON [GeneResult]
    run_info      TEXT                  -- JSON (run state, start/end ms, chemistry, block); no serial, no paths
);
CREATE TABLE IF NOT EXISTS well_qc (
    run_id       INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    well         TEXT NOT NULL,
    ct_raw       REAL,
    amp_status   INTEGER,
    bl_start     INTEGER,
    bl_end       INTEGER,
    bl_slope     REAL,
    bl_intercept REAL,
    sigma        REAL,
    tm           TEXT,                  -- JSON [[tm, rel], ...]
    rox_median   REAL,
    flags        TEXT NOT NULL DEFAULT '',
    vendor_ct    REAL,                  -- QuantStudio software's Ct, when the file has one
    PRIMARY KEY (run_id, well)
);
CREATE TABLE IF NOT EXISTS well_curves (
    run_id        INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    well          TEXT NOT NULL,
    amp_reporter  BLOB NOT NULL,        -- float32 little-endian
    amp_passive   BLOB,
    melt_temp     BLOB,
    melt_reporter BLOB,
    PRIMARY KEY (run_id, well)
);
"""

INSTRUMENT_LABEL = {"lightcycler": "LightCycler", "quantstudio": "QuantStudio", "manual": "Manual entry"}


def db_path() -> str:
    return os.path.join(r_settings.app_data_dir(), "qpcr_library.sqlite3")


def _migrate(con: sqlite3.Connection) -> None:
    """Bring the schema to SCHEMA_VERSION. Idempotent and safe if two
    connections race (IF NOT EXISTS, and the column add is checked)."""
    ver = con.execute("PRAGMA user_version").fetchone()[0]
    if ver >= SCHEMA_VERSION:
        return
    if ver < 1:
        con.executescript(_MIGRATION_1)
        cols = {r[1] for r in con.execute("PRAGMA table_info(wells)")}
        if "omitted" not in cols:
            try:
                con.execute("ALTER TABLE wells ADD COLUMN omitted INTEGER NOT NULL DEFAULT 0")
            except sqlite3.OperationalError as e:
                if "duplicate column" not in str(e).lower():
                    raise
        con.execute("PRAGMA user_version = 1")
        con.commit()


@contextmanager
def _connect():
    con = None
    try:
        con = sqlite3.connect(db_path(), timeout=15)
        con.executescript(_SCHEMA)
        _migrate(con)
    except sqlite3.DatabaseError as e:
        if con is not None:
            con.close()
        raise RuntimeError(f"The qPCR run library at {db_path()} couldn't be used ({e}).") from e
    try:
        con.execute("PRAGMA foreign_keys = ON")
        yield con
        con.commit()
    except BaseException:
        con.rollback()
        raise
    finally:
        con.close()


# ── Writing ─────────────────────────────────────────────────────────────────

@dataclass
class QsPayload:
    """What a QuantStudio run stores beyond its wells (see _MIGRATION_1)."""
    meta: dict                                   # run_meta columns; JSON ones as Python objects
    qc: Dict[str, dict] = field(default_factory=dict)       # well -> well_qc columns
    curves: Dict[str, dict] = field(default_factory=dict)   # well -> {amp_reporter, amp_passive, melt_temp, melt_reporter}


def _blob(a) -> Optional[bytes]:
    if a is None:
        return None
    return np.asarray(a, dtype="<f4").tobytes()


def _unblob(b) -> Optional[np.ndarray]:
    if b is None:
        return None
    return np.frombuffer(b, dtype="<f4").astype(float)


def well_key(well, pos: int) -> str:
    """How a stored well is addressed (omit): its name, or "#<n>" (1-based
    position in the run) for a well saved without a name."""
    return str(well) if well is not None and str(well) != "" else f"#{pos}"


class RunChanged(RuntimeError):
    """The run was replaced or deleted while it was being edited."""


def save_run_id(name: str, source: str, wells: pd.DataFrame, qs: Optional[QsPayload] = None,
                omitted: Optional[Iterable[str]] = None, added_at: Optional[str] = None,
                expect_id: Optional[int] = None) -> Tuple[bool, int]:
    """Insert a run, or replace the run with the same name. `wells` needs
    Well, Sample, Gene, Cp columns (Cp NaN = undetermined); `omitted` lists
    well keys (see well_key) to store as omitted. Returns (replaced, new id).

    A replaced run gets a NEW id (AUTOINCREMENT never reuses one): the UI keys
    finished analyses and rendered graphs on run ids, so new data must look
    like a new run or stale results would keep showing. With `expect_id`, the
    run of this name must still be that id (else RunChanged)."""
    now = added_at or datetime.datetime.now().isoformat(timespec="seconds")
    om = set(omitted or ())
    rows = []
    for pos, (w, s, g, c) in enumerate(wells[["Well", "Sample", "Gene", "Cp"]].itertuples(index=False), start=1):
        wv = None if pd.isna(w) else str(w)
        rows.append((wv, str(s), str(g), None if pd.isna(c) else float(c), 1 if well_key(wv, pos) in om else 0))
    with _connect() as con:
        con.execute("BEGIN IMMEDIATE")  # one writer: no check-then-insert race on the name
        existing = con.execute("SELECT id FROM runs WHERE name = ?", (name,)).fetchone()
        if expect_id is not None and (existing is None or existing[0] != expect_id):
            raise RunChanged("This run changed while you were working on it — refresh the list and try again.")
        if existing:
            con.execute("DELETE FROM runs WHERE id = ?", (existing[0],))  # cascades to its wells (and QC/curves)
        run_id = con.execute(
            "INSERT INTO runs (name, source, added_at) VALUES (?, ?, ?)", (name, source, now)
        ).lastrowid
        con.executemany(
            "INSERT INTO wells (run_id, well, sample, gene, cp, omitted) VALUES (?, ?, ?, ?, ?, ?)",
            [(run_id, *r) for r in rows],
        )
        if qs is not None:
            m = qs.meta
            con.execute(
                "INSERT INTO run_meta (run_id, instrument, file_kind, value_label, ct_source, algo_version, n_cycles,"
                " plate_rows, plate_cols, has_melt, file_settings, settings, gene_results, run_info)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (run_id, m["instrument"], m["file_kind"], m.get("value_label", "Ct"), m["ct_source"],
                 m["algo_version"], m.get("n_cycles"), m.get("plate_rows"), m.get("plate_cols"),
                 1 if m.get("has_melt") else 0, json.dumps(m.get("file_settings") or {}),
                 json.dumps(m.get("settings") or {}), json.dumps(m.get("gene_results") or []),
                 json.dumps(m.get("run_info") or {})))
            con.executemany(
                "INSERT INTO well_qc (run_id, well, ct_raw, amp_status, bl_start, bl_end, bl_slope, bl_intercept,"
                " sigma, tm, rox_median, flags, vendor_ct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [(run_id, w, q.get("ct_raw"), q.get("amp_status"), q.get("bl_start"), q.get("bl_end"),
                  q.get("bl_slope"), q.get("bl_intercept"), q.get("sigma"), json.dumps(q.get("tm") or []),
                  q.get("rox_median"), ",".join(q.get("flags") or []), q.get("vendor_ct"))
                 for w, q in qs.qc.items()])
            con.executemany(
                "INSERT INTO well_curves (run_id, well, amp_reporter, amp_passive, melt_temp, melt_reporter)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                [(run_id, w, _blob(cv["amp_reporter"]), _blob(cv.get("amp_passive")),
                  _blob(cv.get("melt_temp")), _blob(cv.get("melt_reporter")))
                 for w, cv in qs.curves.items()])
    return existing is not None, int(run_id)


def save_run(name: str, source: str, wells: pd.DataFrame, qs: Optional[QsPayload] = None,
             omitted: Optional[Iterable[str]] = None) -> bool:
    """save_run_id, returning only whether an existing run was replaced."""
    return save_run_id(name, source, wells, qs=qs, omitted=omitted)[0]


def find_run(name: str) -> Optional[dict]:
    with _connect() as con:
        row = con.execute("SELECT id, name, source, added_at FROM runs WHERE name = ?", (name,)).fetchone()
    return {"id": row[0], "name": row[1], "source": row[2], "added_at": row[3]} if row else None


def get_run(run_id: int) -> Optional[dict]:
    with _connect() as con:
        row = con.execute("SELECT id, name, source, added_at FROM runs WHERE id = ?", (int(run_id),)).fetchone()
    return {"id": row[0], "name": row[1], "source": row[2], "added_at": row[3]} if row else None


def delete_run(run_id: int) -> None:
    with _connect() as con:
        con.execute("DELETE FROM runs WHERE id = ?", (run_id,))


# ── Reading ─────────────────────────────────────────────────────────────────

def _settings_summary(settings_json: Optional[str]) -> Optional[dict]:
    if not settings_json:
        return None
    try:
        s = json.loads(settings_json)
    except ValueError:
        return None
    return {"threshold_mode": s.get("threshold_mode", "auto"), "baseline_mode": s.get("baseline_mode", "auto"),
            "custom_genes": len([g for g, o in (s.get("genes") or {}).items() if o])}


def list_runs() -> List[dict]:
    """Every run with its well counts and, per gene x sample, the measured Cp
    values and the number of undetermined wells — enough for the UI to show
    what each run contains and to flag genes above any Cp limit. Omitted
    wells are left out of the cells and counts (n_omitted says how many)."""
    with _connect() as con:
        runs = con.execute(
            "SELECT r.id, r.name, r.source, r.added_at, m.value_label, m.n_cycles, m.settings, m.ct_source"
            " FROM runs r LEFT JOIN run_meta m ON m.run_id = r.id ORDER BY r.name").fetchall()
        wells = con.execute("SELECT run_id, gene, sample, cp, omitted FROM wells").fetchall()
        flagged = dict(con.execute(
            "SELECT q.run_id, COUNT(*) FROM well_qc q JOIN wells w ON w.run_id = q.run_id AND w.well = q.well"
            " WHERE q.flags != '' AND w.omitted = 0 GROUP BY q.run_id").fetchall())
    cells: dict = {}
    n_om: Dict[int, int] = {}
    for run_id, gene, sample, cp, omitted in wells:
        if omitted:
            n_om[run_id] = n_om.get(run_id, 0) + 1
            continue
        c = cells.setdefault(run_id, {}).setdefault((gene, sample), {"gene": gene, "sample": sample, "cps": [], "n_nd": 0})
        if cp is None:
            c["n_nd"] += 1
        else:
            c["cps"].append(round(cp, 3))
    out = []
    for run_id, name, source, added_at, value_label, n_cycles, settings, ct_source in runs:
        rc = sorted(cells.get(run_id, {}).values(), key=lambda c: (c["gene"], c["sample"]))
        qs = source == "quantstudio" and value_label is not None
        out.append({
            "id": run_id,
            "name": name,
            "source": source,
            "added_at": added_at,
            "n_wells": sum(len(c["cps"]) + c["n_nd"] for c in rc),
            "n_undetermined": sum(c["n_nd"] for c in rc),
            "genes": sorted({c["gene"] for c in rc}),
            "samples": sorted({c["sample"] for c in rc}),
            "cells": rc,
            "instrument": INSTRUMENT_LABEL.get(source, "LightCycler"),
            "value_label": value_label or "Cp",
            "has_curves": bool(qs),
            "n_cycles": n_cycles if qs else None,
            "n_flagged": int(flagged.get(run_id, 0)),
            "n_omitted": int(n_om.get(run_id, 0)),
            "settings_summary": _settings_summary(settings) if qs else None,
            # "computed" (Ct worked out by this app) | "vendor" (Ct from the
            # QuantStudio software's own analysis saved in the file) | None
            # (LightCycler / manual: the instrument's or the user's values)
            "ct_source": (ct_source or "computed") if qs else None,
        })
    return out


def load_records(run_ids: Iterable[int], include_omitted: bool = False) -> List[dict]:
    """The selected runs as analysis input: [{name, records: [{Well, Sample,
    Gene, Cp}]}], undetermined wells included (Cp None). Omitted wells are
    left out, unless include_omitted (then each record has "Omitted")."""
    ids = [int(i) for i in run_ids]
    if not ids:
        return []
    marks = ",".join("?" * len(ids))
    with _connect() as con:
        runs = con.execute(f"SELECT id, name FROM runs WHERE id IN ({marks}) ORDER BY name", ids).fetchall()
        wells = con.execute(f"SELECT run_id, well, sample, gene, cp, omitted FROM wells WHERE run_id IN ({marks})"
                            " ORDER BY run_id, rowid", ids).fetchall()
    by_run: dict = {rid: [] for rid, _ in runs}
    for rid, well, sample, gene, cp, omitted in wells:
        if omitted and not include_omitted:
            continue
        rec = {"Well": well, "Sample": sample, "Gene": gene, "Cp": cp}
        if include_omitted:
            rec["Omitted"] = bool(omitted)
        by_run[rid].append(rec)
    return [{"name": name, "records": by_run[rid]} for rid, name in runs]


def load_wells(run_id: int) -> List[dict]:
    """All wells of a run in stored order: [{key, well, sample, gene, cp, omitted}]."""
    with _connect() as con:
        rows = con.execute("SELECT well, sample, gene, cp, omitted FROM wells WHERE run_id = ? ORDER BY rowid",
                           (int(run_id),)).fetchall()
    return [{"key": well_key(w, i), "well": w, "sample": s, "gene": g, "cp": cp, "omitted": bool(om)}
            for i, (w, s, g, cp, om) in enumerate(rows, start=1)]


def get_meta(run_id: int) -> Optional[dict]:
    with _connect() as con:
        row = con.execute(
            "SELECT instrument, file_kind, value_label, ct_source, algo_version, n_cycles, plate_rows, plate_cols,"
            " has_melt, file_settings, settings, gene_results, run_info FROM run_meta WHERE run_id = ?",
            (int(run_id),)).fetchone()
    if not row:
        return None
    keys = ("instrument", "file_kind", "value_label", "ct_source", "algo_version", "n_cycles", "plate_rows",
            "plate_cols", "has_melt", "file_settings", "settings", "gene_results", "run_info")
    m = dict(zip(keys, row))
    m["has_melt"] = bool(m["has_melt"])
    for k in ("file_settings", "settings", "gene_results", "run_info"):
        try:
            m[k] = json.loads(m[k]) if m[k] else ({} if k != "gene_results" else [])
        except ValueError:
            m[k] = {} if k != "gene_results" else []
    return m


def load_qc(run_id: int) -> Dict[str, dict]:
    """well -> well_qc row (tm as [[tm, rel]], flags as a list)."""
    with _connect() as con:
        rows = con.execute(
            "SELECT well, ct_raw, amp_status, bl_start, bl_end, bl_slope, bl_intercept, sigma, tm, rox_median,"
            " flags, vendor_ct FROM well_qc WHERE run_id = ?", (int(run_id),)).fetchall()
    out = {}
    for (well, ct_raw, amp, bs, be, slope, icpt, sigma, tm, rox, flags, vct) in rows:
        try:
            tml = json.loads(tm) if tm else []
        except ValueError:
            tml = []
        out[well] = {"ct_raw": ct_raw, "amp_status": amp, "bl_start": bs, "bl_end": be, "bl_slope": slope,
                     "bl_intercept": icpt, "sigma": sigma, "tm": tml, "rox_median": rox,
                     "flags": [f for f in (flags or "").split(",") if f], "vendor_ct": vct}
    return out


def load_curves(run_id: int, wells: Optional[Iterable[str]] = None) -> Dict[str, dict]:
    """well -> {amp_reporter, amp_passive, melt_temp, melt_reporter} (float
    arrays or None), for the listed wells or all."""
    q = "SELECT well, amp_reporter, amp_passive, melt_temp, melt_reporter FROM well_curves WHERE run_id = ?"
    args: list = [int(run_id)]
    want = None if wells is None else [str(w) for w in wells]
    with _connect() as con:
        if want is not None and len(want) <= 500:
            if not want:
                return {}
            q += f" AND well IN ({','.join('?' * len(want))})"
            args += want
        rows = con.execute(q, args).fetchall()
    keep = None if want is None else set(want)
    return {w: {"amp_reporter": _unblob(a), "amp_passive": _unblob(p), "melt_temp": _unblob(t),
                "melt_reporter": _unblob(f)}
            for w, a, p, t, f in rows if keep is None or w in keep}
