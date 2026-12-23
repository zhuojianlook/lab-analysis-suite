/* Curve maths for the QC curves view: which values each plot mode draws, axis
   ranges and ticks, the log transform, plate geometry, replicate groups and
   colours. Pure (no React), so it is unit-tested. The engine does the Ct /
   melt analysis; nothing here changes a result. */

import type { QpcrCurvesResponse, QpcrQcWell } from "../../api/client";
import { worstSeverity } from "./qpcrLabels";

export type QcPlotMode = "amp-log" | "amp-lin" | "rn" | "melt-d" | "melt-f";

export const PLOT_MODES: { value: QcPlotMode; label: string; help: string }[] = [
  { value: "amp-log", label: "ΔRn (log)", help: "Amplification: baseline-corrected signal on a log scale — the exponential phase is a straight line" },
  { value: "amp-lin", label: "ΔRn", help: "Amplification: baseline-corrected signal" },
  { value: "rn", label: "Rn", help: "Amplification: raw SYBR signal divided by the ROX reference dye, before baseline correction" },
  { value: "melt-d", label: "Melt peaks", help: "Melt curve derivative (−dF/dT); one peak per product, at its Tm" },
  { value: "melt-f", label: "Melt", help: "Melt curve: fluorescence as the temperature rises" },
];

export const isAmpMode = (m: QcPlotMode) => m === "amp-log" || m === "amp-lin" || m === "rn";
export const isMeltMode = (m: QcPlotMode) => m === "melt-d" || m === "melt-f";

/** Smallest ΔRn drawn on the log scale; values at or below 0 are clamped to it. */
export const LOG_FLOOR = 1e-3;

/** log10 of each value, clamping non-positive / non-finite values to `floor`. */
export function logSafe(values: readonly number[], floor = LOG_FLOOR): number[] {
  const lf = Math.log10(floor);
  return values.map((v) => (Number.isFinite(v) && v > floor ? Math.log10(v) : lf));
}

/** Min and max over several arrays (non-finite values ignored); [0, 1] when empty. */
export function extent(arrays: readonly (readonly number[])[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const a of arrays) for (const v of a) { if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  if (lo === Infinity) return [0, 1];
  if (lo === hi) return [lo - 0.5, hi + 0.5];
  return [lo, hi];
}

/** About `n` round tick values covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, n = 6): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / Math.max(1, n);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

/** Decades (log10 values) inside [lo, hi] for a log axis. */
export function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let e = Math.ceil(lo - 1e-9); e <= hi + 1e-9; e++) out.push(e);
  return out.length ? out : [Math.round(lo)];
}

/** A linear map from [d0, d1] to [r0, r1]. */
export function linScale(d0: number, d1: number, r0: number, r1: number): (v: number) => number {
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  return (v) => r0 + (v - d0) * k;
}

/** ΔRn from Rn with a straight baseline fitted over cycles [start, end]
 *  (inclusive, by cycle number). Used to show a previewed baseline before it
 *  is saved; returns null when the window has fewer than 2 cycles. */
export function baselineCorrect(cycles: readonly number[], rn: readonly number[], baseline: readonly [number, number]): number[] | null {
  const [s, e] = baseline;
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < cycles.length && i < rn.length; i++) {
    const c = cycles[i];
    const y = rn[i];
    if (c < s || c > e || !Number.isFinite(y)) continue;
    n++; sx += c; sy += y; sxx += c * c; sxy += c * y;
  }
  if (n < 2) return null;
  const den = n * sxx - sx * sx;
  const slope = den === 0 ? 0 : (n * sxy - sx * sy) / den;
  const icpt = (sy - slope * sx) / n;
  return rn.map((y, i) => y - (icpt + slope * cycles[i]));
}

