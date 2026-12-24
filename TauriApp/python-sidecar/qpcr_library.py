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

Hand corrections ("direct edits": a mistyped sample or gene name, a wrong
Cp/Ct) are kept apart from what the file said, in well_edits: the wells table
always holds the run as imported (or as re-analysed from its curves), and an
edit only overrides it for analysis and display. So every edit can be shown
and reverted, survives re-importing or re-analysing the run (an edit that the
new data already match is dropped), and is gone only with the run.

Experiments group runs (by run NAME, which survives re-imports that give the
run a new id) for analysis one experiment at a time; a run can be in several.
The UI keeps per-experiment figure choices (names, order, colours) in
experiments.prefs, which the engine stores but never reads.

Schema versions (PRAGMA user_version): 0 = runs + wells only; 1 = + run_meta,
well_qc, well_curves and wells.omitted; 2 = + well_edits, experiments,
experiment_runs. Older app versions ignore the extra tables/column; deletes
still cascade (the foreign keys are on the children).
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

SCHEMA_VERSION = 2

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

_MIGRATION_2 = """
CREATE TABLE IF NOT EXISTS well_edits (
    run_id   INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    wkey     TEXT NOT NULL,             -- well_key(): the well name, or "#<n>"
    sample   TEXT,                      -- NULL = not edited
    gene     TEXT,                      -- NULL = not edited
    cp       REAL,                      -- the edited value (NULL = undetermined) when cp_set
    cp_set   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (run_id, wkey)
);
CREATE TABLE IF NOT EXISTS experiments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    x          REAL NOT NULL DEFAULT 0, -- where its box sits on the experiments canvas
    y          REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    prefs      TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS experiment_runs (
    experiment_id INTEGER NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
    run_name      TEXT NOT NULL,
    pos           INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (experiment_id, run_name)
);
"""

MAX_PREFS_BYTES = 512 * 1024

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
        ver = 1
    if ver < 2:
        con.executescript(_MIGRATION_2)
        con.execute("PRAGMA user_version = 2")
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
                expect_id: Optional[int] = None, notes: Optional[List[str]] = None,
                edits_from: Optional[int] = None) -> Tuple[bool, int]:
    """Insert a run, or replace the run with the same name. `wells` needs
    Well, Sample, Gene, Cp columns (Cp NaN = undetermined); `omitted` lists
    well keys (see well_key) to store as omitted. Returns (replaced, new id).

    A replaced run gets a NEW id (AUTOINCREMENT never reuses one): the UI keys
    finished analyses and rendered graphs on run ids, so new data must look
    like a new run or stale results would keep showing. With `expect_id`, the
    run of this name must still be that id (else RunChanged).

    Hand edits of the replaced run are kept for the wells that are still
    there, unless the new data already say the same (see _carry_edits); a
    line about them is added to `notes` when given. `edits_from` takes the
    edits from another run instead (a plate saved under a new name keeps its
    own edits, not those of a run it overwrites)."""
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
        src = edits_from if edits_from is not None else (existing[0] if existing else None)
        old_edits = _read_edits(con, src) if src is not None else {}
        if existing:
            con.execute("DELETE FROM runs WHERE id = ?", (existing[0],))  # cascades to its wells (and QC/curves, edits)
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
        if old_edits:
            kept = _carry_edits(con, int(run_id), old_edits, rows)
            if kept and notes is not None:
                notes.append(f"{name}: kept {kept} hand-edited well{'s' if kept != 1 else ''} from before "
                             "(revert them in Edit values).")
    return existing is not None, int(run_id)


# ── Hand edits ──────────────────────────────────────────────────────────────

def read_edits(run_id: int) -> Dict[str, dict]:
    """A run's hand edits: well key -> {sample, gene, cp, cp_set}."""
    with _connect() as con:
        return _read_edits(con, run_id)


