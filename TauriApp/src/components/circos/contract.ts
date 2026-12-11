/* ──────────────────────────────────────────────────────────
   Circos plot tool — the shared contract between the UI
   (src/components/circos/*, src/api/circos.ts, src/store/circosStore.ts)
   and the engine (python-sidecar/circos*.py).

   TYPES ONLY: no runtime code here. The engine mirrors these shapes, and
   docs/design/circos-spec.md (§2 data model, §4 engine API) describes them
   in prose. The UI owns this file; a change here is a contract change and
   must be made in the spec and in the engine at the same time.

   Field names are snake_case: they go over the wire unchanged and are saved
   as-is in project files (*.circos.json).

   Version 2 (spec §2): the data is FIVE FIXED-HEADER TABLES with fixed ids
   (FIXED_TABLES below), always present and always in this order. The engine
   still sees ordinary CircosTables with roles, and tracks / links that refer
   to columns by title; the fixed headers, the score pairs and the derived
   rings and link layers are a UI-level schema on top (circosModel.ts).
   ────────────────────────────────────────────────────────── */

/** "#RRGGBB" (the engine also accepts "#RRGGBBAA"). Anything else is
 *  replaced by the default colour with a warning, never passed to R. */
export type Hex = string;

// ── Tables (the data input) ───────────────────────────────────────────────

/** What a table is used for. v2: fixed per table (FixedTableId); "values", "samples", "other" only in v1 files. */
export type TableRole =
  | "genes"          // one row per gene: symbol, other symbols, log2 FC, p-adj, score pairs (v2: t-genes)
  | "values"         // per-gene values for rings (v1 files only; migrated into Genes score pairs)
  | "gene_sets"      // gene ↔ pathway, long form: one row per (gene, pathway)
  | "background"     // the panel's genes (pathway sizes)
  | "pathway_check"  // reference counts per pathway (a gene set analysis export): pathway, total, modulated
  | "links"          // explicit links: from gene, to gene (+ optional colour group)
  | "samples"        // sample attributes (only used to count samples per group)
  | "other";

/** One editable table. Cells are the text exactly as imported / typed (the
 *  engine parses numbers; "<0.001" stays text and is read as 0.001).
 *  Columns are referred to by their title, which is unique within a table
 *  (the importer de-duplicates: "p-value", "p-value (2)"). */
export interface CircosTable {
  /** "t-" + 4..40 of [0-9a-z]. Stable for the life of the project. */
  id: string;
  /** Shown in the UI. Fixed tables: "Genes", "Pathways", "Pathway check", "Panel genes", "Links". */
  name: string;
  role: TableRole;
  columns: string[];
  /** rows[i].length === columns.length (the UI pads / trims). */
  rows: string[][];
  /** Column with gene symbols (roles genes, values, gene_sets, background, links: the "from" column). */
  gene_column?: string;
  /** Column with other symbols for the gene, separated by , ; or | (roles genes, values). */
  alias_column?: string;
  /** Role gene_sets: the pathway column. Role links: the "to" column. */
  second_column?: string;
  /** Where the table was last filled from ("Fill from files…"), shown in the Data step. */
  source?: { file: string; sheet?: string; kind: ImportKind; imported_at: string };
}

// ── The fixed tables (version 2) ─────────────────────────────────────────

/** Ids of the five fixed tables. A v2 project has exactly these tables, in this order. */
export type FixedTableId = "t-genes" | "t-pathways" | "t-check" | "t-panel" | "t-links";

/** Fixed headers and roles (spec §2.2). The Genes table also has any number of
 *  SCORE PAIRS after its fixed headers: "<score> r", "<score> p" (in that order,
 *  adjacent), one pair per score, score names unique ignoring case.
 *
 *   id          name            role           columns                                  gene / second column
 *   t-genes     "Genes"         genes          Gene, Other symbols, log2 FC, p-adj,     Gene / (alias: Other symbols)
 *                                              then <score> r, <score> p …
 *   t-pathways  "Pathways"      gene_sets      Gene, Pathway                            Gene / Pathway
 *   t-check     "Pathway check" pathway_check  Pathway, Genes on panel, Modulated       — (PathwayCheckRef)
 *   t-panel     "Panel genes"   background     Gene                                     Gene
 *   t-links     "Links"         links          Gene 1, Gene 2, Group                    Gene 1 / Gene 2
 */
