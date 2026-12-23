/** Sample names for the figures (display only).
 *
 *  The name a run gives a sample is often not the one a publication should
 *  show. The user can give each sample a name for the figures; the data are
 *  still matched — and combined across runs and files — by the original name,
 *  so a renamed sample keeps all its wells. Names are remembered per original
 *  name, so they come back in the next session and in any experiment that has
 *  a sample of that name. */

export const PREF_SAMPLE_NAMES = "las.qpcr.sampleNames";
const MAX_NAMES = 5000;

/** original sample name -> name on the figures (as typed). */
export type SampleNames = Record<string, string>;

/** Parse the stored value; anything malformed reads as empty. */
export function parseSampleNames(raw: string | null): SampleNames {
  try {
    const v = raw ? JSON.parse(raw) : null;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const out: SampleNames = {};
      for (const [k, name] of Object.entries(v as Record<string, unknown>)) {
        if (typeof name === "string" && name.trim() && name.trim() !== k) out[k] = name;
      }
      return out;
    }
  } catch { /* fall through */ }
  return {};
}

/** The name shown on the figures: the user's (trimmed), else the original. */
export function displayName(names: SampleNames, sample: string): string {
  return names[sample]?.trim() || sample;
}

/** Whether `sample` has a name of its own on the figures. */
export function isRenamed(names: SampleNames, sample: string): boolean {
  return displayName(names, sample) !== sample;
}

/** `names` with `sample` named `value`, kept exactly as typed — even while it
 *  passes through the original name or is only spaces (typing "Ctrl (vehicle)"
 *  for sample "Ctrl" must not clear the field at "Ctrl"); reading treats those
 *  as no rename. An empty field forgets it. At most MAX_NAMES are kept. */
export function withName(names: SampleNames, sample: string, value: string): SampleNames {
  const next = { ...names };
  delete next[sample];
  if (value) next[sample] = value;
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_NAMES))) if (k !== sample) delete next[k];
  return next;
}

/** `names` without the renames of `samples`. */
export function withoutNames(names: SampleNames, samples: readonly string[]): SampleNames {
  const next = { ...names };
  for (const s of samples) delete next[s];
  return next;
}

/** Name on the figures for each of `samples` (what the engine gets as labels). */
export function labelsFor(names: SampleNames, samples: readonly string[]): Record<string, string> {
  return Object.fromEntries(samples.map((s) => [s, displayName(names, s)]));
}

/** Names on the figures used by more than one of `samples` (they would be
 *  told apart only by colour). */
export function duplicateNames(names: SampleNames, samples: readonly string[]): string[] {
  const seen = new Map<string, number>();
  for (const s of new Set(samples)) {
    const d = displayName(names, s);
    seen.set(d, (seen.get(d) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n > 1).map(([d]) => d);
}

export function readSampleNames(): SampleNames {
  try { return parseSampleNames(localStorage.getItem(PREF_SAMPLE_NAMES)); } catch { return {}; }
}

export function writeSampleNames(names: SampleNames): void {
  try { localStorage.setItem(PREF_SAMPLE_NAMES, JSON.stringify(names)); } catch { /* ignore */ }
}