def _read_edits(con: sqlite3.Connection, run_id: int) -> Dict[str, dict]:
    """wkey -> {sample, gene, cp, cp_set} for one run (sample/gene None = not edited)."""
    return {k: {"sample": s, "gene": g, "cp": c, "cp_set": bool(cs)}
            for k, s, g, c, cs in con.execute(
                "SELECT wkey, sample, gene, cp, cp_set FROM well_edits WHERE run_id = ?", (int(run_id),))}


def _same_cp(a, b) -> bool:
    if a is None or b is None:
        return a is None and b is None
    return abs(float(a) - float(b)) < 5e-4


def _write_edit(con: sqlite3.Connection, run_id: int, key: str, base: tuple, want: dict) -> bool:
    """Store what `want` changes against `base` (sample, gene, cp); fields equal
    to the base are not stored, and nothing at all when nothing differs.
    Returns whether an edit was stored."""
    bs, bg, bc = base
    sample = want.get("sample")
    gene = want.get("gene")
    sample = sample if sample is not None and sample != bs else None
    gene = gene if gene is not None and gene != bg else None
    cp_set = bool(want.get("cp_set")) and not _same_cp(want.get("cp"), bc)
    con.execute("DELETE FROM well_edits WHERE run_id = ? AND wkey = ?", (run_id, key))
    if sample is None and gene is None and not cp_set:
        return False
    con.execute("INSERT INTO well_edits (run_id, wkey, sample, gene, cp, cp_set) VALUES (?, ?, ?, ?, ?, ?)",
                (run_id, key, sample, gene, want.get("cp") if cp_set else None, 1 if cp_set else 0))
    return True


def _carry_edits(con: sqlite3.Connection, run_id: int, edits: Dict[str, dict], rows: List[tuple]) -> int:
    """Re-apply a replaced run's edits to its new wells (rows as inserted by
    save_run_id: (well, sample, gene, cp, omitted)), by well key. Returns how
    many wells keep an edit."""
    base = {well_key(w, pos): (s, g, c) for pos, (w, s, g, c, _om) in enumerate(rows, start=1)}
    kept = 0
    for key, e in edits.items():
        if key in base and _write_edit(con, run_id, key, base[key], e):
            kept += 1
    return kept


def _effective(sample: str, gene: str, cp, e: Optional[dict]):
    """(sample, gene, cp) with a well's edit applied."""
    if not e:
        return sample, gene, cp
    return (e["sample"] if e["sample"] is not None else sample,
            e["gene"] if e["gene"] is not None else gene,
            e["cp"] if e["cp_set"] else cp)


def _reid(con: sqlite3.Connection, run_id: int) -> int:
    """Give a run a new id (same name, source and date), moving everything it
    owns: analyses keyed on the old id then go stale, as after a re-import."""
    row = con.execute("SELECT name, source, added_at FROM runs WHERE id = ?", (run_id,)).fetchone()
    name, source, added_at = row
    new_id = con.execute("INSERT INTO runs (name, source, added_at) VALUES (?, ?, ?)",
                         (name + "\u0000moving", source, added_at)).lastrowid
    for table in ("wells", "run_meta", "well_qc", "well_curves", "well_edits"):
        con.execute(f"UPDATE {table} SET run_id = ? WHERE run_id = ?", (new_id, run_id))
    con.execute("DELETE FROM runs WHERE id = ?", (run_id,))
    con.execute("UPDATE runs SET name = ? WHERE id = ?", (name, new_id))
    return int(new_id)


class EditError(ValueError):
    """A hand edit that can't be stored (unknown well, empty name, bad value)."""