export type GenesFixedHeader = "Gene" | "Other symbols" | "log2 FC" | "p-adj";
export type PathwaysHeader = "Gene" | "Pathway";
export type PathwayCheckHeader = "Pathway" | "Genes on panel" | "Modulated";
export type PanelHeader = "Gene";
export type LinksHeader = "Gene 1" | "Gene 2" | "Group";

// ── Import ────────────────────────────────────────────────────────────────

/** How a raw grid (file sheet or paste) is turned into a CircosTable. */
export type ImportKind =
  | "genes"           // gene table; keeps every column
  | "blocked"         // one sheet split by header rows that have only the first cell filled → one column set per block
  | "gene_sets_long"  // gene, pathway (one row per pair)
  | "gene_sets_wide"  // gene + one column per pathway, a mark (x, 1, yes, true, ✓, +, the gene name) = member
  | "pathway_check"   // a gene set analysis export: pathway, unaffected or total, modulated
  | "background"      // panel genes (optionally only rows where a column has given values)
  | "samples"         // sample attributes: count per group
  | "links"           // from, to (+ optional group / colour column)
  | "plain";          // keep as is (role "other" or "values")

export interface ImportOptions {
  /** 0-based row of the column titles in the grid. */
  header_row: number;
  gene_column?: string;
  alias_column?: string;
  /** blocked: the value columns to spread per block, e.g. ["Correlation Coefficient*", "p-value"]. */
  block_value_columns?: string[];
  /** blocked: short names for the value columns in the output, same order, e.g. ["r", "p"]. */
  block_value_names?: string[];
  /** blocked: "short" turns "ALPHA SCORE" into "Alpha"; "as_is" keeps it. */
  block_name_style?: "short" | "as_is";
  /** gene_sets_long: the pathway column. */
  pathway_column?: string;
  /** gene_sets_wide: the pathway columns (default: every column but the gene column). */
  mark_columns?: string[];
  /** pathway_check. */
  name_column?: string;
  modulated_column?: string;
  unaffected_column?: string;
  /** background: keep only rows where filter_column is one of filter_values (e.g. Category = Endogenous). */
  filter_column?: string;
  filter_values?: string[];
  /** samples. */
  group_column?: string;
  /** links. */
  from_column?: string;
  to_column?: string;
  group_column_links?: string;
}

export interface ImportGuess {
  kind: ImportKind;
  options: ImportOptions;
  /** "high": the UI may preselect it; "low": the user must confirm. */
  confidence: "high" | "low";
  /** One plain sentence, e.g. "Looks like a gene table (96 genes)." */
  note: string;
}

export interface ImportSheet {
  name: string;
  /** Every cell as text (numbers written with up to 15 significant digits, dates ISO). */
  grid: string[][];
  n_rows: number;
  n_cols: number;
  /** True when the sheet had more than 20 000 rows or 500 columns (the rest is dropped). */
  truncated: boolean;
  guess: ImportGuess;
}

/** POST /api/circos/import (multipart: field "file", one .xlsx / .xls / .csv / .tsv / .txt, ≤ 20 MB). */
export interface ImportFileResponse {
  ok: boolean;
  file: string;
  sheets: ImportSheet[];
  error?: string;
  code?: ErrorCode;
}

/** POST /api/circos/import/guess — the guess for a pasted grid (file sheets already carry one). */
export interface GuessRequest { grid: string[][] }
export interface GuessResponse { ok: boolean; guess: ImportGuess; error?: string; code?: ErrorCode }

/** POST /api/circos/import/convert — also used for pasted text (the UI splits the paste into a grid). */
export interface ConvertRequest {
  grid: string[][];
  kind: ImportKind;
  options: ImportOptions;
  /** Table name to use (default: file name without extension, or the block / sheet name). */
  name?: string;
  file?: string;
  sheet?: string;
  /** When given, the summary / warnings report genes of the new table that
   *  are not in this gene table (alias-aware), e.g. "1 gene is not in the gene table: NOTCH." */
  genes_table?: CircosTable;
}

export interface ConvertResponse {
  ok: boolean;
  table?: CircosTable;
  /** e.g. "4 blocks: Alpha 12, Beta 30, Gamma 8, Total 25 genes." */
  summary: string;
  warnings: string[];
  /** samples: counts per group, e.g. [{ name: "Treated", n: 20 }, { name: "Control", n: 20 }]. */
  groups?: { name: string; n: number }[];
  error?: string;
  code?: ErrorCode;
}

