import { describe, expect, it } from "vitest";
import type { QpcrQcResponse } from "../../api/client";
import {
  DEFAULT_CT_SETTINGS, cleanGenes, defaultCtSettings, describeFileSettings, describeSettings, forGene, methodNote, roundSig, settingsKey,
  settingsProblems,
} from "./qpcrSettings";

const base = () => ({ ...DEFAULT_CT_SETTINGS, genes: {} });

describe("defaultCtSettings", () => {
  it("auto everything, smoothing off, whatever the file's smoothing", () => {
    expect(defaultCtSettings({ auto_threshold: true, threshold: 0.2, auto_baseline: true, baseline: [3, 15], smoothing: true })).toEqual(base());
    expect(defaultCtSettings(null)).toEqual(base());
  });
  it("a manual threshold / baseline in the file is kept", () => {
    const s = defaultCtSettings({ auto_threshold: false, threshold: 0.35, auto_baseline: false, baseline: [4, 12] });
    expect(s).toMatchObject({ threshold_mode: "fixed", threshold: 0.35, baseline_mode: "fixed", baseline_start: 4, baseline_end: 12 });
  });
});

describe("per-gene overrides", () => {
  it("apply to that gene only", () => {
    const s = { ...base(), genes: { GENE_A: { threshold_mode: "fixed" as const, threshold: 0.5 } } };
    expect(forGene(s, "GENE_A")).toMatchObject({ threshold_mode: "fixed", threshold: 0.5, baseline_mode: "auto" });
    expect(forGene(s, "REF")).toMatchObject({ threshold_mode: "auto", threshold: 0.2 });
  });
  it("empty entries are dropped", () => {
    expect(cleanGenes({ A: { threshold_mode: undefined }, B: { baseline_mode: "auto" } })).toEqual({ B: { baseline_mode: "auto" } });
  });
  it("settingsKey ignores empty gene entries and key order", () => {
    const a = { ...base(), genes: { A: {} } };
    expect(settingsKey(a)).toBe(settingsKey(base()));
    const b = { ...base(), genes: { G: { threshold: 0.3, threshold_mode: "fixed" as const } } };
    const c = { ...base(), genes: { G: { threshold_mode: "fixed" as const, threshold: 0.3 } } };
    expect(settingsKey(b)).toBe(settingsKey(c));
    expect(settingsKey(b)).not.toBe(settingsKey(base()));
  });
});

describe("settingsProblems", () => {
  it("catches impossible baselines and thresholds", () => {
    expect(settingsProblems(base(), 40)).toEqual([]);
    expect(settingsProblems({ ...base(), baseline_mode: "fixed", baseline_start: 10, baseline_end: 5 }, 40)[0]).toMatch(/after its start/);
    expect(settingsProblems({ ...base(), baseline_mode: "fixed", baseline_start: 3, baseline_end: 45 }, 40)[0]).toMatch(/last cycle/);
    expect(settingsProblems({ ...base(), baseline_mode: "fixed", baseline_start: 3, baseline_end: 4 }, 40)[0]).toMatch(/3 cycles/);
    expect(settingsProblems({ ...base(), threshold_mode: "fixed", threshold: 0 }, 40)[0]).toMatch(/above 0/);
    expect(settingsProblems({ ...base(), genes: { G: { threshold_mode: "fixed", threshold: -1 } } }, 40)[0]).toMatch(/^G:/);
  });
});

describe("text", () => {
  it("file settings", () => {
    expect(describeFileSettings({ auto_threshold: true, auto_baseline: true, baseline: [3, 15], smoothing: true }))
      .toBe("File: auto threshold, auto baseline (start 3–15), smoothing on");
    expect(describeFileSettings({ auto_threshold: false, threshold: 0.2, auto_baseline: false, baseline: [3, 15] }))
      .toBe("File: manual threshold 0.2, baseline 3–15");
    expect(describeFileSettings({})).toBe("");
  });
  it("settings in use", () => {
    const genes = [{ gene: "REF", threshold: 0.142 }, { gene: "GENE_A", threshold: 0.31 }].map((g) => ({
      ...g, threshold_mode: "auto", exp_lo: null, exp_hi: null, n_amp: 4, tm_ref: 80, flags: [], baseline_mode: "auto",
    }));
    expect(describeSettings(base(), genes)).toBe("auto threshold per gene (0.142–0.310 ΔRn), auto baseline");
    expect(describeSettings({ ...base(), threshold_mode: "fixed", threshold: 0.2, smoothing: true }, genes))
      .toBe("manual threshold 0.2 ΔRn, auto baseline, smoothing on");
  });
  it("method note says who calculated the values", () => {
    const run = { id: 1, name: "r", instrument: "QuantStudio" as const, value_label: "Ct" as const, n_cycles: 40, plate_rows: 8, plate_cols: 12,
      has_melt: true, ct_source: "computed", algo_version: "qs-ct-1" };
    const q = { run, settings: base(), genes: [] } as Pick<QpcrQcResponse, "run" | "settings" | "genes">;
    expect(methodNote(q)).toMatch(/^Ct calculated by Lab Analysis Suite \(auto threshold per gene, auto baseline; method qs-ct-1\)/);
    expect(methodNote({ ...q, run: { ...run, ct_source: "vendor" } })).toMatch(/QuantStudio software's own analysis/);
    expect(methodNote({ ...q, run: { ...run, instrument: "LightCycler", value_label: "Cp" } })).toMatch(/^Cp values as exported by the LightCycler/);
    expect(methodNote({ ...q, run: { ...run, instrument: "Manual entry", value_label: "Cp" } })).toMatch(/typed in by hand/);
  });
});

describe("roundSig (prefill of a manual threshold)", () => {
  it("rounds the full-precision auto value to 3 significant digits", () => {
    expect(roundSig(0.16424837)).toBe(0.164);
    expect(roundSig(1.23456)).toBe(1.23);
    expect(roundSig(0.0123456, 4)).toBe(0.01235);
  });
  it("leaves 0 and non-finite values alone", () => {
    expect(roundSig(0)).toBe(0);
    expect(roundSig(Number.NaN)).toBeNaN();
  });
});