def set_edits(run_id: int, changes: Iterable[dict]) -> int:
    """Apply hand edits to a run's wells and return the run's NEW id.

    Each change is {key, sample?, gene?, cp?}: the values the well should
    have (a field left out keeps its current value; cp None = undetermined).
    Giving a well its imported value back reverts that field. Names are
    trimmed and may not be empty; a value must be a number from 0 to 100."""
    run_id = int(run_id)
    with _connect() as con:
        con.execute("BEGIN IMMEDIATE")
        if con.execute("SELECT 1 FROM runs WHERE id = ?", (run_id,)).fetchone() is None:
            raise RunChanged("This run is no longer in the library — refresh the list.")
        rows = con.execute("SELECT well, sample, gene, cp FROM wells WHERE run_id = ? ORDER BY rowid",
                           (run_id,)).fetchall()
        base = {well_key(w, i): (s, g, c) for i, (w, s, g, c) in enumerate(rows, start=1)}
        edits = _read_edits(con, run_id)
        for ch in changes:
            key = str(ch.get("key", ""))
            if key not in base:
                raise EditError(f"Well {key or '?'} is not in this run.")
            cur = _effective(*base[key], edits.get(key))
            want = {"sample": cur[0], "gene": cur[1], "cp": cur[2], "cp_set": True}
            for f in ("sample", "gene"):
                if f in ch and ch[f] is not None:
                    v = str(ch[f]).strip()
                    if not v:
                        raise EditError(f"Well {key}: the {f} name can't be empty.")
                    want[f] = v
            if "cp" in ch:
                v = ch["cp"]
                if v is None or (isinstance(v, str) and not v.strip()):
                    want["cp"] = None
                else:
                    try:
                        f = float(v)
                    except (TypeError, ValueError):
                        raise EditError(f"Well {key}: “{v}” is not a number.") from None
                    if not (0.0 <= f <= 100.0) or f != f:
                        raise EditError(f"Well {key}: {v} is outside 0–100.")
                    want["cp"] = round(f, 4)
            _write_edit(con, run_id, key, base[key], want)
            edits = _read_edits(con, run_id)
        return _reid(con, run_id)


def revert_edits(run_id: int, keys: Optional[Iterable[str]] = None) -> int:
    """Drop the hand edits of some wells (all when keys is None); the run's NEW id."""
    run_id = int(run_id)
    with _connect() as con:
        con.execute("BEGIN IMMEDIATE")
        if con.execute("SELECT 1 FROM runs WHERE id = ?", (run_id,)).fetchone() is None:
            raise RunChanged("This run is no longer in the library — refresh the list.")
        if keys is None:
            con.execute("DELETE FROM well_edits WHERE run_id = ?", (run_id,))
        else:
            con.executemany("DELETE FROM well_edits WHERE run_id = ? AND wkey = ?", [(run_id, str(k)) for k in keys])
        return _reid(con, run_id)


def load_table(run_id: int) -> List[dict]:
    """A run's wells for the editor, in stored order: [{key, well, sample, gene,
    cp, omitted, orig: {sample, gene, cp}, edited: [fields]}] — values with
    the edits applied, `orig` as imported."""
    with _connect() as con:
        rows = con.execute("SELECT well, sample, gene, cp, omitted FROM wells WHERE run_id = ? ORDER BY rowid",
                           (int(run_id),)).fetchall()
        edits = _read_edits(con, run_id)
    out = []
    for i, (w, s, g, c, om) in enumerate(rows, start=1):
        key = well_key(w, i)
        e = edits.get(key)
        es, eg, ec = _effective(s, g, c, e)
        changed = [f for f, on in (("sample", e and e["sample"] is not None), ("gene", e and e["gene"] is not None),
                                   ("cp", e and e["cp_set"])) if on]
        out.append({"key": key, "well": w, "sample": es, "gene": eg, "cp": ec, "omitted": bool(om),
                    "orig": {"sample": s, "gene": g, "cp": c}, "edited": changed})
    return out


def save_run(name: str, source: str, wells: pd.DataFrame, qs: Optional[QsPayload] = None,
             omitted: Optional[Iterable[str]] = None, notes: Optional[List[str]] = None) -> bool:
    """save_run_id, returning only whether an existing run was replaced."""
    return save_run_id(name, source, wells, qs=qs, omitted=omitted, notes=notes)[0]


def find_run(name: str) -> Optional[dict]:
    with _connect() as con:
        row = con.execute("SELECT id, name, source, added_at FROM runs WHERE name = ?", (name,)).fetchone()
    return {"id": row[0], "name": row[1], "source": row[2], "added_at": row[3]} if row else None


