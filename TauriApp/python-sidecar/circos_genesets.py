"""Circos plot tool — Reactome gene sets from msigdbr (current or an archived release).

Releases (spec §4.3): "current" = the installed msigdbr + msigdbrdata; the
others are msigdbr releases from the CRAN archive whose MSigDB data is read
from R/sysdata.rda ONLY — the old package is never installed, no package
code is kept, the file's SHA-256 is pinned, R does the download and the URLs
are constants (never taken from a request).

Each release is cached as <app_data_dir>/circos/genesets/reactome-<release>.tsv
(+ .json meta) and loaded once per engine session.

Also here: pathway-name keys (UK/US spelling, abbreviations), matching,
search and gene ↔ pathway memberships (alias-aware via circos_import.GeneIndex).
"""

from __future__ import annotations

import datetime as _dt
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import threading
import time
import uuid
from typing import Any, Dict, List, Optional, Sequence, Tuple

import circos_import as ci

CRAN_ARCHIVE_URLS = (
    "https://cloud.r-project.org/src/contrib/Archive/msigdbr/msigdbr_{v}.tar.gz",
    "https://cran.r-project.org/src/contrib/Archive/msigdbr/msigdbr_{v}.tar.gz",
)
SYSDATA_MEMBER = "msigdbr/R/sysdata.rda"
MAX_TARBALL = 25 * 1024 * 1024
MAX_SYSDATA = 30 * 1024 * 1024
MAX_UNPACKED = 200 * 1024 * 1024
MUST_HAVE = "REACTOME_EXTRACELLULAR_MATRIX_ORGANIZATION"
MIN_PATHWAYS = 1000

# id, label, msigdb version, year, download MB (≈ tarball), recommended, note, pinned SHA-256 of R/sysdata.rda
RELEASES: List[Dict[str, Any]] = [
    {"id": "current", "msigdb": None, "year": None, "mb": 50, "recommended": False,
     "note": "The newest gene sets, from the R packages msigdbr and msigdbrdata.", "sha256": None, "tar_mb": None},
    {"id": "7.4.1", "msigdb": "7.4", "year": 2021, "mb": 6, "recommended": True,
     "label": "Reactome \u00b7 MSigDB 7.4 (2021)",
     "note": "An older release some analysis tools still use.",
     "sha256": "e352a7e471bce0eb211bc9017198a7f35555680358b3c12baee82771a5e20e3e", "tar_mb": 6.0},
    {"id": "7.5.1", "msigdb": "7.5.1", "year": 2022, "mb": 6, "recommended": False,
     "label": "Reactome \u00b7 MSigDB 7.5.1 (2022)", "note": "Archived release from 2022.",
     "sha256": "0782ced6bcddb50dbcc3c6052a25a0938b2e4e3fb7c06a149b9fd348980046b0", "tar_mb": 6.2},
    {"id": "7.2.1", "msigdb": "7.2", "year": 2020, "mb": 7, "recommended": False,
     "label": "Reactome \u00b7 MSigDB 7.2 (2020)", "note": "Archived release from 2020.",
     "sha256": "d3cdf1c056989406a01802fcb82b10c003f6c819b2e98b2a611c2695114bf141", "tar_mb": 6.6},
    {"id": "7.0.1", "msigdb": "7.0", "year": 2019, "mb": 5, "recommended": False,
     "label": "Reactome \u00b7 MSigDB 7.0 (2019)", "note": "Archived release from 2019.",
     "sha256": "028150d46d3d07af77a3c43b1d0677e25ae1caa7a8f23555fd7ca539f8d28a9b", "tar_mb": 4.6},
]
RELEASE_IDS = tuple(r["id"] for r in RELEASES)
_REL = {r["id"]: r for r in RELEASES}


class GeneSetError(Exception):
    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.code = code


NOT_READY = "These gene sets are not on this computer yet."
MSG_OFFLINE_ARCHIVE = "Couldn't download the gene sets. Check the internet connection and try again."
MSG_OFFLINE_CURRENT = "Couldn't download the pathway data. Check the internet connection and try again."
MSG_BAD_DOWNLOAD = "The downloaded file was not the expected one, so it was not used."
MSG_MISSING_PKG = "MSigDB's current release needs the R packages msigdbr and msigdbrdata."


# ── Names and keys (pure) ───────────────────────────────────────────────────

_SPELL = [("ORGANISATION", "ORGANIZATION"), ("ISATION", "IZATION"), ("SIGNALLING", "SIGNALING"),
          ("FIBRE", "FIBER"), ("HAEM", "HEM"), ("TUMOUR", "TUMOR"), ("BEHAVIOUR", "BEHAVIOR"),
          ("CENTRE", "CENTER"), ("COLOUR", "COLOR"), ("DEFENCE", "DEFENSE"), ("OESTR", "ESTR"),
          ("ANAEM", "ANEM"), ("LEUKAEM", "LEUKEM"), ("PAEDIA", "PEDIA")]
