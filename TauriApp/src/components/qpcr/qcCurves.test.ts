import { describe, expect, it } from "vitest";
import type { QpcrCurvesResponse, QpcrQcWell } from "../../api/client";
import {
  FLAG_COLORS, LOG_FLOOR, OMITTED_COLOR, baselineCorrect, compareWells, ctColor, deltaFromMedian, extent, flagColor, highSdWells,
  interpAt, logSafe, logTicks, markerCycle, nearestSeries, niceTicks, parseWell, pathData, plateGeometry, replicateStats, resolveGene,
  seriesFor, shownRunChange, visibleWells, wellFlags,
} from "./qcCurves";

const well = (p: Partial<QpcrQcWell> & { well: string }): QpcrQcWell => ({
  gene: "REF", sample: "S1", ct: 20, ct_raw: 20, amp_status: 1, baseline: [3, 15], tm: [], flags: [], omitted: false, highsd: false, ...p,
});

describe("log transform", () => {
  it("clamps values at or below 0 (and NaN) to the floor", () => {
    expect(logSafe([1, 10, 0, -0.5, NaN, 1e-6])).toEqual([0, 1, -3, -3, -3, -3]);
    expect(Math.log10(LOG_FLOOR)).toBe(-3);
  });
  it("log ticks are whole decades", () => {
    expect(logTicks(-3, 0.4)).toEqual([-3, -2, -1, 0]);
  });
});

describe("axis ranges", () => {
  it("extent ignores non-finite values and widens a flat range", () => {
    expect(extent([[1, 5, NaN], [3, -2]])).toEqual([-2, 5]);
    expect(extent([[2, 2]])).toEqual([1.5, 2.5]);
    expect(extent([])).toEqual([0, 1]);
  });
  it("nice ticks are round and cover the range", () => {
    expect(niceTicks(0, 40, 4)).toEqual([0, 10, 20, 30, 40]);
    expect(niceTicks(0.03, 0.97, 4)).toEqual([0.25, 0.5, 0.75]);
    expect(niceTicks(65, 95, 6)).toEqual([65, 70, 75, 80, 85, 90, 95]);
  });
});

describe("baselineCorrect", () => {
  it("removes a straight baseline fitted over the window", () => {
    const cycles = Array.from({ length: 10 }, (_, i) => i + 1);
    const rn = cycles.map((c) => 0.5 + 0.01 * c + (c > 7 ? (c - 7) * 0.3 : 0));
    const d = baselineCorrect(cycles, rn, [1, 6])!;
    for (let i = 0; i < 6; i++) expect(d[i]).toBeCloseTo(0, 10);
    expect(d[9]).toBeCloseTo(0.9, 10);
  });
  it("needs two cycles in the window", () => {
    expect(baselineCorrect([1, 2, 3], [1, 1, 1], [3, 3])).toBeNull();
  });
});

describe("interpAt", () => {
  it("interpolates and refuses outside the range", () => {
    expect(interpAt([1, 2, 3], [10, 20, 40], 2.5)).toBe(30);
    expect(interpAt([1, 2, 3], [10, 20, 40], 0.5)).toBeNull();
  });
});

describe("seriesFor", () => {
  const curves: QpcrCurvesResponse = {
    cycles: [1, 2, 3],
    amp: [{ well: "A1", rn: [1, 1.1, 2], drn: [0, 0.1, 1] }],
    thresholds: { REF: 0.2 },
    melt: [{ well: "A1", t: [70, 71], f: [1, 0.5], d: [0.1, 0.4] }],
  };
  it("picks the values for each mode", () => {
    expect(seriesFor("amp-lin", curves)[0]).toEqual({ id: "A1", x: [1, 2, 3], y: [0, 0.1, 1] });
    expect(seriesFor("rn", curves)[0].y).toEqual([1, 1.1, 2]);
    expect(seriesFor("amp-log", curves)[0].y).toEqual([-3, -1, 0]);
    expect(seriesFor("melt-d", curves)[0]).toEqual({ id: "A1", x: [70, 71], y: [0.1, 0.4] });
    expect(seriesFor("melt-f", curves)[0].y).toEqual([1, 0.5]);
  });
  it("uses a previewed ΔRn when given", () => {
    expect(seriesFor("amp-lin", curves, new Map([["A1", [5, 6, 7]]]))[0].y).toEqual([5, 6, 7]);
  });
});

