"""Circos plot tool — reading files and turning grids into tables.

Pure functions (no FastAPI, no R): reading a spreadsheet / CSV into text
grids, guessing what a grid is, converting it into a CircosTable, parsing
numbers the way the whole tool does, the gene identity rules (symbols and
aliases) every other circos module uses, and "Fill from files…" (fill: one
sheet into one of the five fixed tables of a version-2 project).

Shapes follow src/components/circos/contract.ts (snake_case); the rules are
in docs/design/circos-spec.md §2.2, §2.3 and §3.
"""

from __future__ import annotations

import csv
import datetime as _dt
import io
import math
import os
import re
import uuid
from typing import Any, Dict, List, Optional, Sequence, Tuple

MAX_ROWS = 20000
MAX_COLS = 500
MAX_FILE_BYTES = 20 * 1024 * 1024
FILE_TYPES = (".xlsx", ".xlsm", ".xls", ".csv", ".tsv", ".txt")

IMPORT_KINDS = ("genes", "blocked", "gene_sets_long", "gene_sets_wide", "pathway_check",
                "background", "samples", "links", "plain")
ROLES = ("genes", "values", "gene_sets", "background", "pathway_check", "links", "samples", "other")

_BAD_CHARS = re.compile("[\x00\ud800-\udfff]")


class ImportError_(ValueError):
    """A problem the user can fix; str() is a plain sentence. code is an ErrorCode."""

    def __init__(self, message: str, code: str = "bad_file"):
        super().__init__(message)
        self.code = code


def clean_text(v: Any) -> str:
    """str(v) safe for JSON / UTF-8: NUL dropped, lone surrogates → U+FFFD."""
    s = "" if v is None else str(v)
    return _BAD_CHARS.sub(lambda m: "" if m.group() == "\x00" else "�", s)


# ── Numbers (§2.2) ──────────────────────────────────────────────────────────

_MISSING = {"", "na", "n/a", "nan", "-", "—", "–", "null", "none", "#n/a"}
_NUM = re.compile(r"[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?")


def parse_num(s: Any) -> Tuple[Optional[float], str]:
    """(value, flag). flag: "" ok, "missing", "below" (<x), "above" (>x),
    "comma" (thousand separator / decimal comma: not read), "text"."""
    if s is None:
        return None, "missing"
    if isinstance(s, bool):
        return None, "text"
    if isinstance(s, (int, float)):
        v = float(s)
        return (v, "") if math.isfinite(v) else (None, "missing")
    t = str(s).strip()
    if t.lower() in _MISSING:
        return None, "missing"
    t = t.replace("−", "-")
    flag = ""
    if t[:1] in ("<", "≤") or t[:2] == "<=":
        flag, t = "below", t.lstrip("<=≤").strip()
    elif t[:1] in (">", "≥") or t[:2] == ">=":
        flag, t = "above", t.lstrip(">=≥").strip()
    if "," in t and re.fullmatch(r"[+-]?[\d.,]+([eE][+-]?\d+)?", t):
        return None, "comma"
    if not _NUM.fullmatch(t):
        return None, "text"
    v = float(t)
    if not math.isfinite(v):
        return None, "missing"
    return v, flag


def num(s: Any) -> Optional[float]:
    return parse_num(s)[0]


def looks_numeric(cells: Sequence[str], min_share: float = 0.8) -> bool:
    filled = [c for c in cells if str(c).strip() != ""]
    if not filled:
        return False
    ok = sum(1 for c in filled if parse_num(c)[0] is not None or parse_num(c)[1] == "missing")
    real = sum(1 for c in filled if parse_num(c)[0] is not None)
    return real >= 1 and ok / len(filled) >= min_share


# ── Gene identity (§2.3) ────────────────────────────────────────────────────

_ALIAS_SPLIT = re.compile(r"[,;|]")


def norm_symbol(s: Any) -> str:
    """Trim, drop a trailing '*', upper-case."""
    t = clean_text(s).strip()
    while t.endswith("*"):
        t = t[:-1].rstrip()
    return t.upper()


def split_aliases(s: Any) -> List[str]:
    """Other symbols of one cell; placeholders such as "-" or "NA" and marks without a letter or digit are not symbols."""
    return [t for t in (a.strip() for a in _ALIAS_SPLIT.split(clean_text(s)))
            if t and t.lower() not in _MISSING and re.search(r"[0-9A-Za-z]", t)]


def ignored_sentence(ignored: Sequence[str]) -> str:
    """Other symbols that belong to more than one gene (GeneIndex.ignored), named; nothing to do about them."""
    n = len(ignored)
    names = ", ".join(sorted(ignored)[:8]) + (" and more" if n > 8 else "")
    if n == 1:
        return (f"1 other symbol belongs to more than one gene, so it is not used to match genes: {names}. "
                "Nothing needs to be done.")
    return (f"{n} other symbols belong to more than one gene, so they are not used to match genes: {names}. "
            "Nothing needs to be done.")