/** Linear interpolation of ys at x (xs ascending); null outside the range. */
export function interpAt(xs: readonly number[], ys: readonly number[], x: number): number | null {
  if (!xs.length || x < xs[0] || x > xs[xs.length - 1]) return null;
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
  const dx = xs[hi] - xs[lo];
  return dx === 0 ? ys[lo] : ys[lo] + ((ys[hi] - ys[lo]) * (x - xs[lo])) / dx;
}

export interface Series { id: string; x: number[]; y: number[] }

/** The x/y values a plot mode draws for each well of a curves response. Amp
 *  modes: x = cycle; melt modes: x = °C. `drnOverride` replaces a well's ΔRn
 *  (preview of a new baseline). amp-log returns log10(ΔRn), clamped. */
export function seriesFor(
  mode: QcPlotMode, curves: QpcrCurvesResponse, drnOverride?: ReadonlyMap<string, number[]>,
): Series[] {
  if (isAmpMode(mode)) {
    return curves.amp.map((a) => {
      const drn = drnOverride?.get(a.well) ?? a.drn;
      const y = mode === "rn" ? a.rn : mode === "amp-log" ? logSafe(drn) : drn;
      return { id: a.well, x: curves.cycles.slice(0, y.length), y };
    });
  }
  return curves.melt.map((m) => ({ id: m.well, x: m.t, y: mode === "melt-d" ? m.d : m.f }));
}

/** Nearest point (screen units) among projected series, within `maxDist` px. */
export function nearestSeries(
  series: readonly { id: string; px: readonly number[]; py: readonly number[] }[], x: number, y: number, maxDist = 14,
): string | null {
  let best: string | null = null;
  let bestD = maxDist * maxDist;
  for (const s of series) {
    for (let i = 0; i < s.px.length; i++) {
      const dx = s.px[i] - x;
      const dy = s.py[i] - y;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = s.id; }
      // Also the segment to the next point, so a steep curve is easy to hit.
      if (i + 1 < s.px.length) {
        const ex = s.px[i + 1] - s.px[i];
        const ey = s.py[i + 1] - s.py[i];
        const len = ex * ex + ey * ey;
        if (len > 0) {
          const t = Math.max(0, Math.min(1, ((x - s.px[i]) * ex + (y - s.py[i]) * ey) / len));
          const qx = s.px[i] + t * ex - x;
          const qy = s.py[i] + t * ey - y;
          const q = qx * qx + qy * qy;
          if (q < bestD) { bestD = q; best = s.id; }
        }
      }
    }
  }
  return best;
}

// ── wells and plates ─────────────────────────────────────────────────────

const WELL_RE = /^([A-Za-z]{1,2})0*(\d{1,3})$/;

/** "B10" -> { row: 1, col: 9 } (0-based); null when not a well name. */
export function parseWell(w: string): { row: number; col: number } | null {
  const m = WELL_RE.exec(w.trim());
  if (!m) return null;
  const letters = m[1].toUpperCase();
  const row = letters.length === 1 ? letters.charCodeAt(0) - 65 : (letters.charCodeAt(0) - 64) * 26 + letters.charCodeAt(1) - 65;
  const col = Number(m[2]) - 1;
  return col >= 0 ? { row, col } : null;
}

/** Plate order (A1, A2 … A12, B1 …); unparseable names last, alphabetically. */
export function compareWells(a: string, b: string): number {
  const pa = parseWell(a);
  const pb = parseWell(b);
  if (pa && pb) return pa.row - pb.row || pa.col - pb.col;
  if (pa) return -1;
  if (pb) return 1;
  return a.localeCompare(b);
}

export const ROW_LETTERS = (n: number) => Array.from({ length: n }, (_, i) => (i < 26 ? String.fromCharCode(65 + i) : `A${String.fromCharCode(65 + i - 26)}`));

/** Plate rows x columns: the file's when known, else the smallest standard
 *  plate (96 or 384) that holds every well, else just big enough. */
