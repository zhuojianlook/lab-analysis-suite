/* Display words for qPCR values, instruments and QC flags. Pure, unit-tested.

   Value names: Roche LightCycler reports Cp, Thermo QuantStudio Ct; both are
   the same kind of number (MIQE calls it Cq). A selection that mixes the two
   is labelled "Cq". Only the display changes: request keys and CSV columns
   stay Cp / dCp / ddCp. */

import type { QpcrLibraryRun, QpcrValueLabel } from "../../api/client";

export type ValueWord = QpcrValueLabel | "Cq";

/** The word for the values of these runs: all the same -> that word; mixed -> "Cq";
 *  no runs -> "Cp" (the app's long-standing default). */
export function valueLabel(runs: readonly Pick<QpcrLibraryRun, "value_label">[]): ValueWord {
  const words = new Set(runs.map((r) => r.value_label ?? "Cp"));
  if (words.size === 0) return "Cp";
  if (words.size === 1) return [...words][0];
  return "Cq";
}

/** "LightCycler" | "QuantStudio" | "Manual entry" (older engines send no instrument). */
export function instrumentLabel(r: Pick<QpcrLibraryRun, "instrument" | "source">): string {
  if (r.instrument) return r.instrument;
  return r.source === "manual" ? "Manual entry" : r.source === "quantstudio" ? "QuantStudio" : "LightCycler";
}

export type FlagSeverity = "info" | "warn" | "error";
export interface FlagText { short: string; help: string; severity: FlagSeverity }

/** Plain-language explanations of the QC flag codes the engine stores. */
export const FLAG_TEXT: Record<string, FlagText> = {
  NOSIGNAL: {
    short: "No signal", severity: "error",
    help: "Almost no fluorescence: the ROX reference dye is far below the rest of the plate, so the well is probably empty or failed. Its value is not used.",
  },
  PRFLOW: {
    short: "Low ROX", severity: "warn",
    help: "The ROX reference dye is under half the plate's usual level — the well may hold too little liquid. Check its curve.",
  },
  PRFDROP: {
    short: "ROX jump", severity: "warn",
    help: "The ROX reference dye jumped near the Ct (often a bubble or condensation), which can shift the Ct. Check its curve.",
  },
  BLSHORT: {
    short: "Short baseline", severity: "warn",
    help: "The curve rises so early that only a few cycles were left to set the baseline, so the Ct is less certain.",
  },
  NOAMP: {
    short: "No amplification", severity: "info",
    help: "The curve doesn't rise enough to count as amplified (expected for no-template controls).",
  },
  EXPFAIL: {
    short: "No exponential phase", severity: "warn",
    help: "The curve rises but without a clear exponential phase (for example a slow, straight drift), so it isn't counted as amplified.",
  },
  CTFAIL: {
    short: "Ct not found", severity: "error",
    help: "A Ct couldn't be worked out for this well.",
  },
  THR_OUTSIDE_EXP: {
    short: "Threshold off the exponential phase", severity: "warn",
    help: "The threshold crosses this curve outside its exponential phase, so its Ct is less reliable. A different threshold may suit this gene better.",
  },
  LATE_CT: {
    short: "Late Ct", severity: "info",
    help: "The Ct is at or above the late-Ct limit (35 cycles unless changed in the run settings) — the target is barely detected.",
  },
  MTP: {
    short: "Several melt peaks", severity: "warn",
    help: "The melt curve has more than one peak, so the well may contain a second product such as primer-dimer.",
  },
  NO_MELT_PRODUCT: {
    short: "No melt product", severity: "warn",
    help: "There is no clear melt peak for this gene's product.",
  },
  TM_SHIFT: {
    short: "Tm shifted", severity: "warn",
    help: "The main melt peak is more than 1 °C away from this gene's usual Tm — it may be a different product.",
  },
  LOW_TM_PEAK: {
    short: "Low-Tm peak", severity: "warn",
    help: "There is a melt peak well below the product's Tm (under 80 °C), possibly primer-dimer.",
  },
  HIGHSD: {
    short: "Replicates disagree", severity: "warn",
    help: "The replicates of this gene and sample differ by more than 0.5 cycles (standard deviation). Omitted wells don't count.",
  },
  INCONCLUSIVE: {
    short: "Inconclusive", severity: "warn",
    help: "The curve crossed the threshold but failed the amplification checks. It counts as undetermined unless “Use the Ct of inconclusive wells” is on in the run settings.",
  },
  // Gene-level flags.
  THOLDFAIL: {
    short: "No threshold", severity: "error",
    help: "No well of this gene amplified, so no threshold could be set automatically.",
  },
  THR_FALLBACK: {
    short: "Threshold fallback", severity: "info",
    help: "The wells of this gene didn't agree on an exponential phase, so the automatic threshold used a simpler rule. Check it on the amplification plot.",
  },
};

/** The text for a flag code (unknown codes are shown as they are). */
export function flagInfo(code: string): FlagText {
  return FLAG_TEXT[code] ?? { short: code, help: `QC flag ${code}.`, severity: "warn" };
}

const RANK: Record<FlagSeverity, number> = { info: 1, warn: 2, error: 3 };

/** The most serious severity among the flags, or null when there are none. */
export function worstSeverity(codes: readonly string[]): FlagSeverity | null {
  let best: FlagSeverity | null = null;
  for (const c of codes) {
    const s = flagInfo(c).severity;
    if (!best || RANK[s] > RANK[best]) best = s;
  }
  return best;
}

export function ampStatusLabel(s: number | null | undefined): string {
  return s === 1 ? "Amplified" : s === 0 ? "Inconclusive" : s === -1 ? "No amplification" : "–";
}

/** Where a run's values came from, for the Overview's run table ("Method"). */
export function runMethodText(
  r: Pick<QpcrLibraryRun, "has_curves" | "source" | "value_label" | "settings_summary" | "ct_source">,
): string {
  if (r.has_curves) {
    if (r.ct_source === "vendor") return "Ct from the QuantStudio software (saved in the file)";
    return `${r.value_label ?? "Ct"} calculated by Lab Analysis Suite (${settingsSummaryText(r.settings_summary) || "auto threshold, auto baseline"})`;
  }
  return r.source === "manual" ? "Entered by hand" : `As exported (${r.value_label ?? "Cp"})`;
}

/** Title of the raw values graph ("Raw Ct values" for QuantStudio runs, "Raw Cq values" for a mix). */
export const rawValuesTitle = (word: string) => `Raw ${word} values`;

/** "auto threshold, auto baseline" style text for a run's settings summary. */
export function settingsSummaryText(s: QpcrLibraryRun["settings_summary"]): string {
  if (!s) return "";
  const parts = [
    s.threshold_mode === "fixed" ? "manual threshold" : "auto threshold",
    s.baseline_mode === "fixed" ? "fixed baseline" : "auto baseline",
  ];
  if (s.custom_genes) parts.push(`${s.custom_genes} gene${s.custom_genes > 1 ? "s" : ""} customised`);
  return parts.join(", ");
}