class GeneIndex:
    """primary → row and alias → row for one gene table.

    An alias is ignored when it is another row's primary symbol or when two
    rows list it (ambiguous). Lookups try the primary first, then the alias."""

    def __init__(self, symbols: Sequence[str], aliases: Optional[Sequence[str]] = None):
        self.symbols: List[str] = [clean_text(s).strip() for s in symbols]
        self.primary: Dict[str, int] = {}
        self.duplicates: List[str] = []
        for i, s in enumerate(self.symbols):
            k = norm_symbol(s)
            if not k:
                continue
            if k in self.primary:
                self.duplicates.append(s)
                continue
            self.primary[k] = i
        owners: Dict[str, set] = {}
        self.row_aliases: List[List[str]] = [[] for _ in self.symbols]
        if aliases is not None:
            for i, a in enumerate(aliases):
                if i >= len(self.symbols) or self.primary.get(norm_symbol(self.symbols[i])) != i:
                    continue
                for al in split_aliases(a):
                    k = norm_symbol(al)
                    if not k or k == norm_symbol(self.symbols[i]):
                        continue
                    owners.setdefault(k, set()).add(i)
        self.alias: Dict[str, int] = {}
        self.ignored: List[str] = []
        for k, rows in owners.items():
            if k in self.primary or len(rows) > 1:
                self.ignored.append(k)
                continue
            r = next(iter(rows))
            self.alias[k] = r
            self.row_aliases[r].append(k)

    @classmethod
    def from_table(cls, table: Optional[dict]) -> "GeneIndex":
        if not table:
            return cls([])
        cols = list(table.get("columns") or [])
        rows = table.get("rows") or []
        gc = table.get("gene_column")
        if gc not in cols:
            gc = cols[0] if cols else None
        if gc is None:
            return cls([])
        gi = cols.index(gc)
        ac = table.get("alias_column")
        ai = cols.index(ac) if ac in cols else None
        syms = [(r[gi] if gi < len(r) else "") for r in rows]
        als = [(r[ai] if ai < len(r) else "") for r in rows] if ai is not None else None
        return cls(syms, als)

    def lookup(self, sym: Any) -> Tuple[Optional[int], Optional[str]]:
        """(row, matched_as): matched_as is the foreign symbol when it matched an alias."""
        k = norm_symbol(sym)
        if not k:
            return None, None
        if k in self.primary:
            return self.primary[k], None
        if k in self.alias:
            return self.alias[k], clean_text(sym).strip()
        return None, None

    def suggest(self, sym: Any) -> Optional[str]:
        """A close match for a symbol that is not in the table: one gene whose symbol or
        alias starts with it or that it starts with, differing by 1–2 characters
        ("NOTCH" → "NOTCH1" when the table has no NOTCH2). Returns the table's own symbol, or None
        (none / several)."""
        k = norm_symbol(sym)
        if len(k) < 3 or self.lookup(sym)[0] is not None:
            return None
        rows = set()
        for key, row in list(self.primary.items()) + list(self.alias.items()):
            if key != k and 1 <= abs(len(key) - len(k)) <= 2 and (key.startswith(k) or k.startswith(key)) \
                    and min(len(key), len(k)) >= 3:
                rows.add(row)
        return self.symbols[next(iter(rows))] if len(rows) == 1 else None

    def suggestions(self, missing: Sequence[str]) -> Dict[str, str]:
        out = {}
        for g in missing:
            s_ = self.suggest(g)
            if s_:
                out[clean_text(g).strip()] = s_
        return out

    def row_keys(self, row: int) -> List[str]:
        return [norm_symbol(self.symbols[row])] + self.row_aliases[row]

    def __len__(self) -> int:
        return len(self.symbols)


def unmatched_genes(genes: Sequence[str], index: GeneIndex) -> List[str]:
    out, seen = [], set()
    for g in genes:
        k = norm_symbol(g)
        if not k or k in seen:
            continue
        seen.add(k)
        if index.lookup(g)[0] is None:
            out.append(clean_text(g).strip())
    return out


def genes_not_found_sentence(missing: Sequence[str], where: str = "",
                             suggest: Optional[Dict[str, str]] = None, sure: Sequence[str] = ()) -> str:
    """"1 gene in “X” is not in the gene table: NOTCH (NOTCH1?)." — `sure` lists genes whose suggestion
    is the panel's only close match: "NOTCH (NOTCH1? the only match in the panel)"."""
    n = len(missing)
    sg = suggest or {}

    def one(g):
        if g not in sg:
            return g
        return f"{g} ({sg[g]}? the only match in the panel)" if g in sure else f"{g} ({sg[g]}?)"
    shown = ", ".join(one(g) for g in missing[:8]) + (f" and {n - 8} more" if n > 8 else "")
    lead = f"{n} gene{'s are' if n != 1 else ' is'}"
    if where:
        return f"{n} gene{'s' if n != 1 else ''} in “{where}” {'are' if n != 1 else 'is'} not in the gene table: {shown}."
    return f"{lead} not in the gene table: {shown}."


# ── Reading files (§4.2) ────────────────────────────────────────────────────

