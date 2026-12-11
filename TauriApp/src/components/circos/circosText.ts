/* The automatic figure legend and methods text for the Circos plot (spec §8.2). A pure function of the
   project, the engine's resolve answer (the facts of the drawn figure: ring numbers, colour scales, link
   counts and descriptions, the pathway source in words) and the software versions. Plain words, no
   jargon; never throws. Shown read-only in the Figure text panel (canvas/CircosTextPanel.tsx). */

import type { CircosProject, CircosSoftware, LinkLayer, ResolveResponse, Track } from "./contract";
import { countWords, joinList, LEGEND_WORDS_HARD, LEGEND_WORDS_SOFT } from "../graph/figureText";
import {
  ARCHIVE_VERSION, K_LOG2FC, K_SCORES, RING3_LABEL, RING4_LABEL, SCALE_HIGH, SCALE_LOW, pathwayKey, pathwayMode,
  sharedPMax,
} from "./circosModel";

export { countWords, LEGEND_WORDS_HARD, LEGEND_WORDS_SOFT };

export interface CircosTextInput {
  project: CircosProject;
  resolve: ResolveResponse | null;
  software: Partial<CircosSoftware> | null;
}

export interface CircosFigureText {
  legend: string;
  methods: string;
  /** "Check before use" notes: shown, never copied. */
  notes: string[];
}

const MINUS = "−";
const NO_TEXT = "The text appears when the figure can be drawn.";
const VERSION_RE = /^[0-9][0-9A-Za-z.-]*$/;

/** A number with at most 3 significant digits, trailing zeros dropped, a real minus sign. */
export function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return "";
  if (v === 0) return "0";
  const r = Number(v.toPrecision(3));
  let s = String(r);
  if (/e/i.test(s)) s = r.toFixed(Math.min(20, Math.max(0, 2 - Math.floor(Math.log10(Math.abs(r)))))).replace(/\.?0+$/, "");
  return s.startsWith("-") ? MINUS + s.slice(1) : s;
}

const clean = (s: unknown): string => (typeof s === "string" ? s : "").replace(/\s+/g, " ").trim();

/** Append a full stop unless the text already ends a sentence. */
function end(s: string): string {
  const t = s.trim();
  if (!t) return "";
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** The figure label as typed ("Fig. 1"), tidied like the Graphs legend; "" = none. */
export function figLabel(raw: unknown): string {
  return clean(raw).replace(/[\s|:]+$/, "").slice(0, 60).trim();
}

const lowerFirst = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);
const pl = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The engine's "light grey" rule (circos_layout._is_greyish). */
function isGreyish(hex: string): boolean {
  const m = /^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})/.exec(hex ?? "");
  if (!m) return false;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16));
  return Math.max(r, g, b) - Math.min(r, g, b) < 24 && Math.min(r, g, b) > 150;
}

const defaultColours = (k: Track) => k.scale.low.toUpperCase() === SCALE_LOW && k.scale.high.toUpperCase() === SCALE_HIGH;
/** A label without a trailing bracket: "log2 FC (A vs B)" → "log2 FC". */
const noBracket = (s: string) => s.replace(/\s*\([^()]*\)\s*$/, "").trim() || s.trim();
const isDefault3 = (label: string) => { const l = label.trim(); return l === RING3_LABEL || /^log2 FC \(.*\)$/.test(l); };
const isDefault4 = (label: string) => label.trim() === RING4_LABEL;

/** "(blue, lower in A; red, higher in A; colour scale −4 to 4, values beyond shown at the ends; light grey, …)". */
function scaleText(k: Track, rs: ResolveResponse["tracks"][number] | undefined, colours: string): string {
  const parts: string[] = [];
  const sc = rs?.scale;
  if (sc) {
    const over = sc.over_lo || sc.over_hi ? ", values beyond shown at the ends" : "";
    parts.push(`${colours}colour scale ${fmtNum(sc.lo)} to ${fmtNum(sc.hi)}${over}`);
  } else if (colours) parts.push(colours.replace(/;\s*$/, ""));
  const na = k.na_label.trim();
  if (na) parts.push(`${isGreyish(k.na_colour) ? "light grey" : "blank"}, ${lowerFirst(na)}`);
  return parts.length ? ` (${parts.join("; ")})` : "";
}

