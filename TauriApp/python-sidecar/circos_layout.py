"""Circos plot tool — resolve a project into what the figure shows (spec §4.4).

Pure Python, no R: normalise and clamp the project, apply the gene filter,
lay out gene positions per pathway (sector), compute ring values, colour
scale limits and links, fill the centre text and the automatic footer. The
same Layout feeds /api/circos/resolve (summary only) and circos_plot (the R
script). The figure legend and methods are written by the UI (circosText.ts)
from the facts resolve returns: ring numbers and drawn scales, link legends and
descriptions, the comparison group and the pathway source text (spec §4.4).
Projects of version 1 and 2 are both accepted.
"""

from __future__ import annotations

import itertools
import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import circos_genesets as cg
import circos_import as ci

MAX_POSITIONS = 300
WARN_POSITIONS = 150
MAX_LINKS_PER_LAYER = 2000   # each layer, even with "at most" off: more takes R tens of seconds (F2)
MAX_CELLS = 300_000

_ID = re.compile(r"^[tskl]-[0-9a-z]{4,40}$")
_HEX = re.compile(r"^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$")

# Pathway colours: colour-blind-safe (Okabe-Ito orange + Paul Tol "muted"), without the red / blue
# of the up / down ribbons and the log2 FC scale, and without teal (the co-correlation links).
SECTOR_COLOURS = ["#E69F00", "#332288", "#117733", "#882255", "#DDCC77", "#AA4499", "#999933", "#777777",
                  "#A6761D", "#6A3D9A", "#B15928", "#33A02C",
                  "#CC6677", "#88CCEE", "#4C72B0", "#DD8452", "#55A868", "#8172B3", "#937860", "#DA8BC3",
                  "#8C8C8C", "#CCB974"]
LINK_COLUMN_COLOURS = ["#00796B", "#8E44AD", "#D35400", "#2C3E50", "#C0392B", "#2874A6"]
LINK_TEAL = "#00796B"
FONTS = ("Arial", "Helvetica", "Times New Roman", "Courier New")

# "Poster / slide": 12 × 10 in, fonts set for that size and shrunk with smaller pages (scale_text).
POSTER_STYLE = {"width_in": 12.0, "height_in": 10.0, "dpi": 300, "font_family": "Arial",
                "font": {"title": 16, "sector": 9, "gene": 9, "centre": 11, "legend": 10, "footer": 9},
                "gap_deg": 3.0, "start_deg": 90.0, "sector_ring_height": 0.035, "gene_order": "value",
                "gene_order_by": None, "gene_order_desc": True, "palette": "", "legend": "right",
                "background": "white", "ring_labels": True, "scale_text": True}
# "Journal (180 mm)" — the default: a double-column figure, fonts that stay ≥ 6 pt in print (spec §4.5 sizes).
JOURNAL_STYLE = dict(POSTER_STYLE, width_in=7.1, height_in=5.9,
                     font={"title": 9, "sector": 7, "gene": 6.5, "centre": 8, "legend": 6.5, "footer": 6},
                     scale_text=False)
DEFAULT_STYLE = JOURNAL_STYLE
DEFAULT_TEXT = {"title": "", "show_title": True, "centre": "", "footer_auto": True, "footer": "",
                "show_gene_counts": True}
FIT_WARNING = "Text does not fit at this size: make the figure larger or show fewer genes."
DEFAULT_SCALE = {"kind": "diverging", "low": "#2166AC", "mid": "#FFFFFF", "high": "#B2182B",
                 "limit": "auto", "min": "auto", "max": "auto"}
NA_COLOUR = "#ECEFF1"


class LayoutError(Exception):
    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.code = code


# ── small helpers ───────────────────────────────────────────────────────────

def _txt(v: Any, limit: int = 2000) -> str:
    return ci.clean_text(v)[:limit]


def _f(v: Any) -> Optional[float]:
    if isinstance(v, bool):
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) else None


class _Norm:
    def __init__(self):
        self.warnings: List[str] = []

    def warn(self, msg: str) -> None:
        if msg not in self.warnings:
            self.warnings.append(msg)

    def colour(self, v: Any, default: Optional[str], what: str, allow_none: bool = False) -> Optional[str]:
        if v is None and allow_none:
            return None
        if isinstance(v, str) and _HEX.match(v.strip()):
            return v.strip().upper()
        if v not in (None, ""):
            self.warn(f"A colour for {what} was not understood; the default is used.")
        return default

    def num(self, v: Any, lo: float, hi: float, default: float, what: str) -> float:
        x = _f(v)
        if x is None:
            if v is not None:
                self.warn(f"{what} was not a number; the default is used.")
            return default
        if x < lo or x > hi:
            self.warn(f"{what} must be between {_fmt(lo)} and {_fmt(hi)}; it was set to {_fmt(min(hi, max(lo, x)))}.")
        return min(hi, max(lo, x))

    def enum(self, v: Any, allowed: Sequence[Any], default: Any, what: str) -> Any:
        if v in allowed:
            return v
        if v is not None:
            self.warn(f"{what} was not understood; the default is used.")
        return default


def _fmt(x: float) -> str:
    return f"{x:g}"


def _fmt3(x: float) -> str:
    """At most 3 significant digits, no exponent for ordinary sizes: 2 → "2", 1.41421 → "1.41"."""
    return _fmt(float(f"{x:.3g}"))


def _groups(v: Any) -> List[dict]:
    """text.groups: 0–2 entries {name, n}; n an integer 1–100000 or None."""
    out = []
    for g in v if isinstance(v, list) else []:
        if not isinstance(g, dict):
            continue
        n = _f(g.get("n"))
        n = int(n) if n is not None and n == int(n) and 1 <= n <= 100000 else None
        out.append({"name": _txt(g.get("name") or "", 100).strip(), "n": n})
    return out[:2]


def check_ids(project: dict) -> None:
    def bad(kind):
        raise LayoutError(f"The project has a bad {kind} id.", "bad_request")
    for key_, pre, kind in (("tables", "t-", "table"), ("sectors", "s-", "pathway"), ("tracks", "k-", "ring"),
                            ("links", "l-", "link")):
        seen = set()
        for x in project.get(key_) or []:
            i = x.get("id") if isinstance(x, dict) else None
            if not isinstance(i, str) or not _ID.match(i) or not i.startswith(pre) or i in seen:
                bad(kind)
            seen.add(i)