def cell_text(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        if not math.isfinite(v):
            return ""
        if v.is_integer() and abs(v) < 1e15:
            return str(int(v))
        return format(v, ".15g")
    if isinstance(v, _dt.datetime):
        if v.hour == v.minute == v.second == 0 and not v.microsecond:
            return v.strftime("%Y-%m-%d")
        return v.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(v, _dt.date):
        return v.strftime("%Y-%m-%d")
    try:
        import pandas as pd
        if v is pd.NaT or (isinstance(v, float) and math.isnan(v)):
            return ""
        if isinstance(v, pd.Timestamp):
            return cell_text(v.to_pydatetime())
    except Exception:  # noqa: BLE001
        pass
    try:
        import numpy as np
        if isinstance(v, np.integer):
            return str(int(v))
        if isinstance(v, np.floating):
            return cell_text(float(v))
    except Exception:  # noqa: BLE001
        pass
    return clean_text(v)


def _trim_grid(grid: List[List[str]]) -> Tuple[List[List[str]], bool]:
    truncated = len(grid) > MAX_ROWS or any(len(r) > MAX_COLS for r in grid)
    grid = [list(r[:MAX_COLS]) for r in grid[:MAX_ROWS]]
    # drop trailing empty rows / columns (inner ones are dropped by convert)
    while grid and not any(c.strip() for c in grid[-1]):
        grid.pop()
    width = 0
    for r in grid:
        for j in range(len(r) - 1, -1, -1):
            if r[j].strip():
                width = max(width, j + 1)
                break
    grid = [(r + [""] * (width - len(r)))[:width] for r in grid]
    return grid, truncated


def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1")


def read_text_grid(data: bytes, ext: str = ".csv") -> List[List[str]]:
    text = _decode(data).replace("\r\n", "\n").replace("\r", "\n")
    if ext == ".tsv":
        delim = "\t"
    else:
        sample = text[:20000]
        lines = [ln for ln in sample.split("\n")[:50] if ln.strip()]
        best, best_score = ",", -1
        for d in ("\t", ",", ";"):
            counts = [ln.count(d) for ln in lines]
            if not counts or max(counts) == 0:
                continue
            common = max(set(counts), key=counts.count)
            score = common * 1000 + counts.count(common)
            if common > 0 and score > best_score:
                best, best_score = d, score
        delim = best
    rows = list(csv.reader(io.StringIO(text), delimiter=delim))
    return [[clean_text(c) for c in r] for r in rows]


def read_file(file_name: str, data: bytes) -> List[dict]:
    """[{name, grid, n_rows, n_cols, truncated}] — every sheet (hidden last)."""
    ext = os.path.splitext(file_name or "")[1].lower()
    if ext not in FILE_TYPES:
        raise ImportError_("This file type can't be read. Use .xlsx, .csv, .tsv or .txt.")
    if len(data) > MAX_FILE_BYTES:
        raise ImportError_("The file is larger than 20 MB.", "too_large")
    sheets: List[Tuple[str, List[List[str]], bool]] = []
    if ext in (".xlsx", ".xlsm"):
        try:
            import openpyxl
            wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        except Exception:  # noqa: BLE001
            raise ImportError_("This file could not be read as an Excel workbook.")
        visible, hidden = [], []
        for ws in wb.worksheets:
            grid = []
            for i, row in enumerate(ws.iter_rows(values_only=True)):
                if i > MAX_ROWS:
                    break
                grid.append([cell_text(v) for v in row[: MAX_COLS + 1]])
            (hidden if ws.sheet_state != "visible" else visible).append((ws.title, grid))
        wb.close()
        for t, g in visible + hidden:
            sheets.append((clean_text(t), g, False))
    elif ext == ".xls":
        try:
            import pandas as pd
            import xlrd  # noqa: F401
        except Exception:  # noqa: BLE001
            raise ImportError_("Old .xls files can't be read here. Save it as .xlsx and try again.")
        try:
            book = pd.read_excel(io.BytesIO(data), header=None, dtype=object, sheet_name=None, engine="xlrd")
        except Exception:  # noqa: BLE001
            raise ImportError_("This file could not be read as an Excel workbook.")
        for name, df in book.items():
            grid = [[cell_text(v) for v in row] for row in df.itertuples(index=False)]
            sheets.append((clean_text(name), grid, False))
    else:
        sheets.append(("", read_text_grid(data, ext), False))
    out = []
    for name, grid, _ in sheets:
        g, truncated = _trim_grid([[c if isinstance(c, str) else cell_text(c) for c in r] for r in grid])
        out.append({"name": name, "grid": g, "n_rows": len(g), "n_cols": len(g[0]) if g else 0,
                    "truncated": truncated})
    return out


# ── Header, titles, blocks ──────────────────────────────────────────────────

_GENE_TITLES = ("gene", "genes", "symbol", "gene symbol", "gene_symbol", "gene name", "gene_name",
                "name", "genesymbol", "hgnc symbol", "probe name")


def _filled(row: Sequence[str]) -> int:
    return sum(1 for c in row if str(c).strip())


def detect_header(grid: List[List[str]]) -> int:
    for i, row in enumerate(grid[:10]):
        lows = [str(c).strip().lower() for c in row]
        if any(c in ("gene", "symbol", "name", "gene symbol", "gene_name", "gene name") for c in lows) \
                and _filled(row) >= 3:
            return i
    for i, row in enumerate(grid):
        if _filled(row) >= 2:
            return i
    return 0


def make_titles(row: Sequence[str]) -> List[str]:
    out: List[str] = []
    seen: Dict[str, int] = {}
    for j, c in enumerate(row):
        t = clean_text(c).strip().replace("\n", " ") or f"Column {j + 1}"
        base, n = t, 1
        while t.lower() in seen:
            n += 1
            t = f"{base} ({n})"
        seen[t.lower()] = j
        out.append(t)
    return out


def table_from_grid(grid: List[List[str]], header_row: int = 0,
                    keep_block_rows: bool = False) -> Tuple[List[str], List[List[str]]]:
    """Columns + rows: rows above the header dropped; fully empty rows and
    columns dropped; titles de-duplicated."""
    if header_row < 0 or header_row >= max(1, len(grid)):
        header_row = 0
    if not grid:
        return [], []
    width = max(len(r) for r in grid)
    g = [list(r) + [""] * (width - len(r)) for r in grid[header_row:]]
    keep_cols = [j for j in range(width) if any(str(r[j]).strip() for r in g)]
    g = [[str(r[j]) for j in keep_cols] for r in g]
    cols = make_titles(g[0]) if g else []
    rows = [r for r in g[1:] if any(c.strip() for c in r)]
    return cols, rows


def is_block_header(row: Sequence[str]) -> bool:
    return len(row) >= 2 and bool(str(row[0]).strip()) and not any(str(c).strip() for c in row[1:])


def split_blocks(rows: List[List[str]], gi: int, vi: Sequence[int]) -> List[Tuple[str, List[Tuple[str, List[str]]]]]:
    """[(block name as written, [(gene, [value cells])])] in sheet order. A block starts at a row with only
    its first cell filled; rows before the first block form one block named "" (rows without a gene are
    skipped)."""
    blocks: List[Tuple[str, List[Tuple[str, List[str]]]]] = []
    cur = None
    for r in rows:
        if is_block_header(r):
            cur = (clean_text(r[0]).strip(), [])
            blocks.append(cur)
            continue
        gene = r[gi].strip() if gi < len(r) else ""
        if not gene:
            continue
        if cur is None:
            cur = ("", [])
            blocks.append(cur)
        cur[1].append((gene, [r[j] if j < len(r) else "" for j in vi]))
    return blocks


def short_block_name(s: str) -> str:
    t = re.sub(r"\s+score$", "", s.strip(), flags=re.I).strip() or s.strip()
    return " ".join(w[:1].upper() + w[1:].lower() for w in t.split())


# ── Guessing (§3.4) ─────────────────────────────────────────────────────────

def _col(cols: List[str], *names: str) -> Optional[str]:
    low = {c.lower(): c for c in cols}
    for n in names:
        if n.lower() in low:
            return low[n.lower()]
    return None


def _column_cells(cols: List[str], rows: List[List[str]], c: str) -> List[str]:
    j = cols.index(c)
    return [r[j] if j < len(r) else "" for r in rows]


def _symbol_like(cells: List[str]) -> bool:
    filled = [c.strip() for c in cells if c.strip()]
    if not filled:
        return False
    ok = sum(1 for c in filled if re.fullmatch(r"[A-Za-z][A-Za-z0-9\-\.\*@/_]{0,19}", c))
    return ok / len(filled) >= 0.8


def _gene_column(cols: List[str], rows: List[List[str]]) -> Optional[str]:
    c = _col(cols, "Name", "Gene", "Symbol", "Gene Symbol", "gene_name", "Gene name", "gene_symbol", "Genes")
    if c:
        return c
    for c in cols:
        cells = _column_cells(cols, rows, c)
        if _symbol_like(cells) and not looks_numeric(cells):
            return c
    return None


def _fold_column(cols: List[str], rows: List[List[str]]) -> Optional[str]:
    for c in cols:
        lc = c.lower().replace(" ", "").replace("_", "")
        if ("fold" in lc or lc in ("logfc", "log2fc", "fc", "lfc")) and looks_numeric(_column_cells(cols, rows, c)):
            return c
    return None


def _value_name(title: str) -> str:
    t = title.lower()
    if "correl" in t or "coef" in t:
        return "r"
    if re.match(r"^\s*(p[\s\-_.]*(value|val|adj)?|adj[\s\-_.]*p|fdr|q[\s\-_.]*value)\b", t) or "p-value" in t:
        return "p"
    return title.strip()


def guess(grid: List[List[str]]) -> dict:
    def g(kind, options, conf, note):
        return {"kind": kind, "options": options, "confidence": conf, "note": note}

    if not grid or not any(_filled(r) for r in grid):
        return g("plain", {"header_row": 0}, "low", "This table is empty.")
    h = detect_header(grid)
    cols, rows = table_from_grid(grid, h)
    data_rows = [r for r in rows if not is_block_header(r)]
    # 1. A gene set analysis export (pathway, unaffected genes, modulated genes)
    un, mod = _col(cols, "Unaffected Genes"), _col(cols, "Modulated Genes")
    if un and mod:
        name = next((c for c in cols if c not in (un, mod)), cols[0])
        return g("pathway_check", {"header_row": h, "name_column": name, "modulated_column": mod,
                                   "unaffected_column": un}, "high",
                 f"Looks like a gene set analysis export ({len(rows)} pathways).")
    # 2. Panel genes (a probe list with a Category column)
    sym, cat = _col(cols, "Symbol"), _col(cols, "Category")
    if sym and cat:
        vals = {v.strip().lower() for v in _column_cells(cols, rows, cat)}
        if vals & {"endogenous", "housekeeping"}:
            keep = [v for v in dict.fromkeys(v.strip() for v in _column_cells(cols, rows, cat))
                    if v.lower() == "endogenous"]
            n = len({r[cols.index(sym)].strip().upper() for r in rows
                     if r[cols.index(cat)].strip().lower() == "endogenous" and r[cols.index(sym)].strip()})
            return g("background", {"header_row": h, "gene_column": sym, "filter_column": cat,
                                    "filter_values": keep or ["Endogenous"]}, "high",
                     f"Looks like the panel's genes ({n} genes).")
    # 3. Sample attributes
    if _col(cols, "Sample Name"):
        grp = _col(cols, "Disease", "Group", "Condition", "Treatment")
        opts = {"header_row": h}
        if grp:
            opts["group_column"] = grp
        return g("samples", opts, "high" if grp else "low", f"Looks like sample attributes ({len(rows)} samples).")
    # 4. Blocks
    blocks = [r for r in rows if is_block_header(r)]
    if len(blocks) >= 2:
        gc = _gene_column(cols, data_rows)
        vcols = [c for c in cols if c != gc and looks_numeric(_column_cells(cols, data_rows, c))]
        opts = {"header_row": h, "gene_column": gc or cols[0], "block_value_columns": vcols,
                "block_value_names": [_value_name(c) for c in vcols], "block_name_style": "short"}
        return g("blocked", opts, "high" if gc and vcols else "low",
                 f"Looks like one table split into {len(blocks)} blocks.")
    # 5. Gene table
    gc = _gene_column(cols, rows)
    fc = _fold_column(cols, rows)
    if gc and fc:
        al = _col(cols, "Alias", "Aliases", "Synonyms", "Synonym")
        opts = {"header_row": h, "gene_column": gc}
        if al:
            opts["alias_column"] = al
        n = len({norm_symbol(x) for x in _column_cells(cols, rows, gc) if x.strip()})
        return g("genes", opts, "high", f"Looks like a gene table ({n} genes).")
    # 6. Gene sets
    text_cols = [c for c in cols if not looks_numeric(_column_cells(cols, rows, c))]
    if len(cols) == 2 and len(text_cols) == 2:
        a, b = cols
        ca, cb = _column_cells(cols, rows, a), _column_cells(cols, rows, b)

        def setlike(cells):
            filled = [c for c in cells if c.strip()]
            return filled and len(set(filled)) < len(filled) and sum(len(c) for c in filled) / len(filled) > 8
        if _symbol_like(ca) and setlike(cb):
            return g("gene_sets_long", {"header_row": h, "gene_column": a, "pathway_column": b}, "low",
                     "Looks like a gene ↔ pathway list.")
        if _symbol_like(cb) and setlike(ca):
            return g("gene_sets_long", {"header_row": h, "gene_column": b, "pathway_column": a}, "low",
                     "Looks like a gene ↔ pathway list.")
    if gc:
        marks = [c for c in cols if c != gc and _mark_column(_column_cells(cols, rows, c))]
        if len(marks) >= 3:
            return g("gene_sets_wide", {"header_row": h, "gene_column": gc, "mark_columns": marks}, "low",
                     f"Looks like genes marked in {len(marks)} pathway columns.")
    return g("plain", {"header_row": h}, "low", "Kept as a plain table.")


_NOT_MARK = {"", "0", "no", "false", "n", "-", "na", "n/a"}


def is_mark(c: str) -> bool:
    return str(c).strip().lower() not in _NOT_MARK


def _mark_column(cells: List[str]) -> bool:
    filled = [c.strip() for c in cells if c.strip()]
    if not filled:
        return False
    vals = {c.lower() for c in filled}
    return len(vals) <= 3 and all(len(v) <= 5 for v in vals)


# ── Conversion (§3.3) ───────────────────────────────────────────────────────

def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10]}"