// ── Fill from files… (writes INTO a fixed table; spec §3.3) ───────────────

/** Which fixed table a file sheet fills. "scores" adds / replaces score pairs in the Genes table. */
export type FillTarget = "genes" | "scores" | "pathways" | "pathway_check" | "panel" | "links";

/** POST /api/circos/fill — convert one sheet (already read by /api/circos/import) into the
 *  complete new content of one fixed table. The UI replaces that table with `table`. */
export interface FillRequest {
  target: FillTarget;
  grid: string[][];
  /** 0-based row of the column titles. */
  header_row: number;
  /** The current Genes table (t-genes). Required for "genes" (score values are carried over by
   *  gene symbol) and "scores" (values are joined onto its rows, alias-aware). */
  genes: CircosTable;
  file?: string;
  sheet?: string;

  /** genes / scores (flat) / panel / pathways: the gene symbol column. */
  gene_column?: string;
  /** genes: other symbols (, ; | separated); optional. */
  alias_column?: string;
  /** genes: fold-change column and its scale; "linear" values are turned into log2
   *  (signed −4 = 4-fold down → −2; unsigned 0.25 → −2). */
  fc_column?: string;
  fc_scale?: "log2" | "linear";
  /** genes: adjusted p column (optional; blank cells when absent). */
  p_column?: string;

  /** scores: "blocked" = one sheet split into blocks by rows with only the first cell filled
   *  (block name = score name, shortened: "ALPHA SCORE" → "Alpha"); "flat" = one row per gene,
   *  score pairs as columns (score_pairs). */
  layout?: "blocked" | "flat";
  /** scores, blocked: the r and p columns inside the blocks. */
  r_column?: string;
  score_p_column?: string;
  /** scores, blocked: rename blocks, e.g. { "ALPHA SCORE": "Alpha" }; default = shortened block names. */
  score_names?: Record<string, string>;
  /** scores, flat: one entry per score. */
  score_pairs?: { name: string; r_column: string; p_column?: string }[];

  /** pathways: "long" (gene column + pathway_column) or "wide" (gene column + one column per
   *  pathway with marks, or gene_column "" = one column per pathway listing genes). */
  pathways_layout?: "long" | "wide";
  pathway_column?: string;
  mark_columns?: string[];

  /** pathway_check: pathway name column, modulated count, and either a total ("Genes on panel")
   *  column or an unaffected column (total = unaffected + modulated). */
  name_column?: string;
  modulated_column?: string;
  total_column?: string;
  unaffected_column?: string;

  /** panel: keep only rows where filter_column is one of filter_values (e.g. Category = Endogenous). */
  filter_column?: string;
  filter_values?: string[];

  /** links. */
  from_column?: string;
  to_column?: string;
  group_column?: string;
}

export interface FillResponse {
  ok: boolean;
  /** The complete new fixed table (same id, name, role and headers rules as FIXED_TABLES). */
  table?: CircosTable;
  /** One plain sentence, e.g. "96 genes." / "4 scores: Alpha 12, Beta 30, Gamma 8, Total 25 genes." */
  summary: string;
  /** e.g. "2 genes are not in the Genes table: NOTCH (NOTCH1?), XYZ1." */
  warnings: string[];
  /** scores: genes of the sheet that matched no Genes row, and close matches (Genes symbols). */
  unmatched?: string[];
  suggest?: Record<string, string>;
  error?: string;
  code?: ErrorCode;
}

// ── Software versions (cited in the methods text) ─────────────────────────

/** GET /api/circos/software — versions read from the running engine; null = unknown (left out of the
 *  methods text, never guessed). Never an error envelope: failures give nulls. */
export interface CircosSoftware {
  /** Lab Analysis Suite (the engine's config.APP_VERSION). */
  app: string | null;
  r: string | null;
  circlize: string | null;
  /** Installed msigdbr / msigdbrdata (only cited for the "current" release). */
  msigdbr: string | null;
  msigdbrdata: string | null;
}

// ── Gene sets (msigdbr Reactome) ──────────────────────────────────────────

/** "current" = the installed msigdbr + msigdbrdata; the others are msigdbr
 *  releases from the CRAN archive (their MSigDB data is read, the old
 *  package is never installed). */
export type GeneSetRelease = "current" | "7.5.1" | "7.4.1" | "7.2.1" | "7.0.1";