def normalise(project: Any) -> Tuple[dict, List[str]]:
    """A cleaned copy of the project (defaults filled, numbers clamped,
    colours / enums checked) + warnings. Raises LayoutError(bad_request / too_large)."""
    if not isinstance(project, dict):
        raise LayoutError("The project is missing.", "bad_request")
    for k in ("tables", "sectors", "memberships", "tracks", "links"):
        if project.get(k) is not None and not isinstance(project.get(k), list):
            raise LayoutError(f"The project's {k} must be a list.", "bad_request")
    check_ids(project)
    n = _Norm()
    cells = 0
    tables = []
    for t in project.get("tables") or []:
        cols = [_txt(c, 300) for c in (t.get("columns") or [])]
        rows = []
        for r in t.get("rows") or []:
            if not isinstance(r, list):
                continue
            rows.append([_txt(c, 1000) for c in (r + [""] * len(cols))[:len(cols)]])
        cells += len(cols) * (len(rows) + 1)
        tt = {"id": t["id"], "name": _txt(t.get("name"), 200), "role": t.get("role") if t.get("role") in ci.ROLES else "other",
              "columns": cols, "rows": rows}
        for k in ("gene_column", "alias_column", "second_column"):
            if t.get(k) in cols:
                tt[k] = t[k]
        tables.append(tt)
    if cells > MAX_CELLS:
        raise LayoutError("The project's tables are too large (more than 300 000 cells).", "too_large")
    tmap = {t["id"]: t for t in tables}

    st_in = project.get("style") if isinstance(project.get("style"), dict) else {}
    font_in = st_in.get("font") if isinstance(st_in.get("font"), dict) else {}
    DS = DEFAULT_STYLE
    style = {
        "width_in": n.num(st_in.get("width_in", DS["width_in"]), 4, 30, DS["width_in"], "Width"),
        "height_in": n.num(st_in.get("height_in", DS["height_in"]), 4, 30, DS["height_in"], "Height"),
        "dpi": int(round(n.num(st_in.get("dpi", 300), 72, 1200, 300, "Resolution (dpi)"))),
        "font_family": n.enum(st_in.get("font_family", "Arial"), FONTS, "Arial", "The font"),
        "font": {k: n.num(font_in.get(k, d), 4, 36, d, f"The {k} font size") for k, d in DS["font"].items()},
        "gap_deg": n.num(st_in.get("gap_deg", 3), 0.5, 15, 3.0, "The gap between pathways"),
        "start_deg": n.num(st_in.get("start_deg", 90), 0, 360, 90.0, "The start angle"),
        "sector_ring_height": n.num(st_in.get("sector_ring_height", 0.035), 0.01, 0.1, 0.035, "The pathway ring height"),
        "gene_order": n.enum(st_in.get("gene_order", "value"), ("value", "name", "as_entered"), "value", "The gene order"),
        "gene_order_by": st_in.get("gene_order_by") if isinstance(st_in.get("gene_order_by"), dict) else None,
        "gene_order_desc": bool(st_in.get("gene_order_desc", True)),
        "palette": _txt(st_in.get("palette", ""), 60),
        "legend": n.enum(st_in.get("legend", "right"), ("right", "none"), "right", "The legend position"),
        "background": n.enum(st_in.get("background", "white"), ("white", "transparent"), "white", "The background"),
        "ring_labels": st_in.get("ring_labels", True) is not False,
        "scale_text": st_in.get("scale_text", DS["scale_text"]) is not False,
    }
    tx_in = project.get("text") if isinstance(project.get("text"), dict) else {}
    text = {"title": _txt(tx_in.get("title", ""), 500), "show_title": tx_in.get("show_title", True) is not False,
            "centre": _txt(tx_in.get("centre", ""), 500),
            "footer_auto": bool(tx_in.get("footer_auto", True)), "footer": _txt(tx_in.get("footer", ""), 2000),
            "show_gene_counts": bool(tx_in.get("show_gene_counts", True)),
            "groups": _groups(tx_in.get("groups"))}

    sectors = []
    for i, s in enumerate(project.get("sectors") or []):
        sectors.append({"id": s["id"], "pathway": _txt(s.get("pathway"), 400),
                        "label": _txt(s.get("label") or s.get("pathway"), 300),
                        "colour": n.colour(s.get("colour"), SECTOR_COLOURS[i % len(SECTOR_COLOURS)], "a pathway"),
                        "show": s.get("show", True) is not False,
                        "check_name": _txt(s.get("check_name") or "", 400)})
    smap = {s["id"]: s for s in sectors}
    mems = []
    for m in project.get("memberships") or []:
        if not isinstance(m, dict) or m.get("sector_id") not in smap:
            continue
        g = _txt(m.get("gene"), 100).strip()
        if not g:
            continue
        mems.append({"gene": g, "sector_id": m["sector_id"], "matched_as": m.get("matched_as"),
                     "manual": bool(m.get("manual")), "removed": bool(m.get("removed"))})

    tracks = []
    for t in project.get("tracks") or []:
        cols = []
        for c in t.get("columns") or []:
            if not isinstance(c, dict):
                continue
            pm = _f(c.get("p_max"))
            cols.append({"table_id": c.get("table_id"), "column": _txt(c.get("column"), 300),
                         "label": _txt(c.get("label") or c.get("column"), 200),
                         "p_column": _txt(c.get("p_column") or "", 300), "p_max": pm})
        sc_in = t.get("scale") if isinstance(t.get("scale"), dict) else {}
        kind = n.enum(sc_in.get("kind", "diverging"), ("diverging", "sequential"), "diverging", "A colour scale")
        scale = {"kind": kind,
                 "low": n.colour(sc_in.get("low"), DEFAULT_SCALE["low"], "a ring"),
                 "mid": n.colour(sc_in.get("mid"), DEFAULT_SCALE["mid"], "a ring"),
                 "high": n.colour(sc_in.get("high"), DEFAULT_SCALE["high"], "a ring")}
        for k in ("limit", "min", "max"):
            v = sc_in.get(k, "auto")
            scale[k] = "auto" if v == "auto" or _f(v) is None else _f(v)
        if isinstance(scale["limit"], float) and scale["limit"] <= 0:
            scale["limit"] = "auto"
        rh_default = 0.04 if len(cols) >= 3 else 0.07
        tracks.append({"id": t["id"], "label": _txt(t.get("label"), 200),
                       "kind": n.enum(t.get("kind", "heatmap"), ("heatmap", "bars", "points"), "heatmap", "A ring type"),
                       "columns": cols,
                       "ring_height": n.num(t.get("ring_height", rh_default), 0.01, 0.2, rh_default, "A ring height"),
                       "scale": scale,
                       "na_colour": n.colour(t.get("na_colour"), NA_COLOUR, "missing values"),
                       "cell_border": n.colour(t.get("cell_border", "#FFFFFF"), "#FFFFFF", "cell borders", allow_none=True),
                       "show": t.get("show", True) is not False,
                       "show_legend": t.get("show_legend", True) is not False,
                       "legend_title": _txt(t.get("legend_title", ""), 200),
                       "na_label": _txt(t.get("na_label", ""), 200)})

    links = []
    for li in project.get("links") or []:
        rule = li.get("rule") if isinstance(li.get("rule"), dict) else {}
        kind = rule.get("kind")
        if kind not in ("shared_gene", "co_association", "table"):
            n.warn("A link layer of an unknown kind was skipped.")
            continue
        style_ = n.enum(li.get("style", "ribbon"), ("ribbon", "line"), "ribbon", "A link style")
        w_lo, w_hi, w_def = (0.1, 1.0, 0.6) if style_ == "ribbon" else (0.5, 4.0, 2.0)
        ml = li.get("max_links")
        ml = None if ml is None or _f(ml) is None else max(0, int(_f(ml)))
        links.append({"id": li["id"], "label": _txt(li.get("label"), 200), "show": li.get("show", True) is not False,
                      "rule": rule, "colour": n.colour(li.get("colour"), "#C0392B", "a link layer"),
                      "colour_down": n.colour(li.get("colour_down"), "#2874A6", "a link layer"),
                      "colour_by_column": bool(li.get("colour_by_column")),
                      "alpha": n.num(li.get("alpha", 0.5), 0, 1, 0.5, "Link transparency"),
                      "style": style_, "width": n.num(li.get("width", w_def), w_lo, w_hi, w_def, "Link width"),
                      "max_links": ml, "legend_label": _txt(li.get("legend_label", ""), 200)})

    flt = project.get("filter") if isinstance(project.get("filter"), dict) else None
    ps = project.get("pathway_source") if isinstance(project.get("pathway_source"), dict) else {}
    if isinstance(ps.get("text"), str):
        ptext = _txt(ps["text"], 300).strip()
    else:   # version 1: a whole sentence ("Pathways: Reactome via MSigDB 7.4.")
        ptext = re.sub(r"^\s*pathways\s*:\s*", "", _txt(ps.get("caption") or "", 300), flags=re.I).strip()
    ptext = ptext.rstrip(".").strip()
    source = {"kind": ps.get("kind") if ps.get("kind") in ("msigdbr", "table") else "msigdbr",
              "release": ps.get("release") if ps.get("release") in cg.RELEASE_IDS else None,
              "msigdb_version": _txt(ps.get("msigdb_version") or "", 40) or None,
              "table_id": ps.get("table_id"), "text": ptext}
    bgref = project.get("background") if isinstance(project.get("background"), dict) else None
    pcheck = project.get("pathway_check") if isinstance(project.get("pathway_check"), dict) else None
    out = {"name": _txt(project.get("name"), 200), "tables": tables, "tmap": tmap,
           "genes_table_id": project.get("genes_table_id"), "filter": flt, "background": bgref,
           "pathway_check": pcheck, "pathway_source": source, "sectors": sectors, "smap": smap,
           "memberships": mems, "tracks": tracks, "links": links, "text": text, "style": style}
    return out, n.warnings


