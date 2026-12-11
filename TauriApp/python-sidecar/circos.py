"""Circos plot tool (Graphs → Special graphs) — HTTP routes.

  POST /api/circos/import                (multipart "file") -> ImportFileResponse
  POST /api/circos/import/guess          GuessRequest   -> GuessResponse
  POST /api/circos/import/convert        ConvertRequest -> ConvertResponse
  POST /api/circos/fill                  FillRequest    -> FillResponse
  GET  /api/circos/software              -> CircosSoftware
  GET  /api/circos/genesets/releases     -> ReleasesResponse
  POST /api/circos/genesets/prepare      PrepareRequest -> PrepareResponse
  GET  /api/circos/genesets/status/{id}  -> PrepareStatus
  POST /api/circos/pathways/search       SearchRequest  -> SearchResponse
  POST /api/circos/pathways/match        MatchRequest   -> MatchResponse
  POST /api/circos/pathways/genes        MembershipRequest -> MembershipResponse
  POST /api/circos/resolve               ResolveRequest -> ResolveResponse
  POST /api/circos/render                RenderRequest  -> RenderResponse

Shapes: src/components/circos/contract.ts. Failures are HTTP 200 envelopes
{ok:false, error:<plain sentence>, code:<ErrorCode>}; an unexpected
exception becomes code "internal" (never a traceback). Keep every @router
decorator directly above its def: api_server swallows import errors.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
import threading
import traceback
from typing import Any, Callable, Dict, Optional

from fastapi import APIRouter, Body, File, Request, UploadFile
from starlette.concurrency import run_in_threadpool

import circos_genesets as cg
import circos_import as ci
import circos_layout as cl
import circos_plot as cp
import config
import r_bridge

router = APIRouter()

MAX_JSON = 10 * 1024 * 1024


def _fail(error: str, code: str, **extra) -> dict:
    return dict(extra, ok=False, error=error, code=code)


def _guarded(fn: Callable[[], dict], **fail_extra) -> dict:
    try:
        return fn()
    except ci.ImportError_ as e:
        return _fail(str(e), e.code, **fail_extra)
    except cg.GeneSetError as e:
        return _fail(str(e), e.code, **fail_extra)
    except cl.LayoutError as e:
        return _fail(str(e), e.code, **fail_extra)
    except Exception as e:  # noqa: BLE001
        print(f"[circos] {type(e).__name__}: {e}\n{traceback.format_exc()}", file=sys.stderr, flush=True)
        return _fail(f"Something went wrong ({type(e).__name__}).", "internal", **fail_extra)


async def _json(request: Request) -> Any:
    raw = await request.body()
    if len(raw) > MAX_JSON:
        raise ci.ImportError_("The request is too large (more than 10 MB).", "too_large")
    import json
    try:
        return json.loads(raw or b"{}")
    except ValueError:
        raise ci.ImportError_("The request was not valid JSON.", "bad_request")


def _dict(v: Any) -> dict:
    return v if isinstance(v, dict) else {}


def _collection(release: Any) -> cg.Collection:
    if release not in cg.RELEASE_IDS:
        raise cg.GeneSetError("Unknown gene-set release.", "bad_request")
    return cg.load(release)


def _background(body: dict):
    bg = body.get("background")
    return bg if isinstance(bg, dict) and isinstance(bg.get("table"), dict) else None


# ── Import ──────────────────────────────────────────────────────────────────

@router.post("/api/circos/import")
async def import_file(file: UploadFile = File(...)):
    name = os.path.basename(file.filename or "")
    data = await file.read(ci.MAX_FILE_BYTES + 1)

    def work():
        sheets = ci.read_file(name, data)
        for s in sheets:
            s["guess"] = ci.guess(s["grid"])
        return {"ok": True, "file": name, "sheets": sheets}
    return await run_in_threadpool(_guarded, work, file=name, sheets=[])


@router.post("/api/circos/import/guess")
async def import_guess(request: Request):
    try:
        body = _dict(await _json(request))
    except ci.ImportError_ as e:
        return _fail(str(e), e.code, guess=None)

    def work():
        grid = body.get("grid")
        if not isinstance(grid, list):
            raise ci.ImportError_("The table is missing.", "bad_request")
        grid = [[ci.clean_text(c) for c in r] for r in grid[:ci.MAX_ROWS] if isinstance(r, list)]
        return {"ok": True, "guess": ci.guess(grid)}
    return await run_in_threadpool(_guarded, work, guess=None)


@router.post("/api/circos/import/convert")
async def import_convert(request: Request):
    try:
        body = _dict(await _json(request))
    except ci.ImportError_ as e:
        return _fail(str(e), e.code, summary="", warnings=[])

    def work():
        r = ci.convert(body.get("grid") or [], body.get("kind"), _dict(body.get("options")),
                       name=ci.clean_text(body.get("name") or ""), file=ci.clean_text(body.get("file") or ""),
                       sheet=ci.clean_text(body.get("sheet") or ""),
                       genes_table=body.get("genes_table") if isinstance(body.get("genes_table"), dict) else None)
        return dict(r, ok=True)
    return await run_in_threadpool(_guarded, work, summary="", warnings=[])


@router.post("/api/circos/fill")
async def fill(request: Request):
    try:
        body = _dict(await _json(request))
    except ci.ImportError_ as e:
        return _fail(str(e), e.code, summary="", warnings=[])

    def work():
        return dict(ci.fill(body), ok=True)
    return await run_in_threadpool(_guarded, work, summary="", warnings=[])


# ── Software versions (cited in the figure's methods text; spec §4.6) ────────
#
# Only versions read from this computer are reported; anything unknown is None (the methods text then
# leaves it out). One Rscript probe; the answer is cached per Rscript path only when every version is
# known, so installing R, circlize or msigdbr while the app is open shows up on the next request.

_SW_PROBE = (
    'cat("R\\t", as.character(getRversion()), "\\n", sep="")\n'
    'for (p in c("circlize", "msigdbr", "msigdbrdata")) {\n'
    '  v <- tryCatch(as.character(utils::packageVersion(p)), error=function(e) "MISSING")\n'
    '  cat(p, "\\t", v, "\\n", sep="")\n'
    '}\n'
)
_SW_KEYS = {"R": "r", "circlize": "circlize", "msigdbr": "msigdbr", "msigdbrdata": "msigdbrdata"}
_VERSION_RE = re.compile(r"^[0-9]+(?:[.-][0-9]+){0,4}$")
_SW_CACHE: Dict[str, dict] = {}
_SW_LOCK = threading.Lock()


def _version(v: Any) -> Optional[str]:
    s = str(v).strip() if v is not None else ""
    return s if _VERSION_RE.match(s) else None


def parse_software(stdout: str) -> Dict[str, Optional[str]]:
    """{r, circlize, msigdbr, msigdbrdata} from the probe's "name<TAB>version" lines (None = unknown)."""
    out: Dict[str, Optional[str]] = {k: None for k in _SW_KEYS.values()}
    for line in (stdout or "").splitlines():
        if "\t" not in line:
            continue
        name, ver = line.split("\t", 1)
        k = _SW_KEYS.get(name.strip())
        if k:
            out[k] = _version(ver)
    return out


