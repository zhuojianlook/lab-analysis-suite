/** Colour palettes for the qPCR figures: the ones the Graphs tab offers, plus
 *  more qualitative and ordered (sequential) schemes. All are freely
 *  licensed: Okabe–Ito; Paul Tol's schemes (personal.sron.nl/~pault, free to
 *  use); ColorBrewer (© Cynthia Brewer, Apache-2.0); viridis / magma /
 *  cividis (matplotlib, CC0). Sequential ones suit dose or time series:
 *  light to dark in sample order. */

import { PALETTES as GRAPH_PALETTES } from "../graph/graphModel";

export interface QpcrPalette { name: string; colors: string[]; kind: "qualitative" | "sequential" | "grey" }

const q = (name: string, colors: string[]): QpcrPalette => ({ name, colors, kind: "qualitative" });
const sq = (name: string, colors: string[]): QpcrPalette => ({ name, colors, kind: "sequential" });

export const QPCR_PALETTES: QpcrPalette[] = [
  q("Default", GRAPH_PALETTES.Default),
  q("Colour-blind", GRAPH_PALETTES["Colour-blind"]),
  { name: "Greyscale", colors: GRAPH_PALETTES.Greyscale, kind: "grey" },
  { name: "Grey + accent", colors: ["#9e9e9e", "#c1666b", "#5a7fa8", "#63a66a", "#d4a05a", "#8a6fae", "#4aa3a3", "#b07aa1"], kind: "grey" },
  q("Tol bright", GRAPH_PALETTES["Tol bright"]),
  q("Tol muted", GRAPH_PALETTES["Tol muted"]),
  q("Tol vibrant", ["#0077BB", "#33BBEE", "#009988", "#EE7733", "#CC3311", "#EE3377", "#BBBBBB"]),
  q("Tol light", ["#77AADD", "#EE8866", "#EEDD88", "#FFAABB", "#99DDFF", "#44BB99", "#BBCC33", "#AAAA00", "#DDDDDD"]),
  q("Set1", ["#E41A1C", "#377EB8", "#4DAF4A", "#984EA3", "#FF7F00", "#FFFF33", "#A65628", "#F781BF", "#999999"]),
  q("Set2", GRAPH_PALETTES.Set2),
  q("Dark2", GRAPH_PALETTES.Dark2),
  q("Paired", GRAPH_PALETTES.Paired),
  q("Pastel", ["#FBB4AE", "#B3CDE3", "#CCEBC5", "#DECBE4", "#FED9A6", "#FFFFCC", "#E5D8BD", "#FDDAEC", "#F2F2F2"]),
  sq("Viridis", ["#440154", "#46327E", "#365C8D", "#277F8E", "#1FA187", "#4AC16D", "#A0DA39", "#FDE725"]),
  sq("Magma", ["#000004", "#221150", "#5F187F", "#982D80", "#D3436E", "#F8765C", "#FEBA80", "#FCFDBF"]),
  sq("Cividis", ["#00224E", "#123570", "#3B496C", "#575D6D", "#707173", "#8A8779", "#A69D75", "#C4B56C", "#E4CF5B", "#FEE838"]),
  sq("Blues", ["#DEEBF7", "#C6DBEF", "#9ECAE1", "#6BAED6", "#4292C6", "#2171B5", "#08519C", "#08306B"]),
  sq("Reds", ["#FEE0D2", "#FCBBA1", "#FC9272", "#FB6A4A", "#EF3B2C", "#CB181D", "#A50F15", "#67000D"]),
  sq("Greens", ["#E5F5E0", "#C7E9C0", "#A1D99B", "#74C476", "#41AB5D", "#238B45", "#006D2C", "#00441B"]),
  sq("Purples", ["#EFEDF5", "#DADAEB", "#BCBDDC", "#9E9AC8", "#807DBA", "#6A51A3", "#54278F", "#3F007D"]),
];

/** `n` colours from a palette, in sample order. A sequential palette is spread
 *  over its whole range (first to last) instead of using its first n steps;
 *  a qualitative one cycles when it is shorter. `reverse` flips the order. */
export function paletteColors(p: QpcrPalette, n: number, reverse = false): string[] {
  const src = reverse ? [...p.colors].reverse() : p.colors;
  if (n <= 0) return [];
  if (p.kind === "sequential" && n <= src.length) {
    if (n === 1) return [src[Math.floor((src.length - 1) / 2)]];
    return Array.from({ length: n }, (_, i) => src[Math.round((i * (src.length - 1)) / (n - 1))]);
  }
  return Array.from({ length: n }, (_, i) => src[i % src.length]);
}