export interface ReleaseInfo {
  id: GeneSetRelease;
  /** e.g. "Reactome · MSigDB 7.4 (2021)". */
  label: string;
  /** e.g. "7.4" or, for current once known, "2026.2". null = not known yet. */
  msigdb_version: string | null;
  year: number | null;
  /** The gene sets are on this computer (no download needed). */
  ready: boolean;
  /** Approximate first-time download, e.g. 6 (archived) or 50 (current). */
  download_mb: number;
  recommended: boolean;
  /** One short sentence for the menu. */
  note: string;
}

/** GET /api/circos/genesets/releases */
export interface ReleasesResponse {
  releases: ReleaseInfo[];
}

/** POST /api/circos/genesets/prepare — ready at once, or a job to poll. */
export interface PrepareRequest { release: GeneSetRelease }
export interface PrepareResponse {
  ok: boolean;
  ready?: boolean;
  info?: ReleaseInfo;
  /** e.g. 1867 */
  n_pathways?: number;
  job_id?: string;
  error?: string;
  code?: ErrorCode;
}

/** GET /api/circos/genesets/status/{job_id} */
export interface PrepareStatus {
  status: "queued" | "running" | "done" | "error";
  stage: "queued" | "downloading" | "checking" | "reading" | "saving" | "done";
  /** 0..1 */
  progress: number;
  /** Plain text for the UI, e.g. "Downloading gene sets (first time only)…". */
  message: string;
  info?: ReleaseInfo;
  n_pathways?: number;
  error?: string | null;
  code?: ErrorCode;
}

export interface PathwayHit {
  /** MSigDB gs_name, e.g. "REACTOME_SIGNALING_BY_VEGF" (or the name in an imported gene-set table). */
  pathway: string;
  /** Readable name, e.g. "Interleukin-10 signaling". */
  name: string;
  /** Genes in the set (all of them). */
  set_size: number;
  /** Set genes in the background (panel); null without a background. */
  in_background: number | null;
  /** Genes of the gene table (all rows, aliases included) in the set; null when no gene table was sent. */
  hits: number | null;
  /** Of those, the genes that pass the gene filter; null when no filter / gene table was sent. */
  hits_kept: number | null;
}

/** POST /api/circos/pathways/search */
export interface SearchRequest {
  release: GeneSetRelease;
  /** Words to find in the name (UK/US spelling tolerant). "" = all pathways (ranked by hits). */
  query: string;
  genes_table?: CircosTable;
  filter?: GeneFilter;
  background?: BackgroundRef & { table: CircosTable };
  only_with_hits?: boolean;
  /** Default 50, max 500. */
  limit?: number;
  sort?: "relevance" | "hits" | "name";
}

export interface SearchResponse {
  ok: boolean;
  items: PathwayHit[];
  total: number;
  error?: string;
  code?: ErrorCode;
}

/** POST /api/circos/pathways/match — find gene sets for names from another
 *  tool (e.g. the Pathway check table, a manuscript table). */
export interface MatchRequest {
  release: GeneSetRelease;
  names: string[];
}

export type MatchHow = "exact" | "spelling" | "abbreviation" | "prefix" | null;

export interface MatchResponse {
  ok: boolean;
  matches: {
    name: string;
    /** null = no confident match; the user picks from candidates. */
    pathway: string | null;
    how: MatchHow;
    candidates: PathwayHit[];
  }[];
  error?: string;
  code?: ErrorCode;
}

/** POST /api/circos/pathways/genes — gene ↔ pathway rows for the chosen
 *  pathways ∩ the gene table (ALL its rows; the gene filter is applied later,
 *  when the figure is laid out). Alias-aware. */
export interface MembershipRequest {
  source:
    | { kind: "msigdbr"; release: GeneSetRelease }
    | { kind: "table"; table: CircosTable };
  pathways: string[];
  genes_table: CircosTable;
  background?: BackgroundRef & { table: CircosTable };
}

export interface MembershipResponse {
  ok: boolean;
  memberships: { gene: string; pathway: string; matched_as: string | null }[];
  sizes: Record<string, { set_size: number; in_background: number | null; hits: number }>;
  /** Pathways that were not found in the source. */
  missing: string[];
  /** Readable full name per requested pathway that was found (gs_description, e.g.
   *  "Signaling by TGF-beta Receptor Complex"), for Sector.full_name. */
  names?: Record<string, string>;
  error?: string;
  code?: ErrorCode;
}

// ── The project (what is saved, and what the engine lays out) ─────────────