# ── Gene filter (§2.4) ──────────────────────────────────────────────────────

def _col_index(table: dict, col: Optional[str]) -> Optional[int]:
    cols = table.get("columns") or []
    return cols.index(col) if col in cols else None


def _cell(table: dict, row: int, j: Optional[int]) -> str:
    if j is None:
        return ""
    r = table["rows"][row]
    return r[j] if j < len(r) else ""


def default_filter(table: dict) -> dict:
    cols = table.get("columns") or []
    low = {c.lower(): c for c in cols}
    if "log2 fc" in low and "p-adj" in low:          # the version-2 Genes table
        return {"enabled": True, "fold_change": {"column": low["log2 fc"], "scale": "log2", "min_abs": 1},
                "p": {"column": low["p-adj"], "max": 0.01}, "max_genes_per_sector": None}
    if "fold change" in low and "p-adj" in low:
        return {"enabled": True, "fold_change": {"column": low["fold change"], "scale": "linear", "min_abs": 2},
                "p": {"column": low["p-adj"], "max": 0.01}, "max_genes_per_sector": None}
    fc = next((low[k] for k in ("log fold change", "log2foldchange", "logfc") if k in low), None)
    p = next((low[k] for k in ("p-adj", "padj", "fdr", "adj.p.val") if k in low), None)
    return {"enabled": False, "fold_change": {"column": fc, "scale": "log2", "min_abs": 1} if fc else None,
            "p": {"column": p, "max": 0.05} if p else None, "max_genes_per_sector": None}


def apply_filter(table: dict, flt: Optional[dict]) -> Tuple[List[bool], List[str]]:
    n = len(table.get("rows") or [])
    warnings: List[str] = []
    if not flt or not flt.get("enabled"):
        return [True] * n, warnings
    keep = [True] * n
    fc = flt.get("fold_change")
    if isinstance(fc, dict) and fc.get("column"):
        j = _col_index(table, fc.get("column"))
        if j is None:
            warnings.append(f"The fold-change column “{_txt(fc.get('column'), 80)}” is not in the gene table.")
        else:
            lo = _f(fc.get("min_abs")) or 0.0
            lin = fc.get("scale", "linear") != "log2"
            for i in range(n):
                v = ci.num(_cell(table, i, j))
                if v is None:
                    keep[i] = False
                    continue
                if lin:
                    v = abs(v) if v < 0 else (1.0 / v if 0 < v < 1 else v)
                else:
                    v = abs(v)
                if v < lo:
                    keep[i] = False
    p = flt.get("p")
    if isinstance(p, dict) and p.get("column"):
        j = _col_index(table, p.get("column"))
        if j is None:
            warnings.append(f"The p column “{_txt(p.get('column'), 80)}” is not in the gene table.")
        else:
            mx = _f(p.get("max"))
            mx = 0.05 if mx is None else mx
            for i in range(n):
                v = ci.num(_cell(table, i, j))
                if v is None or v > mx:
                    keep[i] = False
    return keep, warnings


# ── Scales ──────────────────────────────────────────────────────────────────

def nice_ceiling(m: float) -> float:
    if m is None or not math.isfinite(m) or m <= 0:
        return 1.0
    step = 10 ** math.floor(math.log10(m))
    half = step / 2
    return round(math.ceil(round(m / half, 9)) * half, 12)


_NICE_STEPS = (1.0, 2.0, 2.5, 5.0)


def nice_step(m: float) -> float:
    """The largest step 1 / 2 / 2.5 / 5 × 10^k that is at most m / 3 (m > 0): 3–6 steps per side."""
    best = None
    for k in range(math.floor(math.log10(m)) - 2, math.floor(math.log10(m)) + 2):
        for b in _NICE_STEPS:
            st = b * 10 ** k
            if st <= m / 3 * (1 + 1e-9) and (best is None or st > best):
                best = st
    return best or m / 3


def nice_limit(m: float) -> float:
    """Automatic end of a symmetric (diverging) colour scale: a value the colour bar labels.
    The nearest multiple of nice_step(m) when that is at most 10 % below m (the few values beyond it
    are drawn at the end colour and the bar's end reads "≥ 3"), else the next multiple up:
    3.07 → 3, 0.61 → 0.6, 0.58 → 0.6, 3.7 → 4, 1.9 → 2, 0.45 → 0.5. (Was nice_ceiling: 3.07 → 3.5, whose end
    the bar did not label.)"""
    if m is None or not math.isfinite(m) or m <= 0:
        return 1.0
    st = nice_step(m)
    down = math.floor(round(m / st, 9)) * st
    lim = down if down > 0 and m <= down * 1.1 + 1e-12 else math.ceil(round(m / st, 9)) * st
    return round(lim, 12)


def nice_range(lo: float, hi: float) -> Tuple[float, float]:
    """Automatic ends of a sequential scale, widened to multiples of a nice step so both ends get labels."""
    if hi <= lo:
        return lo, lo + 1.0
    st = nice_step(hi - lo)
    return round(math.floor(round(lo / st, 9)) * st, 12), round(math.ceil(round(hi / st, 9)) * st, 12)


def natural_key(s: str):
    return [(0, int(t), "") if t.isdigit() else (1, 0, t.lower()) for t in re.split(r"(\d+)", s) if t != ""]


# ── Resolve ─────────────────────────────────────────────────────────────────

def _values_for(column: dict, tmap: dict, genes_table: dict, gindex: ci.GeneIndex,
                warnings: List[str]) -> Tuple[List[Optional[float]], List[str]]:
    """Per gene-table row: the value (or None), and the genes of the values table that are not in the
    gene table and have a value in this column."""
    n = len(genes_table["rows"])
    vals: List[Optional[float]] = [None] * n
    t = tmap.get(column.get("table_id"))
    if t is None:
        warnings.append(f"The table for ring “{column.get('label')}” was not found.")
        return vals, []
    j = _col_index(t, column.get("column"))
    if j is None:
        warnings.append(f"The column “{column.get('column')}” is not in “{t['name']}”.")
        return vals, []
    pj = _col_index(t, column.get("p_column")) if column.get("p_column") else None
    pmax = column.get("p_max")

    def read(row):
        v = ci.num(_cell(t, row, j))
        if v is not None and pj is not None and pmax is not None:
            p = ci.num(_cell(t, row, pj))
            if p is not None and p > pmax:
                v = None
        return v
    if t["id"] == genes_table["id"]:
        return [read(i) for i in range(n)], []
    gj = _col_index(t, t.get("gene_column"))
    if gj is None:
        gj = 0
    seen: Dict[int, int] = {}
    unmatched: List[str] = []
    dup: List[str] = []
    for i in range(len(t["rows"])):
        g = _cell(t, i, gj).strip()
        if not g:
            continue
        row, _ = gindex.lookup(g)
        if row is None:
            # only a gene that has a value in this column is worth a note (a blank cell draws nothing)
            if g not in unmatched and ci.num(_cell(t, i, j)) is not None:
                unmatched.append(g)
            continue
        if row in seen:
            dup.append(g)
            continue
        seen[row] = i
        vals[row] = read(i)
    if dup:
        warnings.append(f"“{t['name']}” lists {len(dup)} gene{'s' if len(dup) != 1 else ''} twice; "
                        f"the first row is used: {', '.join(dup[:6])}.")
    return vals, unmatched


