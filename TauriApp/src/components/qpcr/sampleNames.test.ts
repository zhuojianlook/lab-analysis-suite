import { describe, expect, it } from "vitest";
import { displayName, duplicateNames, isRenamed, labelsFor, parseSampleNames, withName, withoutNames } from "./sampleNames";

describe("sample names on the figures", () => {
  it("shows the user's name, else the original", () => {
    const n = { LAB_20240101_P0: "Passage 0" };
    expect(displayName(n, "LAB_20240101_P0")).toBe("Passage 0");
    expect(displayName(n, "LAB_20240101_P1")).toBe("LAB_20240101_P1");
  });
  it("trims what was typed, and blank means the original", () => {
    expect(displayName({ A: "  Ctrl  " }, "A")).toBe("Ctrl");
    expect(displayName({ A: "   " }, "A")).toBe("A");
  });
  it("forgets a rename when the field is emptied", () => {
    expect(withName({ A: "x" }, "A", "")).toEqual({});
  });
  it("keeps what is typed, even while it passes through the original name", () => {
    // typing "Ctrl (vehicle)" for sample "Ctrl", key by key
    let n = {};
    for (const v of ["C", "Ct", "Ctr", "Ctrl", "Ctrl ", "Ctrl (", "Ctrl (vehicle)"]) n = withName(n, "Ctrl", v);
    expect(n).toEqual({ Ctrl: "Ctrl (vehicle)" });
    expect(displayName(withName({}, "Ctrl", "Ctrl"), "Ctrl")).toBe("Ctrl");
    expect(isRenamed(withName({}, "Ctrl", "Ctrl "), "Ctrl")).toBe(false);
    expect(isRenamed(withName({}, "Ctrl", "  "), "Ctrl")).toBe(false);
    expect(isRenamed({ Ctrl: "Vehicle" }, "Ctrl")).toBe(true);
  });
  it("keeps other samples' names", () => {
    expect(withName({ A: "a", B: "b" }, "A", "c")).toEqual({ A: "c", B: "b" });
    expect(withoutNames({ A: "a", B: "b", C: "c" }, ["A", "C"])).toEqual({ B: "b" });
  });
  it("labels every sample (the engine keys data by the original name)", () => {
    expect(labelsFor({ A: "Control" }, ["A", "B"])).toEqual({ A: "Control", B: "B" });
  });
  it("finds names used twice", () => {
    expect(duplicateNames({ A: "Day 1", B: "Day 1" }, ["A", "B", "C"])).toEqual(["Day 1"]);
    expect(duplicateNames({ A: "C" }, ["A", "C"])).toEqual(["C"]);   // renamed onto another sample's name
    expect(duplicateNames({ A: "x" }, ["A", "B"])).toEqual([]);
  });
  it("reads a stored value safely", () => {
    expect(parseSampleNames('{"A":"Ctrl","B":3,"C":"  ","D":"D"}')).toEqual({ A: "Ctrl" });
    expect(parseSampleNames("[1,2]")).toEqual({});
    expect(parseSampleNames("not json")).toEqual({});
    expect(parseSampleNames(null)).toEqual({});
  });
});
