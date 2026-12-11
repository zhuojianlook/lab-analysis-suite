/* Pure model of the Circos plot tool (version 2): the five fixed-header tables, score pairs, the derived
   rings and link layers (syncDerived), defaults, the bundled made-up example, paste into a fixed table,
   number parsing (for the instant gene-filter count), migrateProject (v1 → v2), the gene ↔ pathway merge,
   "Copy into the Pathways table" and the rail summaries. No React, no I/O — unit-tested in node.
   Shapes: ./contract.ts; semantics: docs/design/circos-spec.md (§2, §7, §9). */

import type {
  CircosExample, CircosProject, CircosStyle, CircosTable, CircosText, ColourScale, FixedTableId, FontFamily, GeneFilter,
  GeneSetRelease, ImportKind, LinkLayer, LinkRule, Membership, PathwayCheckRef, PathwaySource, ResolveResponse, Sector,
  TableRole, Track, TrackColumn,
} from "./contract";
import { PALETTES } from "../graph/graphModel";
import exampleData from "./exampleData.json";

// ── ids ─────────────────────────────────────────────────────────────────────

export const ID_RE = /^[tskl]-[0-9a-z]{4,40}$/;
export type IdKind = "t" | "s" | "k" | "l";

function randomPart(n = 8): string {
  const abc = "0123456789abcdefghijklmnopqrstuvwxyz";
  let out = "";
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.getRandomValues) {
    const buf = new Uint32Array(n);
    c.getRandomValues(buf);
    for (const v of buf) out += abc[v % 36];
  } else {
    for (let i = 0; i < n; i++) out += abc[Math.floor(Math.random() * 36)];
  }
  return out;
}

/** A new id of the given kind, not in `taken`. */
export function newId(kind: IdKind, taken?: Set<string>): string {
  for (;;) {
    const id = `${kind}-${randomPart()}`;
    if (!taken?.has(id)) return id;
  }
}

export const isId = (v: unknown, kind: IdKind): v is string => typeof v === "string" && ID_RE.test(v) && v[0] === kind;

// ── constants and defaults ─────────────────────────────────────────────────

/** Default sector colours: colour-blind-safe (Okabe-Ito orange + Paul Tol "muted"), without the red / blue of
 *  the up / down links and the log2 FC scale and without teal (co-correlation links). Same list as the engine. */
export const SECTOR_COLOURS = [
  "#E69F00", "#332288", "#117733", "#882255", "#DDCC77", "#AA4499", "#999933", "#777777", "#A6761D", "#6A3D9A", "#B15928",
  "#33A02C",
];
export const CIRCOS_PALETTE = "Circos";
/** Palettes offered for new pathways: the circos default, then the Graphs palettes. */
export const SECTOR_PALETTES: Record<string, string[]> = { [CIRCOS_PALETTE]: SECTOR_COLOURS, ...PALETTES };

export const LINK_UP = "#C0392B";
export const LINK_DOWN = "#2874A6";
export const LINK_TEAL = "#00796B";
export const LINK_TABLE_GREY = "#5D6D7E";
export const NA_COLOUR = "#ECEFF1";
export const SCALE_LOW = "#2166AC";
export const SCALE_HIGH = "#B2182B";
export const FONTS: FontFamily[] = ["Arial", "Helvetica", "Times New Roman", "Courier New"];
export const HEX_RE = /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/;
export const isHex = (v: unknown): v is string => typeof v === "string" && HEX_RE.test(v);

export const RELEASE_IDS: GeneSetRelease[] = ["current", "7.5.1", "7.4.1", "7.2.1", "7.0.1"];
export const RECOMMENDED_RELEASE: GeneSetRelease = "7.4.1";
/** MSigDB version of the archived releases (current: read from the data). */
export const ARCHIVE_VERSION: Record<string, string> = { "7.5.1": "7.5.1", "7.4.1": "7.4", "7.2.1": "7.2", "7.0.1": "7.0" };

export const PROJECT_KEY = "las.circos.project";
export const MAX_DRAFT_CHARS = 4 * 1024 * 1024;
export const MAX_ROWS = 20000;
export const MAX_COLS = 200;
export const UNDO_LIMIT = 50;
export const MAX_SCORES = 12;
export const DEFAULT_P_MAX = 0.05;

// ── the five fixed tables (spec §2.2) ────────────────────────────────────────

export const T_GENES = "t-genes";
export const T_PATHWAYS = "t-pathways";
export const T_CHECK = "t-check";
export const T_PANEL = "t-panel";
export const T_LINKS = "t-links";
export const K_LOG2FC = "k-log2fc";
export const K_SCORES = "k-scores";
export const L_SHARED = "l-shared";
export const L_COSCORE = "l-coscore";
export const L_TABLE = "l-table";

export const GENES_FIXED = ["Gene", "Other symbols", "log2 FC", "p-adj"];
export const RING3_LABEL = "log2 FC";
export const RING4_LABEL = "Correlation with score (r)";

interface FixedSpec {
  name: string; role: TableRole; columns: string[]; gene_column?: string; alias_column?: string; second_column?: string;
}
export const FIXED_TABLES: Record<FixedTableId, FixedSpec> = {
  "t-genes": { name: "Genes", role: "genes", columns: GENES_FIXED, gene_column: "Gene", alias_column: "Other symbols" },
  "t-pathways": { name: "Pathways", role: "gene_sets", columns: ["Gene", "Pathway"], gene_column: "Gene", second_column: "Pathway" },
  "t-check": { name: "Pathway check", role: "pathway_check", columns: ["Pathway", "Genes on panel", "Modulated"] },
  "t-panel": { name: "Panel genes", role: "background", columns: ["Gene"], gene_column: "Gene" },
  "t-links": { name: "Links", role: "links", columns: ["Gene 1", "Gene 2", "Group"], gene_column: "Gene 1", second_column: "Gene 2" },
};
export const FIXED_IDS: FixedTableId[] = [T_GENES, T_PATHWAYS, T_CHECK, T_PANEL, T_LINKS] as FixedTableId[];

/** A fixed table with its headers and no rows (Genes: no scores). */
export function emptyFixedTable(id: FixedTableId): CircosTable {
  const s = FIXED_TABLES[id];
  return {
    id, name: s.name, role: s.role, columns: s.columns.slice(), rows: [],
    ...(s.gene_column ? { gene_column: s.gene_column } : {}),
    ...(s.alias_column ? { alias_column: s.alias_column } : {}),
    ...(s.second_column ? { second_column: s.second_column } : {}),
  };
}

export const tableById = (p: CircosProject, id: string): CircosTable | undefined => p.tables.find((t) => t.id === id);

/** The Genes table (t-genes); in a v2 project it is always there. */
export function genesTable(p: CircosProject): CircosTable | null {
  return p.tables.find((t) => t.id === (p.genes_table_id ?? T_GENES)) ?? null;
}

const cellOf = (row: string[] | undefined, c: number) => (c >= 0 ? (row?.[c] ?? "").trim() : "");
/** Rows with at least one non-empty cell. */
export const filledRows = (t: CircosTable | undefined | null): number =>
  t ? t.rows.reduce((n, r) => n + (r.some((c) => (c ?? "").trim() !== "") ? 1 : 0), 0) : 0;

// ── score pairs ("<score> r", "<score> p") ──────────────────────────────────

export const scoreR = (name: string) => `${name} r`;
export const scoreP = (name: string) => `${name} p`;

/** The scores of a Genes table: the titles after the fixed headers, two at a time. A pair that is not
 *  "<X> r", "<X> p" with the same X is listed in `bad` (only in hand-edited files). */
export function parseScores(columns: string[]): { scores: string[]; bad: string[] } {
  const scores: string[] = [];
  const bad: string[] = [];
  const rest = columns.filter((c) => !GENES_FIXED.includes(c));
  for (let i = 0; i < rest.length; i += 2) {
    const a = rest[i], b = rest[i + 1];
    const ma = /^(.*\S) r$/i.exec(a ?? "");
    const mb = /^(.*\S) p$/i.exec(b ?? "");
    if (ma && mb && ma[1] === mb[1] && !scores.some((s) => s.toLowerCase() === ma[1].toLowerCase())) {
      scores.push(ma[1]);
    } else {
      bad.push(a);
      if (b !== undefined) {
        // re-sync on the next title when this one could start a pair
        if (/ r$/i.test(b)) { i -= 1; continue; }
        bad.push(b);
      }
    }
  }
  return { scores, bad };
}

export const scoresOf = (t: CircosTable | null | undefined): string[] => (t ? parseScores(t.columns).scores : []);

/** Why a score name can't be used (one plain line), or null. `except` = the score being renamed. */
export function scoreNameError(raw: string, existing: string[], except?: string): string | null {
  const name = raw.trim();
  if (!name) return "A score needs a name.";
  if (name.length > 40) return "A score name can have at most 40 characters.";
  if (/[\t\n\r]/.test(name)) return "A score name can't contain tabs or line breaks.";
  if (/\s[rp]$/i.test(name)) return "A score name can't end in “ r” or “ p”.";
  const others = existing.filter((s) => s !== except);
  if (others.some((s) => s.toLowerCase() === name.toLowerCase())) return `There is already a score called “${name}”.`;
  const lcFixed = GENES_FIXED.map((h) => h.toLowerCase());
  if (lcFixed.includes(scoreR(name).toLowerCase()) || lcFixed.includes(scoreP(name).toLowerCase())) return `“${name}” can't be used as a score name.`;
  if (except === undefined && existing.length >= MAX_SCORES) return `At most ${MAX_SCORES} scores fit on the figure.`;
  return null;
}

const mapTable = (p: CircosProject, id: string, fn: (t: CircosTable) => CircosTable): CircosProject =>
  ({ ...p, tables: p.tables.map((t) => (t.id === id ? fn(t) : t)) });

/** Add a score: two columns "<name> r", "<name> p" at the end of the Genes table. */
export function addScore(p: CircosProject, raw: string): { project: CircosProject } | { error: string } {
  const g = genesTable(p);
  if (!g) return { error: "There is no Genes table." };
  const err = scoreNameError(raw, scoresOf(g));
  if (err) return { error: err };
  const name = raw.trim();
  return {
    project: mapTable(p, g.id, (t) => ({
      ...t, columns: [...t.columns, scoreR(name), scoreP(name)], rows: t.rows.map((r) => [...padRow(r, t.columns.length), "", ""]),
    })),
  };
}

/** Rename a score: both columns and every reference follow; a sub-ring label equal to the old name too. */
export function renameScore(p: CircosProject, from: string, raw: string): { project: CircosProject } | { error: string } {
  const g = genesTable(p);
  if (!g) return { error: "There is no Genes table." };
  const scores = scoresOf(g);
  if (!scores.includes(from)) return { error: `There is no score called “${from}”.` };
  const to = raw.trim();
  if (to === from) return { project: p };
  const err = scoreNameError(to, scores, from);
  if (err) return { error: err };
  // A change of case only ("alpha" → "Alpha") is a rename too (titles are compared exactly).
  let q: CircosProject = p;
  for (const [a, b] of [[scoreR(from), scoreR(to)], [scoreP(from), scoreP(to)]]) {
    q = renameColumn(q, g.id, a, b) ?? q;
  }
  q = {
    ...q,
    tracks: q.tracks.map((k) => (k.id !== K_SCORES ? k : {
      ...k, columns: k.columns.map((c) => (c.column === scoreR(to) && c.label === from ? { ...c, label: to } : c)),
    })),
  };
  return { project: q };
}

/** Remove a score (both columns). The sub-ring goes with it (syncDerived). */
export function removeScore(p: CircosProject, name: string): CircosProject {
  const g = genesTable(p);
  if (!g) return p;
  const drop = new Set([g.columns.indexOf(scoreR(name)), g.columns.indexOf(scoreP(name))].filter((i) => i >= 0));
  if (!drop.size) return p;
  return mapTable(p, g.id, (t) => ({
    ...t, columns: t.columns.filter((_, i) => !drop.has(i)), rows: t.rows.map((r) => r.filter((_, i) => !drop.has(i))),
  }));
}