export function plateGeometry(rows: number | null | undefined, cols: number | null | undefined, wells: readonly string[]): { rows: number; cols: number } {
  if (rows && cols) return { rows, cols };
  let r = 0;
  let c = 0;
  for (const w of wells) { const p = parseWell(w); if (p) { r = Math.max(r, p.row + 1); c = Math.max(c, p.col + 1); } }
  if (r <= 8 && c <= 12) return { rows: 8, cols: 12 };
  if (r <= 16 && c <= 24) return { rows: 16, cols: 24 };
  return { rows: r, cols: c };
}

// ── replicate groups ─────────────────────────────────────────────────────

export const groupKey = (w: Pick<QpcrQcWell, "gene" | "sample">) => `${w.gene}\u0000${w.sample}`;

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface GroupStat { n: number; median: number | null; sd: number | null }

/** Per gene × sample: how many wells have a value, their median and SD.
 *  Omitted wells and undetermined wells don't count. */
export function replicateStats(wells: readonly QpcrQcWell[]): Map<string, GroupStat> {
  const vals = new Map<string, number[]>();
  for (const w of wells) {
    const k = groupKey(w);
    if (!vals.has(k)) vals.set(k, []);
    if (!w.omitted && w.ct != null && Number.isFinite(w.ct)) vals.get(k)!.push(w.ct);
  }
  const out = new Map<string, GroupStat>();
  for (const [k, v] of vals) {
    if (!v.length) { out.set(k, { n: 0, median: null, sd: null }); continue; }
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    const sd = v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1)) : null;
    out.set(k, { n: v.length, median: median(v), sd });
  }
  return out;
}

/** Wells whose group's SD is above `limit` (only wells that count: not omitted, with a value). */
export function highSdWells(wells: readonly QpcrQcWell[], limit = 0.5): Set<string> {
  const st = replicateStats(wells);
  return new Set(wells.filter((w) => !w.omitted && w.ct != null && (st.get(groupKey(w))?.sd ?? 0) > limit).map((w) => w.well));
}

/** A well's value minus its group's median (null without a value or a median). */
export function deltaFromMedian(w: QpcrQcWell, stats: ReadonlyMap<string, GroupStat>): number | null {
  const m = stats.get(groupKey(w))?.median;
  return w.ct == null || m == null ? null : w.ct - m;
}

/** The well's flags plus the derived ones: INCONCLUSIVE (crossed but failed
 *  checks) and HIGHSD (from the engine's replicate check). */
export function wellFlags(w: Pick<QpcrQcWell, "flags" | "amp_status" | "highsd">): string[] {
  const out = [...(w.flags ?? [])];
  if (w.amp_status === 0 && !out.includes("INCONCLUSIVE")) out.push("INCONCLUSIVE");
  if (w.highsd && !out.includes("HIGHSD")) out.push("HIGHSD");
  return out;
}

export const isFlagged = (w: Pick<QpcrQcWell, "flags" | "amp_status" | "highsd">) => wellFlags(w).length > 0;

/** Which wells a view shows: optionally only flagged ones, optionally hiding omitted ones. */
export function visibleWells<W extends QpcrQcWell>(wells: readonly W[], opts: { flaggedOnly: boolean; showOmitted: boolean }): W[] {
  return wells.filter((w) => (opts.showOmitted || !w.omitted) && (!opts.flaggedOnly || isFlagged(w)));
}

// ── colours ──────────────────────────────────────────────────────────────

export const SAMPLE_PALETTE = ["#5a9bd5", "#63b36a", "#e07b7f", "#e0b05a", "#a487c9", "#4fb8b8", "#c98bb9", "#b4b456", "#7f9fd8", "#d98f5a"];
export const OMITTED_COLOR = "#6e6e73";
export const FLAG_COLORS = { ok: "#4fb88a", info: "#5a9bd5", warn: "#e0a44a", error: "#e5534b", none: "#8e8e93" } as const;

/** A stable colour per sample, in the given order. */
export function sampleColors(samples: readonly string[]): Map<string, string> {
  return new Map(samples.map((s, i) => [s, SAMPLE_PALETTE[i % SAMPLE_PALETTE.length]]));
}