export interface GeneFilter {
  enabled: boolean;
  /** v2 projects always use { column: "log2 FC", scale: "log2" }; the UI shows and edits the
   *  threshold as a fold change, |FC| ≥ 2^min_abs (min_abs 1 = "|FC| ≥ 2").
   *  "linear" (v1 files, engine still accepts it): signed (−2.86 = 2.86-fold down) or
   *  unsigned (0.25 = 4-fold down); the rule is |FC| ≥ min_abs after turning
   *  values in (0, 1) into 1/FC. "log2": |log2FC| ≥ min_abs. */
  fold_change: { column: string; scale: "linear" | "log2"; min_abs: number } | null;
  /** Keep genes with p ≤ max. v2: { column: "p-adj" }. */
  p: { column: string; max: number } | null;
  /** Keep at most this many genes per pathway (strongest |value| of the
   *  gene-order track first). null = no limit. */
  max_genes_per_sector: number | null;
}

/** v2: { table_id: "t-panel" } when the Panel genes table has a row, else the project's background is null. */
export interface BackgroundRef {
  table_id: string;
  /** Gene column (default: the table's gene_column). */
  column?: string;
}

/** v2: { table_id: "t-check", name_column: "Pathway", modulated_column: "Modulated",
 *  total_column: "Genes on panel", unaffected_column: "" } when the Pathway check table has a row, else null. */
export interface PathwayCheckRef {
  table_id: string;
  name_column: string;
  modulated_column: string;
  /** total = unaffected + modulated (v1). Ignored when total_column is set; "" = none. */
  unaffected_column: string;
  /** v2: the "Genes on panel" column = total genes of the pathway on the panel. */
  total_column?: string;
}

/** v2: kind "table" (table_id "t-pathways") whenever the Pathways table has a row; otherwise kind
 *  "msigdbr". The UI keeps this in step with the Pathways table (circosModel.syncDerived). */
export interface PathwaySource {
  kind: "msigdbr" | "table";
  /** kind msigdbr: the release in use. kind table: the release the rows were copied from
   *  ("Copy into the Pathways table"), kept for the methods text; absent when typed / filled. */
  release?: GeneSetRelease;
  /** Resolved MSigDB version, e.g. "7.4" / "2026.2" (same rule as release). */
  msigdb_version?: string;
  /** kind table: "t-pathways". */
  table_id?: string;
  /** Where the gene sets come from, in words, e.g. "Reactome via MSigDB 7.4". Footer: "Pathways: <text>.".
   *  "" = automatic: kind msigdbr → "Reactome via MSigDB <version>"; kind table → not stated
   *  (no pathway sentence in the footer; the legend says "as listed in the Pathways table").
   *  Replaces v1 `caption` (a whole sentence; migrated by dropping a leading "Pathways:"). */
  text: string;
}

/** One pathway = one sector (arc) of the circle. Array order = order on the circle, clockwise from the top. */
export interface Sector {
  /** "s-" + 4..40 of [0-9a-z]. */
  id: string;
  /** gs_name (msigdbr) or the pathway name in the Pathways table. */
  pathway: string;
  /** Text on the figure, editable (default: full_name). */
  label: string;
  /** The pathway's full readable name (msigdbr: the gene-set description, e.g. "Signaling by
   *  TGF-beta Receptor Complex"; table: = pathway). The legend lists "label = full_name" when they
   *  differ beyond spelling. Absent in v1 files (filled when known). */
  full_name?: string;
  colour: Hex;
  show: boolean;
  /** The name in the Pathway check table when it differs from label and pathway. */
  check_name?: string;
}

/** One row of the editable gene ↔ pathway table. */
export interface Membership {
  /** The symbol as written in the gene table (CTGF, not CCN2). */
  gene: string;
  sector_id: string;
  /** The symbol that matched the gene set when it was an alias (CCN2). */
  matched_as?: string | null;
  /** Added by hand (kept when the pathway genes are fetched again). */
  manual?: boolean;
  /** Removed by hand: kept as a row so a re-fetch does not bring it back. */
  removed?: boolean;
}

export type TrackKind = "heatmap" | "bars" | "points";

/** One sub-ring of a track: one column of one table. */
export interface TrackColumn {
  table_id: string;
  column: string;
  /** e.g. "Score A" (v2: the score name for score sub-rings). */
  label: string;
  /** Optional p column: cells with p > p_max are drawn as missing. */
  p_column?: string;
  p_max?: number;
}