def _centre(text: str, n_genes: int, n_pos: int, n_sec: int, release: str, comparison: str = "",
            samples: str = "") -> str:
    """Fill the centre tokens (spec §2.9); a line left empty (whitespace only) is left out."""
    rep = {"{genes}": str(n_genes), "{positions}": str(n_pos), "{pathways}": str(n_sec), "{release}": release,
           "{comparison}": comparison, "{samples}": samples}
    out = re.sub(r"\{(genes|positions|pathways|release|comparison|samples)\}", lambda m: rep[m.group()], text)
    return "\n".join(ln for ln in out.split("\n") if ln.strip())


def _comparison(groups: List[dict]) -> Tuple[str, str]:
    """("Treated vs control", "20 vs 20 samples") from text.groups; "" when not both given."""
    if len(groups) < 2:
        return "", ""
    g1, g2 = groups[0], groups[1]
    comp = f"{g1['name']} vs {g2['name']}" if g1["name"] and g2["name"] else ""
    samples = f"{g1['n']} vs {g2['n']} samples" if g1["n"] is not None and g2["n"] is not None else ""
    return comp, samples


def _pathway_text(source: dict) -> Tuple[str, str]:
    """(pathway source in words as printed, release text for {release} e.g. "MSigDB 7.4").
    "" text = automatic: MSigDB → "Reactome via MSigDB <version>"; table mode → not stated (spec §2.5)."""
    v = source.get("msigdb_version") or (cg.msigdb_version(source["release"]) if source.get("release") else None)
    rel = f"MSigDB {v}" if v else ("MSigDB" if source["kind"] == "msigdbr" else "")
    if source.get("text"):
        return source["text"], rel
    if source["kind"] == "msigdbr":
        return f"Reactome via {rel}", rel
    return "", rel


_GROUP_RE = re.compile(r"([^()|;,]+?)\s+(?:vs\.?|versus)\s+\S", re.I)


def _group_name(gt: dict, tracks: List[dict], groups: Sequence[dict] = ()) -> str:
    """Group 1 of the comparison, for "up in <group>": text.groups[0].name when given, else the first
    group of a "<A> vs <B>" in the gene table's name or in a bracket of a ring label ("KO" from
    "log2 FC (KO vs WT)"), else ""."""
    if groups and groups[0].get("name"):
        return groups[0]["name"]
    cands = [gt.get("name") or ""]
    for t in tracks:
        cands += re.findall(r"\(([^()]*)\)", t.get("label") or "")
    for c in cands:
        m = _GROUP_RE.search(c.strip())
        if m:
            g = m.group(1).strip()
            if 0 < len(g) <= 30:
                return g
    return ""


def _is_greyish(hex_: str) -> bool:
    """A light grey missing-value colour ("light grey" in the figure legend; circosText.ts mirrors this rule)."""
    try:
        r, g, b = (int(hex_[i:i + 2], 16) for i in (1, 3, 5))
    except (TypeError, ValueError):
        return False
    return max(r, g, b) - min(r, g, b) < 24 and min(r, g, b) > 150


def p_note(t: dict) -> str:
    """"only p ≤ 0.05" for a ring whose columns have one p filter ("only significant values" when they differ)."""
    pm = {c["p_max"] for c in t["columns"] if c.get("p_column") and c.get("p_max") is not None}
    if len(pm) == 1:
        return f"only p ≤ {_fmt(next(iter(pm)))}"
    return "only significant values" if pm else ""


def _p_word(col: str) -> str:
    return "adj. p" if re.search(r"adj|fdr|q[- ._]?val|padj", col or "", re.I) else "p"


_LEGACY_CO_LEGEND = re.compile(r"^Co-correlated( with the same score)? \(\|r\| ≥ [0-9.]+\)$")


def _value_symbol(track: Optional[dict]) -> str:
    """"r" for a correlation ring (label says r / rho / correlation / Pearson / Spearman), else "value"."""
    lab = (track or {}).get("label") or ""
    return "r" if re.search(r"\b(r|rho|correlations?|pearson|spearman)\b", lab, re.I) else "value"


def _score_word(track: Optional[dict]) -> bool:
    return bool(re.search(r"\bscores?\b", (track or {}).get("label") or "", re.I))


def _co_target(track: Optional[dict], column: Optional[str]) -> str:
    """"with Score A" / "with the same score" / "in the same column" (spec §2.7)."""
    score = _score_word(track)
    if column:
        return f"with {column}" + (" score" if score and "score" not in column.lower() else "")
    return "with the same score" if score else "in the same column"


def _co_thr(li: dict, track: Optional[dict]) -> str:
    mn = _f(li["rule"].get("min_abs"))
    return f"|{_value_symbol(track)}| ≥ {_fmt(0.5 if mn is None else mn)}"


def _co_auto(li: dict, track: Optional[dict], column: Optional[str]) -> str:
    """Automatic co-association legend, e.g. "Both genes |r| ≥ 0.5 with Score A"."""
    return f"Both genes {_co_thr(li, track)} {_co_target(track, column)}"


