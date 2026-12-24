/** Experiments: groups of library runs that are analysed one at a time.
 *
 *  An experiment names its runs (by run name, so a re-imported run stays in
 *  it), sits somewhere on the Experiments canvas, and keeps its own figure
 *  choices: the names samples get on the figures, the sample order, the
 *  colours and which of its runs are ticked. A run can be in several
 *  experiments, and renaming a sample in one never changes another. (Hand
 *  edits of a run's wells are different: they belong to the run, so every
 *  experiment with that run sees them.)
 *
 *  The engine stores `prefs` as given; everything about their shape is here. */

import type { QpcrExperiment } from "../../api/client";
import { parseStore, type OrderStore } from "./geneOrder";
import type { SampleNames } from "./sampleNames";

export const PREF_ACTIVE_EXPERIMENT = "las.qpcr.activeExperiment";

/** Size of an experiment's box on the canvas (px). */
export const BOX_W = 250;
export const BOX_MIN_H = 132;
export const CANVAS_PAD = 16;

export interface ExperimentPrefs {
  /** original sample name -> name on the figures */
  sample_names: SampleNames;
  sample_order: OrderStore;
  /** sample -> colour */
  colors: Record<string, string>;
  /** runs of the experiment that are NOT ticked (new runs come in ticked) */
  off: string[];
}

const HEX = /^#[0-9a-f]{6}$/i;

/** Read stored prefs; anything malformed reads as empty. */
export function parsePrefs(raw: unknown): ExperimentPrefs {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const colors: Record<string, string> = {};
  if (p.colors && typeof p.colors === "object" && !Array.isArray(p.colors)) {
    for (const [k, v] of Object.entries(p.colors as Record<string, unknown>)) if (typeof v === "string" && HEX.test(v)) colors[k] = v;
  }
  // Figure names exactly as typed (a field passing through the sample's own
  // name, or ending in a space, must not clear); displayName() reads them.
  const sample_names: SampleNames = {};
  if (p.sample_names && typeof p.sample_names === "object" && !Array.isArray(p.sample_names)) {
    for (const [k, v] of Object.entries(p.sample_names as Record<string, unknown>)) if (typeof v === "string" && v !== "") sample_names[k] = v;
  }
  return {
    sample_names,
    sample_order: parseStore(p.sample_order ? JSON.stringify(p.sample_order) : null),
    colors,
    off: Array.isArray(p.off) ? [...new Set(p.off.filter((x): x is string => typeof x === "string"))] : [],
  };
}

/** What is sent to the engine (plain JSON). */
export function prefsJson(p: ExperimentPrefs): Record<string, unknown> {
  return { v: 1, sample_names: p.sample_names, sample_order: p.sample_order, colors: p.colors, off: p.off };
}

/** "Experiment N" with the lowest N not yet used. */
export function freshExperimentName(exps: readonly Pick<QpcrExperiment, "name">[]): string {
  const used = new Set(exps.map((e) => e.name.trim().toLowerCase()));
  for (let n = 1; ; n++) if (!used.has(`experiment ${n}`)) return `Experiment ${n}`;
}

/** `runs` with `name` added at the end (once). */
export function withRun(runs: readonly string[], name: string): string[] {
  return runs.includes(name) ? [...runs] : [...runs, name];
}

export function withoutRun(runs: readonly string[], name: string): string[] {
  return runs.filter((r) => r !== name);
}

/** How tall a box is drawn with `n` runs in it (rough; for placing new boxes). */
export function boxHeight(n: number): number {
  return Math.max(BOX_MIN_H, 86 + 34 * Math.max(1, n));
}

/** A free place for a new box: the first spot on a grid (left to right, then
 *  down) that doesn't overlap a box already there. */
export function freeSpot(exps: readonly Pick<QpcrExperiment, "x" | "y" | "runs">[], width: number): { x: number; y: number } {
  const cols = Math.max(1, Math.floor((Math.max(width, BOX_W + 2 * CANVAS_PAD) - CANVAS_PAD) / (BOX_W + CANVAS_PAD)));
  const overlaps = (x: number, y: number) => exps.some((e) =>
    x < e.x + BOX_W + 8 && e.x < x + BOX_W + 8 && y < e.y + boxHeight(e.runs.length) + 8 && e.y < y + BOX_MIN_H + 8);
  for (let row = 0; row < 200; row++) {
    for (let c = 0; c < cols; c++) {
      const x = CANVAS_PAD + c * (BOX_W + CANVAS_PAD), y = CANVAS_PAD + row * (BOX_MIN_H + CANVAS_PAD);
      if (!overlaps(x, y)) return { x, y };
    }
  }
  return { x: CANVAS_PAD, y: CANVAS_PAD };
}

/** Keep a box on the canvas (never left of / above its origin). */
export function clampPos(x: number, y: number): { x: number; y: number } {
  return { x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)) };
}

/** The experiments a run belongs to. */
export function experimentsOf(exps: readonly QpcrExperiment[], run: string): QpcrExperiment[] {
  return exps.filter((e) => e.runs.includes(run));
}