export interface ColourScale {
  /** diverging: low – mid – high around 0, symmetric (−limit … +limit). sequential: min → max. */
  kind: "diverging" | "sequential";
  low: Hex;
  mid: Hex;
  high: Hex;
  /** diverging: "auto" = the largest |value| rounded up to a nice number. */
  limit: "auto" | number;
  /** sequential only; "auto" = data range. */
  min: "auto" | number;
  max: "auto" | number;
}

/** A ring (or a group of sub-rings) of per-gene values. Array order = outer → inner. */
export interface Track {
  /** "k-" + 4..40 of [0-9a-z]. */
  id: string;
  /** e.g. "log2 FC (treated vs control)" or "Correlation with score (r)". v2 fixed ids:
   *  "k-log2fc" (Ring 3, derived from Genes › log2 FC) and "k-scores" (Ring 4, one sub-ring per score pair). */
  label: string;
  kind: TrackKind;
  /** One or more sub-rings, outer → inner (Ring 4.1 … 4.4). */
  columns: TrackColumn[];
  /** Height of each sub-ring as a fraction of the circle radius (0.01–0.2; circlize track.height). */
  ring_height: number;
  scale: ColourScale;
  /** Missing value ("no correlation reported"). */
  na_colour: Hex;
  /** Cell border colour; null = none. */
  cell_border: Hex | null;
  show: boolean;
  show_legend: boolean;
  /** Colour-bar title; "" = label. */
  legend_title: string;
  /** Text for the missing-value key in the legend; "" = no key. */
  na_label: string;
}

export type LinkRule =
  /** The same gene in two pathways. Colour by the sign of a track value (up = colour, down = colour_down). */
  | { kind: "shared_gene"; direction: { track_id: string; column_index: number } | null; pairs: "all" | "chain" }
  /** Genes that both have |value| ≥ min_abs in the same column of a track (e.g. both correlate with the same score). */
  | {
      kind: "co_association";
      track_id: string;
      /** Column indexes of the track; "all" = every column. */
      columns: number[] | "all";
      min_abs: number;
      same_sign: boolean;
      between_sectors_only: boolean;
      /** "first": one end per gene (its first position); "all": every position of the gene. */
      endpoint: "first" | "all";
    }
  /** Explicit pairs from a table with role links. group_column (v2: "Group"): one colour and one
   *  legend entry per group value (first appearance order; empty = the layer colour and label). */
  | { kind: "table"; table_id: string; group_column?: string };

/** v2 fixed ids: "l-shared" (shared gene), "l-coscore" (co_association on k-scores),
 *  "l-table" (rule table on t-links; present once the Links table has had a row). */
export interface LinkLayer {
  /** "l-" + 4..40 of [0-9a-z]. */
  id: string;
  label: string;
  show: boolean;
  rule: LinkRule;
  colour: Hex;
  /** shared_gene: colour for "down". */
  colour_down?: Hex;
  /** co_association: one colour per track column instead of `colour` (from the palette). */
  colour_by_column?: boolean;
  /** 0..1 */
  alpha: number;
  style: "ribbon" | "line";
  /** ribbon: width as a fraction of one gene cell (0.1–1); line: line width (0.5–4). */
  width: number;
  /** Strongest first; null = all. */
  max_links: number | null;
  /** Legend text; "" = automatic ("Shared gene, up in Treated" / "Both genes |r| ≥ 0.5 with Score A"). */
  legend_label: string;
}

export type FontFamily = "Arial" | "Helvetica" | "Times New Roman" | "Courier New";

export interface CircosText {
  /** Figure label for the generated legend ("Fig. 1"; "" = none). Legend-only: never drawn. Default "Fig. 1". */
  fig_label: string;
  title: string;
  /** false = no title on the figure (journals put it in the caption); the text is kept. */
  show_title: boolean;
  /** Lines separated by "\n". Tokens: {genes} unique genes on the ring,
   *  {positions} gene positions, {pathways} pathways shown, {release} e.g. "MSigDB 7.4",
   *  {comparison} "<group 1> vs <group 2>" and {samples} "<n1> vs <n2> samples" (from groups).
   *  A line that is empty after the tokens are filled in is left out. */
  centre: string;
  /** The two groups compared (log2 FC = group 1 vs group 2), 0–2 entries; n = samples, null = not given.
   *  Used by {comparison} / {samples}, the "up / down in <group 1>" link legend and the figure legend text. */
  groups: { name: string; n: number | null }[];
  /** true = the engine writes a short footer (rings, gene filter, pathway source); the full
   *  description is the Figure text panel (circosText.ts), for the figure legend. */
  footer_auto: boolean;
  footer: string;
  /** Add "(n genes)" under each pathway label. */
  show_gene_counts: boolean;
}

