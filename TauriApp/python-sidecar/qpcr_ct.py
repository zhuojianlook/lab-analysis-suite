"""Ct and melt Tm from raw QuantStudio curves (pure numpy/scipy, no I/O).

Baseline-threshold method in the style of the QuantStudio "default"
algorithm (US7228237):

1. Rn = reporter / passive reference (ROX) per cycle. A well whose median ROX
   is below 5 % of the plate median is NOSIGNAL (empty), below 50 % PRFLOW.
2. Optional 3-point [1,2,1]/4 smoothing of Rn (off by default).
3. Baseline per well: a straight line fitted from the start cycle to a few
   cycles before the curve starts rising (found iteratively), or a fixed
   start-end window. dRn = Rn - line.
4. Exponential region per well: from 10 x baseline noise up to the maximum of
   the second derivative. A well amplifies if it rises, grows >= 1.25x per
   cycle in that region and ends >= 0.1 dRn above the baseline.
5. Threshold per gene: the geometric middle of where the amplified wells'
   exponential regions overlap (robust 90 % / 10 % quantiles; if they don't
   overlap, wells with the lowest upper bound are dropped until they do).
6. Ct = the LAST upward crossing of the threshold, found by scanning back
   from the final cycle, interpolated in log(dRn).
7. Melt: -dF/dT on a 0.1 °C grid of the well's own temperatures
   (Savitzky-Golay, 1.6 °C window); peaks >= 10 % of the main one are kept.
   The gene's reference Tm is the median of its earlier-amplifying wells.

Flags (stable codes, stored as text): NOSIGNAL, PRFLOW, PRFDROP, BLSHORT,
NOAMP, EXPFAIL, CTFAIL, THR_OUTSIDE_EXP, LATE_CT, MTP, NO_MELT_PRODUCT,
TM_SHIFT, LOW_TM_PEAK; per gene THOLDFAIL, THR_FALLBACK. HIGHSD is worked out
per gene x sample when the results are read, because it depends on omitted
wells.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy.signal import find_peaks, savgol_filter

ALGO_VERSION = "qs-ct-1"

# Fixed algorithm constants (not user settings).
BASELINE_MIN_LEN = 3      # minimum number of baseline cycles
ONSET_K = 6.0             # onset: dRn > k * sigma ...
ONSET_RUN = 3             # ... and rising for this many cycles
ONSET_BACK = 3            # baseline ends this many cycles before the onset
SIGMA_FLOOR = 1e-3        # Rn units
EXP_LO_K = 10.0           # exponential region lower bound = 10 sigma
THR_Q = 0.9               # robust overlap quantile
HIGHSD = 0.5              # replicate SD above this -> HIGHSD
PRFLOW = 0.5              # ROX below 50 % of the plate median
NOSIGNAL = 0.05           # ROX below 5 % of the plate median
PRFDROP = 0.04            # ROX range >= 4 % of the well median around Ct
MELT_SG_WINDOW_C = 1.6
MELT_MIN_SEP_C = 1.5
MELT_GRID = 0.1
NO_PRODUCT_FRAC = 0.15    # main melt peak below 15 % of the gene's reference
LOW_TM_DELTA = 3.0        # LOW_TM_PEAK: a peak this far below the reference ...
LOW_TM_ABS = 80.0         # ... and below 80 °C (possible primer-dimer)

_GENE_KEYS = ("baseline_mode", "baseline_start", "baseline_end", "threshold_mode", "threshold")


def _as_bool(v, what: str) -> bool:
    """A yes/no setting from JSON: true/false (or 1/0, "true"/"false")."""
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)) and v in (0, 1):
        return bool(v)
    if isinstance(v, str) and v.strip().lower() in ("true", "false", "yes", "no", "1", "0"):
        return v.strip().lower() in ("true", "yes", "1")
    raise ValueError(f"{what} must be on or off (true or false)")


@dataclass
class CtSettings:
    baseline_mode: str = "auto"      # "auto" | "fixed"
    baseline_start: int = 3
    baseline_end: int = 15
    threshold_mode: str = "auto"     # "auto" | "fixed"
    threshold: float = 0.2
    smoothing: bool = False
    keep_inconclusive: bool = False  # inconclusive wells: use their Ct (flagged) instead of undetermined
    late_ct: float = 35.0
    min_growth: float = 1.25
    min_final_drn: float = 0.1
    tm_shift_c: float = 1.0
    melt_peak_frac: float = 0.10
    melt_range: Tuple[float, float] = (65.0, 93.0)
    genes: Dict[str, dict] = field(default_factory=dict)   # gene -> overrides of baseline_*/threshold_* only

    @classmethod
    def from_json(cls, d: Optional[dict]) -> "CtSettings":
        """Settings from the API/database JSON. Raises ValueError with a plain
        message for impossible values."""
        d = dict(d or {})
        s = cls()
        if d.get("baseline_mode") is not None:
            s.baseline_mode = str(d["baseline_mode"])
        if d.get("threshold_mode") is not None:
            s.threshold_mode = str(d["threshold_mode"])
        for k, conv in (("baseline_start", int), ("baseline_end", int), ("threshold", float), ("late_ct", float)):
            if d.get(k) is not None:
                try:
                    setattr(s, k, conv(d[k]))
                except (TypeError, ValueError, OverflowError):
                    raise ValueError(f"{k.replace('_', ' ')} must be a number")
        for k in ("smoothing", "keep_inconclusive"):
            if d.get(k) is not None:
                setattr(s, k, _as_bool(d[k], k.replace("_", " ")))
        genes = {}
        raw_genes = d.get("genes")
        if raw_genes is None:
            raw_genes = {}
        if not isinstance(raw_genes, dict):
            raise ValueError("the per-gene settings must be a list of genes, each with its own settings")
        for g, o in raw_genes.items():
            if o is None:
                continue
            if not isinstance(o, dict):
                raise ValueError(f"the settings for {g} must be a set of named values")
            clean = {}
            for k in _GENE_KEYS:
                if o.get(k) is None:
                    continue
                if k in ("baseline_start", "baseline_end", "threshold"):
                    try:
                        clean[k] = int(o[k]) if k != "threshold" else float(o[k])
                    except (TypeError, ValueError, OverflowError):
                        raise ValueError(f"{k.replace('_', ' ')} for {g} must be a number")
                else:
                    clean[k] = str(o[k])
            if clean:
                genes[str(g)] = clean
        s.genes = genes
        s.validate()
        for g in s.genes:
            s.for_gene(g).validate(g)
        return s

    def validate(self, gene: Optional[str] = None) -> None:
        where = f" for {gene}" if gene else ""
        if self.baseline_mode not in ("auto", "fixed"):
            raise ValueError(f"baseline mode{where} must be auto or fixed")
        if self.threshold_mode not in ("auto", "fixed"):
            raise ValueError(f"threshold mode{where} must be auto or fixed")
        if self.baseline_start < 1 or self.baseline_end < self.baseline_start + BASELINE_MIN_LEN - 1:
            raise ValueError(f"the baseline{where} needs a start of at least cycle 1 and at least "
                             f"{BASELINE_MIN_LEN} cycles (start {self.baseline_start}, end {self.baseline_end})")
        if not (math.isfinite(self.threshold) and self.threshold > 0):
            raise ValueError(f"the threshold{where} must be above 0")
        if not (math.isfinite(self.late_ct) and self.late_ct > 0):
            raise ValueError("the late-Ct cut-off must be above 0")

    def to_json(self) -> dict:
        return {"baseline_mode": self.baseline_mode, "baseline_start": int(self.baseline_start),
                "baseline_end": int(self.baseline_end), "threshold_mode": self.threshold_mode,
                "threshold": float(self.threshold), "smoothing": bool(self.smoothing),
                "keep_inconclusive": bool(self.keep_inconclusive), "late_ct": float(self.late_ct),
                "genes": {g: dict(o) for g, o in sorted(self.genes.items())}}

    def for_gene(self, gene: str) -> "CtSettings":
        o = self.genes.get(gene) or {}
        if not o:
            return self
        s = CtSettings(**{k: getattr(self, k) for k in self.__dataclass_fields__ if k != "genes"})
        for k, v in o.items():
            setattr(s, k, v)
        return s


def default_settings(file_settings: Optional[dict]) -> CtSettings:
    """The app's defaults for a file: auto threshold and auto baseline, no
    smoothing — except that a file saved with a manual threshold (AutoCt
    false) or a manual baseline (AutoBaseline false) keeps that choice."""
    fs = file_settings or {}
    s = CtSettings()
    if fs.get("auto_threshold") is False and fs.get("threshold"):
        try:
            s.threshold_mode, s.threshold = "fixed", float(fs["threshold"])
        except (TypeError, ValueError, OverflowError):
            pass
    bl = fs.get("baseline")
    if fs.get("auto_baseline") is False and bl and len(bl) == 2 and None not in bl:
        try:
            st, en = int(bl[0]), int(bl[1])
            if st >= 1 and en >= st + BASELINE_MIN_LEN - 1:
                s.baseline_mode, s.baseline_start, s.baseline_end = "fixed", st, en
        except (TypeError, ValueError, OverflowError):
            pass
    return s


@dataclass
class WellResult:
    well: str
    gene: str
    sample: str
    ct: Optional[float]          # called value (None = undetermined)
    ct_raw: Optional[float]      # threshold crossing ignoring the amplification call
    amp_status: int              # 1 amplified, 0 inconclusive (crossed but failed checks), -1 no amplification
    baseline: Tuple[int, int]
    bl_slope: float
    bl_intercept: float
    sigma: float
    tm: List[float]
    tm_rel: List[float]
    rox_median: Optional[float]
    flags: List[str]


@dataclass
class GeneResult:
    gene: str
    threshold: Optional[float]
    threshold_mode: str
    exp_lo: Optional[float]
    exp_hi: Optional[float]
    n_amp: int
    tm_ref: Optional[float]
    flags: List[str]
    baseline_mode: str
    threshold_auto: Optional[float] = None   # what auto would give (shown next to a manual value)


# ── Building blocks (ported from the research prototype) ────────────────────

def smooth3(y: np.ndarray) -> np.ndarray:
    z = y.copy()
    z[1:-1] = 0.25 * y[:-2] + 0.5 * y[1:-1] + 0.25 * y[2:]
    return z


def rn(reporter: np.ndarray, passive: Optional[np.ndarray]) -> np.ndarray:
    """Reporter normalised to the passive reference (0 where it is missing)."""
    reporter = np.asarray(reporter, dtype=float)
    if passive is None:
        return reporter.copy()
    passive = np.asarray(passive, dtype=float)
    with np.errstate(divide="ignore", invalid="ignore"):
        out = reporter / np.where(passive > 0, passive, np.nan)
    return np.nan_to_num(out)


def fit_baseline(c: np.ndarray, y: np.ndarray, start: int, end: int) -> Tuple[float, float, float]:
    """Least-squares line over cycles start..end: (slope, intercept, sigma).
    sigma = robust noise (MAD of first differences of the residuals / sqrt 2)."""
    m = (c >= start) & (c <= end)
    if m.sum() < 2:
        m = np.zeros_like(c, dtype=bool)
        m[:max(2, min(len(c), BASELINE_MIN_LEN))] = True
    p = np.polyfit(c[m], y[m], 1)
    res = y[m] - np.polyval(p, c[m])
    if m.sum() >= 4:
        d = np.diff(res)
        sig = 1.4826 * np.median(np.abs(d - np.median(d))) / math.sqrt(2)
    else:
        sig = np.std(res)
    return float(p[0]), float(p[1]), float(max(sig, SIGMA_FLOOR))


def _line(c, slope, intercept):
    return np.polyval([slope, intercept], c)


def find_onset(c: np.ndarray, drn: np.ndarray, sig: float, after: float) -> Optional[int]:
    """First cycle (> after) starting ONSET_RUN cycles that are all above
    ONSET_K sigma and strictly rising."""
    k = ONSET_K * sig
    n = len(c)
    for i in range(n - ONSET_RUN):
        if c[i] <= after:
            continue
        seg = drn[i:i + ONSET_RUN + 1]
        if np.all(seg[:ONSET_RUN] > k) and np.all(np.diff(seg) > 0):
            return int(c[i])
    return None


def auto_baseline(c: np.ndarray, y: np.ndarray, s: CtSettings) -> dict:
    """Iterate: fit start..end, find the onset, end the baseline ONSET_BACK
    cycles before it (at least BASELINE_MIN_LEN cycles, moving the start
    earlier if needed), until the window is stable."""
    S = int(s.baseline_start)
    N = int(c[-1])
    E = min(15, N)
    seen = set()
    for _ in range(15):
        slope, icpt, sig = fit_baseline(c, y, S, E)
        drn = y - _line(c, slope, icpt)
        on = find_onset(c, drn, sig, after=S + 1)
        newE = N if on is None else max(on - ONSET_BACK, S + BASELINE_MIN_LEN - 1)
        newS = S
        if on is not None and on - ONSET_BACK < S + BASELINE_MIN_LEN - 1:
            newS = max(1, on - ONSET_BACK - BASELINE_MIN_LEN + 1)
            newE = newS + BASELINE_MIN_LEN - 1
        if (newS, newE) == (S, E) or (newS, newE) in seen:
            S, E = newS, newE
            break
        seen.add((S, E))
        S, E = newS, newE
    slope, icpt, sig = fit_baseline(c, y, S, E)
    drn = y - _line(c, slope, icpt)
    on = find_onset(c, drn, sig, after=S + 1)
    return dict(start=int(S), end=int(E), slope=slope, intercept=icpt, sigma=sig, onset=on, drn=drn)


def fixed_baseline(c: np.ndarray, y: np.ndarray, start: int, end: int) -> dict:
    N = int(c[-1])
    S = max(1, min(int(start), N))
    E = max(S, min(int(end), N))
    slope, icpt, sig = fit_baseline(c, y, S, E)
    drn = y - _line(c, slope, icpt)
    return dict(start=S, end=E, slope=slope, intercept=icpt, sigma=sig,
                onset=find_onset(c, drn, sig, after=S + 1), drn=drn)


def exp_region(c: np.ndarray, drn: np.ndarray, sig: float) -> Optional[Tuple[float, float, float, int]]:
    """(lower dRn, upper dRn, max per-cycle growth, cycle of the 2nd-derivative
    maximum) of the exponential phase, or None."""
    pos = drn > 0
    if pos.sum() < 4:
        return None
    lo_level = EXP_LO_K * sig
    z = smooth3(drn)
    d2 = np.full_like(z, -np.inf)
    d2[1:-1] = z[2:] - 2 * z[1:-1] + z[:-2]
    sdm = int(np.argmax(d2))
    idx = [i for i in range(len(c) - 1) if drn[i] > lo_level and drn[i + 1] > 0 and i <= sdm]
    if not idx:
        return None
    g = max(drn[i + 1] / drn[i] for i in idx)
    up = drn[sdm]
    if up <= lo_level:
        return None
    return float(lo_level), float(up), float(g), int(c[sdm])


def auto_threshold(lows: np.ndarray, highs: np.ndarray, q: float = THR_Q
                   ) -> Tuple[float, float, float, Optional[str]]:
    """(threshold, lo, hi, flag): geometric middle of the overlap of the
    exponential regions (robust quantiles); THR_FALLBACK when they don't
    overlap and wells had to be dropped."""
    lows = np.asarray(lows, dtype=float)
    ups = np.asarray(highs, dtype=float)
    lo = float(np.quantile(lows, q))
    hi = float(np.quantile(ups, 1 - q))
    flag = None
    if hi <= lo:
        order = np.argsort(ups)
        keep = list(order)
        while len(keep) > 1 and ups[keep].min() <= lows[keep].max():
            keep.pop(0)
        lo, hi = float(lows[keep].max()), float(ups[keep].min())
        flag = "THR_FALLBACK"
    return float(math.sqrt(lo * hi)), lo, hi, flag


def _crossings(drn: np.ndarray, thr: float) -> List[int]:
    return [k for k in range(len(drn) - 1) if drn[k] < thr <= drn[k + 1]]


def ct_crossing(c: np.ndarray, drn: np.ndarray, thr: float, log_interp: bool = True) -> Optional[float]:
    """Last upward crossing (scan back from the final cycle). None when the
    final dRn is below the threshold or the curve is above it from cycle 1."""
    if thr is None or not thr > 0 or drn[-1] < thr:
        return None
    for k in range(len(c) - 2, -1, -1):
        if drn[k] < thr <= drn[k + 1]:
            a, b = drn[k], drn[k + 1]
            if log_interp and a > 0:
                return float(c[k] + (math.log(thr) - math.log(a)) / (math.log(b) - math.log(a)))
            return float(c[k] + (thr - a) / (b - a))
    return None


def melt_derivative(temp: np.ndarray, fluor: np.ndarray, step: float = MELT_GRID,
                    window_c: float = MELT_SG_WINDOW_C) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(grid, F on the grid, -dF/dT on the grid) from one well's own
    temperatures. Empty arrays if there are too few points."""
    T = np.asarray(temp, dtype=float)
    F = np.asarray(fluor, dtype=float)
    ok = np.isfinite(T) & np.isfinite(F)
    T, F = T[ok], F[ok]
    if T.size < 5:
        return np.zeros(0), np.zeros(0), np.zeros(0)
    order = np.argsort(T, kind="stable")
    T, F = T[order], F[order]
    g = np.arange(math.ceil(T[0] * 10) / 10, T[-1], step)
    win = int(round(window_c / step)) | 1
    if g.size <= win:
        return np.zeros(0), np.zeros(0), np.zeros(0)
    f = np.interp(g, T, F)
    d = -savgol_filter(f, win, 2, deriv=1, delta=step)
    return g, f, d