def _need(options: dict, key: str, cols: List[str], label: str) -> str:
    v = options.get(key)
    if not v or v not in cols:
        raise ImportError_(f"Choose the {label} column.", "bad_request")
    return v


def _opt_col(options: dict, key: str, cols: List[str]) -> Optional[str]:
    v = options.get(key)
    return v if v and v in cols else None


def convert(grid: List[List[str]], kind: str, options: Optional[dict] = None, name: str = "",
            file: str = "", sheet: str = "", genes_table: Optional[dict] = None) -> dict:
    """ConvertResponse (without ok). Raises ImportError_ for a user-fixable problem."""
    options = dict(options or {})
    if kind not in IMPORT_KINDS:
        raise ImportError_("Unknown table kind.", "bad_request")
    if not isinstance(grid, list) or not all(isinstance(r, list) for r in grid):
        raise ImportError_("The table is not a grid of cells.", "bad_request")
    grid = [[clean_text(c) for c in r] for r in grid]
    try:
        h = int(options.get("header_row", 0) or 0)
    except (TypeError, ValueError):
        h = 0
    cols, rows = table_from_grid(grid, h)
    if not cols:
        raise ImportError_("This table is empty.", "bad_request")
    base = name or (os.path.splitext(os.path.basename(file))[0] if file else "") or sheet or "Table"
    table: Dict[str, Any] = {"id": new_id("t"), "name": clean_text(base).strip()[:120] or "Table",
                             "role": "other", "columns": cols, "rows": rows}
    warnings: List[str] = []
    summary = ""
    groups = None
    gindex = GeneIndex.from_table(genes_table) if genes_table else None

    def pad(r):
        return (r + [""] * len(cols))[:len(cols)]

    rows = [pad(r) for r in rows]
    table["rows"] = rows

    if kind == "genes":
        gc = _need(options, "gene_column", cols, "gene")
        table.update(role="genes", gene_column=gc)
        rows = [r for r in rows if not is_block_header(r) or r[cols.index(gc)].strip()]
        table["rows"] = rows
        ac = _opt_col(options, "alias_column", cols)
        if ac:
            table["alias_column"] = ac
        idx = GeneIndex.from_table(table)
        n = len(idx.primary)
        summary = f"{n} genes."
        if idx.duplicates:
            warnings.append(f"{len(idx.duplicates)} gene{'s are' if len(idx.duplicates) != 1 else ' is'} listed twice; "
                            f"the first row is used: {', '.join(idx.duplicates[:8])}.")
        if idx.ignored:
            warnings.append(ignored_sentence(idx.ignored))
    elif kind == "blocked":
        gc = _need(options, "gene_column", cols, "gene")
        vcols = [c for c in (options.get("block_value_columns") or []) if c in cols and c != gc]
        if not vcols:
            raise ImportError_("Choose at least one value column.", "bad_request")
        vnames = list(options.get("block_value_names") or [])
        vnames = [clean_text(vnames[i]).strip() if i < len(vnames) and clean_text(vnames[i]).strip() else c
                  for i, c in enumerate(vcols)]
        style = options.get("block_name_style", "short")
        blocks: List[Tuple[str, Dict[str, List[str]]]] = []
        order: List[str] = []
        display: Dict[str, str] = {}
        dups: List[str] = []
        for raw, entries in split_blocks(rows, cols.index(gc), [cols.index(c) for c in vcols]):
            cur = (short_block_name(raw) if style != "as_is" and raw else (raw or "Values"), {})
            blocks.append(cur)
            for gene, vals in entries:
                k = norm_symbol(gene)
                if k in cur[1]:
                    dups.append(f"{gene} ({cur[0]})")
                    continue
                cur[1][k] = vals
                if k not in display:
                    display[k] = gene
                    order.append(k)
        # de-duplicate block names
        seen: Dict[str, int] = {}
        named = []
        for bn, d in blocks:
            t, n = bn, 1
            while t.lower() in seen:
                n += 1
                t = f"{bn} ({n})"
            seen[t.lower()] = 1
            named.append((t, d))
        out_cols = [gc] + [f"{bn} {vn}" for bn, _ in named for vn in vnames]
        out_cols = make_titles(out_cols)
        out_rows = []
        for k in order:
            row = [display[k]]
            for _, d in named:
                row += d.get(k, [""] * len(vcols))
            out_rows.append(row)
        table.update(role="values", gene_column=out_cols[0], columns=out_cols, rows=out_rows)
        summary = (f"{len(named)} block{'s' if len(named) != 1 else ''}: "
                   + ", ".join(f"{bn} {len(d)}" for bn, d in named) + " genes.")
        if dups:
            warnings.append(f"{len(dups)} gene{'s are' if len(dups) != 1 else ' is'} listed twice in a block; "
                            f"the first row is used: {', '.join(dups[:8])}.")
        bad = sum(1 for r in out_rows for c in r[1:] if c.strip() and parse_num(c)[1] == "comma")
        if bad:
            warnings.append(f"{bad} value{'s' if bad != 1 else ''} with a comma can't be read as numbers.")
        if gindex is not None and len(gindex):
            miss = unmatched_genes([display[k] for k in order], gindex)
            if miss:
                warnings.append(genes_not_found_sentence(miss, suggest=gindex.suggestions(miss)))
    elif kind == "gene_sets_long":
        gc = _need(options, "gene_column", cols, "gene")
        pc = _need(options, "pathway_column", cols, "pathway")
        gi, pi = cols.index(gc), cols.index(pc)
        pairs, seen = [], set()
        for r in rows:
            gname, p = r[gi].strip(), r[pi].strip()
            if not gname or not p:
                continue
            for gg in split_aliases(gname) if ("," in gname or ";" in gname) else [gname]:
                key = (norm_symbol(gg), p)
                if key not in seen:
                    seen.add(key)
                    pairs.append([gg, p])
        table.update(role="gene_sets", columns=["Gene", "Pathway"], rows=pairs, gene_column="Gene",
                     second_column="Pathway")
        npw = len({p for _, p in pairs})
        summary = f"{npw} pathway{'s' if npw != 1 else ''}, {len(pairs)} gene ↔ pathway row{'s' if len(pairs) != 1 else ''}."
    elif kind == "gene_sets_wide":
        gc = options.get("gene_column", None)
        marks = [c for c in (options.get("mark_columns") or []) if c in cols and c != gc]
        pairs, seen = [], set()
        if gc == "" or gc is None and options.get("mark_columns"):
            # transposed: one column per pathway listing gene symbols
            if not marks:
                marks = list(cols)
            for c in marks:
                j = cols.index(c)
                for r in rows:
                    gg = r[j].strip()
                    if gg and (norm_symbol(gg), c) not in seen:
                        seen.add((norm_symbol(gg), c))
                        pairs.append([gg, c])
        else:
            gc = _need(options, "gene_column", cols, "gene")
            if not marks:
                marks = [c for c in cols if c != gc]
            gi = cols.index(gc)
            for r in rows:
                gg = r[gi].strip()
                if not gg:
                    continue
                for c in marks:
                    if is_mark(r[cols.index(c)]) and (norm_symbol(gg), c) not in seen:
                        seen.add((norm_symbol(gg), c))
                        pairs.append([gg, c])
        table.update(role="gene_sets", columns=["Gene", "Pathway"], rows=pairs, gene_column="Gene",
                     second_column="Pathway")
        npw = len({p for _, p in pairs})
        summary = f"{npw} pathway{'s' if npw != 1 else ''}, {len(pairs)} gene ↔ pathway row{'s' if len(pairs) != 1 else ''}."
    elif kind == "pathway_check":
        nc = _need(options, "name_column", cols, "pathway name")
        mc = _need(options, "modulated_column", cols, "modulated genes")
        uc = _need(options, "unaffected_column", cols, "unaffected genes")
        rows = [r for r in rows if r[cols.index(nc)].strip()]
        table.update(role="pathway_check", rows=rows)
        bad = [r[cols.index(nc)] for r in rows if num(r[cols.index(mc)]) is None or num(r[cols.index(uc)]) is None]
        summary = f"{len(rows)} pathways."
        if bad:
            warnings.append(f"{len(bad)} pathway{'s have' if len(bad) != 1 else ' has'} no gene counts: "
                            f"{', '.join(bad[:5])}.")
    elif kind == "background":
        gc = _need(options, "gene_column", cols, "gene")
        fc = _opt_col(options, "filter_column", cols)
        fv = {str(v).strip().lower() for v in (options.get("filter_values") or []) if str(v).strip()}
        gi = cols.index(gc)
        genes, seen = [], set()
        for r in rows:
            if fc and fv and r[cols.index(fc)].strip().lower() not in fv:
                continue
            gg = r[gi].strip()
            if gg and norm_symbol(gg) not in seen:
                seen.add(norm_symbol(gg))
                genes.append([gg])
        table.update(role="background", columns=[gc], rows=genes, gene_column=gc)
        summary = f"{len(genes)} genes."
    elif kind == "samples":
        gc = _need(options, "group_column", cols, "group")
        gi = cols.index(gc)
        counts: Dict[str, int] = {}
        for r in rows:
            v = r[gi].strip()
            if v:
                counts[v] = counts.get(v, 0) + 1
        groups = [{"name": k, "n": v} for k, v in counts.items()]
        table.update(role="samples")
        summary = " · ".join(f"{x['name']} {x['n']}" for x in groups) or "No groups found."
    elif kind == "links":
        fc = _need(options, "from_column", cols, "from")
        tc = _need(options, "to_column", cols, "to")
        table.update(role="links", gene_column=fc, second_column=tc)
        summary = f"{len(rows)} links."
        if gindex is not None and len(gindex):
            miss = unmatched_genes([r[cols.index(fc)] for r in rows] + [r[cols.index(tc)] for r in rows], gindex)
            if miss:
                warnings.append(genes_not_found_sentence(miss))
    else:  # plain
        table.update(role="other")
        summary = f"{len(rows)} row{'s' if len(rows) != 1 else ''}."
    if file or sheet:
        table["source"] = {"file": clean_text(file), "sheet": clean_text(sheet), "kind": kind,
                           "imported_at": _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat()}
    out = {"table": table, "summary": summary, "warnings": warnings}
    if groups is not None:
        out["groups"] = groups
    return out