export interface CircosStyle {
  width_in: number;    // 4–30, default 7.1 (Journal 180 mm); Poster / slide = 12
  height_in: number;   // 4–30, default 5.9 (150 mm; was 6.5); Poster / slide = 10
  dpi: number;         // 72–1200, default 300 (exports); previews use their own
  font_family: FontFamily;
  /** Points. gene is a maximum: the engine shrinks gene labels to fit. */
  font: { title: number; sector: number; gene: number; centre: number; legend: number; footer: number };
  /** Degrees between pathways (0.5–15, default 3). */
  gap_deg: number;
  /** Where the first pathway starts, degrees (90 = 12 o'clock), clockwise. */
  start_deg: number;
  /** Pathway arc thickness, fraction of radius (0.01–0.1, default 0.035). */
  sector_ring_height: number;
  /** Gene order inside each pathway. */
  gene_order: "value" | "name" | "as_entered";
  /** gene_order "value": which track column, and direction. null = the first track's first column. */
  gene_order_by: { track_id: string; column_index: number } | null;
  gene_order_desc: boolean;
  /** Pathway palette used for new sectors (names of the Graphs palettes, or "custom"). */
  palette: string;
  legend: "right" | "none";
  background: "white" | "transparent";
  /** Small ring numbers ("3", "4.1"…) in the gap before the first pathway (left out when too small). */
  ring_labels: boolean;
  /** true: fonts shrink with figures below 12 × 10 in (not below 5 pt); false: fonts are print sizes. */
  scale_text: boolean;
}

export interface CircosProject {
  format: "las-circos";
  /** 2 since the fixed tables. Version-1 files are migrated on open (circosModel.migrateProject, spec §7). */
  version: 2;
  name: string;
  tables: CircosTable[];
  /** UI-only: the project is the bundled made-up example (banner "Example data (made up)"). Cleared by
   *  Clear tables / New / Open / Fill from files into Genes, or by closing the banner. The engine ignores it. */
  example?: boolean;
  /** The table that defines the genes (role genes). v2: always "t-genes". */
  genes_table_id: string | null;
  filter: GeneFilter;
  background: BackgroundRef | null;
  pathway_check: PathwayCheckRef | null;
  pathway_source: PathwaySource;
  sectors: Sector[];
  memberships: Membership[];
  tracks: Track[];
  links: LinkLayer[];
  text: CircosText;
  style: CircosStyle;
}

// ── Layout summary and rendering ──────────────────────────────────────────

/** POST /api/circos/resolve — what the figure will show, without drawing it. */
export interface ResolveRequest { project: CircosProject }

export interface SectorSummary {
  id: string;
  label: string;
  /** Gene positions in this pathway on the figure (after the filter and the limit). */
  n_genes: number;
  genes: string[];
  set_size: number | null;
  in_background: number | null;
  /** Present when a Pathway check table is set and the pathway is in it. */
  check: {
    name: string;
    modulated: number;
    total: number;
    /** n_genes == modulated (which genes differ is not known: the check gives counts only). */
    same: boolean;
  } | null;
}