def melt_peaks(temp: np.ndarray, fluor: np.ndarray, s: CtSettings) -> dict:
    """Peaks of -dF/dT within the melt range by prominence; peaks below
    melt_peak_frac of the main one are dropped. {peaks: [{tm, prom, rel,
    fwhm}] (main first), top_prom}."""
    g, _f, d = melt_derivative(temp, fluor)
    if g.size == 0:
        return dict(peaks=[], top_prom=0.0)
    lo, hi = s.melt_range
    m = (g >= lo) & (g <= hi)
    gg, dd = g[m], d[m]
    if gg.size < 3:
        return dict(peaks=[], top_prom=0.0)
    pk, prop = find_peaks(dd, distance=int(MELT_MIN_SEP_C / MELT_GRID), prominence=0, width=0)
    if len(pk) == 0:
        return dict(peaks=[], top_prom=0.0)
    prom = prop["prominences"]
    top = prom.max()
    peaks = []
    for j, i in enumerate(pk):
        if prom[j] < s.melt_peak_frac * top:
            continue
        off = 0.0
        if 0 < i < len(dd) - 1:
            y0, y1, y2 = dd[i - 1], dd[i], dd[i + 1]
            den = y0 - 2 * y1 + y2
            off = 0.5 * (y0 - y2) / den if den != 0 else 0.0
        peaks.append(dict(tm=float(gg[i] + off * MELT_GRID), prom=float(prom[j]), rel=float(prom[j] / top),
                          fwhm=float(prop["widths"][j] * MELT_GRID)))
    peaks.sort(key=lambda p: -p["prom"])
    return dict(peaks=peaks, top_prom=float(top))