def _r_software() -> Dict[str, Optional[str]]:
    out: Dict[str, Optional[str]] = {k: None for k in _SW_KEYS.values()}
    try:
        rscript, is_bundled = r_bridge._resolve_rscript()
    except Exception:  # noqa: BLE001
        return out
    if not rscript:
        return out
    with _SW_LOCK:
        hit = _SW_CACHE.get(rscript)
    if hit is not None:
        return dict(hit)
    try:
        env = r_bridge._r_env(rscript, is_bundled) or os.environ.copy()
        with tempfile.TemporaryDirectory(prefix="las_circos_sw_") as tmp:
            sp = os.path.join(tmp, "versions.R")
            with open(sp, "w", encoding="utf-8") as f:
                f.write(_SW_PROBE)
            res = subprocess.run([rscript, sp], capture_output=True, text=True, timeout=30, env=env)
    except Exception:  # noqa: BLE001 - no R, timeout: versions stay unknown
        return out
    out = parse_software(res.stdout)
    if all(out.values()):
        with _SW_LOCK:
            _SW_CACHE[rscript] = dict(out)
    return out


@router.get("/api/circos/software")
def software():
    out: Dict[str, Optional[str]] = {"app": None, "r": None, "circlize": None, "msigdbr": None, "msigdbrdata": None}
    try:
        out["app"] = _version(config.APP_VERSION)
    except Exception:  # noqa: BLE001
        pass
    try:
        out.update(_r_software())
    except Exception:  # noqa: BLE001 - never an error: unknown versions are left out of the text
        pass
    return out


# ── Gene sets ───────────────────────────────────────────────────────────────

@router.get("/api/circos/genesets/releases")
def genesets_releases():
    try:
        return {"releases": cg.releases()}
    except Exception as e:  # noqa: BLE001
        return {"releases": [], "ok": False, "error": f"Something went wrong ({type(e).__name__}).",
                "code": "internal"}