describe("nearestSeries", () => {
  const s = [{ id: "a", px: [0, 100], py: [0, 0] }, { id: "b", px: [0, 100], py: [50, 50] }];
  it("finds the closest line, also between points", () => {
    expect(nearestSeries(s, 50, 5)).toBe("a");
    expect(nearestSeries(s, 50, 44)).toBe("b");
  });
  it("nothing when too far", () => {
    expect(nearestSeries(s, 50, 25)).toBeNull();
  });
});

describe("wells and plates", () => {
  it("parses and orders wells in plate order", () => {
    expect(parseWell("B10")).toEqual({ row: 1, col: 9 });
    expect(parseWell("p024")).toEqual({ row: 15, col: 23 });
    expect(parseWell("nope")).toBeNull();
    expect(["B1", "A10", "A2", "x", "A1"].sort(compareWells)).toEqual(["A1", "A2", "A10", "B1", "x"]);
  });
  it("plate size: the file's, else the smallest standard plate", () => {
    expect(plateGeometry(16, 24, [])).toEqual({ rows: 16, cols: 24 });
    expect(plateGeometry(null, null, ["A1", "H12"])).toEqual({ rows: 8, cols: 12 });
    expect(plateGeometry(null, null, ["A1", "I3"])).toEqual({ rows: 16, cols: 24 });
    expect(plateGeometry(undefined, undefined, ["A13"])).toEqual({ rows: 16, cols: 24 });
  });
});

describe("replicate groups", () => {
  const wells = [
    well({ well: "A1", ct: 20 }), well({ well: "A2", ct: 20.2 }), well({ well: "B1", ct: 22 }),
    well({ well: "B2", ct: 30, omitted: true }), well({ well: "C1", ct: null }),
    well({ well: "D1", sample: "S2", ct: 25 }), well({ well: "D2", sample: "S2", ct: 25.2 }),
  ];
  it("median and SD leave out omitted and undetermined wells", () => {
    const st = replicateStats(wells).get("REF\u0000S1")!;
    expect(st.n).toBe(3);
    expect(st.median).toBe(20.2);
    expect(st.sd).toBeCloseTo(1.1015, 3);
  });
  it("HIGHSD: wells of a group with SD above 0.5 (omitted and undetermined wells not marked)", () => {
    expect([...highSdWells(wells)].sort()).toEqual(["A1", "A2", "B1"]);
    // Omitting the outlier brings the group back under the limit.
    const fixed = wells.map((w) => (w.well === "B1" ? { ...w, omitted: true } : w));
    expect(highSdWells(fixed).size).toBe(0);
  });
  it("delta from the group median", () => {
    const st = replicateStats(wells);
    expect(deltaFromMedian(wells[2], st)).toBeCloseTo(1.8, 10);
    expect(deltaFromMedian(wells[4], st)).toBeNull();
  });
});

describe("flags and filters", () => {
  it("adds the derived flags", () => {
    expect(wellFlags({ flags: ["MTP"], amp_status: 0, highsd: true })).toEqual(["MTP", "INCONCLUSIVE", "HIGHSD"]);
    expect(wellFlags({ flags: [], amp_status: 1, highsd: false })).toEqual([]);
  });
  it("flagged only / show omitted", () => {
    const ws = [well({ well: "A1" }), well({ well: "A2", flags: ["LATE_CT"] }), well({ well: "A3", omitted: true, flags: ["MTP"] })];
    expect(visibleWells(ws, { flaggedOnly: false, showOmitted: true }).map((w) => w.well)).toEqual(["A1", "A2", "A3"]);
    expect(visibleWells(ws, { flaggedOnly: true, showOmitted: true }).map((w) => w.well)).toEqual(["A2", "A3"]);
    expect(visibleWells(ws, { flaggedOnly: true, showOmitted: false }).map((w) => w.well)).toEqual(["A2"]);
  });
  it("colours by flag", () => {
    expect(flagColor(well({ well: "A1" }))).toBe(FLAG_COLORS.ok);
    expect(flagColor(well({ well: "A1", flags: ["NOSIGNAL"] }))).toBe(FLAG_COLORS.error);
    expect(flagColor(well({ well: "A1", flags: ["NOSIGNAL"], omitted: true }))).toBe(OMITTED_COLOR);
  });
  it("value colours run from bright (early) to dark (late)", () => {
    expect(ctColor(15, 15, 35)).toBe("#fde725");
    expect(ctColor(35, 15, 35)).toBe("#440154");
    expect(ctColor(99, 15, 35)).toBe("#440154");
  });
});