export interface ResolveResponse {
  ok: boolean;
  /** Rows of the gene table. */
  genes_total: number;
  /** Rows that pass the gene filter. */
  genes_kept: number;
  /** Unique genes on the ring. */
  genes_on_ring: number;
  positions: number;
  sectors: SectorSummary[];
  tracks: {
    id: string;
    /** Ring number on the figure (3, 4, …); null = hidden or no columns. */
    ring: number | null;
    /** The colour scale as drawn: ends (after "auto"), and whether some value lies beyond an end
     *  (drawn in the end colour; the colour bar reads "≥ hi" / "≤ lo"). null = no values. */
    scale: { kind: "diverging" | "sequential"; lo: number; hi: number; over_lo: boolean; over_hi: boolean } | null;
    columns: {
      label: string; n_values: number; range: [number, number] | null; unmatched: string[];
      /** Close matches for unmatched genes, e.g. { NOTCH: "NOTCH1" } (the gene table's symbol). */
      suggest?: Record<string, string>;
      /** Unmatched genes whose suggestion is the panel's (background's) only close match. */
      suggest_sure?: string[];
    }[];
  }[];
  links: {
    id: string; n: number; n_dropped: number;
    /** The legend entries drawn for this layer (none when it has no links or is hidden). */
    legend: { label: string; colour: Hex }[];
    /** The layer described for the figure legend, e.g. "shared gene (the same gene in two pathways),
     *  up / down in Treated" or "both genes |r| ≥ 0.5 with Score A (pairs in different pathways only)";
     *  "" when hidden or empty. */
    text: string;
  }[];
  /** Group 1 as used in "up / down in <group>" ("" = none). */
  group: string;
  /** The pathway source in words as printed in the footer ("Reactome via MSigDB 7.4"; "" = not stated). */
  pathway_text: string;
  /** Plain sentences, e.g. "1 gene in “Genes” is not in the gene table: NOTCH." */
  warnings: string[];
  /** Neutral notes that need no action, e.g. which other symbols are shared by more than one gene and so
   *  are not used for matching. Shown as information, not as a warning. */
  info?: string[];
  /** Gene ↔ pathway rows (e.g. of the Pathways table) that matched a gene only through one of its other
   *  symbols, for genes on the ring: { gene: the Genes-table symbol, as: the symbol as written, sector_id }. */
  alias_rows?: { gene: string; as: string; sector_id: string }[];
  /** The automatic footer (one plain line) and the centre text with tokens filled in. (v1's `caption` is
   *  gone: the figure legend and methods are written by the UI, circosText.ts.) */
  footer: string;
  centre: string;
  error?: string;
  code?: ErrorCode;
}

export type RenderFormat = "png" | "svg" | "pdf" | "tiff";

/** POST /api/circos/render */
export interface RenderRequest {
  project: CircosProject;
  format: RenderFormat;
  /** "preview": PNG at screen resolution (format must be "png"); "export": style size and dpi. */
  purpose: "preview" | "export";
  /** preview only: longest side in pixels (400–2400, default 1400). */
  preview_px?: number;
}

export interface RenderResponse {
  ok: boolean;
  format: RenderFormat;
  mime: string;
  /** The file, base64. */
  b64: string;
  /** Suggested file name, e.g. "Example circos plot.pdf". */
  file_name: string;
  summary: ResolveResponse;
  warnings: string[];
  error?: string;
  code?: ErrorCode;
  /** Last lines of R's output when R failed (for "Show details"). */
  r_log?: string;
}

/** Machine-readable error kinds. The UI shows `error` (already plain text) and may add a button per code. */
export type ErrorCode =
  | "bad_request"      // missing / invalid field
  | "bad_file"         // not a readable spreadsheet / CSV
  | "too_large"        // file or table over the limits
  | "not_ready"        // gene sets for this release are not on this computer yet (call prepare)
  | "offline"          // the download failed (no internet / server not reachable)
  | "bad_download"     // the downloaded file was not what was expected (checksum / format)
  | "no_r"             // R not found
  | "missing_package"  // circlize / msigdbr / msigdbrdata not installed
  | "nothing_to_draw"  // no genes on the ring (filter / pathways)
  | "too_many_genes"   // more than 300 gene positions
  | "r_failed"         // R ran but failed (see r_log)
  | "timeout"
  | "internal";

// ── The bundled example (made-up data) ────────────────────────────────────

/** src/components/circos/exampleData.json, written by scripts/make_circos_example.py (ENGINE-owned
 *  generator, UI-owned output). Every value is invented; gene symbols and memberships are public Reactome. */
export interface CircosExample {
  /** Says that the data are made up and how the file was made. */
  _about: string;
  name: string;
  title: string;
  groups: { name: string; n: number }[];
  centre: string;
  /** Ring 3 and Ring 4 labels. */
  log2fc_label: string;
  scores_label: string;
  /** PathwaySource.text. */
  pathway_source: string;
  /** Score names, in column order. */
  scores: string[];
  /** Genes rows: Gene, Other symbols, log2 FC, p-adj, then "<score> r", "<score> p" per score. */
  genes: string[][];
  /** Pathways rows: Gene, Pathway (full Reactome name), grouped by pathway in sector order. */
  pathways: string[][];
  /** [full name, label on the figure] per pathway, in sector order. */
  sector_labels: [string, string][];
}