def get_run(run_id: int) -> Optional[dict]:
    with _connect() as con:
        row = con.execute("SELECT id, name, source, added_at FROM runs WHERE id = ?", (int(run_id),)).fetchone()
    return {"id": row[0], "name": row[1], "source": row[2], "added_at": row[3]} if row else None


def delete_run(run_id: int) -> None:
    """Remove a run (with its edits) from the library and from every experiment."""
    with _connect() as con:
        row = con.execute("SELECT name FROM runs WHERE id = ?", (run_id,)).fetchone()
        con.execute("DELETE FROM runs WHERE id = ?", (run_id,))
        if row:
            eids = [e for (e,) in con.execute("SELECT experiment_id FROM experiment_runs WHERE run_name = ?", (row[0],))]
            con.execute("DELETE FROM experiment_runs WHERE run_name = ?", (row[0],))
            for eid in eids:
                _prune_off(con, eid)


def _prune_off(con: sqlite3.Connection, eid: int) -> None:
    """An experiment's unticked runs ("off" in its prefs) are only runs it
    has: a run taken out and later added back comes in ticked."""
    row = con.execute("SELECT prefs FROM experiments WHERE id = ?", (eid,)).fetchone()
    if not row:
        return
    try:
        p = json.loads(row[0]) if row[0] else {}
    except ValueError:
        return
    off = p.get("off") if isinstance(p, dict) else None
    if not isinstance(off, list):
        return
    have = {n for (n,) in con.execute("SELECT run_name FROM experiment_runs WHERE experiment_id = ?", (eid,))}
    keep = [n for n in off if n in have]
    if keep != off:
        p["off"] = keep
        con.execute("UPDATE experiments SET prefs = ? WHERE id = ?", (json.dumps(p, ensure_ascii=False), eid))


def rename_run_in_experiments(old: str, new: str) -> None:
    """A run saved under a new name (manual plate rename) stays in its
    experiments, ticked or not as before (prefs "off" lists run names)."""
    with _connect() as con:
        for eid, prefs in con.execute(
                "SELECT e.id, e.prefs FROM experiments e JOIN experiment_runs r ON r.experiment_id = e.id"
                " WHERE r.run_name = ?", (old,)).fetchall():
            try:
                p = json.loads(prefs) if prefs else {}
            except ValueError:
                continue
            off = p.get("off") if isinstance(p, dict) else None
            if isinstance(off, list) and old in off:
                p["off"] = list(dict.fromkeys(new if x == old else x for x in off))
                con.execute("UPDATE experiments SET prefs = ? WHERE id = ?", (json.dumps(p, ensure_ascii=False), eid))
        for (eid,) in con.execute("SELECT experiment_id FROM experiment_runs WHERE run_name = ?", (old,)).fetchall():
            con.execute("INSERT OR IGNORE INTO experiment_runs (experiment_id, run_name, pos) "
                        "SELECT experiment_id, ?, pos FROM experiment_runs WHERE experiment_id = ? AND run_name = ?",
                        (new, eid, old))
        con.execute("DELETE FROM experiment_runs WHERE run_name = ?", (old,))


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
        wells = con.execute("SELECT run_id, well, gene, sample, cp, omitted FROM wells ORDER BY run_id, rowid").fetchall()
        all_edits: Dict[int, Dict[str, dict]] = {}
        for rid, k, es, eg, ec, cs in con.execute("SELECT run_id, wkey, sample, gene, cp, cp_set FROM well_edits"):
            all_edits.setdefault(rid, {})[k] = {"sample": es, "gene": eg, "cp": ec, "cp_set": bool(cs)}
        flagged = dict(con.execute(
            "SELECT q.run_id, COUNT(*) FROM well_qc q JOIN wells w ON w.run_id = q.run_id AND w.well = q.well"
            " WHERE q.flags != '' AND w.omitted = 0 GROUP BY q.run_id").fetchall())
    cells: dict = {}
    n_om: Dict[int, int] = {}
    n_ed: Dict[int, int] = {}
    pos: Dict[int, int] = {}
    for run_id, well, gene, sample, cp, omitted in wells:
        pos[run_id] = pos.get(run_id, 0) + 1
        e = all_edits.get(run_id, {}).get(well_key(well, pos[run_id]))
        if e:
            n_ed[run_id] = n_ed.get(run_id, 0) + 1
            sample, gene, cp = _effective(sample, gene, cp, e)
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
            "n_edited": int(n_ed.get(run_id, 0)),
            "settings_summary": _settings_summary(settings) if qs else None,
            # "computed" (Ct worked out by this app) | "vendor" (Ct from the
            # QuantStudio software's own analysis saved in the file) | None
            # (LightCycler / manual: the instrument's or the user's values)
            "ct_source": (ct_source or "computed") if qs else None,
        })
    return out