# ── Fill from files… (§3.3): one sheet → the complete new content of one fixed table ──

FILL_TARGETS = ("genes", "scores", "pathways", "pathway_check", "panel", "links")
GENES_FIXED = ["Gene", "Other symbols", "log2 FC", "p-adj"]
MAX_SCORES = 12
# The five fixed tables of a version-2 project (spec §2.2), by fill target.
FIXED_TABLES: Dict[str, dict] = {
    "genes": {"id": "t-genes", "name": "Genes", "role": "genes", "columns": GENES_FIXED,
              "gene_column": "Gene", "alias_column": "Other symbols"},
    "pathways": {"id": "t-pathways", "name": "Pathways", "role": "gene_sets", "columns": ["Gene", "Pathway"],
                 "gene_column": "Gene", "second_column": "Pathway"},
    "pathway_check": {"id": "t-check", "name": "Pathway check", "role": "pathway_check",
                      "columns": ["Pathway", "Genes on panel", "Modulated"]},
    "panel": {"id": "t-panel", "name": "Panel genes", "role": "background", "columns": ["Gene"],
              "gene_column": "Gene"},
    "links": {"id": "t-links", "name": "Links", "role": "links", "columns": ["Gene 1", "Gene 2", "Group"],
              "gene_column": "Gene 1", "second_column": "Gene 2"},
}
_SCORE_END = re.compile(r"\s+[rp]$", re.I)