# ── Whole run ───────────────────────────────────────────────────────────────

def analyse_run(curves: dict, layout: Dict[str, Tuple[str, str]], s: CtSettings,
                omitted: Sequence[str] = ()) -> Tuple[List[WellResult], List[GeneResult]]:
    """curves = {"wells": [names], "amp_reporter": (n, cycles), "amp_passive":
    (n, cycles) or None, "melt_temp": (n, m) or None, "melt_reporter": ...}.
    Only wells in `layout` (well -> (gene, sample)) are analysed, in the
    order of curves["wells"]. Omitted wells get results too, but are left out
    of each gene's threshold and reference Tm (as the vendor software does)."""
    names = list(curves["wells"])
    rep_all = np.asarray(curves["amp_reporter"], dtype=float)
    pas_all = curves.get("amp_passive")
    pas_all = None if pas_all is None else np.asarray(pas_all, dtype=float)
    mt_all, mf_all = curves.get("melt_temp"), curves.get("melt_reporter")
    has_melt = mt_all is not None and mf_all is not None and np.asarray(mt_all).size > 0
    n_cyc = rep_all.shape[1]
    c = np.arange(1, n_cyc + 1)
    om = set(omitted)

    sel = [i for i, w in enumerate(names) if w in layout]
    rox_med_plate = None
    if pas_all is not None and sel:
        rox_med_plate = float(np.median(np.median(pas_all[sel], 1)))

    wells: Dict[str, dict] = {}
    for i in sel:
        w = names[i]
        gene, smp = layout[w]
        gs = s.for_gene(gene)
        flags: List[str] = []
        R = pas_all[i] if pas_all is not None else None
        rmed = float(np.median(R)) if R is not None else None
        if R is not None and rox_med_plate is not None:
            if rmed < NOSIGNAL * rox_med_plate:
                flags.append("NOSIGNAL")
            if rmed < PRFLOW * rox_med_plate:
                flags.append("PRFLOW")
        elif R is None and not np.any(rep_all[i]):
            flags.append("NOSIGNAL")
        y = rn(rep_all[i], R)
        if gs.smoothing:
            y = smooth3(y)
        if gs.baseline_mode == "fixed":
            bl = fixed_baseline(c, y, gs.baseline_start, gs.baseline_end)
        else:
            bl = auto_baseline(c, y, gs)
        if bl["onset"] is not None and bl["onset"] - ONSET_BACK < gs.baseline_start:
            flags.append("BLSHORT")
        ex = exp_region(c, bl["drn"], bl["sigma"])
        wells[w] = dict(gene=gene, sample=smp, idx=i, rox=R, bl=bl, ex=ex, flags=flags, rox_med=rmed, gs=gs)

    for w, x in wells.items():
        drn, ex = x["bl"]["drn"], x["ex"]
        amp = ("NOSIGNAL" not in x["flags"] and x["bl"]["onset"] is not None and ex is not None
               and ex[2] >= x["gs"].min_growth and drn[-1] >= x["gs"].min_final_drn)
        x["amp"] = bool(amp)
        if not amp:
            x["flags"].append("NOAMP")
            if ex is None and x["bl"]["onset"] is not None:
                x["flags"].append("EXPFAIL")

    genes: List[str] = []
    for x in wells.values():
        if x["gene"] not in genes:
            genes.append(x["gene"])
    thr: Dict[str, dict] = {}
    for gene in genes:
        gs = s.for_gene(gene)
        xs = [x for w, x in wells.items() if x["gene"] == gene and x["amp"] and w not in om]
        auto = dict(value=None, lo=None, hi=None, flag=None)
        if xs:
            lows = np.array([x["ex"][0] for x in xs])
            ups = np.array([x["ex"][1] for x in xs])
            v, lo, hi, flag = auto_threshold(lows, ups)
            auto = dict(value=v, lo=lo, hi=hi, flag=flag)
        if gs.threshold_mode == "fixed":
            thr[gene] = dict(value=float(gs.threshold), lo=auto["lo"], hi=auto["hi"], n=len(xs), flag=None,
                             auto=auto["value"], mode="fixed", bl_mode=gs.baseline_mode)
        elif not xs:
            thr[gene] = dict(value=None, lo=None, hi=None, n=0, flag="THOLDFAIL", auto=None, mode="auto",
                             bl_mode=gs.baseline_mode)
        else:
            thr[gene] = dict(value=auto["value"], lo=auto["lo"], hi=auto["hi"], n=len(xs), flag=auto["flag"],
                             auto=auto["value"], mode="auto", bl_mode=gs.baseline_mode)

    for w, x in wells.items():
        t = thr[x["gene"]]["value"]
        drn = x["bl"]["drn"]
        gs = x["gs"]
        ct = ct_crossing(c, drn, t) if (t and x["amp"]) else None
        x["ct"] = ct
        x["ct_raw"] = ct_crossing(c, drn, t) if t else None
        if ct is None and x["amp"]:
            x["flags"].append("CTFAIL")
        if ct is not None:
            R = x["rox"]
            if R is not None and x["rox_med"]:
                lo = int(max(1, math.floor(ct) - 2))
                hi = int(min(len(c), math.ceil(ct) + 2))
                seg = R[lo - 1:hi]
                drop = (seg.max() - seg.min()) / x["rox_med"] >= PRFDROP
                if not drop:
                    # The last crossing was used; if the curve crossed earlier
                    # too, a ROX change in between (e.g. a bubble after the
                    # real rise) may have pushed the Ct late: flag it.
                    cr = _crossings(drn, t)
                    if len(cr) > 1:
                        seg2 = R[cr[0]:hi]
                        drop = (seg2.max() - seg2.min()) / x["rox_med"] >= PRFDROP
                if drop:
                    x["flags"].append("PRFDROP")
            if ct > gs.late_ct:
                x["flags"].append("LATE_CT")
            if x["ex"] and not (x["ex"][0] <= t <= x["ex"][1]):
                x["flags"].append("THR_OUTSIDE_EXP")
        x["peaks"] = []

    if has_melt:
        mt_all = np.asarray(mt_all, dtype=float)
        mf_all = np.asarray(mf_all, dtype=float)
        for w, x in wells.items():
            if "NOSIGNAL" in x["flags"]:
                x["melt"] = dict(peaks=[], top_prom=0.0)
                continue
            i = x["idx"]
            norm = max(x["rox_med"], 1.0) if x["rox_med"] is not None else 1.0
            x["melt"] = melt_peaks(mt_all[i], mf_all[i] / norm, x["gs"])
        for gene in genes:
            early: List[dict] = []
            amp = [x for w, x in wells.items() if x["gene"] == gene and x["amp"] and w not in om
                   and x["melt"]["peaks"] and x["ct"] is not None]
            if amp:
                med_ct = np.median([x["ct"] for x in amp])
                early = [x for x in amp if x["ct"] <= med_ct]
            gtm = float(np.median([x["melt"]["peaks"][0]["tm"] for x in early])) if early else None
            gprom = float(np.median([x["melt"]["top_prom"] for x in early])) if early else None
            thr[gene]["tm_median"] = gtm
            for x in wells.values():
                if x["gene"] != gene or "NOSIGNAL" in x["flags"]:
                    continue
                pk = x["melt"]["peaks"]
                if not pk or gprom is None or x["melt"]["top_prom"] < NO_PRODUCT_FRAC * gprom:
                    x["flags"].append("NO_MELT_PRODUCT")
                    x["melt"]["peaks"] = []
                    continue
                if len(pk) > 1:
                    x["flags"].append("MTP")
                if abs(pk[0]["tm"] - gtm) > x["gs"].tm_shift_c:
                    x["flags"].append("TM_SHIFT")
                if any(p["tm"] < gtm - LOW_TM_DELTA and p["tm"] < LOW_TM_ABS for p in pk):
                    x["flags"].append("LOW_TM_PEAK")
            for x in wells.values():
                if x["gene"] == gene:
                    x["peaks"] = x["melt"]["peaks"]

    results: List[WellResult] = []
    for w, x in wells.items():
        ct, ct_raw = x["ct"], x["ct_raw"]
        if ct is not None:
            status = 1
        elif ct_raw is not None and "NOSIGNAL" not in x["flags"]:
            status = 0
        else:
            status = -1
        called = ct if ct is not None else (ct_raw if status == 0 and x["gs"].keep_inconclusive else None)
        bl = x["bl"]
        results.append(WellResult(
            well=w, gene=x["gene"], sample=x["sample"], ct=called, ct_raw=ct_raw, amp_status=status,
            baseline=(int(bl["start"]), int(bl["end"])), bl_slope=float(bl["slope"]),
            bl_intercept=float(bl["intercept"]), sigma=float(bl["sigma"]),
            tm=[p["tm"] for p in x["peaks"]], tm_rel=[p["rel"] for p in x["peaks"]],
            rox_median=x["rox_med"], flags=list(x["flags"])))
    gene_results = [GeneResult(gene=g, threshold=thr[g]["value"], threshold_mode=thr[g]["mode"],
                               exp_lo=thr[g]["lo"], exp_hi=thr[g]["hi"], n_amp=int(thr[g]["n"]),
                               tm_ref=thr[g].get("tm_median"),
                               flags=[thr[g]["flag"]] if thr[g]["flag"] else [],
                               baseline_mode=thr[g]["bl_mode"], threshold_auto=thr[g]["auto"])
                    for g in genes]
    return results, gene_results


def drn_curve(reporter: np.ndarray, passive: Optional[np.ndarray], slope: float, intercept: float,
              smoothing: bool = False) -> Tuple[np.ndarray, np.ndarray]:
    """(Rn, dRn) for display, from the stored raw curve and baseline line."""
    y = rn(reporter, passive)
    if smoothing:
        y = smooth3(y)
    c = np.arange(1, len(y) + 1)
    return y, y - _line(c, slope, intercept)