describe("markerCycle (dot on the amplification plot)", () => {
  it("computed runs: the Ct, or the crossing of an inconclusive well", () => {
    expect(markerCycle({ ct: 21.5, ct_raw: 21.5 }, false)).toEqual({ x: 21.5, used: true });
    expect(markerCycle({ ct: null, ct_raw: 33.1 }, false)).toEqual({ x: 33.1, used: false });
    expect(markerCycle({ ct: null, ct_raw: null }, false)).toBeNull();
  });
  it("vendor runs: the app's own crossing (on the curve), not the vendor Ct", () => {
    expect(markerCycle({ ct: 23.7, ct_raw: 19.6 }, true)).toEqual({ x: 19.6, used: true });
    expect(markerCycle({ ct: null, ct_raw: 30.2 }, true)).toEqual({ x: 30.2, used: false });
    // No app crossing: fall back to the vendor Ct rather than drop the well.
    expect(markerCycle({ ct: 25, ct_raw: null }, true)).toEqual({ x: 25, used: true });
  });
});

describe("resolveGene (QC view gene choice)", () => {
  const genes = ["GENE_A", "GENE_F", "REF"];
  it("nothing settled while the run's genes are loading (no whole-plate fetch)", () => {
    expect(resolveGene(undefined, null, true)).toBeUndefined();
    expect(resolveGene("GENE_F", null, true)).toBeUndefined();
    expect(resolveGene(null, null, true)).toBeUndefined();
  });
  it("keeps the chosen gene when the run reloads under a new id", () => {
    expect(resolveGene("GENE_F", genes, true)).toBe("GENE_F");
  });
  it("keeps an explicit 'All genes'", () => {
    expect(resolveGene(null, genes, true)).toBeNull();
  });
  it("not chosen yet: the first gene for runs with curves, all genes otherwise", () => {
    expect(resolveGene(undefined, genes, true)).toBe("GENE_A");
    expect(resolveGene(undefined, genes, false)).toBeNull();
  });
  it("a gene the run doesn't have falls back", () => {
    expect(resolveGene("OTHER", genes, true)).toBe("GENE_A");
    expect(resolveGene("OTHER", genes, false)).toBeNull();
    expect(resolveGene("OTHER", [], true)).toBeNull();
  });
});

describe("shownRunChange (QC view run switch)", () => {
  it("same run: nothing", () => {
    expect(shownRunChange("plate384", "plate384", "plate384")).toBeNull();
  });
  it("another run: drop the note and close the other run's settings draft", () => {
    expect(shownRunChange("small96", "plate384", "small96")).toEqual({ clearNote: true, closeSettings: true });
  });
  it("switching to the run the draft belongs to keeps the panel (settings request for that run)", () => {
    expect(shownRunChange("small96", "plate384", "plate384")).toEqual({ clearNote: true, closeSettings: false });
  });
  it("run unticked (nothing shown): close", () => {
    expect(shownRunChange("small96", null, "small96")).toEqual({ clearNote: true, closeSettings: true });
  });
});

describe("pathData", () => {
  it("builds an SVG path rounded to 0.1 px", () => {
    expect(pathData([0, 10.04, 20.06], [5, 6.25, 7])).toBe("M0.0 5.0L10.0 6.3L20.1 7.0");
    expect(pathData([], [])).toBe("");
  });
});