ABBREVIATIONS = {
    "REGULATIONOFIGFTRANSPORTANDUPTAKEBYIGFBPS":
        "REGULATIONOFINSULINLIKEGROWTHFACTORIGFTRANSPORTANDUPTAKEBYINSULINLIKEGROWTHFACTORBINDINGPROTEINSIGFBPS",
    "NUCLEOTIDEBINDINGDOMAINNLRSIGNALINGPATHWAYS":
        "NUCLEOTIDEBINDINGDOMAINLEUCINERICHREPEATCONTAININGRECEPTORNLRSIGNALINGPATHWAYS",
    # short names some analysis tools print for long Reactome names (kept in step with circosModel.ts)
    "TLR9CASCADE": "TOLLLIKERECEPTOR9TLR9CASCADE",
    "ESCRT": "ENDOSOMALSORTINGCOMPLEXREQUIREDFORTRANSPORTESCRT",
    "TCACYCLE": "CITRICACIDCYCLETCACYCLE",
}


def key(s: Any) -> str:
    t = ci.clean_text(s).upper().strip()
    for p in ("REACTOME_", "REACTOME "):
        if t.startswith(p):
            t = t[len(p):]
    for a, b in _SPELL:
        t = t.replace(a, b)
    return re.sub(r"[^A-Z0-9]", "", t)


def abbr_key(s: Any) -> str:
    k = key(s)
    return ABBREVIATIONS.get(k, k)


def _words(s: str) -> set:
    return {w for w in (key(x) for x in re.split(r"[\s_\-/,()]+", ci.clean_text(s))) if len(w) > 2}


_PLAIN_WORDS = {"OF", "BY", "AND", "THE", "IN", "TO", "ON", "FOR", "A", "AN", "WITH", "FROM", "VIA", "INTO", "AT",
                "AS", "OR", "NOT", "CELL", "CELLS", "TYPE", "LIKE", "ROLE", "GENE", "GENES", "LOSS", "GAIN", "FREE",
                "LATE", "EARLY", "BASE", "HOST", "SIDE", "CORE", "ACID", "ACIDS", "IRON", "ZINC", "HEME", "BILE",
                "DNA", "RNA"}


def readable_from_gs_name(gs_name: str) -> str:
    """REACTOME_INTERLEUKIN_10_SIGNALING -> "Interleukin 10 signaling" (releases without descriptions).
    Short words that are not plain English and words with digits keep their capitals."""
    words = re.sub(r"^REACTOME_", "", gs_name).split("_")
    out = []
    for i, w in enumerate(words):
        if not w:
            continue
        keep = (any(ch.isdigit() for ch in w) or (len(w) <= 4 and w.upper() not in _PLAIN_WORDS)
                or w.upper() in ("DNA", "RNA"))
        out.append(w if keep else w.lower())
    t = " ".join(out)
    return t[:1].upper() + t[1:]


# ── Pathway collections ─────────────────────────────────────────────────────

class Collection:
    """Gene sets of one release (or one imported gene-set table)."""

    def __init__(self, items: List[Tuple[str, str, List[str]]], meta: Optional[dict] = None):
        self.meta = meta or {}
        self.pathways: List[str] = []
        self.names: Dict[str, str] = {}
        self.genes: Dict[str, List[str]] = {}
        self.norm: Dict[str, Tuple[str, ...]] = {}
        self.keys: Dict[str, str] = {}
        self.name_keys: Dict[str, str] = {}
        self.search_text: Dict[str, str] = {}
        self.by_key: Dict[str, List[str]] = {}
        for pw, name, genes in items:
            pw = ci.clean_text(pw).strip()
            if not pw:
                continue
            if pw in self.genes:
                seen = set(self.norm[pw])
                extra = [g for g in genes if ci.norm_symbol(g) and ci.norm_symbol(g) not in seen]
                self.genes[pw] += extra
                self.norm[pw] = tuple(dict.fromkeys(list(self.norm[pw]) + [ci.norm_symbol(g) for g in extra]))
                continue
            self.pathways.append(pw)
            self.names[pw] = ci.clean_text(name).strip() or pw
            uniq = list(dict.fromkeys(g.strip() for g in genes if g and g.strip()))
            self.genes[pw] = uniq
            self.norm[pw] = tuple(dict.fromkeys(ci.norm_symbol(g) for g in uniq if ci.norm_symbol(g)))
            self.keys[pw] = key(pw)
            self.name_keys[pw] = key(self.names[pw])
            self.search_text[pw] = self.name_keys[pw] + "|" + self.keys[pw]
            for k in {self.keys[pw], self.name_keys[pw]}:
                self.by_key.setdefault(k, []).append(pw)

    def __len__(self) -> int:
        return len(self.pathways)

    def has(self, pw: str) -> bool:
        return pw in self.genes

    @property
    def universe(self) -> frozenset:
        """Every gene symbol of every set (normalised). A gene whose own symbol is here is
        matched by that symbol only, never by one of its other names (spec §2.3)."""
        u = getattr(self, "_universe", None)
        if u is None:
            u = frozenset(g for gs in self.norm.values() for g in gs)
            self._universe = u
        return u

    def resolve_name(self, pw: str) -> Optional[str]:
        """A pathway id as given, or matched exactly / by key (for saved projects)."""
        if pw in self.genes:
            return pw
        m = match_one(self, pw)
        return m[0] if m[1] in ("exact", "spelling", "abbreviation") else None


