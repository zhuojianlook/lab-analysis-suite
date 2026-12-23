/* Analysis settings of a QuantStudio run (CtSettings): defaults, per-gene
   overrides and the plain-language method notes. Pure, unit-tested. */

import type { CtGeneSettings, CtSettings, QpcrFileSettings, QpcrQcGene, QpcrQcResponse } from "../../api/client";

/** The app's defaults (matches the engine's CtSettings defaults). */
export const DEFAULT_CT_SETTINGS: CtSettings = {
  baseline_mode: "auto", baseline_start: 3, baseline_end: 15,
  threshold_mode: "auto", threshold: 0.2,
  smoothing: false, keep_inconclusive: false, late_ct: 35, genes: {},
};

/** Defaults for a run: auto threshold / baseline unless the file says the run
 *  was set to a manual one, then that value. Smoothing always starts off. */
export function defaultCtSettings(fs: QpcrFileSettings | null | undefined): CtSettings {
  const s: CtSettings = { ...DEFAULT_CT_SETTINGS, genes: {} };
  if (fs?.auto_threshold === false && typeof fs.threshold === "number" && fs.threshold > 0) {
    s.threshold_mode = "fixed";
    s.threshold = fs.threshold;
  }
  if (fs?.auto_baseline === false && Array.isArray(fs.baseline) && fs.baseline.length === 2) {
    s.baseline_mode = "fixed";
    [s.baseline_start, s.baseline_end] = fs.baseline;
  }
  return s;
}

/** Drop empty per-gene entries (a gene set back to "run default" in every field). */
export function cleanGenes(genes: Record<string, CtGeneSettings>): Record<string, CtGeneSettings> {
  const out: Record<string, CtGeneSettings> = {};
  for (const [g, o] of Object.entries(genes)) {
    const kept = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as CtGeneSettings;
    if (Object.keys(kept).length) out[g] = kept;
  }
  return out;
}

/** The settings that apply to one gene (run settings + that gene's overrides). */
export function forGene(s: CtSettings, gene: string): Pick<CtSettings, "baseline_mode" | "baseline_start" | "baseline_end" | "threshold_mode" | "threshold"> {
  const o = s.genes?.[gene] ?? {};
  return {
    baseline_mode: o.baseline_mode ?? s.baseline_mode,
    baseline_start: o.baseline_start ?? s.baseline_start,
    baseline_end: o.baseline_end ?? s.baseline_end,
    threshold_mode: o.threshold_mode ?? s.threshold_mode,
    threshold: o.threshold ?? s.threshold,
  };
}

/** A comparable key for "are these the same settings". */
export function settingsKey(s: CtSettings): string {
  const genes = cleanGenes(s.genes ?? {});
  const g = Object.keys(genes).sort().map((k) => [k, Object.entries(genes[k]).sort()]);
  return JSON.stringify([s.baseline_mode, s.baseline_start, s.baseline_end, s.threshold_mode, s.threshold, !!s.smoothing,
    !!s.keep_inconclusive, s.late_ct, g]);
}

/** Problems that would make the engine refuse the settings (shown next to the buttons). */
export function settingsProblems(s: CtSettings, nCycles?: number | null): string[] {
  const out: string[] = [];
  const checkBl = (who: string, a: number, b: number) => {
    if (!(a >= 1) || !(b > a)) out.push(`${who}: the baseline end must come after its start (both from cycle 1).`);
    else if (nCycles && b > nCycles) out.push(`${who}: the baseline ends after the last cycle (${nCycles}).`);
    else if (b - a + 1 < 3) out.push(`${who}: the baseline needs at least 3 cycles.`);
  };
  const checkThr = (who: string, t: number) => { if (!(t > 0)) out.push(`${who}: the threshold must be above 0.`); };
  if (s.baseline_mode === "fixed") checkBl("Run", s.baseline_start, s.baseline_end);
  if (s.threshold_mode === "fixed") checkThr("Run", s.threshold);
  for (const g of Object.keys(s.genes ?? {})) {
    const e = forGene(s, g);
    if (e.baseline_mode === "fixed" && s.genes[g].baseline_mode === "fixed") checkBl(g, e.baseline_start, e.baseline_end);
    if (e.threshold_mode === "fixed" && s.genes[g].threshold_mode === "fixed") checkThr(g, e.threshold);
  }
  if (!(s.late_ct > 0)) out.push("The late-Ct limit must be above 0.");
  return out;
}

