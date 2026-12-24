import { describe, expect, it } from "vitest";
import { QPCR_PALETTES, paletteColors } from "./qpcrPalettes";

describe("qPCR palettes", () => {
  it("are many, uniquely named and valid hex", () => {
    expect(QPCR_PALETTES.length).toBeGreaterThanOrEqual(15);
    expect(new Set(QPCR_PALETTES.map((p) => p.name)).size).toBe(QPCR_PALETTES.length);
    for (const p of QPCR_PALETTES) for (const c of p.colors) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("cycle a qualitative palette and spread a sequential one end to end", () => {
    const set2 = QPCR_PALETTES.find((p) => p.name === "Set2")!;
    expect(paletteColors(set2, 10)[8]).toBe(set2.colors[0]);
    const blues = QPCR_PALETTES.find((p) => p.name === "Blues")!;
    const three = paletteColors(blues, 3);
    expect(three).toEqual([blues.colors[0], blues.colors[4], blues.colors[7]]);
    expect(paletteColors(blues, 3, true)[0]).toBe(blues.colors[7]);
    expect(paletteColors(blues, 1)).toHaveLength(1);
    expect(paletteColors(blues, 12)).toHaveLength(12);
    expect(paletteColors(blues, 0)).toEqual([]);
  });
});