def collection_from_table(table: dict) -> Collection:
    cols = table.get("columns") or []
    gc = table.get("gene_column") if table.get("gene_column") in cols else (cols[0] if cols else None)
    pc = table.get("second_column") if table.get("second_column") in cols else (cols[1] if len(cols) > 1 else None)
    if gc is None or pc is None:
        return Collection([])
    gi, pi = cols.index(gc), cols.index(pc)
    sets: Dict[str, List[str]] = {}
    for r in table.get("rows") or []:
        g = (r[gi] if gi < len(r) else "").strip()
        p = (r[pi] if pi < len(r) else "").strip()
        if g and p:
            sets.setdefault(p, []).append(g)
    return Collection([(p, p, gs) for p, gs in sets.items()], {"source": "table", "name": table.get("name", "")})


# ── Cache ───────────────────────────────────────────────────────────────────

_LOADED: Dict[str, Collection] = {}
_LOAD_LOCK = threading.Lock()
_CURRENT_CHECKED: Dict[str, Any] = {}


def data_dir() -> str:
    import r_settings
    return r_settings.app_data_dir()


def cache_dir() -> str:
    d = os.path.join(data_dir(), "circos", "genesets")
    os.makedirs(d, exist_ok=True)
    return d


def cache_paths(release: str) -> Tuple[str, str]:
    if release not in _REL:
        raise GeneSetError("Unknown gene-set release.", "bad_request")
    base = os.path.join(cache_dir(), f"reactome-{release}")
    return base + ".tsv", base + ".json"