const range = (v: number[]) => {
  if (!v.length) return "";
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  return lo === hi ? lo.toFixed(3) : `${lo.toFixed(3)}–${hi.toFixed(3)}`;
};

/** "auto threshold per gene (0.142–0.310 ΔRn), auto baseline" for the settings in use. */
export function describeSettings(s: CtSettings, genes: readonly QpcrQcGene[]): string {
  const thr = genes.map((g) => g.threshold).filter((t): t is number => t != null && Number.isFinite(t));
  const custom = Object.keys(cleanGenes(s.genes ?? {})).length;
  const parts = [
    s.threshold_mode === "fixed" ? `manual threshold ${s.threshold} ΔRn` : `auto threshold per gene${thr.length ? ` (${range(thr)} ΔRn)` : ""}`,
    s.baseline_mode === "fixed" ? `baseline cycles ${s.baseline_start}–${s.baseline_end}` : "auto baseline",
  ];
  if (s.smoothing) parts.push("smoothing on");
  if (s.keep_inconclusive) parts.push("inconclusive wells keep their Ct");
  if (custom) parts.push(`${custom} gene${custom > 1 ? "s" : ""} with own settings`);
  return parts.join(", ");
}

/** "File: auto threshold, baseline 3–15, smoothing on" (what the instrument
 *  software was set to; shown for information, never applied as such). */
export function describeFileSettings(fs: QpcrFileSettings | null | undefined): string {
  if (!fs) return "";
  const parts: string[] = [];
  if (fs.auto_threshold === true) parts.push("auto threshold");
  else if (fs.auto_threshold === false) parts.push(`manual threshold${typeof fs.threshold === "number" ? ` ${fs.threshold}` : ""}`);
  if (Array.isArray(fs.baseline) && fs.baseline.length === 2) {
    parts.push(`${fs.auto_baseline ? "auto baseline (start " : "baseline "}${fs.baseline[0]}–${fs.baseline[1]}${fs.auto_baseline ? ")" : ""}`);
  } else if (fs.auto_baseline === true) parts.push("auto baseline");
  if (typeof fs.smoothing === "boolean") parts.push(`smoothing ${fs.smoothing ? "on" : "off"}`);
  return parts.length ? `File: ${parts.join(", ")}` : "";
}

/** A value rounded to `digits` significant digits (e.g. an auto threshold
 *  0.164248… -> 0.164 when it becomes the start of a manual one). */
export function roundSig(v: number, digits = 3): number {
  if (!Number.isFinite(v) || v === 0) return v;
  return Number(v.toPrecision(digits));
}

/** The method note above the QC view: where the values came from. */
export function methodNote(qc: Pick<QpcrQcResponse, "run" | "settings" | "genes">): string {
  const r = qc.run;
  if (r.instrument === "Manual entry") return "Values typed in by hand — there are no curves. You can still omit wells.";
  if (r.instrument !== "QuantStudio") {
    return `${r.value_label} values as exported by the ${r.instrument} software — the file has no curves. You can still omit wells.`;
  }
  const how = describeSettings(qc.settings, qc.genes);
  const algo = r.algo_version ? `; method ${r.algo_version}` : "";
  if (r.ct_source === "vendor") {
    return `Ct from the QuantStudio software's own analysis saved in the file. The Ct calculated by Lab Analysis Suite (${how}${algo}) is shown as “App Ct” for comparison.`;
  }
  return `Ct calculated by Lab Analysis Suite (${how}${algo}) — QuantStudio software may differ by a constant per gene.`;
}