/** The title sentence of the legend, or "" when it would add nothing: empty, the default "Circos plot", or
 *  only the start of the "what" sentence that follows ("Circos plot of 40 genes …"). */
export function legendTitle(raw: unknown, what: string): string {
  const t = clean(raw).replace(/[.\s]+$/, "");
  if (!t) return "";
  const w = what.toLowerCase();
  const tl = t.toLowerCase();
  if (w.startsWith(tl) && (w.length === tl.length || /^[^a-z0-9]/.test(w.slice(tl.length)))) return "";
  return end(t);
}

/** The legend and methods for a drawn circos plot (spec §8.2). */
export function buildCircosText(input: CircosTextInput): CircosFigureText {
  try {
    return build(input);
  } catch (e) {
    return { legend: "", methods: "", notes: [`The text could not be written (${e instanceof Error ? e.message : String(e)}).`] };
  }
}

function build({ project: p, resolve: r, software }: CircosTextInput): CircosFigureText {
  if (!r || !r.ok) return { legend: "", methods: "", notes: [clean(r?.error) || NO_TEXT] };
  const notes: string[] = [];
  const legend: string[] = [];
  const methods: string[] = [];

  const shownIds = new Set(p.sectors.filter((s) => s.show).map((s) => s.id));
  const sum = new Map(r.sectors.map((s) => [s.id, s]));
  const shownSectors = p.sectors.filter((s) => s.show && (sum.get(s.id)?.n_genes ?? 0) > 0);
  const G = r.genes_on_ring;
  const P = shownSectors.length;
  const groups = (p.text.groups ?? []).map((g) => ({ name: clean(g.name), n: g.n }));
  const g1 = groups[0]?.name ?? "";
  const g2 = groups[1]?.name ?? "";
  const comparison = g1 && g2 ? `${g1} vs ${g2}` : "";

  const ringOf = (id: string) => r.tracks.find((t) => t.id === id);
  const k3 = p.tracks.find((k) => k.id === K_LOG2FC);
  const k4 = p.tracks.find((k) => k.id === K_SCORES);
  const r3 = k3 && k3.show && k3.columns.length && ringOf(K_LOG2FC)?.ring != null ? ringOf(K_LOG2FC)! : undefined;
  const r4 = k4 && k4.show && k4.columns.length && ringOf(K_SCORES)?.ring != null ? ringOf(K_SCORES)! : undefined;
  const scores = k4 ? k4.columns.map((c) => clean(c.label)) : [];
  const pmax = k4 ? sharedPMax(k4.columns) : null;
  const mode = pathwayMode(p);
  const pathwayText = clean(r.pathway_text);

  // 1–2. label | title
  const label = figLabel(p.text.fig_label);
  // 3. what
  let what = `Circos plot of ${pl(G, "gene", "genes")} in ${pl(P, "pathway", "pathways")}`;
  if (r3) what += comparison ? `, with their change in ${comparison}` : ", with their fold change";
  if (r4) what += `${r3 ? " and" : ", with"} their correlation with ${joinList(scores)}`;
  const title = legendTitle(p.text.title, what);
  legend.push(`${title ? `${title} ` : ""}${what}.`);

  // 4. rings
  let rings = `Rings, from the outside in: 1, pathways${p.text.show_gene_counts ? " (number of genes in brackets)" : ""}; 2, gene names`;
  if (r.positions > G) rings += " (a gene in several pathways is shown in each)";
  const shownRings = [
    ...(r3 && k3 ? [{ k: k3, rs: r3 }] : []),
    ...(r4 && k4 ? [{ k: k4, rs: r4 }] : []),
  ].sort((a, b) => (a.rs.ring ?? 0) - (b.rs.ring ?? 0));
  for (const { k, rs } of shownRings) {
    const n = rs.ring!;
    if (k.id === K_LOG2FC) {
      const name = isDefault3(k.label) ? "log2 fold change" : noBracket(k.label);
      const colours = defaultColours(k) ? (g1 ? `blue, lower in ${g1}; red, higher in ${g1}; ` : "blue, lower; red, higher; ") : "";
      rings += `; ${n}, ${name}${comparison ? `, ${comparison}` : ""}${scaleText(k, rs, colours)}`;
    } else {
      const kk = k.columns.length;
      // default label: "correlation (r) with Score A …"; a label the user wrote names the scores in brackets
      const which = (list: string) => (isDefault4(k.label) ? `correlation (r) with ${list}` : `${noBracket(k.label)} (${list})`);
      const head = kk === 1 ? `; ${n}, ${which(scores[0])}` : `; ${n}.1–${n}.${kk}, ${which(joinList(scores))}, outer to inner`;
      const colours = defaultColours(k) ? "blue, negative; red, positive; " : "";
      rings += `${head}${pmax !== null ? `, shown where p ≤ ${fmtNum(pmax)}` : ""}${scaleText(k, rs, colours)}`;
    }
  }
  legend.push(`${rings}.`);

  // 5. links
  const shownLinks = p.links.filter((l) => l.show).map((l) => ({ l, rl: r.links.find((x) => x.id === l.id) }))
    .filter((x): x is { l: LinkLayer; rl: ResolveResponse["links"][number] } => !!x.rl && x.rl.n > 0);
  const items = shownLinks.filter(({ rl }) => clean(rl.text)).map(({ l, rl }) => {
    const word = l.style === "ribbon" ? (rl.n === 1 ? "ribbon joins" : "ribbons join") : (rl.n === 1 ? "line joins" : "lines join");
    return `${rl.n} ${word} ${clean(rl.text)}`;
  });
  if (items.length) legend.push(`Links: ${items.join("; ")}.`);

  // 6. genes
  const f = p.filter;
  const m = f.fold_change?.min_abs ?? 1;
  const pm = f.p?.max ?? 0.01;
  if (f.enabled) {
    legend.push(`Genes shown: fold change at least ${fmtNum(2 ** m)} in either direction and adjusted p ≤ ${fmtNum(pm)} (${r.genes_kept} of ${r.genes_total} genes)`
      + `${f.max_genes_per_sector ? `; at most ${f.max_genes_per_sector} per pathway, the largest changes first` : ""}; ${G} of them ${G === 1 ? "is" : "are"} in the pathways shown.`);
  } else {
    legend.push(`${G} of the ${r.genes_total} genes ${G === 1 ? "is" : "are"} in the pathways shown.`);
  }

  // 7. pathways
  if (pathwayText) legend.push(`Pathways: ${end(pathwayText)}`);
  else if (mode === "table") legend.push("Pathways and their genes as listed in the Pathways table.");

  // 8. pathway check
  if (p.pathway_check) {
    const checked = shownSectors.map((s) => ({ s, c: sum.get(s.id)! })).filter((x) => x.c.check);
    if (checked.length) {
      const diff = checked.filter((x) => !x.c.check!.same);
      legend.push(diff.length
        ? `Gene counts differ from the Pathway check for ${joinList(diff.map((x) => `${clean(x.s.label)} (${x.c.n_genes} here, ${x.c.check!.modulated} in the check)`))}.`
        : "Gene counts match the Pathway check.");
    }
  }

  // 9. full names
  const full = shownSectors.map((s) => ({ label: clean(s.label), name: clean(mode === "table" ? s.pathway : s.full_name ?? "") }))
    .filter((x) => x.name && x.label && pathwayKey(x.name) !== pathwayKey(x.label));
  if (full.length) legend.push(`Full pathway names: ${full.map((x) => `${x.label} = ${x.name}`).join("; ")}.`);

  // 10. samples
  const withN = groups.filter((g) => g.name && typeof g.n === "number");
  if (withN.length) legend.push(`Samples: ${withN.map((g) => `${g.name}, n = ${g.n}`).join("; ")}.`);

  // ── methods
  if (f.enabled) {
    methods.push(`Genes were included when the absolute fold change was at least ${fmtNum(2 ** m)} (|log2 FC| ≥ ${fmtNum(m)}) and the adjusted p value was at most ${fmtNum(pm)} (${r.genes_kept} of ${r.genes_total} genes).`
      + (f.max_genes_per_sector ? ` At most ${f.max_genes_per_sector} genes per pathway were kept, those with the largest change first.` : ""));
  } else {
    methods.push(`All ${r.genes_total} genes of the table were included.`);
  }
  if (mode === "table") {
    methods.push(`Gene–pathway pairs were taken from ${pathwayText ? pathwayText.replace(/\.$/, "") : "a gene–pathway list"}; genes were matched to them by symbol or by one of their other symbols, and a gene in several pathways is shown in each.`);
  } else {
    const src = p.pathway_source;
    const release = src.release ?? "current";
    const version = src.msigdb_version || ARCHIVE_VERSION[release] || "";
    const msv = software?.msigdbr && VERSION_RE.test(software.msigdbr) ? software.msigdbr : "";
    const how = release === "current" ? (msv ? `, read with the R package msigdbr ${msv}` : "") : ` (data of the R package msigdbr ${release})`;
    let added = 0, removed = 0;
    for (const mm of p.memberships) {
      if (!shownIds.has(mm.sector_id)) continue;
      if (mm.removed) removed++;
      else if (mm.manual) added++;
    }
    const hand = added || removed ? `; ${added} gene–pathway ${added === 1 ? "pair was" : "pairs were"} added and ${removed} removed by hand` : "";
    methods.push(`Pathway gene sets were Reactome sets from MSigDB${version ? ` ${version}` : ""}${how}. Genes were matched to the gene sets by symbol, and by their other symbols only when a gene's own symbol is in none of the sets${hand}.`);
  }
  if (r4 && pmax !== null) methods.push(`Correlation coefficients (r) are shown only where p ≤ ${fmtNum(pmax)}.`);
  for (const { l } of shownLinks) {
    const Word = l.style === "ribbon" ? "Ribbons" : "Lines";
    if (l.rule.kind === "shared_gene") methods.push(`${Word} join the same gene in different pathways.`);
    else if (l.rule.kind === "co_association") {
      const k = p.tracks.find((x) => x.id === (l.rule as { track_id: string }).track_id);
      const sym = k && /\br\b|correlat/i.test(k.label) ? "r" : "value";
      const rule = l.rule;
      methods.push(`${Word} join genes that both have |${sym}| ≥ ${fmtNum(rule.min_abs)} with the same score`
        + (rule.endpoint === "first" ? ", one end per gene (in its first pathway)" : "")
        + (rule.between_sectors_only ? ", and never within one pathway" : "")
        + (rule.same_sign ? `, only when both ${sym} have the same sign` : "") + ".");
    } else if (l.rule.kind === "table") methods.push(`${Word} join the gene pairs listed in the Links table.`);
  }
  const v = (x: string | null | undefined) => (x && VERSION_RE.test(x) ? ` ${x}` : "");
  methods.push(`The figure was drawn with Lab Analysis Suite${v(software?.app)} in R${v(software?.r)} with the circlize package${v(software?.circlize)}.`);

  // ── notes
  if (p.example) notes.push("These are made-up example data. Replace them with yours before using this text.");
  if (!software || !software.r || !software.circlize) notes.push("Software versions are not available yet.");
  if (mode === "table" && !pathwayText) notes.push("Add where the pathways come from (Pathways step → Pathway source) so readers know.");
  if (r3 && !comparison) notes.push("Name the two groups in the Text step so the legend can say what the fold change compares.");
  // genes placed in a pathway by one of their other symbols: MSigDB rows (matched_as) and Pathways-table
  // rows written with another symbol (the engine's alias_rows), named "TGFB1 as CED"
  const other = new Map<string, Set<string>>();
  const addOther = (gene: string, as: string) => {
    const g = clean(gene), a = clean(as);
    if (!g || !a) return;
    if (!other.has(g)) other.set(g, new Set());
    other.get(g)!.add(a);
  };
  for (const mm of p.memberships) if (shownIds.has(mm.sector_id) && !mm.removed && mm.matched_as) addOther(mm.gene, mm.matched_as);
  for (const ar of r.alias_rows ?? []) if (shownIds.has(ar.sector_id)) addOther(ar.gene, ar.as);
  if (other.size) {
    const named = [...other].slice(0, 6).map(([g, as]) => `${g} as ${[...as].join(" / ")}`);
    const more = other.size > 6 ? " and more" : "";
    notes.push(`${pl(other.size, "gene is", "genes are")} in a pathway under another symbol: ${named.join(", ")}${more}. `
      + `Check ${other.size === 1 ? "it" : "them"} in the ${mode === "table" ? "Pathways table" : "Gene ↔ pathway tab"}.`);
  }
  notes.push("Cite R and circlize as your journal requires.");

  return { legend: `${label ? `${label} | ` : ""}${legend.join(" ")}`, methods: methods.join(" "), notes };
}