def read_meta(release: str) -> Optional[dict]:
    tsv, js = cache_paths(release)
    if not (os.path.isfile(tsv) and os.path.isfile(js)):
        return None
    try:
        with open(js, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return None


def parse_tsv(text: str) -> List[Tuple[str, str, List[str]]]:
    lines = text.splitlines()
    if not lines:
        return []
    head = lines[0].split("\t")
    try:
        ip, iname, ig = head.index("pathway"), head.index("name"), head.index("genes")
    except ValueError:
        raise GeneSetError("The gene-set file is damaged.", "internal")
    out = []
    for ln in lines[1:]:
        if not ln.strip():
            continue
        p = ln.split("\t")
        if len(p) <= max(ip, iname, ig):
            continue
        out.append((p[ip], p[iname], [g for g in p[ig].split("|") if g]))
    return out


def write_cache(release: str, items: List[Tuple[str, str, List[str]]], meta: dict) -> dict:
    tsv, js = cache_paths(release)
    buf = io.StringIO()
    buf.write("pathway\tname\tgenes\n")
    for pw, name, genes in items:
        clean = lambda s: re.sub(r"[\t\r\n|]", " ", ci.clean_text(s)).strip()  # noqa: E731
        buf.write(f"{clean(pw)}\t{clean(name)}\t{'|'.join(clean(g) for g in genes if clean(g))}\n")
    n_genes = len({g for _, _, gs in items for g in gs})
    meta = dict(meta, release=release, n_pathways=len(items), n_genes=n_genes,
                built_at=_dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat())
    for path, content in ((tsv, buf.getvalue()), (js, json.dumps(meta, indent=1))):
        tmp = f"{path}.{uuid.uuid4().hex[:6]}.tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(content)
        os.replace(tmp, path)
    with _LOAD_LOCK:
        _LOADED.pop(release, None)
    return meta


def load(release: str) -> Collection:
    """The cached collection for a release; GeneSetError(not_ready) when absent."""
    with _LOAD_LOCK:
        c = _LOADED.get(release)
        if c is not None:
            return c
    meta = read_meta(release)
    if meta is None:
        raise GeneSetError(NOT_READY, "not_ready")
    tsv, _ = cache_paths(release)
    try:
        with open(tsv, "r", encoding="utf-8") as f:
            items = parse_tsv(f.read())
    except GeneSetError:
        raise GeneSetError(NOT_READY, "not_ready")
    c = Collection(items, meta)
    with _LOAD_LOCK:
        _LOADED[release] = c
    return c


def msigdb_version(release: str) -> Optional[str]:
    r = _REL.get(release)
    if not r:
        return None
    if r["msigdb"]:
        return r["msigdb"]
    m = read_meta(release)
    return (m or {}).get("msigdb_version")


def release_label(release: str, version: Optional[str] = None) -> str:
    r = _REL[release]
    if release == "current":
        v = version or msigdb_version("current")
        return f"Reactome \u00b7 MSigDB {v} (installed)" if v else "Reactome \u00b7 current MSigDB"
    return r["label"]


def release_info(release: str) -> dict:
    r = _REL[release]
    meta = read_meta(release)
    ready = meta is not None and not (release == "current" and _CURRENT_CHECKED.get("stale"))
    v = msigdb_version(release)
    return {"id": release, "label": release_label(release, v), "msigdb_version": v,
            "year": r["year"] if r["year"] else None, "ready": bool(ready), "download_mb": r["mb"],
            "recommended": bool(r["recommended"]), "note": r["note"]}


def releases() -> List[dict]:
    return [release_info(r["id"]) for r in RELEASES]


# ── Matching and search (pure, on a Collection) ─────────────────────────────

def _candidates(col: Collection, name: str, n: int = 5) -> List[str]:
    w = _words(name)
    if not w:
        return []
    scored = []
    for pw in col.pathways:
        cw = _words(col.names[pw]) | _words(pw)
        s = len(w & cw)
        if s:
            scored.append((-s, len(cw), col.names[pw], pw))
    scored.sort()
    return [x[3] for x in scored[:n]]


def match_one(col: Collection, name: str) -> Tuple[Optional[str], Optional[str]]:
    nm = ci.clean_text(name).strip()
    if not nm:
        return None, None
    low = nm.lower()
    for pw in col.pathways:
        if pw.lower() == low or col.names[pw].lower() == low:
            return pw, "exact"
    k = key(nm)
    hit = col.by_key.get(k)
    if hit:
        return hit[0], "spelling"
    ak = ABBREVIATIONS.get(k)
    if ak and col.by_key.get(ak):
        return col.by_key[ak][0], "abbreviation"
    if k:
        pre = [pw for pw in col.pathways if col.keys[pw].startswith(k) or col.name_keys[pw].startswith(k)]
        if len(pre) == 1:
            return pre[0], "prefix"
    return None, None


class GeneContext:
    """The user's genes for hit counts: gene table index, kept rows, background."""

    def __init__(self, genes_table: Optional[dict] = None, filter_: Optional[dict] = None,
                 background: Optional[dict] = None):
        self.index = ci.GeneIndex.from_table(genes_table) if genes_table else None
        self.kept: Optional[set] = None
        if genes_table is not None and filter_ is not None:
            import circos_layout
            kept, _ = circos_layout.apply_filter(genes_table, filter_)
            self.kept = set(i for i, k in enumerate(kept) if k)
        self.bg: Optional[List[Tuple[str, ...]]] = None
        if background and isinstance(background.get("table"), dict):
            t = background["table"]
            cols = t.get("columns") or []
            c = background.get("column") or t.get("gene_column")
            if c not in cols:
                c = cols[0] if cols else None
            if c is not None:
                j = cols.index(c)
                self.bg = []
                seen = set()
                for r in t.get("rows") or []:
                    g = (r[j] if j < len(r) else "").strip()
                    k = ci.norm_symbol(g)
                    if not k or k in seen:
                        continue
                    seen.add(k)
                    row = self.index.lookup(g)[0] if self.index else None
                    self.bg.append(tuple(self.index.row_keys(row)) if row is not None else (k,))

    def alias_ok(self, row: int, universe: Optional[frozenset]) -> bool:
        """May this row be matched by one of its other names? Not when the gene set source
        lists the row's own symbol somewhere: then the other name is most likely another
        gene's official symbol (e.g. HGF, an old other name of IL6, is hepatocyte growth factor)."""
        return universe is None or ci.norm_symbol(self.index.symbols[row]) not in universe

    def rows_in(self, norm_genes: Sequence[str], universe: Optional[frozenset] = None) -> Dict[int, Optional[str]]:
        """row → matched_as (None when matched by its primary symbol). Primary wins.
        With `universe` (Collection.universe) an alias match is only taken for a row whose
        own symbol is not in any set of that source."""
        out: Dict[int, Optional[str]] = {}
        if not self.index:
            return out
        for g in norm_genes:
            if g in self.index.primary:
                out[self.index.primary[g]] = None
        for g in norm_genes:
            r = self.index.alias.get(g)
            if r is not None and r not in out and self.alias_ok(r, universe):
                out[r] = g
        return out

    def hits(self, norm_genes: Sequence[str], universe: Optional[frozenset] = None
             ) -> Tuple[Optional[int], Optional[int]]:
        if not self.index:
            return None, None
        rows = self.rows_in(norm_genes, universe)
        kept = None if self.kept is None else sum(1 for r in rows if r in self.kept)
        return len(rows), kept

    def in_background(self, norm_genes: Sequence[str], universe: Optional[frozenset] = None) -> Optional[int]:
        if self.bg is None:
            return None
        s = set(norm_genes)

        def counted(ks) -> bool:
            if ks[0] in s:
                return True
            return (universe is None or ks[0] not in universe) and any(k in s for k in ks[1:])
        return sum(1 for ks in self.bg if counted(ks))


def hit_record(col: Collection, pw: str, ctx: Optional[GeneContext]) -> dict:
    norm = col.norm[pw]
    hits, kept = ctx.hits(norm, col.universe) if ctx else (None, None)
    return {"pathway": pw, "name": col.names[pw], "set_size": len(norm),
            "in_background": ctx.in_background(norm, col.universe) if ctx else None, "hits": hits,
            "hits_kept": kept}


def match(col: Collection, names: Sequence[str], ctx: Optional[GeneContext] = None) -> List[dict]:
    out = []
    for nm in names:
        pw, how = match_one(col, nm)
        cands = _candidates(col, nm)
        if pw and pw in cands:
            cands.remove(pw)
        cands = ([pw] if pw else []) + cands
        out.append({"name": ci.clean_text(nm), "pathway": pw, "how": how,
                    "candidates": [hit_record(col, c, ctx) for c in cands[:5]]})
    return out


def search(col: Collection, query: str, ctx: Optional[GeneContext] = None, only_with_hits: bool = False,
           limit: int = 50, sort: str = "relevance") -> Tuple[List[dict], int]:
    words = [key(w) for w in re.split(r"\s+", ci.clean_text(query).strip()) if key(w)]
    qk = "".join(words)
    rows = []
    for pw in col.pathways:
        if words and not all(w in col.search_text[pw] for w in words):
            continue
        rows.append(pw)
    recs = [hit_record(col, pw, ctx) for pw in rows]
    if only_with_hits or (not words and ctx and ctx.index):
        recs = [r for r in recs if (r["hits"] or 0) > 0]

    def rank(r):
        k1, k2 = col.name_keys[r["pathway"]], col.keys[r["pathway"]]
        if qk and (qk == k1 or qk == k2):
            lvl = 0
        elif qk and (k1.startswith(qk) or k2.startswith(qk)):
            lvl = 1
        else:
            lvl = 2
        return lvl
    if sort == "name":
        recs.sort(key=lambda r: r["name"].lower())
    elif sort == "hits" or not words:
        recs.sort(key=lambda r: (-(r["hits"] or 0), r["name"].lower()))
    else:
        recs.sort(key=lambda r: (rank(r), -(r["hits"] or 0), r["name"].lower()))
    total = len(recs)
    limit = max(1, min(500, int(limit or 50)))
    return recs[:limit], total


def memberships(col: Collection, pathways: Sequence[str], genes_table: dict,
                background: Optional[dict] = None) -> dict:
    ctx = GeneContext(genes_table, None, background)
    mem, sizes, missing, names = [], {}, [], {}
    for pw in pathways:
        real = col.resolve_name(pw)
        if real is None:
            missing.append(pw)
            continue
        names[pw] = readable_name(col, real)
        rows = ctx.rows_in(col.norm[real], col.universe)
        for r in sorted(rows):
            mem.append({"gene": ctx.index.symbols[r], "pathway": pw, "matched_as": rows[r]})
        sizes[pw] = {"set_size": len(col.norm[real]),
                     "in_background": ctx.in_background(col.norm[real], col.universe), "hits": len(rows)}
    return {"memberships": mem, "sizes": sizes, "missing": missing, "names": names}


def readable_name(col: Collection, pw: str) -> str:
    """The full readable name of a gene set (gs_description), e.g. "Signaling by TGF-beta Receptor Complex";
    releases without descriptions: made from the gs_name."""
    nm = col.names.get(pw) or pw
    if nm == pw and pw.upper().startswith("REACTOME_"):
        nm = readable_from_gs_name(pw)
    return nm


# ── Preparing a release (jobs) ──────────────────────────────────────────────

_JOBS: Dict[str, dict] = {}
_JOB_BY_RELEASE: Dict[str, str] = {}
_JOBS_LOCK = threading.Lock()

_R_LOCALE = ('for (.l in c("en_US.UTF-8", "C.UTF-8", "English_United States.utf8"))\n'
             '  if (nzchar(suppressWarnings(Sys.setlocale("LC_CTYPE", .l)))) break\n')

R_DOWNLOAD = _R_LOCALE + r'''
options(timeout = 300)
dest <- Sys.getenv("LAS_DEST")
ok <- FALSE
for (u in c(Sys.getenv("LAS_URL1"), Sys.getenv("LAS_URL2"))) {
  if (!nzchar(u)) next
  r <- tryCatch({ utils::download.file(u, dest, mode = "wb", quiet = TRUE); TRUE },
                error = function(e) { cat("@@WARN:", conditionMessage(e), "\n"); FALSE },
                warning = function(w) { cat("@@WARN:", conditionMessage(w), "\n"); FALSE })
  if (isTRUE(r) && file.exists(dest) && file.info(dest)$size > 0) { ok <- TRUE; break }
}
if (!ok) { cat("@@ERROR:download\n"); quit(status = 4) }
cat("@@DONE\n")
'''

R_READ_ARCHIVE = _R_LOCALE + r'''
e <- new.env()
load(Sys.getenv("LAS_RDA"), envir = e)
if (!exists("msigdbr_genesets", envir = e)) { cat("@@ERROR:layout\n"); quit(status = 5) }
gs <- as.data.frame(e$msigdbr_genesets, stringsAsFactors = FALSE)
isr <- grepl("REACTOME", gs$gs_subcat) | grepl("^REACTOME_", gs$gs_name)
if (exists("msigdbr_geneset_genes", envir = e)) {
  gg <- as.data.frame(e$msigdbr_geneset_genes, stringsAsFactors = FALSE)
  g <- as.data.frame(e$msigdbr_genes, stringsAsFactors = FALSE)
  r <- unique(gs[isr, intersect(c("gs_id", "gs_name", "gs_description"), names(gs)), drop = FALSE])
  m <- merge(merge(gg[gg$gs_id %in% r$gs_id, ], r, by = "gs_id"),
             g[, c("gene_id", "human_gene_symbol")], by = "gene_id")
} else {
  o <- unique(as.data.frame(e$msigdbr_orthologs, stringsAsFactors = FALSE)[, c("human_entrez_gene", "human_gene_symbol")])
  if ("human_entrez_gene" %in% names(gs)) {
    r <- unique(gs[isr, intersect(c("gs_name", "gs_description", "human_entrez_gene"), names(gs)), drop = FALSE])
  } else {
    r <- merge(as.data.frame(e$msigdbr_genes, stringsAsFactors = FALSE),
               unique(gs[isr, intersect(c("gs_id", "gs_name", "gs_description"), names(gs)), drop = FALSE]), by = "gs_id")
  }
  m <- merge(r, o, by = "human_entrez_gene")
}
m <- m[!is.na(m$human_gene_symbol) & nzchar(m$human_gene_symbol), ]
genes <- tapply(as.character(m$human_gene_symbol), m$gs_name, function(x) paste(sort(unique(x)), collapse = "|"))
nm <- names(genes)
desc <- rep(NA_character_, length(nm))
if ("gs_description" %in% names(m)) desc <- as.character(m$gs_description[match(nm, m$gs_name)])
.clean <- function(x) gsub("[\t\r\n|]+", " ", x)
out <- data.frame(pathway = nm, name = ifelse(is.na(desc) | !nzchar(desc), "", .clean(desc)),
                  genes = as.character(genes), stringsAsFactors = FALSE)
utils::write.table(out, Sys.getenv("LAS_OUT"), sep = "\t", quote = FALSE, row.names = FALSE,
                   fileEncoding = "UTF-8")
cat("@@DONE", nrow(out), "\n")
'''

R_CURRENT = _R_LOCALE + r'''
if (!requireNamespace("msigdbr", quietly = TRUE) || !requireNamespace("msigdbrdata", quietly = TRUE)) {
  cat("@@ERROR:missing_package\n"); quit(status = 3)
}
cat("@@MSIGDBRDATA:", as.character(utils::packageVersion("msigdbrdata")), "\n", sep = "")
x <- tryCatch(msigdbr::msigdbr(species = "Homo sapiens", collection = "C2", subcollection = "CP:REACTOME"),
              error = function(e) { cat("@@ERROR:download:", gsub("[\r\n]+", " ", conditionMessage(e)), "\n"); quit(status = 4) })
x <- as.data.frame(x, stringsAsFactors = FALSE)
v <- if ("db_version" %in% names(x)) as.character(x$db_version[1]) else ""
cat("@@VERSION:", sub("\\.Hs$", "", v), "\n", sep = "")
x <- x[!is.na(x$gene_symbol) & nzchar(x$gene_symbol), ]
genes <- tapply(as.character(x$gene_symbol), x$gs_name, function(g) paste(sort(unique(g)), collapse = "|"))
nm <- names(genes)
desc <- if ("gs_description" %in% names(x)) as.character(x$gs_description[match(nm, x$gs_name)]) else rep("", length(nm))
.clean <- function(s) gsub("[\t\r\n|]+", " ", s)
out <- data.frame(pathway = nm, name = ifelse(is.na(desc), "", .clean(desc)), genes = as.character(genes),
                  stringsAsFactors = FALSE)
utils::write.table(out, Sys.getenv("LAS_OUT"), sep = "\t", quote = FALSE, row.names = FALSE,
                   fileEncoding = "UTF-8")
cat("@@DONE", nrow(out), "\n")
'''

R_PKG_VERSION = 'cat(tryCatch(as.character(utils::packageVersion("msigdbrdata")), error = function(e) ""), "\\n")\n'


def _rscript() -> Tuple[Optional[str], Optional[dict]]:
    import r_bridge
    rs, bundled = r_bridge._resolve_rscript()
    if not rs:
        return None, None
    return rs, (r_bridge._r_env(rs, bundled) or os.environ.copy())


def r_cache_dir() -> Tuple[str, bool]:
    """(R_USER_CACHE_DIR for the current release, is the app's own dir)."""
    pre = os.environ.get("R_USER_CACHE_DIR")
    if pre:
        return pre, False
    d = os.path.join(data_dir(), "circos", "r-cache")
    os.makedirs(d, exist_ok=True)
    return d, True


def _update(job_id: str, **kw) -> None:
    with _JOBS_LOCK:
        if job_id in _JOBS:
            _JOBS[job_id].update(**kw)


def _run_r(code: str, env: dict, workdir: str, timeout: int, poll=None) -> Tuple[int, str]:
    rs, _ = _rscript()
    if not rs:
        raise GeneSetError("R was not found on this computer.", "no_r")
    path = os.path.join(workdir, f"job_{uuid.uuid4().hex[:6]}.R")
    with open(path, "w", encoding="utf-8") as f:
        f.write(code)
    out_path = path + ".out"
    with open(out_path, "w+", encoding="utf-8", errors="replace") as out:
        proc = subprocess.Popen([rs, path], stdout=out, stderr=subprocess.STDOUT,
                                cwd=workdir, env=env)
        t0 = time.time()
        while True:
            try:
                rc = proc.wait(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                if poll:
                    poll()
                if time.time() - t0 > timeout:
                    proc.kill()
                    proc.wait()
                    raise GeneSetError("This took too long and was stopped. Try again.", "timeout")
        out.seek(0)
        text = out.read()
    return rc, text


def extract_sysdata(tar_path: str, dest: str, sha256: Optional[str]) -> str:
    """Check the downloaded tarball and write ONLY msigdbr/R/sysdata.rda to dest.

    Size-limited, gzip magic checked, streamed (never extractall), the member
    must be a single regular file with exactly that name, and its SHA-256 must
    equal the pinned value. Raises GeneSetError(bad_download)."""
    bad = GeneSetError(MSG_BAD_DOWNLOAD, "bad_download")
    try:
        size = os.path.getsize(tar_path)
        with open(tar_path, "rb") as f:
            magic = f.read(2)
    except OSError:
        raise bad
    if size > MAX_TARBALL or size < 100 or magic != b"\x1f\x8b":
        raise bad

    class _Limited(io.RawIOBase):
        def __init__(self, raw):
            self.raw, self.n = raw, 0

        def readable(self):
            return True

        def readinto(self, b):
            data = self.raw.read(len(b))
            self.n += len(data)
            if self.n > MAX_UNPACKED:
                raise ValueError("too large")
            b[:len(data)] = data
            return len(data)

    found = 0
    h = hashlib.sha256()
    tmp = dest + ".part"
    try:
        with gzip.open(tar_path, "rb") as gz, \
                tarfile.open(fileobj=io.BufferedReader(_Limited(gz), 1 << 16), mode="r|") as tf:
            for m in tf:
                if m.name != SYSDATA_MEMBER:
                    continue
                found += 1
                if found > 1 or not m.isreg() or m.size > MAX_SYSDATA:
                    raise bad
                src = tf.extractfile(m)
                if src is None:
                    raise bad
                with open(tmp, "wb") as out:
                    while True:
                        chunk = src.read(1 << 16)
                        if not chunk:
                            break
                        h.update(chunk)
                        out.write(chunk)
    except GeneSetError:
        _rm(tmp)
        raise
    except Exception:  # noqa: BLE001  (corrupt gzip / tar, too large)
        _rm(tmp)
        raise bad
    if found != 1 or (sha256 and h.hexdigest() != sha256):
        _rm(tmp)
        raise bad
    os.replace(tmp, dest)
    return h.hexdigest()


def _rm(p: str) -> None:
    try:
        os.remove(p)
    except OSError:
        pass


def _check_items(items) -> None:
    if len(items) < MIN_PATHWAYS or not any(p == MUST_HAVE for p, _, _ in items):
        raise GeneSetError("The gene sets that were read look incomplete, so they were not used.", "bad_download")


def _job_archive(job_id: str, release: str) -> None:
    rel = _REL[release]
    work = tempfile.mkdtemp(prefix="las_circos_gs_")
    try:
        rs, env = _rscript()
        if not rs:
            raise GeneSetError("R was not found on this computer.", "no_r")
        tar_path = os.path.join(work, f"msigdbr_{release}.tar.gz")
        env = dict(env, LAS_DEST=tar_path, LAS_URL1=CRAN_ARCHIVE_URLS[0].format(v=release),
                   LAS_URL2=CRAN_ARCHIVE_URLS[1].format(v=release))
        expected = (rel.get("tar_mb") or 6) * 1024 * 1024
        _update(job_id, status="running", stage="downloading", progress=0.02,
                message=f"Downloading gene sets (first time only, about {rel['mb']} MB)\u2026")

        def poll():
            try:
                n = os.path.getsize(tar_path)
            except OSError:
                return
            _update(job_id, progress=round(0.02 + 0.7 * min(1.0, n / expected), 3))
        rc, out = _run_r(R_DOWNLOAD, env, work, 300, poll)
        if rc != 0 or "@@DONE" not in out or not os.path.isfile(tar_path):
            raise GeneSetError(MSG_OFFLINE_ARCHIVE, "offline")
        _update(job_id, stage="checking", progress=0.75, message="Checking the download\u2026")
        rda = os.path.join(work, "sysdata.rda")
        extract_sysdata(tar_path, rda, rel["sha256"])
        _rm(tar_path)
        _update(job_id, stage="reading", progress=0.82, message="Reading the gene sets\u2026")
        tsv = os.path.join(work, "reactome.tsv")
        rc, out = _run_r(R_READ_ARCHIVE, dict(env, LAS_RDA=rda, LAS_OUT=tsv), work, 120)
        if rc != 0 or not os.path.isfile(tsv):
            raise GeneSetError("The gene sets could not be read. " + _first_error(out), "r_failed")
        _update(job_id, stage="saving", progress=0.95, message="Saving\u2026")
        with open(tsv, "r", encoding="utf-8") as f:
            items = parse_tsv(f.read())
        items = [(p, n or readable_from_gs_name(p), g) for p, n, g in items]
        _check_items(items)
        meta = write_cache(release, items, {"msigdb_version": rel["msigdb"], "source": "cran-archive",
                                            "sysdata_sha256": rel["sha256"]})
        _finish(job_id, release, meta)
    except GeneSetError as e:
        _update(job_id, status="error", error=str(e), code=e.code, message=str(e))
    except Exception as e:  # noqa: BLE001
        _update(job_id, status="error", error=f"Something went wrong ({type(e).__name__}).", code="internal")
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _job_current(job_id: str) -> None:
    work = tempfile.mkdtemp(prefix="las_circos_gs_")
    try:
        rs, env = _rscript()
        if not rs:
            raise GeneSetError("R was not found on this computer.", "no_r")
        rcache, own = r_cache_dir()
        tsv = os.path.join(work, "reactome.tsv")
        env = dict(env, R_USER_CACHE_DIR=rcache, LAS_OUT=tsv)
        _update(job_id, status="running", stage="downloading", progress=0.05,
                message="Downloading pathway data (first time only, about 50 MB)\u2026")
        rc, out = _run_r(R_CURRENT, env, work, 900)
        if "@@ERROR:missing_package" in out:
            raise GeneSetError(MSG_MISSING_PKG, "missing_package")
        if "@@ERROR:download" in out:
            raise GeneSetError(MSG_OFFLINE_CURRENT, "offline")
        if rc != 0 or not os.path.isfile(tsv):
            raise GeneSetError("The pathway data could not be read. " + _first_error(out), "r_failed")
        _update(job_id, stage="saving", progress=0.9, message="Saving\u2026")
        ver = _marker(out, "@@VERSION:")
        pkg = _marker(out, "@@MSIGDBRDATA:")
        with open(tsv, "r", encoding="utf-8") as f:
            items = parse_tsv(f.read())
        items = [(p, n or readable_from_gs_name(p), g) for p, n, g in items]
        _check_items(items)
        meta = write_cache("current", items, {"msigdb_version": ver or None, "source": "msigdbr",
                                              "msigdbrdata_version": pkg or None})
        if own:
            shutil.rmtree(os.path.join(rcache, "R", "msigdbr"), ignore_errors=True)
        _CURRENT_CHECKED.update(version=pkg, stale=False)
        _finish(job_id, "current", meta)
    except GeneSetError as e:
        _update(job_id, status="error", error=str(e), code=e.code, message=str(e))
    except Exception as e:  # noqa: BLE001
        _update(job_id, status="error", error=f"Something went wrong ({type(e).__name__}).", code="internal")
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _marker(out: str, tag: str) -> str:
    for ln in out.splitlines():
        if ln.startswith(tag):
            return ln[len(tag):].strip()
    return ""


def _first_error(out: str) -> str:
    for ln in out.splitlines():
        if ln.startswith("Error"):
            return ln.strip()[:200]
    return ""


def _finish(job_id: str, release: str, meta: dict) -> None:
    _update(job_id, status="done", stage="done", progress=1.0, message="Ready.",
            info=release_info(release), n_pathways=meta.get("n_pathways"), error=None)


def _current_is_stale() -> bool:
    """Once per engine session: does the installed msigdbrdata differ from the cache?"""
    if "stale" in _CURRENT_CHECKED:
        return bool(_CURRENT_CHECKED["stale"])
    meta = read_meta("current") or {}
    stale = False
    try:
        rs, env = _rscript()
        if rs:
            with tempfile.TemporaryDirectory(prefix="las_circos_v_") as d:
                rc, out = _run_r(R_PKG_VERSION, env, d, 60)
            v = out.strip().splitlines()[-1].strip() if out.strip() else ""
            if v and meta.get("msigdbrdata_version") and v != meta.get("msigdbrdata_version"):
                stale = True
            _CURRENT_CHECKED["version"] = v
    except Exception:  # noqa: BLE001
        stale = False
    _CURRENT_CHECKED["stale"] = stale
    return stale


def prepare(release: str) -> dict:
    if release not in _REL:
        raise GeneSetError("Unknown gene-set release.", "bad_request")
    meta = read_meta(release)
    if meta is not None and not (release == "current" and _current_is_stale()):
        try:
            col = load(release)
            return {"ready": True, "info": release_info(release), "n_pathways": len(col)}
        except GeneSetError:
            pass
    with _JOBS_LOCK:
        jid = _JOB_BY_RELEASE.get(release)
        if jid and _JOBS.get(jid, {}).get("status") in ("queued", "running"):
            return {"ready": False, "job_id": jid}
        jid = uuid.uuid4().hex[:12]
        _JOBS[jid] = {"status": "queued", "stage": "queued", "progress": 0.0,
                      "message": "Waiting\u2026", "error": None, "release": release}
        _JOB_BY_RELEASE[release] = jid
    target = _job_current if release == "current" else _job_archive
    args = (jid,) if release == "current" else (jid, release)
    threading.Thread(target=target, args=args, daemon=True, name=f"circos-gs-{release}").start()
    return {"ready": False, "job_id": jid}


def status(job_id: str) -> dict:
    with _JOBS_LOCK:
        j = _JOBS.get(job_id)
        if not j:
            return {"status": "error", "stage": "queued", "progress": 0.0, "message": "",
                    "error": "This download is not known (the engine may have restarted). Try again.",
                    "code": "bad_request"}
        out = {k: v for k, v in j.items() if k != "release"}
    return out