def fixed_table(target: str, rows: List[List[str]], columns: Optional[List[str]] = None) -> dict:
    t = dict(FIXED_TABLES["genes" if target == "scores" else target])
    t["columns"] = list(columns or t["columns"])
    t["rows"] = [(list(r) + [""] * len(t["columns"]))[:len(t["columns"])] for r in rows]
    return t


def clean_score_name(s: Any) -> str:
    """A score name: whitespace collapsed, no " r" / " p" ending, at most 40 characters ("" → "Score")."""
    t = re.sub(r"\s+", " ", clean_text(s)).strip()
    while _SCORE_END.search(t):
        t = _SCORE_END.sub("", t).strip()
    return t[:40].strip() or "Score"


def genes_scores(table: Optional[dict]) -> List[Tuple[str, int, int]]:
    """The score pairs of a Genes table: [(name, r column index, p column index)], in column order
    ("<name> r" directly followed by "<name> p")."""
    cols = list((table or {}).get("columns") or [])
    out, j = [], 0
    while j < len(cols) - 1:
        a, b = cols[j], cols[j + 1]
        if a.endswith(" r") and b == a[:-2] + " p" and a[:-2].strip():
            out.append((a[:-2], j, j + 1))
            j += 2
        else:
            j += 1
    return out


def _fill_col(req: dict, key: str, cols: List[str], label: str, required: bool = True) -> Optional[str]:
    v = req.get(key)
    if not isinstance(v, str) or not v:
        if required:
            raise ImportError_(f"Choose the {label} column.", "bad_request")
        return None
    if v not in cols:
        raise ImportError_(f"The column “{clean_text(v)[:80]}” is not in this sheet.", "bad_request")
    return v


def _lin_to_log2(v: float) -> Optional[str]:
    """A linear fold change as log2, 4 decimals: signed −4 → −2, unsigned 0.25 → −2, 4 → 2; 0 → None."""
    if v == 0:
        return None
    x = -abs(math.log2(-v)) if v < 0 else math.log2(v)
    return "0.0000" if abs(x) < 5e-5 else f"{x:.4f}"


def _count_text(x: float) -> str:
    return str(int(x)) if float(x).is_integer() else format(x, "g")