def _link_texts(li: dict, positions: List[dict], multi: set, group: str,
                tracks: Sequence[dict] = ()) -> Tuple[List[tuple], str]:
    """Legend entries [(text, colour)] of one link layer and its description for the figure legend,
    a noun phrase read after "<n> ribbons join " (ResolveResponse.links[].text, spec §4.4).
    An empty legend_label means automatic text: "Shared gene, up in Treated" / "Both genes |r| ≥ 0.5 with
    Score A" (spec §2.7)."""
    own = li["legend_label"]
    if li["rule"].get("kind") == "co_association" and _LEGACY_CO_LEGEND.match(own or ""):
        own = ""                       # the old automatic text → the new automatic text
    items = li["items"]
    kind = li["rule"].get("kind")
    if not items:
        return [], ""
    if kind == "shared_gene":
        if li["rule"].get("direction") is None:
            lab = own or li["label"] or "Same gene in two pathways"
            return [(lab, li["colour"])], own or "the same gene in two pathways"
        base = own or "Shared gene"
        inw = f" in {group}" if group else ""
        cols = {i[2] for i in items}
        ent = [(f"{base}, up{inw}", li["colour"])] if li["colour"] in cols else []
        if li["colour_down"] in cols and li["colour_down"] != li["colour"]:
            ent.append((f"{base}, down{inw}", li["colour_down"]))
        what = own or ("the same gene in two pathways, coloured by whether it is up or down in " + group if group
                       else "the same gene in two pathways, coloured by whether it goes up or down")
        return ent or [(base, li["colour"])], what
    if kind == "co_association":
        tr = next((t for t in tracks if t["id"] == li["rule"].get("track_id")), None)
        used = list(dict.fromkeys(i[4] for i in items if i[4]))
        if li.get("colour_by_column"):
            ent = list(dict.fromkeys(((f"{own}: {i[4]}" if own else _co_auto(li, tr, i[4])), i[2]) for i in items))
        elif len(used) == 1:
            ent = [((f"{own}: {used[0]}" if own else _co_auto(li, tr, used[0])), li["colour"])]
        else:
            ent = [(own or _co_auto(li, tr, None), li["colour"])]
        if own:
            ft = own + (f": {', '.join(used)}" if used and len(used) <= 6 else "")
        else:
            ft = f"genes that both have {_co_thr(li, tr)} {_co_target(tr, used[0] if len(used) == 1 else None)}"
        notes = []
        if li["rule"].get("between_sectors_only", True) is not False:
            notes.append("pairs in different pathways only")   # same-pathway pairs are left out (spec §2.7)
            if not own:
                ent = [(f"{t} (different pathways)", c) for t, c in ent]
        if li["rule"].get("endpoint", "first") != "all":
            ends = {positions[i[0]]["row"] for i in items} | {positions[i[1]]["row"] for i in items}
            if ends & multi:
                notes.append("a gene in several pathways is linked from its first one")
        if notes:
            ft += " (" + "; ".join(notes) + ")"
        return ent, ft
    # table: one colour and legend entry per group (first appearance), empty group = the layer's own
    lab = own or li["label"] or "Links"
    groups = list(dict.fromkeys(i[4] for i in items if i[4]))
    ent = []
    if any(not i[4] for i in items):
        ent.append((lab, li["colour"]))
    gcol = {i[4]: i[2] for i in items if i[4]}
    ent += [(g, gcol[g]) for g in groups]
    if own:
        return ent, own
    tname = li.get("table_name") or "Links"
    what = "the gene pairs listed in the Links table" if tname == "Links" else \
        f"the gene pairs listed in the table “{tname}”"
    if groups:
        what += " (coloured by group: " + ", ".join(groups) + ")"
    return ent, what


def _short_label(label: str) -> str:
    """"log2 FC (treated vs control)" → "log2 FC" (a trailing bracket dropped) for the one-line footer."""
    t = re.sub(r"\s*\([^()]*\)\s*$", "", label or "").strip()
    return t or (label or "values")


def _filter_rule(flt: Optional[dict]) -> List[str]:
    """["|FC| ≥ 2", "adj. p ≤ 0.01"]: a log2 threshold is written as the fold change 2^min_abs (spec §2.9)."""
    rule = []
    if isinstance(flt, dict) and flt.get("enabled"):
        fc = flt.get("fold_change")
        if isinstance(fc, dict) and fc.get("column") and _f(fc.get("min_abs")) is not None:
            v = _f(fc["min_abs"])
            if fc.get("scale") == "log2":
                rule.append(f"|FC| ≥ {_fmt3(2 ** min(v, 60.0))}")
            else:
                rule.append(f"|FC| ≥ {_fmt(v)}")
        pp = flt.get("p")
        if isinstance(pp, dict) and pp.get("column"):
            mx = _f(pp.get("max"))
            rule.append(f"{_p_word(pp['column'])} ≤ {_fmt(0.05 if mx is None else mx)}")
    return rule


def _short_footer(shown_tracks: List[dict], flt: Optional[dict], kept: int, total: int,
                  pathway_text: str) -> List[str]:
    """One plain line for the figure, e.g. "Rings (outside in): pathway, gene, log2 FC, Correlation with
    score (Score A/Score B/Score C/Total score). Genes |FC| ≥ 2, adj. p ≤ 0.01 (63 of 96). Pathways:
    Reactome via MSigDB 7.4." The figure legend is written by the UI (circosText.ts). R wraps the line
    between sentences, balanced. No pathway sentence when the pathway text is "" (table mode)."""
    rings = ["pathway", "gene"]
    for t in shown_tracks:
        lab = _short_label(t["label"])
        if len(t["columns"]) > 1:
            lab += " (" + "/".join(c["label"] for c in t["columns"]) + ")"
        rings.append(lab)
    out = ["Rings (outside in): " + ", ".join(rings) + "."]
    rule = _filter_rule(flt)
    if rule:
        out.append("Genes " + ", ".join(rule) + f" ({kept} of {total}).")
    if pathway_text:
        out.append(f"Pathways: {pathway_text.rstrip('.')}.")
    return out


def _alias_warnings(p: dict, gindex: "ci.GeneIndex", by_sector: Dict[str, List[int]], col) -> List[str]:
    """Genes placed in a pathway under one of their other names (gene ↔ pathway rows with matched_as)."""
    labels = {s["id"]: s["label"] for s in p["sectors"]}
    unsure, likely_wrong = [], []
    seen = set()
    for m in p["memberships"]:
        mas = m.get("matched_as")
        if not isinstance(mas, str) or not mas.strip() or m["removed"] or m["manual"]:
            continue
        row, _ = gindex.lookup(m["gene"])
        if row is None or row not in by_sector.get(m["sector_id"], []) or (row, m["sector_id"]) in seen:
            continue
        seen.add((row, m["sector_id"]))
        g = gindex.symbols[row]
        item = (g, _txt(mas, 100).strip(), labels.get(m["sector_id"], ""))
        if col is not None and ci.norm_symbol(g) in col.universe:
            likely_wrong.append(item)
        else:
            unsure.append(item)
    out = []
    for items, wrong in ((likely_wrong, True), (unsure, False)):
        if not items:
            continue
        if len(items) == 1:
            g, a, lab = items[0]
            what = f"{g} is in “{lab}” because the pathway lists {a}, one of {g}'s other names"
        else:
            what = (f"{len(items)} genes are in a pathway under another name: "
                    + ", ".join(f"{g} as {a} (“{lab}”)" for g, a, lab in items[:4])
                    + (" and more" if len(items) > 4 else ""))
        one = len(items) == 1
        if wrong:
            out.append(what + (f". The gene sets list {items[0][0]} under its own name elsewhere, so this is probably "
                               "a different gene" if one else
                               ". The gene sets list these genes under their own names elsewhere, so these are "
                               "probably different genes")
                       + f". Press Fetch genes under Pathways, or remove {'it' if one else 'them'} in the "
                         "gene ↔ pathway table.")
        else:
            out.append(what + f"; check {'it' if one else 'them'} in the gene ↔ pathway table.")
    return out


# the neutral note for other symbols shared by more than one gene (same sentence as Fill from files)
ignored_sentence = ci.ignored_sentence


