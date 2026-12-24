import { describe, expect, it } from "vitest";
import {
  BOX_W, CANVAS_PAD, clampPos, experimentsOf, freeSpot, freshExperimentName, parsePrefs, prefsJson, withRun, withoutRun,
} from "./experiments";
import type { QpcrExperiment } from "../../api/client";

const exp = (id: number, name: string, runs: string[], x = 0, y = 0): QpcrExperiment =>
  ({ id, name, x, y, runs, created_at: "", prefs: {} });

describe("experiment prefs", () => {
  it("reads stored prefs and drops anything malformed", () => {
    const p = parsePrefs({
      sample_names: { Ctrl: "Vehicle", Same: "Same", Blank: "  ", Bad: 3 },
      sample_order: { panels: { k: ["a", "b", 4] }, recent: ["k", "gone"] },
      colors: { A: "#112233", B: "red", C: "#12345" },
      off: ["r1", "r1", 2, "r2"],
    });
    // kept as typed (the field may pass through the original name); only non-strings and "" go
    expect(p.sample_names).toEqual({ Ctrl: "Vehicle", Same: "Same", Blank: "  " });
    expect(p.sample_order).toEqual({ panels: { k: ["a", "b"] }, recent: ["k"] });
    expect(p.colors).toEqual({ A: "#112233" });
    expect(p.off).toEqual(["r1", "r2"]);
  });

  it("reads nothing as empty and round-trips", () => {
    for (const raw of [null, undefined, 3, "x", [], {}]) {
      expect(parsePrefs(raw)).toEqual({ sample_names: {}, sample_order: { panels: {}, recent: [] }, colors: {}, off: [] });
    }
    const p = parsePrefs({ sample_names: { S1: "Passage 1" }, colors: { S1: "#abcdef" }, off: ["run"] });
    expect(parsePrefs(JSON.parse(JSON.stringify(prefsJson(p))))).toEqual(p);
  });
});

describe("experiment helpers", () => {
  it("names a new experiment with the lowest free number", () => {
    expect(freshExperimentName([])).toBe("Experiment 1");
    expect(freshExperimentName([exp(1, "Experiment 1", []), exp(2, "experiment 3", [])])).toBe("Experiment 2");
  });

  it("adds a run once and removes it", () => {
    expect(withRun(["a"], "b")).toEqual(["a", "b"]);
    expect(withRun(["a", "b"], "a")).toEqual(["a", "b"]);
    expect(withoutRun(["a", "b"], "a")).toEqual(["b"]);
  });

  it("finds the experiments of a run (a run can be in several)", () => {
    const all = [exp(1, "E1", ["r1", "r2"]), exp(2, "E2", ["r2"]), exp(3, "E3", [])];
    expect(experimentsOf(all, "r2").map((e) => e.id)).toEqual([1, 2]);
    expect(experimentsOf(all, "r9")).toEqual([]);
  });

  it("places a new box where none is", () => {
    expect(freeSpot([], 1000)).toEqual({ x: CANVAS_PAD, y: CANVAS_PAD });
    const first = freeSpot([exp(1, "E1", ["a"], CANVAS_PAD, CANVAS_PAD)], 1000);
    expect(first).toEqual({ x: CANVAS_PAD + BOX_W + CANVAS_PAD, y: CANVAS_PAD });
    // a narrow canvas goes to the next row
    const narrow = freeSpot([exp(1, "E1", [], CANVAS_PAD, CANVAS_PAD)], BOX_W + 2 * CANVAS_PAD);
    expect(narrow.x).toBe(CANVAS_PAD);
    expect(narrow.y).toBeGreaterThan(CANVAS_PAD);
  });

  it("keeps boxes on the canvas", () => {
    expect(clampPos(-20.4, 33.6)).toEqual({ x: 0, y: 34 });
  });
});