def _not_in_genes(missing: Sequence[str], suggest: Optional[Dict[str, str]] = None) -> str:
    n = len(missing)
    sg = suggest or {}
    shown = ", ".join(f"{g} ({sg[g]}?)" if g in sg else g for g in missing[:8]) + (f" and {n - 8} more" if n > 8 else "")
    return f"{n} gene{'s are' if n != 1 else ' is'} not in the Genes table: {shown}."


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def fill(req: Any) -> dict:
    """FillResponse (without ok) for POST /api/circos/fill: one sheet (a grid from /api/circos/import)
    converted into the complete new content of one fixed table, with the exact id / name / role /
    headers of spec §2.2. Cells are kept as written, except linear fold changes (→ log2, 4 decimals).
    Raises ImportError_ (bad_request) for a missing / unknown column or table."""
    if not isinstance(req, dict):
        raise ImportError_("The request is missing.", "bad_request")
    target = req.get("target")
    if target not in FILL_TARGETS:
        raise ImportError_("Choose which table to fill.", "bad_request")
    grid = req.get("grid")
    if not isinstance(grid, list) or not all(isinstance(r, list) for r in grid):
        raise ImportError_("The sheet is not a grid of cells.", "bad_request")
    grid = [[clean_text(c) for c in r[:MAX_COLS]] for r in grid[:MAX_ROWS + 1]]
    try:
        h = int(req.get("header_row", 0) or 0)
    except (TypeError, ValueError):
        h = 0
    cols, rows = table_from_grid(grid, h)
    if not cols:
        raise ImportError_("This sheet is empty.", "bad_request")
    rows = [(r + [""] * len(cols))[:len(cols)] for r in rows]
    genes = req.get("genes") if isinstance(req.get("genes"), dict) else None
    if genes is not None:
        genes = dict(genes, gene_column=genes.get("gene_column") or "Gene",
                     alias_column=genes.get("alias_column") or "Other symbols")
    warnings: List[str] = []
    extra: Dict[str, Any] = {}
    kind = {"genes": "genes", "scores": "blocked", "pathway_check": "pathway_check", "panel": "background",
            "links": "links"}.get(target, "gene_sets_long")

    if target == "genes":
        table, summary = _fill_genes(req, cols, rows, genes, warnings)
    elif target == "scores":
        table, summary = _fill_scores(req, cols, rows, genes, warnings, extra)
        if req.get("layout") == "flat":
            kind = "plain"
    elif target == "pathways":
        table, summary, kind = _fill_pathways(req, grid, h, cols, genes, warnings)
    elif target == "pathway_check":
        nc = _fill_col(req, "name_column", cols, "pathway name")
        mc = _fill_col(req, "modulated_column", cols, "modulated genes")
        tc = _fill_col(req, "total_column", cols, "genes on panel", required=False)
        uc = None if tc else _fill_col(req, "unaffected_column", cols, "unaffected genes", required=False)
        if not tc and not uc:
            raise ImportError_("Choose the genes-on-panel column or the unaffected genes column.", "bad_request")
        ni, mi = cols.index(nc), cols.index(mc)
        out, bad = [], []
        for r in rows:
            name = r[ni].strip()
            if not name:
                continue
            if tc:
                total = r[cols.index(tc)].strip()
            else:
                u, m = num(r[cols.index(uc)]), num(r[mi])
                total = _count_text(u + m) if u is not None and m is not None else ""
            if num(r[mi]) is None or num(total) is None:
                bad.append(name)
            out.append([name, total, r[mi].strip()])
        table = fixed_table("pathway_check", out)
        summary = _plural(len(out), "pathway") + "."
        if bad:
            warnings.append(f"{len(bad)} pathway{'s have' if len(bad) != 1 else ' has'} no gene counts: "
                            f"{', '.join(bad[:5])}.")
    elif target == "panel":
        gc = _fill_col(req, "gene_column", cols, "gene")
        fcol = _fill_col(req, "filter_column", cols, "filter", required=False)
        r = convert(grid, "background", {"header_row": h, "gene_column": gc, "filter_column": fcol,
                                         "filter_values": req.get("filter_values") or []})
        table = fixed_table("panel", r["table"]["rows"])
        summary = r["summary"]
    else:  # links
        fc = _fill_col(req, "from_column", cols, "first gene")
        tc = _fill_col(req, "to_column", cols, "second gene")
        gcol = _fill_col(req, "group_column", cols, "group", required=False)
        fi, ti = cols.index(fc), cols.index(tc)
        gi = cols.index(gcol) if gcol else None
        out = [[r[fi].strip(), r[ti].strip(), r[gi].strip() if gi is not None else ""] for r in rows
               if r[fi].strip() or r[ti].strip()]
        table = fixed_table("links", out)
        summary = _plural(len(out), "link") + "."
        if genes is not None and genes.get("rows"):
            idx = GeneIndex.from_table(genes)
            miss = unmatched_genes([x for r in out for x in r[:2]], idx)
            if miss:
                warnings.append(_not_in_genes(miss, idx.suggestions(miss)))
    file, sheet = clean_text(req.get("file") or ""), clean_text(req.get("sheet") or "")
    if file or sheet:
        table["source"] = {"file": file, "sheet": sheet, "kind": kind,
                           "imported_at": _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat()}
    return dict({"table": table, "summary": summary, "warnings": warnings}, **extra)


def _fill_genes(req: dict, cols: List[str], rows: List[List[str]], genes: Optional[dict],
                warnings: List[str]) -> Tuple[dict, str]:
    gc = _fill_col(req, "gene_column", cols, "gene")
    ac = _fill_col(req, "alias_column", cols, "other symbols", required=False)
    fc = _fill_col(req, "fc_column", cols, "fold change")
    pc = _fill_col(req, "p_column", cols, "adjusted p", required=False)
    linear = req.get("fc_scale") == "linear"
    gi, fi = cols.index(gc), cols.index(fc)
    ai = cols.index(ac) if ac else None
    pi = cols.index(pc) if pc else None
    # score values are carried over from the current Genes table by gene symbol
    old_scores = genes_scores(genes)
    old_rows: Dict[str, List[str]] = {}
    if genes is not None and old_scores:
        ocols = genes.get("columns") or []
        ogi = ocols.index(genes["gene_column"]) if genes["gene_column"] in ocols else 0
        for r in genes.get("rows") or []:
            k = norm_symbol(r[ogi] if ogi < len(r) else "")
            cells = [c for _, ri, pj in old_scores for c in
                     ((r[ri] if ri < len(r) else ""), (r[pj] if pj < len(r) else ""))]
            if k and k not in old_rows and any(c.strip() for c in cells):
                old_rows[k] = cells
    out, seen, dups, bad_fc, carried = [], set(), [], 0, 0
    for r in rows:
        g = r[gi].strip()
        k = norm_symbol(g)
        if not k:
            continue
        if k in seen:
            dups.append(g)
            continue
        seen.add(k)
        fct = r[fi].strip()
        v, flag = parse_num(fct)
        if v is None and flag != "missing":
            bad_fc += 1
        if linear:
            lg = _lin_to_log2(v) if v is not None else None
            if v is not None and lg is None:
                bad_fc += 1
            fct = lg or ""
        if k in old_rows:
            carried += 1
        out.append([g, r[ai].strip() if ai is not None else "", fct, r[pi].strip() if pi is not None else ""]
                   + old_rows.get(k, [""] * (2 * len(old_scores))))
    if not out:
        raise ImportError_("No genes were found in the gene column.", "bad_request")
    columns = GENES_FIXED + [c for n, _, _ in old_scores for c in (f"{n} r", f"{n} p")]
    table = fixed_table("genes", out, columns)
    summary = _plural(len(out), "gene") + "."
    if old_scores:
        summary += f" Score values kept for {carried} of them."
        lost = sum(1 for k in old_rows if k not in seen)
        if lost:
            warnings.append(f"{_plural(lost, 'gene')} with score values {'are' if lost != 1 else 'is'} no longer "
                            "in the table; their score values were left out.")
    if dups:
        warnings.append(f"{len(dups)} gene{'s are' if len(dups) != 1 else ' is'} listed twice; "
                        f"the first row is used: {', '.join(dups[:8])}.")
    if bad_fc:
        warnings.append(f"{bad_fc} fold change{'s are' if bad_fc != 1 else ' is'} not a number"
                        f"{'s' if bad_fc != 1 else ''}{' (or 0)' if linear else ''}.")
    idx = GeneIndex.from_table(table)
    if idx.ignored:
        warnings.append(ignored_sentence(idx.ignored))
    return table, summary