def resolve(project: Any, need_layout: bool = False) -> dict:
    """ResolveResponse (ok=True) and, with need_layout, the "layout" for R.
    Raises LayoutError for bad_request / too_large / nothing_to_draw / too_many_genes."""
    p, warnings = normalise(project)
    tmap = p["tmap"]
    gt = tmap.get(p["genes_table_id"])
    summary: Dict[str, Any] = {"ok": True, "genes_total": 0, "genes_kept": 0, "genes_on_ring": 0, "positions": 0,
                               "sectors": [], "tracks": [], "links": [], "group": "", "pathway_text": "",
                               "warnings": warnings, "info": [], "alias_rows": [], "footer": "", "centre": ""}
    if gt is None:
        raise LayoutError("No genes to draw. Check the gene filter and the pathways.", "nothing_to_draw")
    gindex = ci.GeneIndex.from_table(gt)
    n_rows = len(gt["rows"])
    flt = p["filter"] if p["filter"] is not None else default_filter(gt)
    kept, fw = apply_filter(gt, flt)
    warnings.extend(fw)
    summary["genes_total"] = n_rows
    summary["genes_kept"] = sum(kept)
    if gindex.ignored:
        summary["info"].append(ignored_sentence(gindex.ignored))

    # the panel's genes (background), to tell whether a close match is the only candidate
    panel_keys: List[str] = []
    bgr = p["background"]
    if bgr and tmap.get(bgr.get("table_id")):
        bt = tmap[bgr["table_id"]]
        bj = _col_index(bt, bgr.get("column")) if bgr.get("column") else None
        if bj is None:
            bj = _col_index(bt, bt.get("gene_column"))
        bj = 0 if bj is None else bj
        panel_keys = list(dict.fromkeys(k for k in (ci.norm_symbol(_cell(bt, i, bj)) for i in range(len(bt["rows"])))
                                        if k))

    # track values per gene row (all tracks, shown or not; used for order / links too)
    track_vals: Dict[str, List[List[Optional[float]]]] = {}
    track_unmatched: Dict[str, List[List[str]]] = {}
    for t in p["tracks"]:
        vs, um = [], []
        for c in t["columns"]:
            v, u = _values_for(c, tmap, gt, gindex, warnings)
            vs.append(v)
            um.append(u)
        track_vals[t["id"]] = vs
        track_unmatched[t["id"]] = um

    def col_values(ref: Optional[dict]) -> Optional[List[Optional[float]]]:
        if isinstance(ref, dict) and ref.get("track_id") in track_vals:
            vs = track_vals[ref["track_id"]]
            ci_ = int(_f(ref.get("column_index")) or 0)
            return vs[ci_] if 0 <= ci_ < len(vs) else None
        if p["tracks"] and track_vals[p["tracks"][0]["id"]]:
            return track_vals[p["tracks"][0]["id"]][0]
        return None

    style = p["style"]
    order_vals = col_values(style["gene_order_by"])

    # positions per shown sector
    shown = [s for s in p["sectors"] if s["show"]]
    by_sector: Dict[str, List[int]] = {s["id"]: [] for s in shown}
    not_found: List[str] = []
    alias_hits: List[Tuple[int, str, str]] = []
    for m in p["memberships"]:
        if m["removed"] or m["sector_id"] not in by_sector:
            continue
        row, matched_as = gindex.lookup(m["gene"])
        if row is not None and matched_as:
            alias_hits.append((row, m["sector_id"], matched_as))
        if row is None:
            if m["gene"] not in not_found:
                not_found.append(m["gene"])
            continue
        if not kept[row] or row in by_sector[m["sector_id"]]:
            continue
        by_sector[m["sector_id"]].append(row)
    if not_found:
        warnings.append(f"{len(not_found)} gene{'s' if len(not_found) != 1 else ''} in the gene ↔ pathway table "
                        f"{'are' if len(not_found) != 1 else 'is'} not in the gene table: {', '.join(not_found[:8])}"
                        f"{' and more' if len(not_found) > 8 else ''}.")
    mgs = flt.get("max_genes_per_sector") if isinstance(flt, dict) else None
    mgs = int(_f(mgs)) if _f(mgs) is not None and _f(mgs) >= 1 else None

    def ordered(rows: List[int]) -> List[int]:
        if mgs is not None and len(rows) > mgs:
            if order_vals is not None:
                rank = sorted(rows, key=lambda r: (-(abs(order_vals[r]) if order_vals[r] is not None else -1),
                                                   natural_key(gindex.symbols[r])))
            else:
                rank = list(rows)
            keep_ = set(rank[:mgs])
            rows = [r for r in rows if r in keep_]
        if style["gene_order"] == "name":
            return sorted(rows, key=lambda r: natural_key(gindex.symbols[r]))
        if style["gene_order"] == "value" and order_vals is not None:
            sign = -1 if style["gene_order_desc"] else 1
            have = [r for r in rows if order_vals[r] is not None]
            nav = [r for r in rows if order_vals[r] is None]
            have.sort(key=lambda r: (sign * order_vals[r], natural_key(gindex.symbols[r])))
            nav.sort(key=lambda r: natural_key(gindex.symbols[r]))
            return have + nav
        return rows

    positions: List[dict] = []
    sector_out = []
    for s in shown:
        rows = ordered(by_sector[s["id"]])
        by_sector[s["id"]] = rows
        for k, r in enumerate(rows):
            positions.append({"sector": s["id"], "x": k + 1, "row": r, "gene": gindex.symbols[r]})
    shown_nonempty = [s for s in shown if by_sector[s["id"]]]
    empty = [s["label"] for s in shown if not by_sector[s["id"]]]
    if empty:
        warnings.append(f"{len(empty)} pathway{'s have' if len(empty) != 1 else ' has'} no genes on the ring and "
                        f"{'are' if len(empty) != 1 else 'is'} left out: {', '.join(empty[:5])}.")
    n_pos = len(positions)
    rows_on_ring = list(dict.fromkeys(pp["row"] for pp in positions))
    # rows written with another symbol (e.g. a Pathways-table row "CED | …" for TGFB1), genes on the ring only
    seen_alias = set()
    for row, sid, mas in alias_hits:
        if row in by_sector.get(sid, []) and (row, sid) not in seen_alias:
            seen_alias.add((row, sid))
            summary["alias_rows"].append({"gene": gindex.symbols[row], "as": _txt(mas, 100).strip(), "sector_id": sid})
    summary["positions"] = n_pos
    summary["genes_on_ring"] = len(rows_on_ring)

    # sector summaries
    ctx = None
    col = None
    src = p["pathway_source"]
    try:
        if src["kind"] == "msigdbr" and src.get("release"):
            col = cg.load(src["release"])
        elif src["kind"] == "table" and tmap.get(src.get("table_id")):
            col = cg.collection_from_table(tmap[src["table_id"]])
    except cg.GeneSetError:
        col = None
    bg = p["background"]
    bg_arg = None
    if bg and tmap.get(bg.get("table_id")):
        bg_arg = {"table": tmap[bg["table_id"]], "column": bg.get("column")}
    if col is not None and bg_arg is not None:
        ctx = cg.GeneContext(gt, None, bg_arg)
    check_rows = _check_table(p)
    for s in p["sectors"]:
        rows = by_sector.get(s["id"], [])
        rec = {"id": s["id"], "label": s["label"], "n_genes": len(rows),
               "genes": [gindex.symbols[r] for r in rows], "set_size": None, "in_background": None, "check": None}
        if col is not None:
            real = col.resolve_name(s["pathway"])
            if real is not None:
                rec["set_size"] = len(col.norm[real])
                if ctx is not None:
                    rec["in_background"] = ctx.in_background(col.norm[real], col.universe)
        if check_rows is not None:
            hit = None
            for cand in (s.get("check_name"), s["label"], s["pathway"]):
                if cand and cg.abbr_key(cand) in check_rows:
                    hit = check_rows[cg.abbr_key(cand)]
                    break
            if hit:
                rec["check"] = {"name": hit[0], "modulated": hit[1], "total": hit[2],
                                "same": len(rows) == hit[1]}
        sector_out.append(rec)
    summary["sectors"] = sector_out
    warnings.extend(_alias_warnings(p, gindex, by_sector, col))

    # tracks
    shown_tracks = [t for t in p["tracks"] if t["show"] and t["columns"]]
    tr_out = []
    layout_tracks = []
    ring_no = {t["id"]: i + 3 for i, t in enumerate(shown_tracks)}
    for t in p["tracks"]:
        cols_sum = []
        lay_cols = []
        allv = []
        for j, c in enumerate(t["columns"]):
            v = track_vals[t["id"]][j]
            on = [v[r] for r in rows_on_ring if v[r] is not None]
            allv += on
            um = track_unmatched[t["id"]][j]
            sug = gindex.suggestions(um) if um else {}
            sure = [g for g, sg in sug.items() if _only_panel_match(g, sg, panel_keys)]
            cols_sum.append({"label": c["label"], "n_values": len(on),
                             "range": [min(on), max(on)] if on else None, "unmatched": um, "suggest": sug,
                             "suggest_sure": sure})
            lay_cols.append({"label": c["label"], "values": [v[pp["row"]] for pp in positions]})
            if track_unmatched[t["id"]][j] and t["show"]:
                tn = tmap.get(c.get("table_id"), {}).get("name", "")
                msg = ci.genes_not_found_sentence(um, tn, sug, sure)
                if msg not in warnings:
                    warnings.append(msg)
        sc = t["scale"]
        if sc["kind"] == "diverging":
            lim = sc["limit"] if sc["limit"] != "auto" else nice_limit(max((abs(x) for x in allv), default=0.0))
            scale = {"kind": "diverging", "breaks": [-lim, 0.0, lim], "colours": [sc["low"], sc["mid"], sc["high"]],
                     "lo": -lim, "hi": lim}
        else:
            if allv and sc["min"] == "auto" and sc["max"] == "auto":
                lo, hi = nice_range(min(allv), max(allv))
            else:
                lo = sc["min"] if sc["min"] != "auto" else (min(allv) if allv else 0.0)
                hi = sc["max"] if sc["max"] != "auto" else (max(allv) if allv else 1.0)
            if hi <= lo:
                hi = lo + 1.0
            scale = {"kind": "sequential", "breaks": [lo, hi], "colours": [sc["low"], sc["high"]], "lo": lo, "hi": hi}
        # values beyond an end are drawn at the end colour; the colour bar marks that end "≥ x" / "≤ −x"
        scale["over_hi"] = any(x > scale["hi"] + 1e-12 for x in allv)
        scale["over_lo"] = any(x < scale["lo"] - 1e-12 for x in allv)
        layout_tracks.append(dict(t, scale_r=scale, columns_r=lay_cols))
        # the scale as drawn (ends after "auto"), for the figure legend; null when the ring has no values
        drawn = {k: scale[k] for k in ("kind", "lo", "hi", "over_lo", "over_hi")} if allv else None
        tr_out.append({"id": t["id"], "ring": ring_no.get(t["id"]), "scale": drawn, "columns": cols_sum})
    summary["tracks"] = tr_out

    # links
    pos_of_row: Dict[int, List[int]] = {}
    for i, pp in enumerate(positions):
        pos_of_row.setdefault(pp["row"], []).append(i)
    links_out, lay_links = [], []
    for li in p["links"]:
        items, dropped, lw = _links(li, positions, pos_of_row, rows_on_ring, track_vals, col_values, gindex, tmap,
                                    p["tracks"])
        warnings.extend(w for w in lw if w not in warnings)
        tname = tmap.get(li["rule"].get("table_id"), {}).get("name", "") if li["rule"].get("kind") == "table" else ""
        lay_links.append(dict(li, items=items, n_dropped=dropped, table_name=tname))

    # text: the short footer drawn on the figure, the centre, and the facts the UI's figure legend needs
    # (ring numbers and scales above, link legends and descriptions, group, pathway text; spec §4.4)
    pathway_text, rel_txt = _pathway_text(src)
    comparison, samples = _comparison(p["text"]["groups"])
    centre = _centre(p["text"]["centre"], len(rows_on_ring), n_pos, len(shown_nonempty), rel_txt, comparison,
                     samples)
    group = _group_name(gt, p["tracks"], p["text"]["groups"])
    multi = {pp["row"] for pp in positions if len(pos_of_row[pp["row"]]) > 1}
    for li in lay_links:
        ent, ft = _link_texts(li, positions, multi, group, p["tracks"]) if li["show"] else ([], "")
        li["legend_entries"] = ent
        links_out.append({"id": li["id"], "n": len(li["items"]), "n_dropped": li["n_dropped"],
                          "legend": [{"label": t, "colour": c} for t, c in ent], "text": ft})
    summary["links"] = links_out
    summary["group"] = group
    summary["pathway_text"] = pathway_text
    footer_parts = _short_footer(shown_tracks, flt, summary["genes_kept"], n_rows, pathway_text)
    summary["footer"] = " ".join(footer_parts)
    auto_footer = summary["footer"]
    summary["centre"] = centre

    if not shown or n_pos == 0:
        raise LayoutError("No genes to draw. Check the gene filter and the pathways.", "nothing_to_draw")
    if n_pos > MAX_POSITIONS:
        raise LayoutError(f"Too many genes for one circle ({n_pos}). Show fewer pathways or use a stricter filter.",
                          "too_many_genes")
    if n_pos > WARN_POSITIONS:
        warnings.append("Gene names will be small with this many genes. Show fewer pathways or use a stricter filter.")
    longest = max((len(pp["gene"]) for pp in positions), default=0)
    est = estimate_gene_pt(style, n_pos, len(shown_nonempty), longest)
    if est < 5:
        warnings.append(f"Gene names will be about {est:.1f} pt. Use a larger figure or fewer genes.")

    if need_layout:
        summary["layout"] = {
            "style": style,
            "title": p["text"]["title"], "show_title": p["text"]["show_title"], "centre": centre,
            "footer": auto_footer if p["text"]["footer_auto"] else p["text"]["footer"],
            # the automatic footer wraps between sentences where it can
            "footer_parts": footer_parts if p["text"]["footer_auto"] else None,
            "show_gene_counts": p["text"]["show_gene_counts"],
            "sectors": [{"id": s["id"], "label": s["label"], "colour": s["colour"], "n": len(by_sector[s["id"]])}
                        for s in shown_nonempty],
            "positions": positions,
            "tracks": [t for t in layout_tracks if t["show"] and t["columns"]],
            "ring_no": ring_no,
            "links": [li for li in lay_links if li["show"]],
            "name": p["name"],
        }
    return summary