/** Colour for "colour by flag": worst flag severity; green when clean; grey when omitted. */
export function flagColor(w: Pick<QpcrQcWell, "flags" | "amp_status" | "highsd" | "omitted">): string {
  if (w.omitted) return OMITTED_COLOR;
  const sev = worstSeverity(wellFlags(w));
  return sev ? FLAG_COLORS[sev] : FLAG_COLORS.ok;
}

const CT_STOPS = ["#fde725", "#5ec962", "#21918c", "#3b528b", "#440154"]; // early (bright) -> late (dark)

function mix(a: string, b: string, t: number): string {
  const p = (h: string, i: number) => parseInt(h.slice(1 + 2 * i, 3 + 2 * i), 16);
  const c = (i: number) => Math.round(p(a, i) + (p(b, i) - p(a, i)) * t).toString(16).padStart(2, "0");
  return `#${c(0)}${c(1)}${c(2)}`;
}

/** Heat colour for a value in [lo, hi]: early = bright, late = dark. */
export function ctColor(ct: number, lo: number, hi: number): string {
  const t = hi > lo ? Math.max(0, Math.min(1, (ct - lo) / (hi - lo))) : 0.5;
  const x = t * (CT_STOPS.length - 1);
  const i = Math.min(CT_STOPS.length - 2, Math.floor(x));
  return mix(CT_STOPS[i], CT_STOPS[i + 1], x - i);
}

/** Format a value with `d` decimals, or a dash. */
export const fmt = (v: number | null | undefined, d = 2) => (v == null || !Number.isFinite(v) ? "–" : v.toFixed(d));

/** The cycle where a well's dot goes on the amplification plot: where its curve
 *  crosses the app's threshold line. For runs that use the QuantStudio
 *  software's Ct ("vendor"), that is the app's own crossing (ct_raw), not the
 *  vendor Ct, which belongs to the vendor's threshold and would sit off the
 *  curve. `used` = the well has a value in the analysis (circle, not diamond). */
export function markerCycle(w: Pick<QpcrQcWell, "ct" | "ct_raw">, vendor: boolean): { x: number; used: boolean } | null {
  const x = vendor ? w.ct_raw ?? w.ct : w.ct ?? w.ct_raw;
  return x == null ? null : { x, used: w.ct != null };
}

/** The user's gene choice in the QC view: undefined = not chosen yet, null = "All genes". */
export type GeneChoice = string | null | undefined;

/** The gene the QC view shows, from the user's choice and the run's genes.
 *  Returns undefined while the run's genes are not known yet (loading), so
 *  nothing is fetched for a gene that is about to change. A chosen gene the run
 *  doesn't have falls back to the first gene (runs with curves) or all genes. */
export function resolveGene(choice: GeneChoice, genes: readonly string[] | null, hasCurves: boolean): string | null | undefined {
  if (genes === null) return undefined;
  if (choice === null) return null;
  if (choice !== undefined && genes.includes(choice)) return choice;
  return hasCurves && genes.length ? genes[0] : null;
}

/** What the QC view does when the run it shows changes. A different run (by
 *  name) drops the note about the old one and closes a settings panel whose
 *  draft belongs to another run; the same run under a new id (after omit /
 *  apply) keeps both. null = nothing changed. */
export function shownRunChange(
  prevName: string | null, nextName: string | null, draftFor: string | null,
): { clearNote: boolean; closeSettings: boolean } | null {
  if (prevName === nextName) return null;
  return { clearNote: true, closeSettings: draftFor !== nextName };
}

/** SVG path data for a projected line. */
export function pathData(px: readonly number[], py: readonly number[]): string {
  let d = "";
  for (let i = 0; i < px.length; i++) d += `${i ? "L" : "M"}${px[i].toFixed(1)} ${py[i].toFixed(1)}`;
  return d;
}