@router.post("/api/circos/genesets/prepare")
def genesets_prepare(body: Dict[str, Any] = Body(default={})):
    return _guarded(lambda: dict(cg.prepare(_dict(body).get("release")), ok=True))


@router.get("/api/circos/genesets/status/{job_id}")
def genesets_status(job_id: str):
    try:
        return cg.status(job_id)
    except Exception as e:  # noqa: BLE001
        return {"status": "error", "stage": "queued", "progress": 0.0, "message": "",
                "error": f"Something went wrong ({type(e).__name__}).", "code": "internal"}


# ── Pathways ────────────────────────────────────────────────────────────────

@router.post("/api/circos/pathways/search")
async def pathways_search(request: Request):
    try:
        body = _dict(await _json(request))
    except ci.ImportError_ as e:
        return _fail(str(e), e.code, items=[], total=0)

    def work():
        col = _collection(body.get("release"))
        gt = body.get("genes_table") if isinstance(body.get("genes_table"), dict) else None
        flt = body.get("filter") if isinstance(body.get("filter"), dict) else None
        ctx = cg.GeneContext(gt, flt, _background(body)) if (gt or _background(body)) else None
        items, total = cg.search(col, ci.clean_text(body.get("query") or ""), ctx,
                                 only_with_hits=bool(body.get("only_with_hits")),
                                 limit=body.get("limit") or 50,
                                 sort=body.get("sort") if body.get("sort") in ("relevance", "hits", "name") else "relevance")
        return {"ok": True, "items": items, "total": total}
    return await run_in_threadpool(_guarded, work, items=[], total=0)


@router.post("/api/circos/pathways/match")
async def pathways_match(request: Request):
    try:
        body = _dict(await _json(request))
    except ci.ImportError_ as e:
        return _fail(str(e), e.code, matches=[])

    def work():
        col = _collection(body.get("release"))
        names = [ci.clean_text(n) for n in (body.get("names") or []) if isinstance(n, str)][:500]
        return {"ok": True, "matches": cg.match(col, names)}
    return await run_in_threadpool(_guarded, work, matches=[])


@router.post("/api/circos/pathways/genes")
async def pathways_genes(request: Request):
    try:
        body = _dict(await _json(request))
    except ci.ImportError_ as e:
        return _fail(str(e), e.code, memberships=[], sizes={}, missing=[], names={})

    def work():
        src = _dict(body.get("source"))
        if src.get("kind") == "table":
            if not isinstance(src.get("table"), dict):
                raise ci.ImportError_("The gene-set table is missing.", "bad_request")
            col = cg.collection_from_table(src["table"])
        elif src.get("kind") == "msigdbr":
            col = _collection(src.get("release"))
        else:
            raise ci.ImportError_("Choose where the pathways come from.", "bad_request")
        gt = body.get("genes_table")
        if not isinstance(gt, dict):
            raise ci.ImportError_("Import a gene table first.", "bad_request")
        pws = [ci.clean_text(p) for p in (body.get("pathways") or []) if isinstance(p, str)][:200]
        return dict(cg.memberships(col, pws, gt, _background(body)), ok=True)
    return await run_in_threadpool(_guarded, work, memberships=[], sizes={}, missing=[], names={})


# ── Resolve / render ────────────────────────────────────────────────────────

_EMPTY_SUMMARY = {"genes_total": 0, "genes_kept": 0, "genes_on_ring": 0, "positions": 0, "sectors": [],
                  "tracks": [], "links": [], "group": "", "pathway_text": "", "warnings": [], "info": [],
                  "alias_rows": [], "footer": "",
                  "centre": ""}


@router.post("/api/circos/resolve")
async def resolve(request: Request):
    try:
        body = _dict(await _json(request))
    except ci.ImportError_ as e:
        return _fail(str(e), e.code, **_EMPTY_SUMMARY)

    def work():
        return cl.resolve(body.get("project"))
    return await run_in_threadpool(_guarded, work, **_EMPTY_SUMMARY)


@router.post("/api/circos/render")
async def render(request: Request):
    try:
        body = _dict(await _json(request))
    except ci.ImportError_ as e:
        return _fail(str(e), e.code, format="png", mime="", b64="", file_name="", summary=None, warnings=[])
    fmt = body.get("format") if body.get("format") in cp.FORMATS else "png"

    def work():
        return cp.render(body.get("project"), body.get("format"), body.get("purpose") or "preview",
                         body.get("preview_px"))
    return await run_in_threadpool(_guarded, work, format=fmt, mime=cp.MIME.get(fmt, ""), b64="", file_name="",
                                   summary=None, warnings=[])