def load_records(run_ids: Iterable[int], include_omitted: bool = False) -> List[dict]:
    """The selected runs as analysis input: [{name, records: [{Well, Sample,
    Gene, Cp}]}], undetermined wells included (Cp None), hand edits applied.
    Omitted wells are left out, unless include_omitted (then each record has
    "Omitted")."""
    ids = [int(i) for i in run_ids]
    if not ids:
        return []
    marks = ",".join("?" * len(ids))
    with _connect() as con:
        runs = con.execute(f"SELECT id, name FROM runs WHERE id IN ({marks}) ORDER BY name", ids).fetchall()
        wells = con.execute(f"SELECT run_id, well, sample, gene, cp, omitted FROM wells WHERE run_id IN ({marks})"
                            " ORDER BY run_id, rowid", ids).fetchall()
        edits = {rid: _read_edits(con, rid) for rid, _ in runs}
    by_run: dict = {rid: [] for rid, _ in runs}
    pos: Dict[int, int] = {}
    for rid, well, sample, gene, cp, omitted in wells:
        pos[rid] = pos.get(rid, 0) + 1
        sample, gene, cp = _effective(sample, gene, cp, edits.get(rid, {}).get(well_key(well, pos[rid])))
        if omitted and not include_omitted:
            continue
        rec = {"Well": well, "Sample": sample, "Gene": gene, "Cp": cp}
        if include_omitted:
            rec["Omitted"] = bool(omitted)
        by_run[rid].append(rec)
    return [{"name": name, "records": by_run[rid]} for rid, name in runs]


def load_wells(run_id: int, edited: bool = False) -> List[dict]:
    """All wells of a run in stored order: [{key, well, sample, gene, cp, omitted}].
    By default as stored — the file's values, WITHOUT hand edits (what is
    re-saved when wells are omitted or a run re-analysed). With `edited`,
    hand edits applied (what the analysis uses) and an "edited" flag."""
    with _connect() as con:
        rows = con.execute("SELECT well, sample, gene, cp, omitted FROM wells WHERE run_id = ? ORDER BY rowid",
                           (int(run_id),)).fetchall()
        edits = _read_edits(con, run_id) if edited else {}
    out = []
    for i, (w, s, g, cp, om) in enumerate(rows, start=1):
        key = well_key(w, i)
        rec = {"key": key, "well": w, "sample": s, "gene": g, "cp": cp, "omitted": bool(om)}
        if edited:
            e = edits.get(key)
            rec["sample"], rec["gene"], rec["cp"] = _effective(s, g, cp, e)
            rec["edited"] = bool(e)
        out.append(rec)
    return out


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


# ── Experiments ─────────────────────────────────────────────────────────────

def _prefs_json(prefs) -> str:
    """The UI's per-experiment choices, stored as given (a JSON object)."""
    if prefs is None:
        return "{}"
    if not isinstance(prefs, dict):
        raise EditError("Experiment settings must be an object.")
    text = json.dumps(prefs, ensure_ascii=False, separators=(",", ":"))
    if len(text.encode()) > MAX_PREFS_BYTES:
        raise EditError("This experiment's settings are too large to save.")
    return text