def _fill_scores(req: dict, cols: List[str], rows: List[List[str]], genes: Optional[dict],
                 warnings: List[str], extra: Dict[str, Any]) -> Tuple[dict, str]:
    idx = GeneIndex.from_table(genes)
    if genes is None or not idx.primary:
        raise ImportError_("Fill the Genes table first.", "bad_request")
    gc = _fill_col(req, "gene_column", cols, "gene")
    gi = cols.index(gc)
    new: List[Tuple[str, List[Tuple[str, List[str]]]]] = []   # (name, [(gene, [r, p])])
    if req.get("layout") == "flat":
        pairs = [x for x in (req.get("score_pairs") or []) if isinstance(x, dict)]
        if not pairs:
            raise ImportError_("Choose at least one score.", "bad_request")
        for x in pairs:
            rc = _fill_col(x, "r_column", cols, "r")
            pc = _fill_col(x, "p_column", cols, "p", required=False)
            ri, pi = cols.index(rc), (cols.index(pc) if pc else None)
            new.append((clean_score_name(x.get("name") or rc),
                        [(r[gi].strip(), [r[ri], r[pi] if pi is not None else ""]) for r in rows if r[gi].strip()]))
    else:
        rc = _fill_col(req, "r_column", cols, "r")
        pc = _fill_col(req, "score_p_column", cols, "p", required=False)
        names = req.get("score_names") if isinstance(req.get("score_names"), dict) else {}
        vi = [cols.index(rc)] + ([cols.index(pc)] if pc else [])
        for raw, entries in split_blocks(rows, gi, vi):
            nm = names.get(raw) if isinstance(names.get(raw), str) and names.get(raw).strip() else \
                (short_block_name(raw) if raw else "Score")
            new.append((clean_score_name(nm), [(g, (v + [""])[:2]) for g, v in entries]))
        if not new:
            raise ImportError_("No genes were found in the gene column.", "bad_request")
    # names unique among the new scores ("Alpha (2)")
    taken: set = set()
    named = []
    for nm, entries in new:
        t, n = nm, 1
        while t.lower() in taken:
            n += 1
            t = f"{nm[:35].strip()} ({n})"
        taken.add(t.lower())
        named.append((t, entries))
    # join onto the Genes rows, alias-aware (primary symbol first, then other symbols)
    gcols = list(genes.get("columns") or [])
    gt = dict(genes, columns=gcols)
    n_rows = len(gt.get("rows") or [])
    old = genes_scores(gt)
    gfix = [gcols.index(c) if c in gcols else None for c in GENES_FIXED]
    base = [[(r[j] if j is not None and j < len(r) else "") for j in gfix] for r in gt.get("rows") or []]
    scores: List[Tuple[str, List[List[str]]]] = [
        (n, [[(r[ri] if ri < len(r) else ""), (r[pj] if pj < len(r) else "")] for r in gt.get("rows") or []])
        for n, ri, pj in old]
    unmatched: List[str] = []
    dups: List[str] = []
    counts = []
    dropped = 0
    for name, entries in named:
        vals = [["", ""] for _ in range(n_rows)]
        got: set = set()
        for g, (rv, pv) in entries:
            row, _ = idx.lookup(g)
            if row is None:
                if g not in unmatched:
                    unmatched.append(g)
                continue
            if row in got:
                dups.append(f"{g} ({name})")
                continue
            got.add(row)
            vals[row] = [rv.strip(), pv.strip()]
        at = next((i for i, (n, _) in enumerate(scores) if n.lower() == name.lower()), None)
        if at is not None:
            scores[at] = (name, vals)
        elif len(scores) >= MAX_SCORES:
            dropped += 1
            continue
        else:
            scores.append((name, vals))
        counts.append((name, sum(1 for v in vals if v[0])))
    if dropped:
        warnings.append(f"Only {MAX_SCORES} scores fit on the figure; the rest were left out.")
    columns = GENES_FIXED + [c for n, _ in scores for c in (f"{n} r", f"{n} p")]
    out_rows = [base[i] + [c for _, v in scores for c in v[i]] for i in range(n_rows)]
    table = fixed_table("genes", out_rows, columns)
    if unmatched:
        sug = idx.suggestions(unmatched)
        warnings.append(_not_in_genes(unmatched, sug))
        extra["unmatched"] = unmatched
        extra["suggest"] = sug
    if dups:
        warnings.append(f"{len(dups)} gene{'s are' if len(dups) != 1 else ' is'} listed twice for a score; "
                        f"the first row is used: {', '.join(dups[:8])}.")
    bad = sum(1 for _, v in scores for r in v for c in r if c and parse_num(c)[1] == "comma")
    if bad:
        warnings.append(f"{bad} value{'s' if bad != 1 else ''} with a comma can't be read as numbers.")
    summary = (f"{_plural(len(counts), 'score')}: " + ", ".join(f"{n} {k}" for n, k in counts) + " genes."
               if counts else "No scores were added.")
    return table, summary


def _fill_pathways(req: dict, grid: List[List[str]], h: int, cols: List[str], genes: Optional[dict],
                   warnings: List[str]) -> Tuple[dict, str, str]:
    wide = req.get("pathways_layout") == "wide"
    if wide:
        marks = req.get("mark_columns") or []
        if not isinstance(marks, list):
            marks = []
        for c in marks:
            if c not in cols:
                raise ImportError_(f"The column “{clean_text(c)[:80]}” is not in this sheet.", "bad_request")
        gcol = req.get("gene_column") or ""
        if gcol:
            _fill_col(req, "gene_column", cols, "gene")
        r = convert(grid, "gene_sets_wide", {"header_row": h, "gene_column": gcol, "mark_columns": marks})
        kind = "gene_sets_wide"
    else:
        gcol = _fill_col(req, "gene_column", cols, "gene")
        pcol = _fill_col(req, "pathway_column", cols, "pathway")
        r = convert(grid, "gene_sets_long", {"header_row": h, "gene_column": gcol, "pathway_column": pcol})
        kind = "gene_sets_long"
    pairs = r["table"]["rows"]
    # pathways in first-appearance order, rows in sheet order within each
    first = {p: i for i, p in reversed(list(enumerate(p for _, p in pairs)))}
    pairs = sorted(pairs, key=lambda x: first[x[1]])
    if genes is not None and genes.get("rows") and pairs:
        idx = GeneIndex.from_table(genes)
        if not any(idx.lookup(g)[0] is not None for g, _ in pairs):
            warnings.append("None of these genes are in the Genes table.")
    return fixed_table("pathways", pairs), r["summary"], kind
