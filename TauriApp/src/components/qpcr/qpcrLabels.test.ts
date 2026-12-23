import { describe, expect, it } from "vitest";
import {
  FLAG_TEXT, ampStatusLabel, flagInfo, instrumentLabel, rawValuesTitle, runMethodText, settingsSummaryText, valueLabel, worstSeverity,
} from "./qpcrLabels";

describe("valueLabel", () => {
  it("one kind of run keeps its word", () => {
    expect(valueLabel([{ value_label: "Ct" }, { value_label: "Ct" }])).toBe("Ct");
    expect(valueLabel([{ value_label: "Cp" }])).toBe("Cp");
  });
  it("a mix is Cq", () => {
    expect(valueLabel([{ value_label: "Ct" }, { value_label: "Cp" }])).toBe("Cq");
  });
  it("runs from an older engine (no label) count as Cp", () => {
    expect(valueLabel([{}, { value_label: "Cp" }])).toBe("Cp");
    expect(valueLabel([{}, { value_label: "Ct" }])).toBe("Cq");
  });
  it("no runs: Cp", () => {
    expect(valueLabel([])).toBe("Cp");
  });
});

describe("instrumentLabel", () => {
  it("uses the engine's instrument", () => {
    expect(instrumentLabel({ instrument: "QuantStudio", source: "quantstudio" })).toBe("QuantStudio");
  });
  it("falls back on the source", () => {
    expect(instrumentLabel({ source: "lightcycler" })).toBe("LightCycler");
    expect(instrumentLabel({ source: "manual" })).toBe("Manual entry");
    expect(instrumentLabel({ source: "quantstudio" })).toBe("QuantStudio");
  });
});

describe("flags", () => {
  it("every stored flag code has plain-language text", () => {
    for (const c of ["NOSIGNAL", "PRFLOW", "PRFDROP", "BLSHORT", "NOAMP", "EXPFAIL", "CTFAIL", "THR_OUTSIDE_EXP", "LATE_CT", "MTP",
      "NO_MELT_PRODUCT", "TM_SHIFT", "LOW_TM_PEAK", "HIGHSD", "THOLDFAIL", "THR_FALLBACK"]) {
      expect(FLAG_TEXT[c], c).toBeDefined();
      expect(FLAG_TEXT[c].help.length, c).toBeGreaterThan(20);
      expect(FLAG_TEXT[c].short).not.toMatch(/_/);
    }
  });
  it("unknown codes are shown as they are", () => {
    expect(flagInfo("NEWCODE")).toEqual({ short: "NEWCODE", help: "QC flag NEWCODE.", severity: "warn" });
  });
  it("worst severity", () => {
    expect(worstSeverity([])).toBeNull();
    expect(worstSeverity(["LATE_CT"])).toBe("info");
    expect(worstSeverity(["LATE_CT", "MTP"])).toBe("warn");
    expect(worstSeverity(["MTP", "NOSIGNAL", "LATE_CT"])).toBe("error");
  });
  it("amplification status words", () => {
    expect([1, 0, -1, null].map(ampStatusLabel)).toEqual(["Amplified", "Inconclusive", "No amplification", "–"]);
  });
});

describe("settingsSummaryText", () => {
  it("describes the modes and custom genes", () => {
    expect(settingsSummaryText({ threshold_mode: "auto", baseline_mode: "auto", custom_genes: 0 })).toBe("auto threshold, auto baseline");
    expect(settingsSummaryText({ threshold_mode: "fixed", baseline_mode: "fixed", custom_genes: 2 }))
      .toBe("manual threshold, fixed baseline, 2 genes customised");
    expect(settingsSummaryText(null)).toBe("");
  });
});

describe("runMethodText (Overview run table)", () => {
  const summary = { threshold_mode: "fixed" as const, baseline_mode: "auto" as const, custom_genes: 0 };
  it("QuantStudio, Ct calculated by the app", () => {
    expect(runMethodText({ has_curves: true, source: "quantstudio", value_label: "Ct", settings_summary: summary, ct_source: "computed" }))
      .toBe("Ct calculated by Lab Analysis Suite (manual threshold, auto baseline)");
    expect(runMethodText({ has_curves: true, source: "quantstudio", value_label: "Ct", settings_summary: null }))
      .toBe("Ct calculated by Lab Analysis Suite (auto threshold, auto baseline)");
  });
  it("QuantStudio with the vendor's Ct in the file says so", () => {
    expect(runMethodText({ has_curves: true, source: "quantstudio", value_label: "Ct", settings_summary: summary, ct_source: "vendor" }))
      .toBe("Ct from the QuantStudio software (saved in the file)");
  });
  it("LightCycler and manual runs", () => {
    expect(runMethodText({ has_curves: false, source: "lightcycler", value_label: "Cp" })).toBe("As exported (Cp)");
    expect(runMethodText({ has_curves: false, source: "manual", value_label: "Cp" })).toBe("Entered by hand");
  });
});

describe("rawValuesTitle", () => {
  it("uses the selection's word", () => {
    expect(rawValuesTitle("Ct")).toBe("Raw Ct values");
    expect(rawValuesTitle("Cq")).toBe("Raw Cq values");
    expect(rawValuesTitle("Cp")).toBe("Raw Cp values");
  });
});