def _clean_name(name) -> str:
    n = " ".join(str(name or "").split())[:120]
    if not n:
        raise EditError("Give the experiment a name.")
    return n


def _clean_runs(runs) -> List[str]:
    out: List[str] = []
    for r in runs or []:
        r = str(r)
        if r and r not in out:
            out.append(r)
    return out[:2000]


def list_experiments() -> List[dict]:
    """[{id, name, x, y, created_at, runs: [run names in order], prefs}] by id."""
    with _connect() as con:
        exps = con.execute("SELECT id, name, x, y, created_at, prefs FROM experiments ORDER BY id").fetchall()
        members = con.execute("SELECT experiment_id, run_name FROM experiment_runs ORDER BY experiment_id, pos, rowid").fetchall()
    runs: Dict[int, List[str]] = {}
    for eid, name in members:
        runs.setdefault(eid, []).append(name)
    out = []
    for eid, name, x, y, created, prefs in exps:
        try:
            p = json.loads(prefs) if prefs else {}
        except ValueError:
            p = {}
        out.append({"id": eid, "name": name, "x": x, "y": y, "created_at": created, "runs": runs.get(eid, []),
                    "prefs": p if isinstance(p, dict) else {}})
    return out


def _set_runs(con: sqlite3.Connection, eid: int, runs: List[str]) -> None:
    """An experiment's runs; names no longer in the library are left out (a
    stale list from the UI must not put a deleted run back)."""
    have = {n for (n,) in con.execute("SELECT name FROM runs")}
    runs = [r for r in runs if r in have]
    con.execute("DELETE FROM experiment_runs WHERE experiment_id = ?", (eid,))
    con.executemany("INSERT INTO experiment_runs (experiment_id, run_name, pos) VALUES (?, ?, ?)",
                    [(eid, r, i) for i, r in enumerate(runs)])
    _prune_off(con, eid)


def create_experiment(name: str, x: float = 0.0, y: float = 0.0, runs: Optional[Iterable[str]] = None,
                      prefs: Optional[dict] = None) -> int:
    now = datetime.datetime.now().isoformat(timespec="seconds")
    n, rs, pj = _clean_name(name), _clean_runs(runs), _prefs_json(prefs)
    with _connect() as con:
        eid = int(con.execute("INSERT INTO experiments (name, x, y, created_at, prefs) VALUES (?, ?, ?, ?, ?)",
                              (n, float(x or 0), float(y or 0), now, pj)).lastrowid)
        _set_runs(con, eid, rs)
    return eid


def update_experiment(eid: int, name: Optional[str] = None, x: Optional[float] = None, y: Optional[float] = None,
                      runs: Optional[Iterable[str]] = None, prefs: Optional[dict] = None) -> None:
    """Change what is given; an unknown id raises KeyError."""
    sets, args = [], []
    if name is not None:
        sets.append("name = ?"); args.append(_clean_name(name))
    if x is not None:
        sets.append("x = ?"); args.append(float(x))
    if y is not None:
        sets.append("y = ?"); args.append(float(y))
    if prefs is not None:
        sets.append("prefs = ?"); args.append(_prefs_json(prefs))
    rs = _clean_runs(runs) if runs is not None else None
    with _connect() as con:
        if con.execute("SELECT 1 FROM experiments WHERE id = ?", (int(eid),)).fetchone() is None:
            raise KeyError(eid)
        if sets:
            con.execute(f"UPDATE experiments SET {', '.join(sets)} WHERE id = ?", (*args, int(eid)))
        if rs is not None:
            _set_runs(con, int(eid), rs)
        elif prefs is not None:
            _prune_off(con, int(eid))


def delete_experiment(eid: int) -> None:
    """Remove an experiment (its runs stay in the library)."""
    with _connect() as con:
        con.execute("DELETE FROM experiments WHERE id = ?", (int(eid),))