def estimate_gene_pt(style: dict, n_pos: int, n_sec: int, longest: int = 8) -> float:
    """Gene-label size the figure will use (mirrors the R fit in circos_plot): the
    labels sit at the inner edge of the gene ring, r_lab = 0.984 − arc − (label + 0.06 in) / r,
    and must fit 0.9 × the arc per gene there. `longest` = characters of the longest name."""
    if n_pos <= 0:
        return style["font"]["gene"]
    fs = min(1.0, style["width_in"] / 12, style["height_in"] / 10) if style.get("scale_text", True) else 1.0
    f = {k: max(min(5.0, v), v * fs) for k, v in style["font"].items()}
    legend_w = 0.0
    if style["legend"] == "right":
        legend_w = min(4.5, 0.30 * style["width_in"], max(1.4, 0.0105 * f["legend"] * 36 + 0.6))
    h = style["height_in"] - (f["title"] * 2.4 + f["footer"] * 4.2) / 72 - 0.15
    w = style["width_in"] - legend_w
    # pathway labels (≈3 lines + count) take the outer margin
    radius = max(0.3, (min(h, w) / 2 - 4 * f["sector"] * 1.22 / 72 - 0.07) / 1.02)
    deg = max(0.1, (360 - style["gap_deg"] * n_sec) / n_pos)
    sec_h = style["sector_ring_height"]

    def slack(g: float) -> float:
        label_w = 0.62 * g / 72 * max(1, longest)
        r_lab = 0.984 - sec_h - (label_w + 0.06) / radius
        return 0.9 * 2 * math.pi * max(0.02, r_lab) * radius * deg / 360 * 72 - g
    g_max = f["gene"]
    if slack(g_max) >= 0:
        return g_max
    lo, hi = 0.5, g_max
    for _ in range(30):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if slack(mid) >= 0 else (lo, mid)
    return lo