// ── defaults ────────────────────────────────────────────────────────────────

export const DEFAULT_CENTRE = "{comparison}\n{samples}\n{genes} genes · {pathways} pathways";

export function defaultFilter(): GeneFilter {
  return { enabled: true, fold_change: { column: "log2 FC", scale: "log2", min_abs: 1 }, p: { column: "p-adj", max: 0.01 }, max_genes_per_sector: null };
}

export function defaultText(): CircosText {
  return {
    fig_label: "Fig. 1",
    title: "Circos plot",
    show_title: false,
    centre: DEFAULT_CENTRE,
    groups: [],
    footer_auto: true,
    footer: "",
    show_gene_counts: true,
  };
}

export function defaultStyle(): CircosStyle {
  return {
    width_in: 7.1,
    height_in: 5.9,
    dpi: 300,
    font_family: "Arial",
    font: { title: 9, sector: 7, gene: 6.5, centre: 8, legend: 6.5, footer: 6 },
    gap_deg: 3,
    start_deg: 90,
    sector_ring_height: 0.035,
    gene_order: "value",
    gene_order_by: null,
    gene_order_desc: true,
    palette: CIRCOS_PALETTE,
    legend: "right",
    background: "white",
    ring_labels: true,
    scale_text: false,
  };
}

/** Size presets (Size & fonts). "journal" (the default) = 180 × 150 mm with print font sizes and no title;
 *  "poster" = 12 × 10 in for slides and posters, fonts shrink with smaller pages. */
export const SIZE_PRESETS = {
  journal: {
    label: "Journal (180 mm)", width_in: 7.1, height_in: 5.9,
    font: { title: 9, sector: 7, gene: 6.5, centre: 8, legend: 6.5, footer: 6 }, scale_text: false, show_title: false,
  },
  poster: {
    label: "Poster / slide (12 × 10 in)", width_in: 12, height_in: 10,
    font: { title: 16, sector: 9, gene: 9, centre: 11, legend: 10, footer: 9 }, scale_text: true, show_title: true,
  },
} as const;
export type SizePreset = keyof typeof SIZE_PRESETS;

export function applySizePreset(p: CircosProject, k: SizePreset): CircosProject {
  const s = SIZE_PRESETS[k];
  return {
    ...p,
    style: { ...p.style, width_in: s.width_in, height_in: s.height_in, font: { ...s.font }, scale_text: s.scale_text },
    text: { ...p.text, show_title: s.show_title },
  };
}

/** Journal heights of older versions (still shown as the Journal preset). */
const LEGACY_HEIGHTS: Partial<Record<SizePreset, number[]>> = { journal: [6.5] };

/** The preset the style matches, or null. */
export function sizePresetOf(p: CircosProject): SizePreset | null {
  for (const k of Object.keys(SIZE_PRESETS) as SizePreset[]) {
    const s = SIZE_PRESETS[k];
    const f = s.font as Record<string, number>;
    const hOk = p.style.height_in === s.height_in || (LEGACY_HEIGHTS[k] ?? []).includes(p.style.height_in);
    if (p.style.width_in === s.width_in && hOk && p.style.scale_text === s.scale_text
      && (Object.keys(f)).every((x) => p.style.font[x as keyof CircosStyle["font"]] === f[x])) return k;
  }
  return null;
}

export function defaultSource(): PathwaySource {
  return { kind: "msigdbr", release: "current", text: "" };
}

export function defaultScale(): ColourScale {
  return { kind: "diverging", low: SCALE_LOW, mid: "#FFFFFF", high: SCALE_HIGH, limit: "auto", min: "auto", max: "auto" };
}

/** The automatic height of a ring with n sub-rings. */
export const autoRingHeight = (n: number) => (n >= 3 ? 0.04 : 0.07);

function baseTrack(id: string, label: string, columns: TrackColumn[]): Track {
  return {
    id,
    label,
    kind: "heatmap",
    columns,
    ring_height: autoRingHeight(columns.length),
    scale: defaultScale(),
    na_colour: NA_COLOUR,
    cell_border: "#FFFFFF",
    show: true,
    show_legend: true,
    legend_title: "",
    na_label: "",
  };
}

export function sharedGeneLayer(): LinkLayer {
  return {
    id: L_SHARED,
    label: "Same gene in two pathways",
    show: true,
    rule: { kind: "shared_gene", direction: { track_id: K_LOG2FC, column_index: 0 }, pairs: "all" },
    colour: LINK_UP,
    colour_down: LINK_DOWN,
    alpha: 0.45,
    style: "ribbon",
    width: 0.6,
    max_links: null,
    legend_label: "",
  };
}

export function coScoreLayer(): LinkLayer {
  return {
    id: L_COSCORE,
    label: "Both genes correlate with the same score",
    show: true,
    rule: {
      kind: "co_association", track_id: K_SCORES, columns: "all", min_abs: 0.5, same_sign: false,
      between_sectors_only: true, endpoint: "first",
    },
    colour: LINK_TEAL,
    colour_by_column: false,
    // drawn on top of the ribbons, thick and dark enough to follow (spec §2.7)
    alpha: 0.8,
    style: "line",
    width: 2,
    max_links: 60,
    legend_label: "",
  };
}

export function tableLinkLayer(): LinkLayer {
  return {
    id: L_TABLE,
    label: "From the Links table",
    show: true,
    rule: { kind: "table", table_id: T_LINKS, group_column: "Group" },
    colour: LINK_TABLE_GREY,
    alpha: 0.5,
    style: "line",
    width: 1,
    max_links: null,
    legend_label: "",
  };
}

/** The legend text older versions wrote for a co-correlation layer; such texts become automatic (""). */
export const coLegend = (minAbs: number) => `Co-correlated with the same score (|r| ≥ ${minAbs.toFixed(2)})`;

/** A new rule for a layer. A co-correlation legend that is still an old automatic text becomes automatic
 *  (""), so it follows the threshold; a legend the user typed is kept. */
export function withRule(l: LinkLayer, rule: LinkRule): LinkLayer {
  const next: LinkLayer = { ...l, rule };
  if (l.rule.kind === "co_association" && rule.kind === "co_association" && rule.min_abs !== l.rule.min_abs
    && (l.legend_label === coLegend(l.rule.min_abs) || l.legend_label === `Co-correlated (|r| ≥ ${l.rule.min_abs.toFixed(2)})`)) {
    next.legend_label = "";
  }
  return next;
}

/** Missing-value key for a ring: "Not significant (p > 0.05) / not reported" when its columns carry a p
 *  filter (the source lists only significant values), else "Not reported". */
export function naLabelFor(cols: TrackColumn[]): string {
  const pm = [...new Set(cols.filter((c) => c.p_column && typeof c.p_max === "number").map((c) => c.p_max as number))];
  if (pm.length === 1) return `Not significant (p > ${pm[0]}) / not reported`;
  if (pm.length > 1) return "Not significant / not reported";
  return "Not reported";
}

/** The p threshold every score sub-ring shares, or null. */
export function sharedPMax(cols: TrackColumn[]): number | null {
  const pm = [...new Set(cols.filter((c) => c.p_column).map((c) => (typeof c.p_max === "number" ? c.p_max : DEFAULT_P_MAX)))];
  return pm.length === 1 ? pm[0] : null;
}

/** Ring 4: "Show r only where p ≤" — every sub-ring gets this p threshold. */
export function setScoresPMax(p: CircosProject, pmax: number): CircosProject {
  return {
    ...p,
    tracks: p.tracks.map((k) => (k.id !== K_SCORES ? k : {
      ...k,
      columns: k.columns.map((c) => ({ ...c, p_max: pmax })),
      na_label: k.na_label === naLabelFor(k.columns) || k.na_label === "" ? naLabelFor(k.columns.map((c) => ({ ...c, p_max: pmax }))) : k.na_label,
    })),
  };
}

// ── numbers (spec §2.2), used for the instant gene-filter count ────────────

const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const MISSING = new Set(["", "NA", "N/A", "-", "—", "NAN"]);

/** A cell as a number, or null when missing / not a number. "<0.001" → 0.001. */
export function parseNum(raw: string | null | undefined): number | null {
  let s = (raw ?? "").trim().replace(/−/g, "-");
  if (MISSING.has(s.toUpperCase())) return null;
  const m = /^(<=|>=|[<>≤≥])\s*(.*)$/.exec(s);
  if (m) s = m[2].trim();
  if (!NUM_RE.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

const lc = (s: string) => s.trim().toLowerCase();

/** The first column whose title (case-insensitive) is one of `names`. */
export function findColumn(columns: string[], names: string[]): string | undefined {
  const want = names.map(lc);
  for (const w of want) {
    const hit = columns.find((c) => lc(c) === w);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

export const LOG2_NAMES = ["log2 FC", "Log Fold Change", "log2FoldChange", "logFC", "log2FC", "log2 fold change"];
export const FC_NAMES = ["Fold Change", "FoldChange", "FC"];
export const PADJ_NAMES = ["p-adj", "p-Adj", "padj", "FDR", "adj.P.Val", "p.adj", "q-value", "qvalue"];

/** A linear fold change as log2 (signed: −4 = 4-fold down → −2; unsigned 0.25 → −2), 4 decimals. "" when not a number. */
export function linearToLog2(raw: string): string {
  const v = parseNum(raw);
  if (v === null || v === 0) return "";
  const l = v < 0 ? -Math.log2(-v) : Math.log2(v);
  return String(Number(l.toFixed(4)));
}

/** The fold change shown for a stored |log2 FC| threshold: 2^m with ≤ 3 significant digits. */
export const foldFromLog2 = (m: number) => Number((2 ** m).toPrecision(3));
/** The stored |log2 FC| threshold for a fold change typed by the user (null when < 1: refused). */
export const log2FromFold = (v: number): number | null => (Number.isFinite(v) && v >= 1 ? Math.log2(v) : null);

/** Does a Genes row pass the filter? (Same rule as the engine, §2.4.) */
export function rowKept(t: CircosTable, row: string[], f: GeneFilter): boolean {
  if (!f.enabled) return true;
  if (f.fold_change) {
    const c = t.columns.indexOf(f.fold_change.column);
    let v = c < 0 ? null : parseNum(row[c]);
    if (v === null) return false;
    if (f.fold_change.scale === "linear") {
      if (v < 0) v = -v;
      else if (v > 0 && v < 1) v = 1 / v;
      if (!(v >= f.fold_change.min_abs)) return false;
    } else if (!(Math.abs(v) >= f.fold_change.min_abs - 1e-12)) return false;
  }
  if (f.p) {
    const c = t.columns.indexOf(f.p.column);
    const p = c < 0 ? null : parseNum(row[c]);
    if (p === null || !(p <= f.p.max)) return false;
  }
  return true;
}

/** Genes rows that pass the filter, of the rows with a gene. */
export function countKept(t: CircosTable, f: GeneFilter): { kept: number; total: number } {
  const gc = t.columns.indexOf(t.gene_column ?? t.columns[0]);
  let kept = 0, total = 0;
  for (const row of t.rows) {
    if (!cellOf(row, gc)) continue;
    total++;
    if (rowKept(t, row, f)) kept++;
  }
  return { kept, total };
}

// ── paste (§3.1) ────────────────────────────────────────────────────────────

/** Clipboard text (Excel / Sheets copy) → rows of cells: tabs split cells,
 *  CRLF / LF split rows, Excel's quoted cells ("a""b", embedded tabs and
 *  newlines) are unquoted. One trailing newline is dropped; rows are padded
 *  to the widest row. */
export function splitPaste(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const n = text.length;
  let cellStart = true;
  let cell = "";
  const endCell = () => { row.push(cell); cell = ""; cellStart = true; };
  const endRow = () => { endCell(); rows.push(row); row = []; };
  while (i < n) {
    const ch = text[i];
    if (cellStart && ch === '"') {
      // Try a quoted cell: it must close with a quote followed by a delimiter or the end.
      let j = i + 1, val = "", closed = false;
      while (j < n) {
        if (text[j] === '"') {
          if (text[j + 1] === '"') { val += '"'; j += 2; continue; }
          closed = true;
          break;
        }
        val += text[j++];
      }
      const after = text[j + 1];
      if (closed && (after === undefined || after === "\t" || after === "\n" || after === "\r")) {
        cell = val;
        cellStart = false;
        i = j + 1;
        continue;
      }
      // Not a well-formed quoted cell: read it literally.
    }
    cellStart = false;
    if (ch === "\t") { endCell(); i++; continue; }
    if (ch === "\r" && text[i + 1] === "\n") { endRow(); i += 2; continue; }
    if (ch === "\n" || ch === "\r") { endRow(); i++; continue; }
    cell += ch;
    i++;
  }
  // The last row (unless the text ended with a newline, which is dropped).
  if (!(rows.length > 0 && cellStart && cell === "" && row.length === 0)) {
    if (n > 0 || rows.length === 0) { row.push(cell); rows.push(row); }
  }
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  const out = rows.map((r) => (r.length < width ? [...r, ...Array(width - r.length).fill("")] : r));
  return out.length === 1 && width === 1 && out[0][0] === "" ? [] : out;
}

/** Column titles as the importer makes them: empty → "Column N", repeats → "x (2)". */
export function uniqueTitles(raw: string[]): string[] {
  const seen = new Map<string, number>();
  const used = new Set<string>();
  return raw.map((r, i) => {
    let t = (r ?? "").trim() || `Column ${i + 1}`;
    const base = t;
    if (used.has(t)) {
      let k = seen.get(base) ?? 1;
      do { k++; t = `${base} (${k})`; } while (used.has(t));
      seen.set(base, k);
    }
    used.add(t);
    return t;
  });
}

// ── tables: edits ───────────────────────────────────────────────────────────

const padRow = (row: string[], n: number) => (row.length === n ? row : row.length > n ? row.slice(0, n) : [...row, ...Array(n - row.length).fill("")]);

/** Set one cell; r may be the row just below the last one (the grid's blank new row): the table grows. */
export function setCell(t: CircosTable, r: number, c: number, v: string): CircosTable {
  if (r < 0 || c < 0 || c >= t.columns.length || r >= MAX_ROWS) return t;
  if (r >= t.rows.length && v === "") return t;
  const rows = t.rows.slice();
  while (rows.length <= r) rows.push(Array(t.columns.length).fill(""));
  const row = padRow(rows[r], t.columns.length).slice();
  if (row[c] === v) return t;
  row[c] = v;
  rows[r] = row;
  return { ...t, rows };
}

export interface PasteResult {
  table: CircosTable;
  /** Cells written. */
  cells: number;
  /** Pasted columns beyond the table's last column (dropped). */
  droppedCols: number;
  /** The first pasted row was the table's headers and was left out. */
  skippedHeader: boolean;
  /** Rows beyond MAX_ROWS were cut off. */
  clipped: boolean;
}

/** Paste a block at (r, c) into a fixed-header table: fills right and down, adds rows as needed, drops
 *  cells beyond the last column, and skips a first row that repeats the headers (spec §3.1). */
export function pasteFixed(t: CircosTable, r: number, c: number, grid: string[][]): PasteResult {
  let block = grid;
  let skippedHeader = false;
  if (block.length && c >= 0 && c < t.columns.length) {
    const first = block[0];
    const n = Math.min(first.length, t.columns.length - c);
    let same = n > 0;
    for (let j = 0; j < n && same; j++) if (lc(first[j] ?? "") !== lc(t.columns[c + j])) same = false;
    if (same) { block = block.slice(1); skippedHeader = true; }
  }
  const width = block.reduce((w, b) => Math.max(w, b.length), 0);
  const droppedCols = Math.max(0, c + width - t.columns.length);
  if (!block.length || c < 0 || c >= t.columns.length || r < 0) {
    return { table: t, cells: 0, droppedCols: block.length ? droppedCols : 0, skippedHeader, clipped: false };
  }
  let needRows = r + block.length;
  let clipped = false;
  if (needRows > MAX_ROWS) { needRows = MAX_ROWS; clipped = true; }
  const nc = t.columns.length;
  const rows = t.rows.map((row) => padRow(row, nc));
  while (rows.length < needRows) rows.push(Array(nc).fill(""));
  let cells = 0;
  for (let i = 0; i < block.length && r + i < needRows; i++) {
    const row = rows[r + i] = rows[r + i].slice();
    for (let j = 0; j < block[i].length && c + j < nc; j++) {
      row[c + j] = block[i][j];
      cells++;
    }
  }
  return { table: { ...t, rows }, cells, droppedCols, skippedHeader, clipped };
}

export function deleteRows(t: CircosTable, idx: Iterable<number>): CircosTable {
  const drop = new Set(idx);
  return { ...t, rows: t.rows.filter((_, i) => !drop.has(i)) };
}

/** Replace one fixed table's rows (and, for Genes, its columns) — "Fill from files…", Clear. */
export function replaceTable(p: CircosProject, table: CircosTable): CircosProject {
  if (!FIXED_IDS.includes(table.id as FixedTableId)) return p;
  return mapTable(p, table.id, (t) => ({ ...t, ...table, id: t.id }));
}

/** Every place in the project that refers to a column by its title. null = refused. */
export function renameColumn(p: CircosProject, tableId: string, from: string, to: string): CircosProject | null {
  const t = p.tables.find((x) => x.id === tableId);
  const title = to.trim();
  if (!t || !title || from === title || !t.columns.includes(from)) return null;
  if (t.columns.includes(title)) return null; // titles stay unique
  const ren = (v: string | undefined) => (v === from ? title : v);
  const tables = p.tables.map((x) => x.id !== tableId ? x : {
    ...x,
    columns: x.columns.map((c) => (c === from ? title : c)),
    gene_column: ren(x.gene_column),
    alias_column: ren(x.alias_column),
    second_column: ren(x.second_column),
  });
  const tracks = p.tracks.map((k) => ({
    ...k,
    columns: k.columns.map((c) => c.table_id !== tableId ? c : { ...c, column: ren(c.column)!, ...(c.p_column !== undefined ? { p_column: ren(c.p_column) } : {}) }),
  }));
  return { ...p, tables, tracks };
}

// ── hints under the grid (§3.1) ──────────────────────────────────────────────

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Short plain notes about a fixed table ("3 genes have no log2 FC."). */
export function tableHints(t: CircosTable): string[] {
  const out: string[] = [];
  const col = (name: string) => t.columns.indexOf(name);
  const notNumbers = (names: string[], pRange = false) => {
    for (const name of names) {
      const c = col(name);
      if (c < 0) continue;
      let bad = 0, outside = 0;
      for (const r of t.rows) {
        const v = cellOf(r, c);
        if (!v) continue;
        const n = parseNum(v);
        if (n === null) bad++;
        else if (pRange && (n < 0 || n > 1)) outside++;
      }
      if (bad) out.push(`${plural(bad, "cell")} in “${name}” ${bad === 1 ? "is not a number" : "are not numbers"}.`);
      if (outside) out.push(`${plural(outside, "p value")} in “${name}” ${outside === 1 ? "is" : "are"} not between 0 and 1.`);
    }
  };
  if (t.id === T_GENES) {
    const g = col("Gene"), fc = col("log2 FC");
    let noGene = 0, noFc = 0;
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const r of t.rows) {
      const gene = cellOf(r, g);
      if (!gene) { if (r.some((x) => (x ?? "").trim())) noGene++; continue; }
      const k = normSym(gene);
      if (seen.has(k)) dup.add(k); else seen.add(k);
      if (parseNum(r[fc]) === null) noFc++;
    }
    if (noGene) out.push(`${plural(noGene, "row")} ${noGene === 1 ? "has" : "have"} no gene and ${noGene === 1 ? "is" : "are"} ignored.`);
    if (noFc) out.push(`${plural(noFc, "gene")} ${noFc === 1 ? "has" : "have"} no log2 FC.`);
    if (dup.size) out.push(`${plural(dup.size, "gene")} ${dup.size === 1 ? "is" : "are"} listed twice: the first row is used.`);
    notNumbers(["log2 FC"]);
    notNumbers(["p-adj"], true);
    for (const s of scoresOf(t)) { notNumbers([scoreR(s)]); notNumbers([scoreP(s)], true); }
  } else if (t.id === T_PATHWAYS) {
    let half = 0;
    for (const r of t.rows) if (!!cellOf(r, 0) !== !!cellOf(r, 1)) half++;
    if (half) out.push(`${plural(half, "row")} ${half === 1 ? "has" : "have"} only a gene or only a pathway and ${half === 1 ? "is" : "are"} ignored.`);
  } else if (t.id === T_CHECK) {
    notNumbers(["Genes on panel", "Modulated"]);
  } else if (t.id === T_LINKS) {
    let half = 0;
    for (const r of t.rows) if (!!cellOf(r, 0) !== !!cellOf(r, 1)) half++;
    if (half) out.push(`${plural(half, "row")} ${half === 1 ? "has" : "have"} only one gene and ${half === 1 ? "is" : "are"} ignored.`);
  }
  return out;
}

// ── pathways and memberships ────────────────────────────────────────────────

export function nextSectorColour(p: CircosProject, offset = 0): string {
  const pal = SECTOR_PALETTES[p.style.palette] ?? SECTOR_COLOURS;
  const used = new Set(p.sectors.map((s) => s.colour.toUpperCase()));
  const free = pal.filter((c) => !used.has(c.toUpperCase()));
  if (free.length > offset) return free[offset];
  const all = [...pal, ...Object.values(PALETTES).flat()];
  return all[(p.sectors.length + offset) % all.length];
}

/** All ids in use (tables, sectors, tracks, links). */
export function allIds(p: CircosProject): Set<string> {
  return new Set([...p.tables.map((t) => t.id), ...p.sectors.map((s) => s.id), ...p.tracks.map((k) => k.id), ...p.links.map((l) => l.id)]);
}

/** Add pathways as sectors (skips ones already there). Returns the project and the new sectors. */
export function addSectors(
  p: CircosProject,
  items: { pathway: string; label: string; full_name?: string; check_name?: string }[],
): { project: CircosProject; added: Sector[] } {
  const taken = allIds(p);
  const have = new Set(p.sectors.map((s) => s.pathway));
  const added: Sector[] = [];
  let cur = p;
  for (const it of items) {
    if (have.has(it.pathway)) continue;
    have.add(it.pathway);
    const s: Sector = {
      id: newId("s", taken),
      pathway: it.pathway,
      label: it.label || it.pathway,
      ...(it.full_name ? { full_name: it.full_name } : {}),
      colour: nextSectorColour(cur),
      show: true,
      ...(it.check_name && it.check_name !== it.label ? { check_name: it.check_name } : {}),
    };
    taken.add(s.id);
    added.push(s);
    cur = { ...cur, sectors: [...cur.sectors, s] };
  }
  return { project: cur, added };
}

export function removeSector(p: CircosProject, id: string): CircosProject {
  return { ...p, sectors: p.sectors.filter((s) => s.id !== id), memberships: p.memberships.filter((m) => m.sector_id !== id) };
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const out = list.slice();
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

/** A gene symbol for comparing: trimmed, a trailing "*" dropped, upper case (spec §2.3). */
export const normSym = (s: string) => (s ?? "").trim().replace(/\*+$/, "").trim().toUpperCase();

/** Re-fetching a pathway's genes (§2.5): replace the non-manual rows of that
 *  sector with the fetched ones, keep manual rows, and keep removed marks (a
 *  gene removed by hand stays removed). Rows of other sectors are untouched;
 *  the sector's rows stay where they were in the list. */
export function mergeMemberships(
  existing: Membership[],
  sectorId: string,
  fetched: { gene: string; matched_as?: string | null }[],
): Membership[] {
  const mine = existing.filter((m) => m.sector_id === sectorId);
  const removed = new Set(mine.filter((m) => m.removed).map((m) => normSym(m.gene)));
  const manual = mine.filter((m) => m.manual && !m.removed);
  const manualSet = new Set(manual.map((m) => normSym(m.gene)));
  const seen = new Set<string>();
  const rows: Membership[] = [];
  for (const f of fetched) {
    const k = normSym(f.gene);
    if (seen.has(k)) continue;
    seen.add(k);
    if (manualSet.has(k)) continue; // the manual row stays (below)
    rows.push({ gene: f.gene, sector_id: sectorId, matched_as: f.matched_as ?? null, ...(removed.has(k) ? { removed: true } : {}) });
  }
  for (const m of manual) rows.push(m);
  // Removed marks for genes that are no longer fetched stay too (so a later fetch can't bring them back).
  for (const m of mine) if (m.removed && !seen.has(normSym(m.gene))) rows.push(m);
  const first = existing.findIndex((m) => m.sector_id === sectorId);
  const others = existing.filter((m) => m.sector_id !== sectorId);
  if (first < 0) return [...others, ...rows];
  const before = existing.slice(0, first).filter((m) => m.sector_id !== sectorId).length;
  return [...others.slice(0, before), ...rows, ...others.slice(before)];
}

/** Mark a membership removed (or restore it). A manual row that is removed is simply dropped. */
export function setMembershipRemoved(list: Membership[], gene: string, sectorId: string, removed: boolean): Membership[] {
  const k = normSym(gene);
  const out: Membership[] = [];
  for (const m of list) {
    if (m.sector_id === sectorId && normSym(m.gene) === k) {
      if (removed && m.manual) continue;
      const { removed: _r, ...rest } = m;
      out.push(removed ? { ...rest, removed: true } : rest);
    } else out.push(m);
  }
  return out;
}

/** Add a gene to a pathway by hand (restores a removed row instead of adding a second one). */
export function addManualMembership(list: Membership[], gene: string, sectorId: string): Membership[] {
  const g = gene.trim();
  if (!g) return list;
  const k = normSym(g);
  const at = list.findIndex((m) => m.sector_id === sectorId && normSym(m.gene) === k);
  if (at >= 0) {
    const m = list[at];
    if (!m.removed) return list;
    const out = list.slice();
    out[at] = { gene: m.gene, sector_id: sectorId, matched_as: m.matched_as ?? null, manual: true };
    return out;
  }
  return [...list, { gene: g, sector_id: sectorId, matched_as: null, manual: true }];
}

/** The (gene, pathway) rows of the Pathways table that count (both cells filled). */
function pathwayRows(t: CircosTable | undefined): [string, string][] {
  if (!t) return [];
  const out: [string, string][] = [];
  for (const r of t.rows) {
    const g = cellOf(r, 0), pw = cellOf(r, 1);
    if (g && pw) out.push([g, pw]);
  }
  return out;
}

/** "table" when the Pathways table has a row (it is the pathway source), else "msigdbr" (spec §2.5). */
export const pathwayMode = (p: CircosProject): "table" | "msigdbr" =>
  pathwayRows(tableById(p, T_PATHWAYS)).length > 0 ? "table" : "msigdbr";

/** Names of the Pathway check table, in order. */
export function checkNames(p: CircosProject): string[] {
  const ref = p.pathway_check;
  const t = ref && p.tables.find((x) => x.id === ref.table_id);
  if (!ref || !t) return [];
  const c = t.columns.indexOf(ref.name_column);
  if (c < 0) return [];
  return t.rows.map((r) => (r[c] ?? "").trim()).filter(Boolean);
}

/** The MSigDB version of a source ("7.4"; "" when not known). */
export function msigdbVersion(src: PathwaySource): string {
  if (src.msigdb_version) return src.msigdb_version;
  return src.release ? ARCHIVE_VERSION[src.release] ?? "" : "";
}

/** The pathway source in words as the footer prints it when its text is automatic. */
export function autoPathwayText(src: PathwaySource): string {
  if (src.kind === "table") return "";
  const v = msigdbVersion(src);
  return v ? `Reactome via MSigDB ${v}` : "Reactome via MSigDB";
}

/** "REACTOME_INTERLEUKIN_10_SIGNALING" → "Interleukin 10 signaling" (when no readable name is known). */
export function readablePathway(gs: string): string {
  const s = gs.replace(/^REACTOME[_ ]/i, "").replace(/_/g, " ").trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : gs;
}

/** "Copy into the Pathways table" (MSigDB mode, spec §2.5): the fetched memberships become editable rows of
 *  the Pathways table, sectors keep label / colour / show; the project switches to table mode. */
export function copyIntoPathwaysTable(p: CircosProject): { project: CircosProject; rows: number } {
  const src = p.pathway_source;
  const rows: string[][] = [];
  const seen = new Set<string>();
  const names = new Map<string, string>();
  for (const s of p.sectors) {
    const full = (s.full_name ?? "").trim() || readablePathway(s.pathway);
    names.set(s.id, full);
    for (const m of p.memberships) {
      if (m.sector_id !== s.id || m.removed) continue;
      const k = `${normSym(m.gene)}\u0000${full}`;
      if (seen.has(k)) continue;
      seen.add(k);
      rows.push([m.gene, full]);
    }
  }
  if (!rows.length) return { project: p, rows: 0 };
  const v = msigdbVersion(src);
  const next: CircosProject = {
    ...mapTable(p, T_PATHWAYS, (t) => ({ ...t, rows })),
    sectors: p.sectors.map((s) => ({ ...s, pathway: names.get(s.id)!, full_name: names.get(s.id)! })),
    pathway_source: {
      kind: "table", table_id: T_PATHWAYS,
      ...(src.release ? { release: src.release } : {}),
      ...(v ? { msigdb_version: v } : {}),
      text: src.text || (v ? `Reactome via MSigDB ${v}` : "Reactome via MSigDB"),
    },
  };
  return { project: next, rows: rows.length };
}

/** Empty the Pathways table (back to MSigDB mode; undoable). */
export const clearPathwaysTable = (p: CircosProject): CircosProject => mapTable(p, T_PATHWAYS, (t) => ({ ...t, rows: [] }));

/** Spelling-insensitive pathway key (TS port of circos_genesets.key, spec §4.3). */
const SPELL: [string, string][] = [["ORGANISATION", "ORGANIZATION"], ["ISATION", "IZATION"], ["SIGNALLING", "SIGNALING"],
  ["FIBRE", "FIBER"], ["HAEM", "HEM"], ["TUMOUR", "TUMOR"], ["BEHAVIOUR", "BEHAVIOR"], ["CENTRE", "CENTER"], ["COLOUR", "COLOR"],
  ["DEFENCE", "DEFENSE"], ["OESTR", "ESTR"], ["ANAEM", "ANEM"], ["LEUKAEM", "LEUKEM"], ["PAEDIA", "PEDIA"]];
const ABBREVIATIONS: Record<string, string> = {
  REGULATIONOFIGFTRANSPORTANDUPTAKEBYIGFBPS:
    "REGULATIONOFINSULINLIKEGROWTHFACTORIGFTRANSPORTANDUPTAKEBYINSULINLIKEGROWTHFACTORBINDINGPROTEINSIGFBPS",
  NUCLEOTIDEBINDINGDOMAINNLRSIGNALINGPATHWAYS: "NUCLEOTIDEBINDINGDOMAINLEUCINERICHREPEATCONTAININGRECEPTORNLRSIGNALINGPATHWAYS",
  TLR9CASCADE: "TOLLLIKERECEPTOR9TLR9CASCADE",
  ESCRT: "ENDOSOMALSORTINGCOMPLEXREQUIREDFORTRANSPORTESCRT",
  TCACYCLE: "CITRICACIDCYCLETCACYCLE",
};
export function pathwayKey(s: string): string {
  let t = (s ?? "").toUpperCase().trim();
  for (const p of ["REACTOME_", "REACTOME "]) if (t.startsWith(p)) t = t.slice(p.length);
  for (const [a, b] of SPELL) t = t.split(a).join(b);
  const k = t.replace(/[^A-Z0-9]/g, "");
  return ABBREVIATIONS[k] ?? k;
}

// ── syncDerived (spec §2.6) ─────────────────────────────────────────────────

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Repair the five fixed tables: ids, names, roles, column meanings, fixed headers in order, rows padded. */
function repairTables(tables: CircosTable[]): CircosTable[] {
  let changed = tables.length !== FIXED_IDS.length;
  const out = FIXED_IDS.map((id, i) => {
    const t = tables.find((x) => x.id === id);
    const spec = FIXED_TABLES[id];
    if (!t) { changed = true; return emptyFixedTable(id); }
    const columns = id === T_GENES
      ? [...GENES_FIXED, ...parseScores(t.columns).scores.flatMap((s) => [scoreR(s), scoreP(s)])]
      : spec.columns;
    const colsOk = same(columns, t.columns);
    const metaOk = t.name === spec.name && t.role === spec.role && t.gene_column === spec.gene_column
      && t.alias_column === spec.alias_column && t.second_column === spec.second_column;
    const rowsOk = colsOk && t.rows.every((r) => r.length === columns.length);
    if (colsOk && metaOk && rowsOk && tables[i] === t) return t;
    changed = true;
    let rows = t.rows;
    if (!colsOk) {
      const ix = columns.map((c) => t.columns.indexOf(c));
      rows = t.rows.map((r) => ix.map((j) => (j >= 0 ? r[j] ?? "" : "")));
    } else if (!rowsOk) rows = t.rows.map((r) => padRow(r, columns.length));
    const base = emptyFixedTable(id);
    return { ...base, columns, rows, ...(t.source ? { source: t.source } : {}) };
  });
  return changed ? out : tables;
}

function deriveTracks(tracks: Track[], scores: string[]): Track[] {
  const old3 = tracks.find((k) => k.id === K_LOG2FC);
  const old4 = tracks.find((k) => k.id === K_SCORES);
  const t3: Track = old3 ?? baseTrack(K_LOG2FC, RING3_LABEL, []);
  const cols3: TrackColumn[] = [{ table_id: T_GENES, column: "log2 FC", label: old3?.columns[0]?.label ?? RING3_LABEL }];
  const n3: Track = same(t3.columns, cols3) ? t3 : { ...t3, columns: cols3 };

  const t4: Track = old4 ?? { ...baseTrack(K_SCORES, RING4_LABEL, []), na_label: "" };
  const oldCols = t4.columns;
  const P = sharedPMax(oldCols) ?? DEFAULT_P_MAX;
  const cols4: TrackColumn[] = scores.map((s) => {
    const hit = oldCols.find((c) => c.column === scoreR(s));
    return {
      table_id: T_GENES, column: scoreR(s), label: hit ? hit.label : s, p_column: scoreP(s),
      p_max: hit && typeof hit.p_max === "number" ? hit.p_max : P,
    };
  });
  let n4: Track = t4;
  if (!same(oldCols, cols4) || !old4) {
    const height = t4.ring_height === autoRingHeight(oldCols.length) ? autoRingHeight(cols4.length) : t4.ring_height;
    const na = t4.na_label === "" || t4.na_label === naLabelFor(oldCols) ? naLabelFor(cols4) : t4.na_label;
    n4 = { ...t4, columns: cols4, ring_height: height, na_label: na };
  }
  const out: Track[] = [];
  for (const k of tracks) {
    if (k.id === K_LOG2FC) out.push(n3);
    else if (k.id === K_SCORES) out.push(n4);
  }
  if (!old3) out.push(n3);
  if (!old4) out.push(n4);
  return out.length === tracks.length && out.every((k, i) => k === tracks[i]) ? tracks : out;
}

function deriveLinks(links: LinkLayer[], oldScoreCols: TrackColumn[], scores: string[], hasLinkRows: boolean): LinkLayer[] {
  const oldShared = links.find((l) => l.id === L_SHARED && l.rule.kind === "shared_gene");
  const oldCo = links.find((l) => l.id === L_COSCORE && l.rule.kind === "co_association");
  const oldTable = links.find((l) => l.id === L_TABLE && l.rule.kind === "table");

  let shared = oldShared ?? sharedGeneLayer();
  if (shared.rule.kind === "shared_gene") {
    const dir = { track_id: K_LOG2FC, column_index: 0 };
    if (!same(shared.rule.direction, dir)) shared = { ...shared, rule: { ...shared.rule, direction: dir } };
  }
  let co = oldCo ?? coScoreLayer();
  if (co.rule.kind === "co_association") {
    let cols: number[] | "all" = co.rule.columns;
    if (cols !== "all") {
      const titles = cols.map((j) => oldScoreCols[j]?.column).filter((x): x is string => !!x);
      const next = [...new Set(titles.map((c) => scores.findIndex((s) => scoreR(s) === c)).filter((j) => j >= 0))].sort((a, b) => a - b);
      cols = next.length === 0 || next.length === scores.length ? "all" : next;
    }
    if (co.rule.track_id !== K_SCORES || !same(cols, co.rule.columns)) co = { ...co, rule: { ...co.rule, track_id: K_SCORES, columns: cols } };
  }
  let table: LinkLayer | null = oldTable ?? (hasLinkRows ? tableLinkLayer() : null);
  if (table && table.rule.kind === "table" && (table.rule.table_id !== T_LINKS || table.rule.group_column !== "Group")) {
    table = { ...table, rule: { kind: "table", table_id: T_LINKS, group_column: "Group" } };
  }
  const out: LinkLayer[] = [];
  for (const l of links) {
    if (l === oldShared) out.push(shared);
    else if (l === oldCo) out.push(co);
    else if (l === oldTable && table) out.push(table);
  }
  if (!oldShared) out.push(shared);
  if (!oldCo) out.push(co);
  if (!oldTable && table) out.push(table);
  return out.length === links.length && out.every((l, i) => l === links[i]) ? links : out;
}

function derivePathways(p: CircosProject, pt: CircosTable): Pick<CircosProject, "pathway_source" | "sectors" | "memberships"> {
  const rows = pathwayRows(pt);
  const src = p.pathway_source;
  if (!rows.length) {
    if (src.kind === "msigdbr") return { pathway_source: src, sectors: p.sectors, memberships: p.memberships };
    // Emptied: back to MSigDB with the previous release, no sectors.
    const release = src.release ?? "current";
    return {
      pathway_source: { kind: "msigdbr", release, ...(src.release && src.msigdb_version ? { msigdb_version: src.msigdb_version } : {}), text: "" },
      sectors: [], memberships: [],
    };
  }
  const fromTable = src.kind === "table";
  const pathway_source: PathwaySource = {
    kind: "table", table_id: T_PATHWAYS,
    ...(fromTable && src.release ? { release: src.release } : {}),
    ...(fromTable && src.msigdb_version ? { msigdb_version: src.msigdb_version } : {}),
    text: src.text ?? "",
  };
  const order: string[] = [];
  const inTable = new Set<string>();
  for (const [, pw] of rows) if (!inTable.has(pw)) { inTable.add(pw); order.push(pw); }
  const sectors: Sector[] = [];
  const kept = new Set<string>();
  for (const s of p.sectors) {
    if (!inTable.has(s.pathway) || kept.has(s.pathway)) continue;
    kept.add(s.pathway);
    sectors.push(s.full_name === s.pathway ? s : { ...s, full_name: s.pathway });
  }
  const taken = allIds(p);
  let cur: CircosProject = { ...p, sectors };
  for (const pw of order) {
    if (kept.has(pw)) continue;
    const s: Sector = { id: newId("s", taken), pathway: pw, label: pw, full_name: pw, colour: nextSectorColour(cur), show: true };
    taken.add(s.id);
    cur = { ...cur, sectors: [...cur.sectors, s] };
  }
  const byPathway = new Map(cur.sectors.map((s) => [s.pathway, s.id]));
  const memberships: Membership[] = [];
  const seen = new Set<string>();
  for (const [g, pw] of rows) {
    const k = `${normSym(g)}\u0000${pw}`;
    if (seen.has(k)) continue;
    seen.add(k);
    memberships.push({ gene: g, sector_id: byPathway.get(pw)!, matched_as: null });
  }
  return {
    pathway_source: same(pathway_source, src) ? src : pathway_source,
    sectors: same(cur.sectors, p.sectors) ? p.sectors : cur.sectors,
    memberships: same(memberships, p.memberships) ? p.memberships : memberships,
  };
}

/** Keep tables, rings, links and the pathway source in step (spec §2.6). Pure and idempotent: returns the
 *  same object when nothing changes. Applied by the store to every change. */
export function syncDerived(p: CircosProject): CircosProject {
  const tables = repairTables(p.tables);
  const [genes, pathways, check, panel, linksT] = tables;
  const scores = scoresOf(genes);
  const tracks = deriveTracks(p.tracks, scores);
  const oldScoreCols = p.tracks.find((k) => k.id === K_SCORES)?.columns ?? [];
  const links = deriveLinks(p.links, oldScoreCols, scores, pathwayRowsAny(linksT));
  const pw = derivePathways({ ...p, tables }, pathways);
  const background = panel.rows.some((r) => cellOf(r, 0)) ? { table_id: T_PANEL, column: "Gene" } : null;
  const pathway_check: PathwayCheckRef | null = check.rows.some((r) => cellOf(r, 0))
    ? { table_id: T_CHECK, name_column: "Pathway", modulated_column: "Modulated", total_column: "Genes on panel", unaffected_column: "" }
    : null;
  const f = p.filter;
  const filter: GeneFilter = {
    enabled: f.enabled,
    fold_change: { column: "log2 FC", scale: "log2", min_abs: f.fold_change?.scale === "log2" ? f.fold_change.min_abs : 1 },
    p: { column: "p-adj", max: f.p?.max ?? 0.01 },
    max_genes_per_sector: f.max_genes_per_sector,
  };
  // Gene order by a score sub-ring follows that score (by its column title) when scores are added,
  // renamed or removed; a removed score → no order column.
  let gob = p.style.gene_order_by;
  if (gob && gob.track_id === K_SCORES) {
    const title = oldScoreCols[gob.column_index]?.column;
    const j = title ? scores.findIndex((s) => scoreR(s) === title) : -1;
    gob = j < 0 ? null : j === gob.column_index ? gob : { track_id: K_SCORES, column_index: j };
  }
  const gobOk = gob === p.style.gene_order_by
    && (!gob || !!tracks.find((k) => k.id === gob!.track_id && gob!.column_index < k.columns.length));
  const next: CircosProject = {
    ...p,
    tables,
    genes_table_id: T_GENES,
    tracks,
    links,
    ...pw,
    background: same(background, p.background) ? p.background : background,
    pathway_check: same(pathway_check, p.pathway_check) ? p.pathway_check : pathway_check,
    filter: same(filter, f) ? f : filter,
    style: gobOk ? p.style
      : { ...p.style, gene_order_by: gob && tracks.find((k) => k.id === gob!.track_id && gob!.column_index < k.columns.length) ? gob : null },
  };
  const keys = Object.keys(next) as (keyof CircosProject)[];
  return keys.every((k) => next[k] === p[k]) && Object.keys(p).length === keys.length ? p : next;
}

const pathwayRowsAny = (t: CircosTable | undefined) => !!t && t.rows.some((r) => r.some((c) => (c ?? "").trim() !== ""));

// ── new projects: empty and the bundled example (spec §7, §9) ───────────────

export function emptyProject(): CircosProject {
  return syncDerived({
    format: "las-circos",
    version: 2,
    name: "Circos plot",
    tables: FIXED_IDS.map(emptyFixedTable),
    genes_table_id: T_GENES,
    filter: defaultFilter(),
    background: null,
    pathway_check: null,
    pathway_source: defaultSource(),
    sectors: [],
    memberships: [],
    tracks: [],
    links: [],
    text: defaultText(),
    style: defaultStyle(),
  });
}

/** The bundled made-up example (exampleData.json) as a project. Pure; the same object content every time. */
export function exampleProject(data: CircosExample = exampleData as CircosExample): CircosProject {
  const p = emptyProject();
  const columns = [...GENES_FIXED, ...data.scores.flatMap((s) => [scoreR(s), scoreP(s)])];
  const sectors: Sector[] = data.sector_labels.map(([full, label], i) => ({
    id: `s-example${i + 1}`, pathway: full, label, full_name: full, colour: SECTOR_COLOURS[i % SECTOR_COLOURS.length], show: true,
  }));
  let q: CircosProject = {
    ...p,
    name: data.name,
    tables: p.tables.map((t) => (t.id === T_GENES ? { ...t, columns, rows: data.genes.map((r) => padRow(r.slice(), columns.length)) }
      : t.id === T_PATHWAYS ? { ...t, rows: data.pathways.map((r) => r.slice(0, 2)) } : t)),
    sectors,
    pathway_source: { kind: "table", table_id: T_PATHWAYS, text: data.pathway_source },
    text: {
      ...p.text, title: data.title, centre: data.centre, groups: data.groups.map((g) => ({ name: g.name, n: g.n })),
    },
  };
  q = syncDerived(q);
  q = {
    ...q,
    tracks: q.tracks.map((k) => (k.id === K_LOG2FC ? { ...k, label: data.log2fc_label } : k.id === K_SCORES ? { ...k, label: data.scores_label } : k)),
    example: true,
  };
  return syncDerived(q);
}

/** "Clear tables": every table empty and the empty layout; the size and fonts are kept. */
export function clearTables(p: CircosProject): CircosProject {
  return { ...emptyProject(), style: p.style };
}

/** What "Fill from files…" fills into: the example is cleared first (only the size and fonts are kept),
 *  so made-up scores, pathways and text never mix with the user's own data. */
export const fillBase = (p: CircosProject): CircosProject => (p.example ? clearTables(p) : p);

/** "Fill from files…": put the engine's table into the project (the example cleared first, see fillBase).
 *  The result is the user's data, so it is never marked as the example. */
export function applyFill(p: CircosProject, table: CircosTable): CircosProject {
  const { example: _drop, ...next } = replaceTable(fillBase(p), table);
  return next;
}

const tablesDiffer = (a: CircosTable[], b: CircosTable[]) =>
  a.length !== b.length || a.some((t, i) => t !== b[i] && JSON.stringify(t) !== JSON.stringify(b[i]));

/** After a change: once the tables of the example are edited (typing, paste, scores, Pathways rows), the
 *  project is the user's (no "made-up" note; Open / New ask before replacing it). Pure. */
export function markEdited(prev: CircosProject, next: CircosProject): CircosProject {
  if (!prev.example || !next.example || !tablesDiffer(prev.tables, next.tables)) return next;
  const { example: _drop, ...rest } = next;
  return rest;
}

// ── rail summaries ──────────────────────────────────────────────────────────

export function summaries(p: CircosProject, r: ResolveResponse | null) {
  const g = genesTable(p);
  const kept = g ? countKept(g, p.filter) : null;
  const okR = r && r.ok ? r : null;
  const shown = p.sectors.filter((s) => s.show).length;
  const ringCount = p.tracks.filter((k) => k.show && k.columns.length).length;
  const linkCounts = p.links.filter((l) => l.show).map((l) => okR?.links.find((x) => x.id === l.id)?.n ?? null);
  const nScores = scoresOf(g).length;
  const mode = pathwayMode(p);
  const v = msigdbVersion(p.pathway_source);
  return {
    data: kept && kept.total ? `${plural(kept.total, "gene")} · ${plural(nScores, "score")}` : "Type or paste your genes",
    genes: g && kept && kept.total ? (p.filter.enabled ? `${okR && okR.genes_total === kept.total ? okR.genes_kept : kept.kept} of ${kept.total} genes` : `All ${kept.total} genes`) : "No genes yet",
    pathways: p.sectors.length
      ? `${plural(shown, "pathway")} · ${mode === "table" ? "Pathways table" : v ? `MSigDB ${v}` : "MSigDB"}${okR ? ` · ${plural(okR.positions, "position")}` : ""}`
      : "No pathways yet",
    rings: ringCount ? plural(ringCount, "ring") : "No value rings",
    links: linkCounts.length
      ? linkCounts.every((n) => n !== null) ? `${linkCounts.join(" + ")} links` : plural(linkCounts.length, "layer")
      : "No links",
    text: (() => {
      const gs = p.text.groups.filter((x) => x.name.trim());
      return gs.length === 2 ? `${gs[0].name.trim()} vs ${gs[1].name.trim()}` : "Title, groups, centre, footer";
    })(),
    size: `${p.style.width_in} × ${p.style.height_in} in · ${p.style.font_family}`,
  };
}

/** The canvas chips: pathways and links actually on the figure (hidden pathways, pathways without
 *  genes on the ring and hidden link layers are not counted; the engine reports every one). */
export function figureCounts(p: CircosProject, r: ResolveResponse | null): { pathways: number; links: number } | null {
  if (!r || !r.ok) return null;
  const shown = new Set(p.sectors.filter((s) => s.show).map((s) => s.id));
  const shownLinks = new Set(p.links.filter((l) => l.show).map((l) => l.id));
  return {
    pathways: r.sectors.filter((s) => shown.has(s.id) && s.n_genes > 0).length,
    links: r.links.filter((l) => shownLinks.has(l.id)).reduce((n, l) => n + l.n, 0),
  };
}

/** Does the project hold data worth a "replace?" question? (The example does not count.) */
export const hasContent = (p: CircosProject) => !p.example && (p.tables.some((t) => filledRows(t) > 0) || p.sectors.length > 0);

/** "<name>.<ext>" with characters that are not allowed in file names removed. */
export function fileName(name: string, ext: string): string {
  const base = (name || "Circos plot").replace(/[/\\:*?"<>|]/g, "").trim() || "Circos plot";
  return `${base}.${ext}`;
}

// ── open a saved project (§7) ───────────────────────────────────────────────

export type MigrateResult = { ok: true; project: CircosProject; repaired: number; note?: string } | { ok: false; error: string };

const NOT_CIRCOS = "This file isn't a circos plot from this app.";

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const optStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : d);
const num = (v: unknown, d: number, lo: number, hi: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);
const hex = (v: unknown, d: string): string => (isHex(v) ? v : d);
const cellText = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "");

const ROLES: TableRole[] = ["genes", "values", "gene_sets", "background", "pathway_check", "links", "samples", "other"];
const KINDS: ImportKind[] = ["genes", "blocked", "gene_sets_long", "gene_sets_wide", "pathway_check", "background", "samples", "links", "plain"];

/** The loosely-checked content of a saved file (v1 or v2), ids repaired and references following them. */
function readSaved(o: Record<string, unknown>): { project: CircosProject; repaired: number } {
  let repaired = 0;
  const taken = new Set<string>();
  const remap = { t: new Map<string, string>(), s: new Map<string, string>(), k: new Map<string, string>(), l: new Map<string, string>() };
  const fixId = (v: unknown, kind: IdKind): string => {
    if (isId(v, kind) && !taken.has(v)) { taken.add(v); return v; }
    repaired++;
    const id = newId(kind, taken);
    // References follow a repaired id; a duplicate keeps pointing at the first owner of its id.
    if (typeof v === "string" && !taken.has(v) && !remap[kind].has(v)) remap[kind].set(v, id);
    taken.add(id);
    return id;
  };
  const ref = (v: unknown, kind: IdKind): string => {
    const s = str(v);
    return remap[kind].get(s) ?? s;
  };

  const tables: CircosTable[] = [];
  for (const rt of Array.isArray(o.tables) ? o.tables : []) {
    const t = obj(rt);
    if (!t) { repaired++; continue; }
    const rawCols = Array.isArray(t.columns) ? t.columns.map(cellText) : [];
    const columns = uniqueTitles(rawCols.slice(0, MAX_COLS));
    const rows = (Array.isArray(t.rows) ? t.rows : []).slice(0, MAX_ROWS).map((r) => {
      const cells = Array.isArray(r) ? r.map(cellText) : [];
      if (cells.length !== columns.length) repaired++;
      return padRow(cells, columns.length);
    });
    const src = obj(t.source);
    const colOrUndef = (v: unknown) => (typeof v === "string" && columns.includes(v) ? v : undefined);
    tables.push({
      id: fixId(t.id, "t"),
      name: str(t.name, "Table"),
      role: oneOf(t.role, ROLES, "other"),
      columns,
      rows,
      ...(colOrUndef(t.gene_column) !== undefined ? { gene_column: colOrUndef(t.gene_column) } : {}),
      ...(colOrUndef(t.alias_column) !== undefined ? { alias_column: colOrUndef(t.alias_column) } : {}),
      ...(colOrUndef(t.second_column) !== undefined ? { second_column: colOrUndef(t.second_column) } : {}),
      ...(src ? {
        source: {
          file: str(src.file), ...(optStr(src.sheet) !== undefined ? { sheet: optStr(src.sheet) } : {}),
          kind: oneOf(src.kind, KINDS, "plain"), imported_at: str(src.imported_at),
        },
      } : {}),
    });
  }
  const sectors: Sector[] = [];
  for (const rs of Array.isArray(o.sectors) ? o.sectors : []) {
    const s = obj(rs);
    if (!s || typeof s.pathway !== "string") { repaired++; continue; }
    const check = optStr(s.check_name);
    const full = optStr(s.full_name);
    sectors.push({
      id: fixId(s.id, "s"),
      pathway: s.pathway,
      label: str(s.label, s.pathway),
      ...(full !== undefined ? { full_name: full } : {}),
      colour: hex(s.colour, SECTOR_COLOURS[sectors.length % SECTOR_COLOURS.length]),
      show: bool(s.show, true),
      ...(check !== undefined ? { check_name: check } : {}),
    });
  }
  const rawTracks = (Array.isArray(o.tracks) ? o.tracks : []).map(obj).filter((x): x is Record<string, unknown> => !!x);
  const trackIds = rawTracks.map((t) => fixId(t.id, "k"));
  const tableIds = new Set(tables.map((t) => t.id));
  const sectorIds = new Set(sectors.map((s) => s.id));

  const memberships: Membership[] = [];
  for (const rm of Array.isArray(o.memberships) ? o.memberships : []) {
    const m = obj(rm);
    const sid = m ? ref(m.sector_id, "s") : "";
    if (!m || typeof m.gene !== "string" || !m.gene.trim() || !sectorIds.has(sid)) { repaired++; continue; }
    memberships.push({
      gene: m.gene,
      sector_id: sid,
      matched_as: typeof m.matched_as === "string" ? m.matched_as : null,
      ...(m.manual === true ? { manual: true } : {}),
      ...(m.removed === true ? { removed: true } : {}),
    });
  }

  const tracks: Track[] = rawTracks.map((t, i) => {
    const cols: TrackColumn[] = [];
    for (const rc of Array.isArray(t.columns) ? t.columns : []) {
      const c = obj(rc);
      const tid = c ? ref(c.table_id, "t") : "";
      if (!c || !tableIds.has(tid) || typeof c.column !== "string") { repaired++; continue; }
      cols.push({
        table_id: tid, column: c.column, label: str(c.label, c.column),
        ...(typeof c.p_column === "string" ? { p_column: c.p_column, p_max: num(c.p_max, DEFAULT_P_MAX, 0, 1) } : {}),
      });
    }
    const sc = obj(t.scale) ?? {};
    const ds = defaultScale();
    const lim = (v: unknown) => (v === "auto" ? "auto" as const : typeof v === "number" && Number.isFinite(v) ? v : "auto" as const);
    return {
      id: trackIds[i],
      label: str(t.label, `Ring ${i + 3}`),
      kind: oneOf(t.kind, ["heatmap", "bars", "points"] as const, "heatmap"),
      columns: cols,
      ring_height: num(t.ring_height, autoRingHeight(cols.length), 0.01, 0.2),
      scale: {
        kind: oneOf(sc.kind, ["diverging", "sequential"] as const, "diverging"),
        low: hex(sc.low, ds.low), mid: hex(sc.mid, ds.mid), high: hex(sc.high, ds.high),
        limit: lim(sc.limit), min: lim(sc.min), max: lim(sc.max),
      },
      na_colour: hex(t.na_colour, NA_COLOUR),
      cell_border: t.cell_border === null ? null : hex(t.cell_border, "#FFFFFF"),
      show: bool(t.show, true),
      show_legend: bool(t.show_legend, true),
      legend_title: str(t.legend_title),
      na_label: str(t.na_label),
    };
  });
  const tIds = new Set(tracks.map((k) => k.id));

  const links: LinkLayer[] = [];
  for (const rl of Array.isArray(o.links) ? o.links : []) {
    const l = obj(rl);
    const r = l && obj(l.rule);
    if (!l || !r) { repaired++; continue; }
    let rule: LinkRule | null = null;
    if (r.kind === "shared_gene") {
      const dir = obj(r.direction);
      const tid = dir ? ref(dir.track_id, "k") : "";
      rule = {
        kind: "shared_gene",
        direction: dir && tIds.has(tid) ? { track_id: tid, column_index: Math.round(num(dir.column_index, 0, 0, 199)) } : null,
        pairs: oneOf(r.pairs, ["all", "chain"] as const, "all"),
      };
    } else if (r.kind === "co_association") {
      const tid = ref(r.track_id, "k");
      if (tIds.has(tid)) {
        rule = {
          kind: "co_association", track_id: tid,
          columns: Array.isArray(r.columns) ? r.columns.filter((x): x is number => Number.isInteger(x) && (x as number) >= 0) : "all",
          min_abs: num(r.min_abs, 0.5, 0, 1e9),
          same_sign: bool(r.same_sign, false),
          between_sectors_only: bool(r.between_sectors_only, true),
          endpoint: oneOf(r.endpoint, ["first", "all"] as const, "first"),
        };
      }
    } else if (r.kind === "table") {
      const tid = ref(r.table_id, "t");
      if (tableIds.has(tid)) rule = { kind: "table", table_id: tid, ...(typeof r.group_column === "string" ? { group_column: r.group_column } : {}) };
    }
    if (!rule) { repaired++; continue; }
    const style = oneOf(l.style, ["ribbon", "line"] as const, "line");
    links.push({
      id: fixId(l.id, "l"),
      label: str(l.label, "Links"),
      show: bool(l.show, true),
      rule,
      colour: hex(l.colour, LINK_UP),
      ...(l.colour_down !== undefined ? { colour_down: hex(l.colour_down, LINK_DOWN) } : {}),
      ...(typeof l.colour_by_column === "boolean" ? { colour_by_column: l.colour_by_column } : {}),
      alpha: num(l.alpha, 0.5, 0, 1),
      style,
      width: style === "ribbon" ? num(l.width, 0.6, 0.1, 1) : num(l.width, 1, 0.5, 4),
      max_links: l.max_links === null || l.max_links === undefined ? null : Math.round(num(l.max_links, 60, 1, 100000)),
      legend_label: str(l.legend_label),
    });
  }

  const f = obj(o.filter) ?? {};
  const fc = obj(f.fold_change);
  const fp = obj(f.p);
  const filter: GeneFilter = {
    enabled: bool(f.enabled, false),
    fold_change: fc && typeof fc.column === "string"
      ? { column: fc.column, scale: oneOf(fc.scale, ["linear", "log2"] as const, "linear"), min_abs: num(fc.min_abs, 2, 0, 1e9) } : null,
    p: fp && typeof fp.column === "string" ? { column: fp.column, max: num(fp.max, 0.05, 0, 1) } : null,
    max_genes_per_sector: f.max_genes_per_sector === null || f.max_genes_per_sector === undefined
      ? null : Math.round(num(f.max_genes_per_sector, 20, 1, 10000)),
  };

  const bgo = obj(o.background);
  const bgId = bgo ? ref(bgo.table_id, "t") : "";
  const pc = obj(o.pathway_check);
  const pcId = pc ? ref(pc.table_id, "t") : "";
  const ps = obj(o.pathway_source) ?? {};
  const psTable = ref(ps.table_id, "t");
  const kind = ps.kind === "table" && tableIds.has(psTable) ? "table" : "msigdbr";
  // v1 `caption` ("Pathways: …."): the text without the leading "Pathways:" and the final full stop.
  const text0 = typeof ps.text === "string" ? ps.text
    : str(ps.caption).trim().replace(/^pathways\s*:\s*/i, "").replace(/\.\s*$/, "");
  const release = oneOf(ps.release, RELEASE_IDS, "current");
  const pathway_source: PathwaySource = kind === "table"
    ? {
      kind, table_id: psTable,
      ...(RELEASE_IDS.includes(ps.release as GeneSetRelease) ? { release } : {}),
      ...(typeof ps.msigdb_version === "string" ? { msigdb_version: ps.msigdb_version } : {}),
      text: text0,
    }
    : { kind, release, ...(typeof ps.msigdb_version === "string" ? { msigdb_version: ps.msigdb_version } : {}), text: text0 };

  const tx = obj(o.text) ?? {};
  const dt = defaultText();
  const groups = (Array.isArray(tx.groups) ? tx.groups : []).map(obj).filter((g): g is Record<string, unknown> => !!g).slice(0, 2)
    .map((g) => ({ name: str(g.name), n: typeof g.n === "number" && Number.isInteger(g.n) && g.n >= 1 && g.n <= 100000 ? g.n : null }));
  const text: CircosText = {
    fig_label: str(tx.fig_label, dt.fig_label),
    title: str(tx.title, dt.title), show_title: bool(tx.show_title, obj(o.text) ? true : dt.show_title), centre: str(tx.centre, dt.centre),
    groups,
    footer_auto: bool(tx.footer_auto, true),
    footer: str(tx.footer), show_gene_counts: bool(tx.show_gene_counts, true),
  };
  const st = obj(o.style) ?? {};
  const ds = defaultStyle();
  const fo = obj(st.font) ?? {};
  const fpt = (k: keyof CircosStyle["font"]) => num(fo[k], ds.font[k], 4, 36);
  const gob = obj(st.gene_order_by);
  const gobT = gob ? ref(gob.track_id, "k") : "";
  const style: CircosStyle = {
    width_in: num(st.width_in, ds.width_in, 4, 30),
    height_in: num(st.height_in, ds.height_in, 4, 30),
    dpi: Math.round(num(st.dpi, ds.dpi, 72, 1200)),
    font_family: oneOf(st.font_family, FONTS, "Arial"),
    font: { title: fpt("title"), sector: fpt("sector"), gene: fpt("gene"), centre: fpt("centre"), legend: fpt("legend"), footer: fpt("footer") },
    gap_deg: num(st.gap_deg, ds.gap_deg, 0.5, 15),
    start_deg: num(st.start_deg, ds.start_deg, 0, 360),
    sector_ring_height: num(st.sector_ring_height, ds.sector_ring_height, 0.01, 0.1),
    gene_order: oneOf(st.gene_order, ["value", "name", "as_entered"] as const, "value"),
    gene_order_by: gob && tIds.has(gobT) ? { track_id: gobT, column_index: Math.round(num(gob.column_index, 0, 0, 199)) } : null,
    gene_order_desc: bool(st.gene_order_desc, true),
    palette: typeof st.palette === "string" && (st.palette in SECTOR_PALETTES || st.palette === "custom") ? st.palette : CIRCOS_PALETTE,
    legend: oneOf(st.legend, ["right", "none"] as const, "right"),
    background: oneOf(st.background, ["white", "transparent"] as const, "white"),
    ring_labels: bool(st.ring_labels, true),
    // files from before these fields were 12 × 10 in projects: missing = on; no style at all = the default
    scale_text: bool(st.scale_text, obj(o.style) ? true : ds.scale_text),
  };
  const gid = ref(o.genes_table_id, "t");
  const project: CircosProject = {
    format: "las-circos",
    version: 2,
    name: str(o.name, "Circos plot"),
    tables,
    ...(o.example === true ? { example: true } : {}),
    genes_table_id: tableIds.has(gid) ? gid : null,
    filter,
    background: bgo && tableIds.has(bgId) ? { table_id: bgId, ...(typeof bgo.column === "string" ? { column: bgo.column } : {}) } : null,
    pathway_check: pc && tableIds.has(pcId) ? {
      table_id: pcId, name_column: str(pc.name_column), modulated_column: str(pc.modulated_column), unaffected_column: str(pc.unaffected_column),
      ...(typeof pc.total_column === "string" ? { total_column: pc.total_column } : {}),
    } : null,
    pathway_source,
    sectors,
    memberships,
    tracks,
    links,
    text,
    style,
  };
  return { project, repaired };
}

/** Genes-table lookup by symbol: primary first, then other symbols; an alias that is another row's primary
 *  symbol, or that two rows list, is ignored (spec §2.3, without the gene-set rule). */
export class GeneLookup {
  private primary = new Map<string, number>();
  private alias = new Map<string, number>();
  constructor(rows: string[][], geneCol: number, aliasCol: number) {
    const aliasOwners = new Map<string, Set<number>>();
    rows.forEach((r, i) => {
      const g = normSym(r[geneCol] ?? "");
      if (g && !this.primary.has(g)) this.primary.set(g, i);
      if (aliasCol >= 0) {
        for (const a of (r[aliasCol] ?? "").split(/[,;|]/)) {
          const k = normSym(a);
          if (!k || MISSING.has(k) || !/[0-9A-Z]/.test(k)) continue; // "-", "NA": placeholders, not symbols
          if (!aliasOwners.has(k)) aliasOwners.set(k, new Set());
          aliasOwners.get(k)!.add(i);
        }
      }
    });
    for (const [k, owners] of aliasOwners) if (owners.size === 1 && !this.primary.has(k)) this.alias.set(k, [...owners][0]);
  }
  find(sym: string): number | undefined {
    const k = normSym(sym);
    if (!k) return undefined;
    return this.primary.get(k) ?? this.alias.get(k);
  }
}

/** "A vs B" → ["A", "B"]; "log2 FC (A vs B)" → ["A", "B"]. */
function groupsFromText(s: string): [string, string] | null {
  const inner = /\(([^()]*\bvs\.?\b[^()]*)\)\s*$/i.exec(s)?.[1] ?? s;
  const m = /^\s*(.+?)\s+vs\.?\s+(.+?)\s*$/i.exec(inner);
  return m ? [m[1], m[2]] : null;
}

/** Version 1 → 2 (spec §7, best effort). */
function convertV1(v1: CircosProject): { project: CircosProject; note: string } {
  const base = emptyProject();
  const used = new Set<string>();
  const g = v1.tables.find((t) => t.id === v1.genes_table_id) ?? v1.tables.find((t) => t.role === "genes");
  const genesRows: string[][] = [];
  let ring3Col: { table_id: string; column: string } | null = null;
  let lookup: GeneLookup | null = null;
  if (g) {
    used.add(g.id);
    const gc = g.columns.indexOf(g.gene_column ?? g.columns[0]);
    const ac = g.alias_column ? g.columns.indexOf(g.alias_column) : -1;
    let fcCol = findColumn(g.columns, LOG2_NAMES);
    let linear = false;
    if (!fcCol) {
      fcCol = findColumn(g.columns, FC_NAMES);
      linear = !!fcCol;
    }
    if (!fcCol && v1.filter.fold_change && g.columns.includes(v1.filter.fold_change.column)) {
      fcCol = v1.filter.fold_change.column;
      linear = v1.filter.fold_change.scale === "linear";
    }
    const pCol = v1.filter.p && g.columns.includes(v1.filter.p.column) ? v1.filter.p.column : findColumn(g.columns, PADJ_NAMES);
    const fci = fcCol ? g.columns.indexOf(fcCol) : -1;
    const pi = pCol ? g.columns.indexOf(pCol) : -1;
    if (fcCol) ring3Col = { table_id: g.id, column: fcCol };
    for (const r of g.rows) {
      const fcv = fci >= 0 ? r[fci] ?? "" : "";
      genesRows.push([r[gc] ?? "", ac >= 0 ? r[ac] ?? "" : "", linear ? linearToLog2(fcv) : fcv, pi >= 0 ? r[pi] ?? "" : ""]);
    }
    lookup = new GeneLookup(genesRows, 0, 1);
  }

  // Scores: every column of every track but the Ring-3 one, in track then column order.
  const isRing3 = (c: TrackColumn) => !!ring3Col && c.table_id === ring3Col.table_id && c.column === ring3Col.column;
  const scoreNames: string[] = [];
  const scoreOf = new Map<TrackColumn, string>();
  const scoreCells: string[][] = genesRows.map(() => []);
  let tooMany = 0;
  for (const k of v1.tracks) {
    for (const c of k.columns) {
      if (isRing3(c)) continue;
      if (scoreNames.length >= MAX_SCORES) { tooMany++; continue; }
      let name = (c.label || c.column).replace(/[\t\r\n]+/g, " ").trim().replace(/\s+[rp]$/i, "").slice(0, 40).trim() || "Score";
      const baseName = name;
      for (let n = 2; scoreNameError(name, scoreNames) !== null; n++) name = `${baseName} (${n})`.slice(0, 40);
      scoreNames.push(name);
      scoreOf.set(c, name);
      const t = v1.tables.find((x) => x.id === c.table_id);
      const ri = t ? t.columns.indexOf(c.column) : -1;
      const pi = t && c.p_column ? t.columns.indexOf(c.p_column) : -1;
      const vals: [string, string][] = genesRows.map(() => ["", ""]);
      if (t && ri >= 0) {
        used.add(t.id);
        if (g && t.id === g.id) {
          t.rows.forEach((r, i) => { if (i < vals.length) vals[i] = [r[ri] ?? "", pi >= 0 ? r[pi] ?? "" : ""]; });
        } else if (lookup) {
          const tgc = t.columns.indexOf(t.gene_column ?? t.columns[0]);
          const filled = new Set<number>();
          for (const r of t.rows) {
            const at = lookup.find(r[tgc] ?? "");
            if (at === undefined || filled.has(at)) continue;
            filled.add(at);
            vals[at] = [r[ri] ?? "", pi >= 0 ? r[pi] ?? "" : ""];
          }
        }
      }
      vals.forEach((v, i) => scoreCells[i].push(v[0], v[1]));
    }
  }
  const genesTable: CircosTable = {
    ...emptyFixedTable(T_GENES as FixedTableId),
    columns: [...GENES_FIXED, ...scoreNames.flatMap((s) => [scoreR(s), scoreP(s)])],
    rows: genesRows.map((r, i) => [...r, ...scoreCells[i]]),
  };

  // Pathways.
  let pathwayTable: CircosTable = emptyFixedTable(T_PATHWAYS as FixedTableId);
  const src = v1.pathway_source;
  const sectors = v1.sectors;
  let memberships = v1.memberships;
  let pathway_source: PathwaySource;
  let unusedPathways = 0;
  if (src.kind === "table") {
    // Only the pathways that were sectors, with the gene ↔ pathway pairs the old figure used: its
    // membership rows (pairs removed by hand left out, pairs added by hand kept), in sector order. A v1
    // file whose genes were never fetched falls back to the gene-set table's rows of those pathways.
    const t = v1.tables.find((x) => x.id === src.table_id);
    const sectorPathway = new Map(sectors.map((s) => [s.id, s.pathway]));
    const order = new Map(sectors.map((s, i) => [s.pathway, i]));
    const rows: string[][] = [];
    const seen = new Set<string>();
    const push = (gene: string, pw: string) => {
      const k = `${normSym(gene)}\u0000${pw}`;
      if (!gene.trim() || !pw.trim() || seen.has(k)) return;
      seen.add(k);
      rows.push([gene, pw]);
    };
    const live = v1.memberships.filter((m) => !m.removed && sectorPathway.has(m.sector_id));
    if (live.length) {
      for (const m of live) push(m.gene, sectorPathway.get(m.sector_id)!);
    } else if (t) {
      const removed = new Set(v1.memberships.filter((m) => m.removed && sectorPathway.has(m.sector_id))
        .map((m) => `${normSym(m.gene)}\u0000${sectorPathway.get(m.sector_id)}`));
      const gc = t.columns.indexOf(t.gene_column ?? t.columns[0]);
      const pc = t.columns.indexOf(t.second_column ?? t.columns[1] ?? "");
      for (const r of t.rows) {
        const gene = r[gc] ?? "", pw = pc >= 0 ? r[pc] ?? "" : "";
        if (order.has(pw) && !removed.has(`${normSym(gene)}\u0000${pw}`)) push(gene, pw);
      }
    }
    rows.sort((a, b) => order.get(a[1])! - order.get(b[1])!);
    pathwayTable = { ...pathwayTable, rows };
    if (t) {
      used.add(t.id);
      const pc = t.columns.indexOf(t.second_column ?? t.columns[1] ?? "");
      if (pc >= 0) unusedPathways = new Set(t.rows.map((r) => r[pc] ?? "").filter((pw) => pw.trim() && !order.has(pw))).size;
    }
    memberships = [];
    pathway_source = { kind: "table", table_id: T_PATHWAYS, text: src.text };
  } else {
    pathway_source = { ...src, text: src.text };
  }

  // Pathway check, panel genes, links table.
  let checkTable: CircosTable = emptyFixedTable(T_CHECK as FixedTableId);
  if (v1.pathway_check) {
    const ref = v1.pathway_check;
    const t = v1.tables.find((x) => x.id === ref.table_id);
    if (t) {
      used.add(t.id);
      const ni = t.columns.indexOf(ref.name_column), mi = t.columns.indexOf(ref.modulated_column);
      const ti = ref.total_column ? t.columns.indexOf(ref.total_column) : -1;
      const ui = ref.unaffected_column ? t.columns.indexOf(ref.unaffected_column) : -1;
      checkTable = {
        ...checkTable,
        rows: t.rows.filter((r) => (r[ni] ?? "").trim()).map((r) => {
          const mod = mi >= 0 ? parseNum(r[mi]) : null;
          let total = "";
          if (ti >= 0) total = r[ti] ?? "";
          else {
            const un = ui >= 0 ? parseNum(r[ui]) : null;
            total = un !== null && mod !== null ? String(un + mod) : "";
          }
          return [r[ni] ?? "", total, mod !== null ? String(mod) : ""];
        }),
      };
    }
  }
  let panelTable: CircosTable = emptyFixedTable(T_PANEL as FixedTableId);
  if (v1.background) {
    const ref = v1.background;
    const t = v1.tables.find((x) => x.id === ref.table_id);
    if (t) {
      used.add(t.id);
      const c = t.columns.indexOf(ref.column ?? t.gene_column ?? t.columns[0]);
      const seen = new Set<string>();
      const rows: string[][] = [];
      for (const r of t.rows) {
        const v = (r[c] ?? "").trim();
        if (v && !seen.has(normSym(v))) { seen.add(normSym(v)); rows.push([v]); }
      }
      panelTable = { ...panelTable, rows };
    }
  }
  let linksTable: CircosTable = emptyFixedTable(T_LINKS as FixedTableId);
  const tableLayer = v1.links.find((l) => l.rule.kind === "table");
  if (tableLayer && tableLayer.rule.kind === "table") {
    const tid = tableLayer.rule.table_id;
    const t = v1.tables.find((x) => x.id === tid);
    if (t) {
      used.add(t.id);
      const a = t.columns.indexOf(t.gene_column ?? t.columns[0]);
      const b = t.columns.indexOf(t.second_column ?? t.columns[1] ?? "");
      linksTable = { ...linksTable, rows: t.rows.map((r) => [r[a] ?? "", b >= 0 ? r[b] ?? "" : "", ""]).filter((r) => r[0].trim() || r[1].trim()) };
    }
  }

  // Rings: the one with the Ring-3 column → k-log2fc; the first other one with columns → k-scores.
  const t3 = v1.tracks.find((k) => k.columns.some(isRing3));
  const t4 = v1.tracks.find((k) => k !== t3 && k.columns.some((c) => !isRing3(c)));
  const tracks: Track[] = [];
  for (const k of v1.tracks) {
    if (k === t3) tracks.push({ ...k, id: K_LOG2FC, columns: [{ table_id: T_GENES, column: "log2 FC", label: k.columns.find(isRing3)?.label ?? RING3_LABEL }] });
    else if (k === t4) {
      tracks.push({
        ...k, id: K_SCORES,
        columns: k.columns.filter((c) => scoreOf.has(c)).map((c) => {
          const s = scoreOf.get(c)!;
          return { table_id: T_GENES, column: scoreR(s), label: s, p_column: scoreP(s), p_max: c.p_column ? c.p_max ?? DEFAULT_P_MAX : DEFAULT_P_MAX };
        }),
      });
    }
  }
  const droppedRings = v1.tracks.filter((k) => k !== t3 && k !== t4).length;
  const newScoreIndex = (k: Track | undefined, j: number) => {
    const c = k?.columns[j];
    const s = c ? scoreOf.get(c) : undefined;
    return s ? scoreNames.indexOf(s) : -1;
  };

  // Link layers.
  const links: LinkLayer[] = [];
  const shared = v1.links.find((l) => l.rule.kind === "shared_gene");
  const co = v1.links.find((l) => l.rule.kind === "co_association");
  for (const l of v1.links) {
    if (l === shared) links.push({ ...l, id: L_SHARED });
    else if (l === co && co.rule.kind === "co_association") {
      const tk = v1.tracks.find((k) => k.id === (co.rule as { track_id: string }).track_id);
      let cols: number[] | "all" = "all";
      if (co.rule.columns !== "all" && tk === t4) {
        const ix = co.rule.columns.map((j) => newScoreIndex(tk, j)).filter((j) => j >= 0);
        cols = ix.length ? ix : "all";
      }
      links.push({ ...l, id: L_COSCORE, rule: { ...co.rule, track_id: K_SCORES, columns: cols } });
    } else if (l === tableLayer) links.push({ ...l, id: L_TABLE });
  }
  const droppedLayers = v1.links.length - links.length;

  // Gene order.
  let gene_order_by: CircosStyle["gene_order_by"] = null;
  const gob = v1.style.gene_order_by;
  if (gob) {
    const k = v1.tracks.find((x) => x.id === gob.track_id);
    if (k === t3) gene_order_by = { track_id: K_LOG2FC, column_index: 0 };
    else if (k === t4) {
      const j = newScoreIndex(k, gob.column_index);
      if (j >= 0) gene_order_by = { track_id: K_SCORES, column_index: j };
    }
  }

  // Groups from "<A> vs <B>" in the gene table's name or the Ring-3 label; n from "<n1> vs <n2> samples".
  const names = (g && groupsFromText(g.name)) ?? (t3 && groupsFromText(t3.label)) ?? null;
  const nm = /^\s*(\d+)\s+vs\.?\s+(\d+)\s+samples\s*$/im.exec(v1.text.centre);
  const toN = (s: string | undefined) => (s && Number(s) >= 1 && Number(s) <= 100000 ? Number(s) : null);
  const groups = v1.text.groups.length ? v1.text.groups
    : names ? [{ name: names[0], n: toN(nm?.[1]) }, { name: names[1], n: toN(nm?.[2]) }]
      : nm ? [{ name: "", n: toN(nm[1]) }, { name: "", n: toN(nm[2]) }] : [];

  const f = v1.filter;
  const fcf = f.fold_change;
  const min_abs = fcf ? (fcf.scale === "linear" ? (fcf.min_abs > 0 ? Math.abs(Math.log2(fcf.min_abs)) : 1) : fcf.min_abs) : 1;
  const project: CircosProject = {
    ...base,
    name: v1.name,
    tables: [genesTable, pathwayTable, checkTable, panelTable, linksTable],
    filter: { enabled: f.enabled, fold_change: { column: "log2 FC", scale: "log2", min_abs }, p: { column: "p-adj", max: f.p?.max ?? 0.01 }, max_genes_per_sector: f.max_genes_per_sector },
    pathway_source,
    sectors,
    memberships,
    tracks,
    links,
    text: { ...v1.text, fig_label: v1.text.fig_label || "Fig. 1", groups },
    style: { ...v1.style, gene_order_by },
  };
  const leftTables = v1.tables.filter((t) => !used.has(t.id));
  const parts: string[] = [];
  if (leftTables.length) parts.push(`${plural(leftTables.length, "table")} (${leftTables.map((t) => t.name).join(", ")})`);
  if (droppedRings) parts.push(plural(droppedRings, "ring"));
  if (droppedLayers) parts.push(plural(droppedLayers, "link layer"));
  if (tooMany) parts.push(`${plural(tooMany, "score")} over the limit of ${MAX_SCORES}`);
  if (unusedPathways) parts.push(`${plural(unusedPathways, "pathway")} of the gene-set table that ${unusedPathways === 1 ? "was" : "were"} not on the plot`);
  const note = `Opened a plot from an older version and moved it to the new tables.${parts.length ? ` Left out: ${parts.join(", ")}.` : ""}`;
  return { project: syncDerived(project), note };
}

/** Read a saved project (spec §7): check it is ours, repair it, move version-1 files to the fixed tables,
 *  and bring everything derived in step (syncDerived). */
export function migrateProject(raw: unknown): MigrateResult {
  let data = raw;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch { return { ok: false, error: NOT_CIRCOS }; }
  }
  const o = obj(data);
  if (!o || o.format !== "las-circos") return { ok: false, error: NOT_CIRCOS };
  if (typeof o.version === "number" && o.version > 2) {
    return { ok: false, error: "This circos plot was saved by a newer version of the app. Update the app to open it." };
  }
  if (o.version !== 1 && o.version !== 2) return { ok: false, error: NOT_CIRCOS };
  const { project, repaired } = readSaved(o);
  if (o.version === 1) {
    const { project: p2, note } = convertV1(project);
    return { ok: true, project: p2, repaired, note };
  }
  // Version 2: the fixed tables are found by id; Genes columns that are not score pairs are left out.
  const g = project.tables.find((t) => t.id === T_GENES);
  const bad = g ? parseScores(g.columns).bad.filter((c) => !GENES_FIXED.includes(c)) : [];
  const p2 = syncDerived({ ...project, genes_table_id: T_GENES });
  const note = bad.length ? `Left out ${plural(bad.length, "column")} of the Genes table that ${bad.length === 1 ? "is" : "are"} not part of a score pair: ${bad.join(", ")}.` : undefined;
  return { ok: true, project: p2, repaired: repaired + bad.length, ...(note ? { note } : {}) };
}

// ── undo stack helper ───────────────────────────────────────────────────────

/** Push onto a bounded stack (oldest dropped). */
export function pushBounded<T>(stack: T[], item: T, limit = UNDO_LIMIT): T[] {
  const out = stack.length >= limit ? stack.slice(stack.length - limit + 1) : stack.slice();
  out.push(item);
  return out;
}