def _only_panel_match(missing: str, suggestion: str, panel_keys: Sequence[str]) -> bool:
    """True when the panel (background genes) has exactly one gene that is a close match for `missing`
    (same rule as GeneIndex.suggest) and it is the suggested gene — e.g. NOTCH → NOTCH1 when the
    panel has no NOTCH2."""
    if not panel_keys:
        return False
    k = ci.norm_symbol(missing)
    hits = [q for q in panel_keys if q != k and 1 <= abs(len(q) - len(k)) <= 2
            and (q.startswith(k) or k.startswith(q)) and min(len(q), len(k)) >= 3]
    return len(hits) == 1 and hits[0] == ci.norm_symbol(suggestion)


def _check_table(p: dict) -> Optional[Dict[str, Tuple[str, int, int]]]:
    ref = p.get("pathway_check")
    if not ref:
        return None
    t = p["tmap"].get(ref.get("table_id"))
    if t is None:
        return None
    nj, mj, uj, tj = (_col_index(t, ref.get(k) or None)
                      for k in ("name_column", "modulated_column", "unaffected_column", "total_column"))
    if nj is None or mj is None:
        return None
    out = {}
    for i in range(len(t["rows"])):
        nm = _cell(t, i, nj).strip()
        m = ci.num(_cell(t, i, mj))
        if not nm or m is None:
            continue
        tot = ci.num(_cell(t, i, tj)) if tj is not None else None
        if tot is None:          # v1: total = unaffected + modulated
            u = ci.num(_cell(t, i, uj)) if uj is not None else None
            tot = m + (u or 0)
        out.setdefault(cg.abbr_key(nm), (nm, int(m), int(tot)))
    return out


def _links(li: dict, positions: List[dict], pos_of_row: Dict[int, List[int]], rows_on_ring: List[int],
           track_vals: dict, col_values, gindex: ci.GeneIndex, tmap: dict, tracks: List[dict]):
    """[(pos_a, pos_b, colour, strength, column label or None)], n_dropped, warnings."""
    rule = li["rule"]
    kind = rule.get("kind")
    items: List[Tuple[int, int, str, float]] = []
    warnings: List[str] = []
    strongest = False
    if kind == "shared_gene":
        dirv = col_values(rule.get("direction"))
        chain = rule.get("pairs") == "chain"
        for r in rows_on_ring:
            ps = pos_of_row[r]
            secs = {positions[i]["sector"] for i in ps}
            if len(secs) < 2:
                continue
            v = dirv[r] if dirv is not None else None
            colr = li["colour_down"] if (v is not None and v < 0) else li["colour"]
            pairs = list(zip(ps, ps[1:])) if chain else list(itertools.combinations(ps, 2))
            for a, b in pairs:
                if positions[a]["sector"] != positions[b]["sector"]:
                    items.append((a, b, colr, abs(v) if v is not None else 0.0, None))
    elif kind == "co_association":
        strongest = True
        vs = track_vals.get(rule.get("track_id"))
        if vs is None:
            warnings.append(f"The ring for link layer “{li['label']}” was not found.")
            vs = []
        cols = rule.get("columns", "all")
        idxs = list(range(len(vs))) if cols == "all" or not isinstance(cols, list) else \
            [int(c) for c in cols if isinstance(c, (int, float)) and 0 <= int(c) < len(vs)]
        mn = _f(rule.get("min_abs"))
        mn = 0.5 if mn is None else mn
        same_sign = bool(rule.get("same_sign"))
        between = rule.get("between_sectors_only", True) is not False
        first = rule.get("endpoint", "first") != "all"
        tr = next((t for t in tracks if t["id"] == rule.get("track_id")), None)
        labels = [c["label"] for c in tr["columns"]] if tr else []
        for k, c in enumerate(idxs):
            v = vs[c]
            clab = labels[c] if c < len(labels) else f"column {c + 1}"
            colr = LINK_COLUMN_COLOURS[k % len(LINK_COLUMN_COLOURS)] if li["colour_by_column"] else li["colour"]
            g = [r for r in rows_on_ring if v[r] is not None and abs(v[r]) >= mn]
            for ra, rb in itertools.combinations(g, 2):
                if same_sign and (v[ra] > 0) != (v[rb] > 0):
                    continue
                pa = pos_of_row[ra][:1] if first else pos_of_row[ra]
                pb = pos_of_row[rb][:1] if first else pos_of_row[rb]
                for a in pa:
                    for b in pb:
                        if between and positions[a]["sector"] == positions[b]["sector"]:
                            continue
                        items.append((a, b, colr, min(abs(v[ra]), abs(v[rb])), clab))
    elif kind == "table":
        t = tmap.get(rule.get("table_id"))
        if t is None:
            warnings.append(f"The table for link layer “{li['label']}” was not found.")
        else:
            fj = _col_index(t, t.get("gene_column"))
            tj = _col_index(t, t.get("second_column"))
            gj = _col_index(t, rule.get("group_column")) if rule.get("group_column") else None
            # one colour per group, in first-appearance order over the whole table (stable when the filter
            # changes): the layer colour first, then the link palette without it and without the
            # co-correlation teal, so a group is never mistaken for that layer (spec §2.7)
            gcol: Dict[str, str] = {}
            if gj is not None:
                skip = {li["colour"].upper(), LINK_TEAL.upper()}
                pal = [li["colour"]] + [c for c in LINK_COLUMN_COLOURS if c.upper() not in skip]
                for i in range(len(t["rows"])):
                    g = _cell(t, i, gj).strip()
                    if g and g not in gcol:
                        gcol[g] = pal[len(gcol) % len(pal)]
            off = 0
            if fj is not None and tj is not None:
                for i in range(len(t["rows"])):
                    ra, _ = gindex.lookup(_cell(t, i, fj))
                    rb, _ = gindex.lookup(_cell(t, i, tj))
                    if ra is None or rb is None or ra not in pos_of_row or rb not in pos_of_row or ra == rb:
                        if _cell(t, i, fj).strip() or _cell(t, i, tj).strip():
                            off += 1
                        continue
                    g = _cell(t, i, gj).strip() if gj is not None else ""
                    items.append((pos_of_row[ra][0], pos_of_row[rb][0], gcol.get(g, li["colour"]), 0.0, g or None))
            if off:
                warnings.append(f"{off} link{'s' if off != 1 else ''} in “{t['name']}” "
                                f"{'have' if off != 1 else 'has'} a gene that is not on the ring.")
    dropped = 0
    mx = li["max_links"]
    hard = mx is None or mx > MAX_LINKS_PER_LAYER
    if hard:
        mx = MAX_LINKS_PER_LAYER
    if len(items) > mx:
        dropped = len(items) - mx
        if strongest or hard:
            order = sorted(range(len(items)), key=lambda i: (-items[i][3], i))[:mx]
            items = [items[i] for i in sorted(order)]
        else:
            items = items[:mx]
        if hard and li.get("show", True):
            warnings.append(f"Only the {MAX_LINKS_PER_LAYER:,} strongest links of “{li['label']}” are drawn "
                            f"(of {len(items) + dropped:,}); more would take too long to draw.")
    return items, dropped, warnings
