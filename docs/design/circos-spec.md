# Circos plot (Graphs → Special graphs) — design spec

Status: **version 2** (fixed-header tables, bundled made-up example, automatic figure text, on-demand MSigDB packages). Ready for two implementers working in parallel (ENGINE and UI), see §10.
Contract types: `TauriApp/src/components/circos/contract.ts` (types only; `CircosProject.version` is 2).

The user asked for:

> a separate feature underneath "Graphs": Special graphs → Circos plot. Build well formatted R circos plots by inputting data much like the "Graphs" data input section.

and, in version 2:

> make sure that the circos tool does not require the 3 excel sheets but a data field with specific headers. Make sure this is prefilled with data that can generate the figure …

> Also include an automatic caption much like the figures

Because the repository and its releases are **public**, the prefilled data is a **made-up example** (§9) in the same table format; a user's own data lives only in a `.circos.json` project file they open once (the tool then keeps it as its local draft, §7). **No file in this repository may contain a user's data or anything derived from it** (values, gene lists, counts, study or file names, paths). Tests and scripts use synthetic data or the bundled example only.

Circos principles followed (Galaxy circos tutorial): sectors (ideogram) = pathways; tracks read outside → inside; heatmap tracks for values; links for relations; one colour scale per quantity, symmetric for signed values; label legibility first.

---

## 1. User workflow (with the bundled example)

The tool is the nav entry **Circos plot** under **Graphs** in a "Special graphs" sub-group: a left rail of numbered steps (shared `Workspace` + `RailSection`) and a live canvas with three tabs **Figure**, **Data**, **Gene ↔ pathway**. Every change updates the preview (debounced).

**First open** (no local draft): the tool opens with the example already filled in and the figure drawing (R + circlize only; no internet, no msigdbr). A banner at the top of the Figure tab and of the Data step: **"Example data (made up) — replace it with yours."** with buttons **Clear tables** and **New…**, and a close (×) that only hides the banner (sets `example: false`). The Figure tab shows the figure and, beside it, the **Figure text** panel (legend + methods, §8).

### Step 1 — Data

The rail lists the fixed tables (§2.2), each with its row count and **Show** (opens it in the Data tab):

- **Genes** — "96 genes · 4 scores" (example). Buttons **Add score…** and **Fill from files…**.
- **Pathways** — "111 rows · 7 pathways".
- **More data (optional)** (collapsed): **Pathway check**, **Panel genes**, **Links** — "empty" or "N rows".

The Data tab shows one table at a time (chips: Genes · Pathways · Pathway check · Panel genes · Links) in a spreadsheet grid with **fixed headers**: type, or copy a block in Excel and paste it into a cell (it fills cells to the right and below and adds rows as needed). The headers cannot be renamed or deleted; only score headers have a menu (**Rename score…**, **Remove score**). Short plain hints under the grid ("3 genes have no log2 FC.", "2 genes are listed twice: the first row is used.").

Replacing the example: **Clear tables** (undoable) empties every table and starts the empty layout; or select the example rows and paste over them; or **Fill from files…** (§3.3); or **Open project…** for a saved `.circos.json`. Any change to the example's tables (typing, paste, Add / Rename / Remove score, Pathways rows) clears `example` in the same undo step (`circosModel.markEdited`, applied by the store to every change): from then on the banner and the legend's "made-up" note are gone and Open / New ask before replacing the data. Changes that are not table edits (style, text, sectors) keep `example`.

### Step 2 — Genes on the ring

Filter on by default: **|FC| ≥ 2** (stored as |log2 FC| ≥ 1) **and p-adj ≤ 0.01**. Fields: "Fold change at least" (≥ 1, shown as a fold change; stored as log2), "Adjusted p at most", "At most N genes per pathway" (off by default). Status line **"63 of 96 genes pass."** (example).

### Step 3 — Pathways

Two modes, decided by the Pathways table (§2.5):

- **Pathways table has rows** (the example): heading "From the Pathways table". The sector list (in first-appearance order) shows colour swatch, editable label, show/hide, up/down, its gene count on the ring and the Pathway check chip (when that table has rows). **Pathway source** text field (example: "Reactome via MSigDB 7.4"; helper "Printed in the footer and the figure legend."). A note: "To use MSigDB instead, clear the Pathways table." with **Clear the Pathways table** (undoable).
- **Pathways table empty**: MSigDB Reactome as in version 1 — release menu (current or archived 7.5.1 / 7.4 / 7.2 / 7.0), search with "+", **Add from the Pathway check list** (when that table has rows), sector list with remove, **Fetch genes**, the Gene ↔ pathway tab with remove/add by hand. Choosing **current** may first ask to install two R packages (§6.2). New here: **Copy into the Pathways table** turns the fetched memberships into editable Pathways rows (§2.5) and switches to table mode; Pathway source becomes "Reactome via MSigDB <version>".

### Step 4 — Rings

Two rings, always derived from the Genes table (§2.6): **Ring 3 — log2 FC** and **Ring 4 — one sub-ring per score** (outer → inner = score column order). Each ring: show, label, kind (heatmap / bars / points), colours, limit, height, missing-value colour and key. Ring 4 has **"Show r only where p ≤ [0.05]"**. Adding a score in the Genes table adds a sub-ring; renaming or removing a score follows. Up/down reorders the two rings. No "Add ring" (there is nothing else to draw).

### Step 5 — Links

Derived layers, each with show, colour(s), transparency, ribbon/line, width, maximum and legend text ("" = automatic):
- **Same gene in two pathways** (ribbons, red up / blue down by the gene's log2 FC). Example: 20 links.
- **Both genes correlate with the same score** (|r| ≥ 0.5, dark teal lines on top, one end per gene, different pathways only, at most 60). Example: 24 links.
- **From the Links table** (appears once the Links table has a row; colour per Group value).

### Step 6 — Text

Name (file names), **Title** + "Title on the figure" switch (off at the Journal size; the title still starts the legend), **Groups compared**: Group 1 name + n, Group 2 name + n (example: Treated 20, control 20), **Centre text** with tokens (example: `{comparison}` / `{samples}` / `{genes} genes · {pathways} pathways` → "Treated vs control / 20 vs 20 samples / 58 genes · 7 pathways"), "Gene count under each pathway name", "Automatic footer (one line)" (+ preview, or a typed footer). The old "Copy caption" box is gone: the figure legend lives in the Figure text panel (§8).

### Step 7 — Size & fonts, export

Unchanged from version 1 (§2.9): **Journal (180 mm)** default 7.1 × 5.9 in with print font sizes, **Poster / slide (12 × 10 in)**; rail footer **Export** PDF / SVG / PNG / TIFF, **Add to Figures**, **Save project…**, **Open project…**, **New…** ("Empty tables" or "Example data").

---

## 2. Data model

All shapes are in `contract.ts`; this section gives the semantics.

### 2.1 Project (`CircosProject`, version 2)

```
{ format: "las-circos", version: 2, name, example?,
  tables: [t-genes, t-pathways, t-check, t-panel, t-links],   // always these five, in this order
  genes_table_id: "t-genes",
  filter, background (t-panel or null), pathway_check (t-check or null),
  pathway_source, sectors, memberships,
  tracks: [k-log2fc, k-scores] (either order), links: [l-shared, l-coscore, (l-table)],
  text, style }
```

- Self-contained; saved as is and sent whole to `/api/circos/resolve` and `/render` (≤ 10 MB JSON, ≤ 300 000 cells, else `too_large`).
- Ids `^[tskl]-[0-9a-z]{4,40}$`. The fixed ids (`t-genes`, `t-pathways`, `t-check`, `t-panel`, `t-links`, `k-log2fc`, `k-scores`, `l-shared`, `l-coscore`, `l-table`) match it. Sectors keep random `s-…` ids.
- Column references are by title. Titles never reach R.
- **The engine is version-agnostic**: it accepts version 1 and 2 projects (it ignores `version`, `example`, `Sector.full_name`, `text.fig_label`). Everything "fixed" is enforced by the UI (`circosModel.syncDerived`, §2.6).

### 2.2 The fixed tables

| id | name | role | headers (exact, in order) | gene_column / alias_column / second_column |
|---|---|---|---|---|
| `t-genes` | Genes | genes | `Gene`, `Other symbols`, `log2 FC`, `p-adj`, then score pairs `<score> r`, `<score> p` | `Gene` / `Other symbols` / — |
| `t-pathways` | Pathways | gene_sets | `Gene`, `Pathway` | `Gene` / — / `Pathway` |
| `t-check` | Pathway check | pathway_check | `Pathway`, `Genes on panel`, `Modulated` | — |
| `t-panel` | Panel genes | background | `Gene` | `Gene` |
| `t-links` | Links | links | `Gene 1`, `Gene 2`, `Group` | `Gene 1` / — / `Gene 2` |

Header rules (UI, `circosModel.ts`):
- Fixed headers cannot be renamed, deleted or moved; no "add column" and no "use row as header" in v2 grids.
- **Score pairs** (Genes only): "Add score…" asks for a name and appends `<name> r`, `<name> p`. A score name: trimmed, 1–40 characters, no tab / newline, not ending in " r" or " p" (case-insensitive), unique ignoring case, and its two titles must not equal a fixed header. Errors are one plain line ("There is already a score called “Score A”."). Rename changes both titles (and every reference, via `renameColumn`; a sub-ring label equal to the old name follows); Remove deletes both columns (confirm, undoable). Maximum 12 scores.
- A Genes table is **parsed** into scores by reading the titles after `p-adj` two at a time; a title pair that is not `<X> r`, `<X> p` with the same X is a repair case (only in hand-edited files): `migrateProject` drops it with a note.
- Cells are text as typed. `Other symbols`: separated by `,` `;` `|`. `p-adj` and score `p` may be `<0.001` (read as 0.001). Blank `r` = no value (drawn as missing). Blank `p` with a filled `r` = shown (no p filter for that cell).
- `Pathway check`: `Genes on panel` = all genes of that pathway on the panel; `Modulated` = how many of them passed the other tool's filter. `PathwayCheckRef = { table_id: "t-check", name_column: "Pathway", modulated_column: "Modulated", total_column: "Genes on panel", unaffected_column: "" }` when the table has a row, else `pathway_check: null`.
- `Panel genes`: `background = { table_id: "t-panel", column: "Gene" }` when the table has a row, else null.
- `Links.Group`: optional text; one colour and one legend entry per distinct value (§2.7).

### 2.3 Gene identity and aliases (one engine function used everywhere)

- Normalise a symbol: trim, drop a trailing `*`, upper-case. Compare normalised forms; always display the Genes table's own spelling.
- From the Genes table build `primary → row` and `alias → row` (Other symbols split on `,` `;` `|`; placeholders such as "-", "—", "NA" and marks without a letter or digit are not symbols). An alias is **ignored** if it equals another row's primary symbol, or if two rows list it (ambiguous); resolve reports it as a neutral note in `ResolveResponse.info` (not a warning; shown as information on the Figure tab): "N other symbols belong to more than one gene, so they are not used to match genes: A, B, … . Nothing needs to be done." (at most 8 named, then "and more"). Fill from files → Genes shows the same sentence in its dialog (`circos_import.ignored_sentence`).
- Look up a foreign symbol: primary first, then alias. `matched_as` = the foreign symbol when it matched an alias (e.g. gene `CTGF`, matched as `CCN2`). Gene ↔ pathway rows that reach a gene on the ring only through an other symbol (e.g. a Pathways-table row written with an old name) are listed in `ResolveResponse.alias_rows` (`{ gene, as, sector_id }`, one per gene and sector) so the figure text can name them (§8.2 notes).
- **Gene sets: an alias is used only when the gene's own symbol is in none of the source's sets** (`Collection.universe`). Otherwise the alias is most likely another gene's official symbol. Generic example: a table may list HGF among IL6's other names (an old synonym); a Reactome set that lists HGF (hepatocyte growth factor) but not IL6 must not receive IL6, because IL6 is in other Reactome sets under its own name. CTGF ↔ CCN2 stays when the release lists only CCN2. A symbol-only rule cannot catch a row whose own symbol is in no set; matching by Entrez ID would.
- Every gene placed by another name is reported by resolve ("CTGF is in “X” because the pathway lists CCN2, one of CTGF's other names; check it in the gene ↔ pathway table."). A saved row that is now known to be wrong gets "… so this is probably a different gene. Press Fetch genes under Pathways, or remove it in the gene ↔ pathway table."
- In **table mode** the Pathways table's `Gene` cells are looked up the same way (primary, then alias), without the universe rule (the user wrote them).
- The same alias-aware lookup joins score values in **Fill from files → Scores** (§3.3).

### 2.4 Gene filter (`GeneFilter`)

v2 always: `fold_change = { column: "log2 FC", scale: "log2", min_abs }`, `p = { column: "p-adj", max }` (the UI forces the columns; `syncDerived`). Default: enabled, `min_abs` 1, `max` 0.01. The UI shows and edits the threshold as a fold change: shown value = 2^min_abs with ≤ 3 significant digits ("|FC| ≥ 2"; typing 1.5 stores log2(1.5)); values < 1 are refused ("A fold change of at least 1"). A row is kept if |log2 FC| ≥ min_abs and p-adj ≤ max (missing → not kept); `enabled: false` keeps all rows. `max_genes_per_sector`: after filtering, keep the N genes with the largest |value| of the gene-order column per pathway. The engine still accepts `scale: "linear"` (v1 files; §2.4 of v1: signed or unsigned linear FC).

### 2.5 Sectors, memberships and the two pathway modes

- **Table mode** — `t-pathways` has at least one row with a non-empty Gene and Pathway. Then `pathway_source = { kind: "table", table_id: "t-pathways", text, release?, msigdb_version? }` and `syncDerived`:
  - sectors = the distinct `Pathway` values in first-appearance order. A sector whose `pathway` is still in the table keeps its id, label, colour, show, check_name and its place; pathways no longer in the table lose their sector; new pathways get a sector appended (label = the pathway text, `full_name` = the pathway text, colour = `nextSectorColour`, show true). (Renaming a pathway in the table therefore resets its label and colour: plain consequence, no magic.)
  - memberships = one row per (Gene, Pathway) row, duplicates (normalised gene + pathway) dropped, `matched_as: null`, no `manual` / `removed` (to remove a gene from a pathway, delete the row).
  - The Gene ↔ pathway canvas tab shows the Pathways grid itself (same component as in the Data tab) with a one-line note "In table mode the Pathways table is the gene ↔ pathway list."
  - Include memberships for **all** genes of the Genes table; the filter applies at layout.
- **MSigDB mode** — the Pathways table is empty: `pathway_source = { kind: "msigdbr", release, msigdb_version?, text }`; sectors are added from search / the Pathway check list; memberships are fetched (`/pathways/genes`) for all Genes rows and merged (`mergeMemberships`: re-fetch keeps manual rows and removed marks). `Sector.full_name` is set from the search hit / match candidate name or `MembershipResponse.names`.
- **Switching**: typing the first row into an empty Pathways table switches to table mode (MSigDB sectors without a pathway in the table go — undo brings them back). Emptying the Pathways table switches to MSigDB mode with the previous release (or "current") and no sectors.
- **Copy into the Pathways table** (MSigDB mode, enabled when some sector has memberships): rows = for each sector in order, for each membership with `removed != true` (manual included), `[gene, full_name ?? readable(pathway)]`; each sector's `pathway` and `full_name` become that full name (label, colour, show, check_name kept); `pathway_source = { kind: "table", table_id: "t-pathways", release, msigdb_version, text: text || "Reactome via MSigDB <version>" }`. One undo step. Note shown: "Copied N gene ↔ pathway rows into the Pathways table. Edit them there."
- **Ring positions** = memberships (not removed) whose gene is kept by the filter and whose sector is shown; a gene in k shown pathways appears k times.
- Sector colours (palette "Circos"): `#E69F00 #332288 #117733 #882255 #DDCC77 #AA4499 #999933 #777777 #A6761D #6A3D9A #B15928 #33A02C`, then the Graphs palettes (no ribbon red / blue, no link teal). Light labels (luminance > 0.5) are drawn 38 % darker.
- **Pathway source text** (`pathway_source.text`): footer "Pathways: <text>."; "" = automatic: MSigDB mode "Reactome via MSigDB <version>", table mode **not stated** (no pathway sentence in the footer; the legend says "as listed in the Pathways table" and the panel notes "Add the pathway source …").
- Pathway check: a sector matches a `t-check` row by `check_name`, else `key(label)`, else `key(pathway)` (spelling-insensitive key + abbreviations, §4.3); `total` = Genes on panel, `same` = (n_genes == Modulated). The rail chip reads "Check 10 ✓" (green) or "Check 10 · here 12" (amber, tooltip "The Pathway check came from another tool's pathway annotations. Edit the gene ↔ pathway rows to match if you need to.").

### 2.6 Derived rings and link layers (`circosModel.syncDerived`)

`syncDerived(p) → p` is pure and idempotent (returns the same object when nothing changes) and is applied by the store to **every** `setProject` / `replaceProject` result, so tables, rings, links and sources never disagree. It:

1. Repairs the five fixed tables (ids, names, roles, gene/alias/second columns, fixed headers in order; rows padded/trimmed).
2. Parses the scores (§2.2).
3. **Ring 3 `k-log2fc`**: created if missing (label "log2 FC", heatmap, ring_height 0.07, diverging default scale, NA `#ECEFF1`, white borders, show, legend, na_label ""). Its columns are always `[{ table_id: "t-genes", column: "log2 FC", label: <kept or "log2 FC"> }]`.
4. **Ring 4 `k-scores`**: created if missing (label "Correlation with score (r)", heatmap). Columns = one per score in Genes column order: the existing column with `column === "<score> r"` is kept (label, p_max) else a new `{ table_id: "t-genes", column: "<score> r", label: "<score>", p_column: "<score> p", p_max: P }`, P = the p_max all existing columns share, else 0.05. `p_column` is always `"<score> p"`. `ring_height`: when it equals the automatic value for the old column count (0.04 if ≥ 3 columns else 0.07) it follows the new count; otherwise kept. `na_label`: when "" or equal to `naLabelFor(old columns)` it becomes `naLabelFor(new columns)` ("Not significant (p > 0.05) / not reported" with a p filter). With no scores the ring has no columns: the engine skips it; the Rings step says "Add a score to the Genes table to get this ring."
5. Any other track (only in hand-edited files) is dropped. Array order of the two rings is kept (user reorder); missing ones are appended in the order k-log2fc, k-scores.
6. **Links**: `l-shared` created if missing (`shared_gene`, direction `{ track_id: "k-log2fc", column_index: 0 }`, pairs all, `#C0392B` / `#2874A6`, alpha 0.45, ribbon, width 0.6, no maximum); its direction always points at k-log2fc. `l-coscore` created if missing (`co_association` on k-scores, columns "all", min_abs 0.5, same_sign false, between_sectors_only true, endpoint first, `#00796B`, alpha 0.8, line, width 2, at most 60); `track_id` always k-scores; a `columns` index list is remapped when scores are renamed / reordered / removed (indexes of removed scores dropped; empty list → "all"). `l-table` created the first time `t-links` has a row (`table`, `table_id: "t-links"`, `group_column: "Group"`, `#5D6D7E`, alpha 0.5, line, width 1); kept afterwards. Other layers (hand-edited files) are dropped. User styling of these layers is never touched.
7. Sets `pathway_source`, sectors and memberships for the mode (§2.5), `background`, `pathway_check`, `genes_table_id: "t-genes"`, and forces the filter columns (§2.4). `style.gene_order_by` on a score sub-ring follows its score by column title when scores are added, renamed or removed (as the co-score layer's columns do); its score removed, or pointing at a missing track/column → null.

### 2.7 Value tracks and links (engine; unchanged rules)

- Tracks: array order = rings outer → inner (Ring 3, 4); a track with k columns draws sub-rings n.1 … n.k outer → inner. Value of a position = the cell of its gene's row; missing / p > p_max → NA → `na_colour`. Scales: diverging = colorRamp2(c(−L, 0, L)), L = limit or `nice_limit(max |value| on the ring)` (labelled value: 3.07 → 3, 0.61 → 0.6, 3.7 → 4, 0.74 → 0.8); sequential `nice_range`; values beyond an end are drawn at the end colour and flagged `over_hi` / `over_lo` ("≥ 3" on the bar).
- Links: `shared_gene` (all pairs / chain; colour by the sign of the direction value), `co_association` (genes with |value| ≥ min_abs in the same column; same_sign; endpoint first/all; between_sectors_only; strength = min |v|), `table` (rows of t-links; both genes on the ring, else counted in a warning). **New**: with `group_column` and ≥ 1 non-empty group, each distinct group (first appearance) gets a colour — the layer colour first, then `LINK_COLUMN_COLOURS` without it and without the co-correlation teal `#00796B` — and its own legend entry (the group text); rows with an empty group use the layer colour and the layer legend. `max_links` keeps the strongest (co_association) or the first N; hard cap 2000 per layer with the existing warning. Ribbon layers first, line layers on top.
- Automatic legend texts (`legend_label` ""): "Shared gene, up in <group>" / "Shared gene, down in <group>", "Both genes |r| ≥ 0.5 with <score>" (one column used; " score" appended when the ring label says score and the column name does not) / "… with the same score", plus " (different pathways)" with between_sectors_only. `<group>` = `text.groups[0].name` when given (**new**), else the v1 fallback (a "<A> vs <B>" in the Genes table name or a ring label).

### 2.8 Ordering

Pathways: array order (clockwise from `start_deg`). Genes inside a pathway: `value` (by `gene_order_by`, default Ring 3; descending if `gene_order_desc`; NA last; ties by name), `name` (natural A→Z), `as_entered` (membership order).

### 2.9 Text, sizes, fonts

- `text.centre` tokens: `{genes}`, `{positions}`, `{pathways}`, `{release}` ("MSigDB 7.4"), **new** `{comparison}` = "<group 1> vs <group 2>" (both names given, else ""), `{samples}` = "<n1> vs <n2> samples" (both n given, else ""). After filling, a line that is empty (whitespace only) is left out. Unknown `{…}` printed as typed. Default centre (new / empty project): `{comparison}\n{samples}\n{genes} genes · {pathways} pathways`.
- `text.groups`: 0–2 entries `{ name, n }` (n integer 1–100000 or null). Text step: two rows (name, n).
- `text.fig_label`: legend-only (default "Fig. 1"), edited in the Figure text panel.
- `footer_auto`: the engine's one plain line, sentences joined for R by U+001F and wrapped balanced: "Rings (outside in): pathway, gene, <ring label without a trailing bracket>[ (<col 1>/<col 2>/…)]…. Genes <rule> (<kept> of <total>). Pathways: <pathway text>." — the gene rule now writes the fold change as **"|FC| ≥ <2^min_abs>"** for log2 filters too (≤ 3 significant digits; "|FC| ≥ 2"), then ", adj. p ≤ 0.01" (p word "adj. p" when the column title says adj / FDR / q). The pathway sentence is left out when the pathway text is "" in table mode. Example footer: "Rings (outside in): pathway, gene, log2 FC, Correlation with score (Score A/Score B/Score C/Total score). Genes |FC| ≥ 2, adj. p ≤ 0.01 (63 of 96). Pathways: Reactome via MSigDB 7.4."
- `ResolveResponse.caption` and `circos_layout._caption` are **removed**: the figure legend is written by the UI (§8). Short brackets keep no-break spaces in footer and legend (`keep_together`).
- `show_title` default false at the Journal size; the title still starts the generated legend.
- Style limits and defaults unchanged: width/height 4–30 in, dpi 72–1200, fonts 4–36 pt, gap 0.5–15°, start 0–360, sector ring 0.01–0.1, ring 0.01–0.2; fonts Arial (default), Helvetica, Times New Roman, Courier New. Journal: 7.1 × 5.9 in, title 9 / sector 7 / gene 6.5 / centre 8 / legend 6.5 / footer 6 pt, `scale_text` off; Poster / slide: 12 × 10 in, 16 / 9 / 9 / 11 / 10 / 9 pt, `scale_text` on. Older Journal files at 7.1 × 6.5 still count as Journal.

---

## 3. Input

### 3.1 Grid (`CircosGrid.tsx`, fixed-header mode)

Same look as the Graphs data grid (header row, row gutter, `<input>` cells, arrow / Enter / Tab, ⌘Z handled by the store). v2 changes:
- `fixedHeaders` (always on in v2): header cells are not editable; score headers (Genes) show a small menu button: **Rename score…**, **Remove score**. No add-column, no use-row-as-header, no column delete.
- One blank **new row** is always shown under the last row; typing or pasting into it appends rows.
- **Paste** (TSV from the clipboard via `splitPaste`) at the selected cell: fills right and down, adds rows as needed; cells beyond the last column are dropped with a note "N columns were not pasted: this table's columns are fixed (Add score… adds score columns)."; if the first pasted row equals the table's headers from that column on (trimmed, case-insensitive), it is skipped (pasting with headers just works). Paste is one undo step.
- Row selection + Delete removes rows. Up to 20 000 rows; virtual rows above 500.
- Hints under the grid (Genes): rows with an empty Gene ("N rows have no gene and are ignored"), duplicate genes, non-numbers in log2 FC / p-adj / r / p ("3 cells in “Score A r” are not numbers"), p outside 0–1.

### 3.2 Removed

The v1 Paste dialog, the Import dialog with "What is this table?" and free tables of any role are gone. `ImportDialog.tsx` and `PasteDialog.tsx` are deleted (replaced by `FillDialog.tsx`). Dropping a `.circos.json` on the Data step still opens it.

### 3.3 Fill from files… (secondary helper; writes INTO the fixed tables)

Dialog (`FillDialog.tsx`): drop / choose a file (.xlsx .xlsm .xls .csv .tsv .txt) → `POST /api/circos/import` (unchanged; every sheet has `grid` + `guess`) → per sheet: preview grid, **Put into** (Genes · Scores · Pathways · Pathway check · Panel genes · Links · Don't use), preselected from `guess.kind`: genes → Genes, blocked → Scores, gene_sets_long / gene_sets_wide → Pathways, pathway_check → Pathway check, background → Panel genes, links → Links, samples / plain → Don't use (note for samples: "Type the group sizes in the Text step."). Column pickers per target, prefilled from `guess.options` and title matching:

| Put into | pickers (FillRequest fields) | result |
|---|---|---|
| Genes | gene_column, alias_column (optional), fc_column + "This is a log2 fold change" / "a linear fold change" (fc_scale; preselected log2 when the title is one of `Log Fold Change, log2FoldChange, logFC, log2FC, log2 fold change`, linear for `Fold Change, FoldChange, FC`), p_column (optional; preselected `p-Adj, padj, FDR, adj.P.Val, p.adj, q-value, qvalue`) | new Genes rows: Gene, Other symbols, log2 FC (linear → log2: signed v<0 → −log2(−v); 0<v<1 → log2(v); v ≥ 1 → log2(v); written with 4 decimals), p-adj. **Score columns are carried over** from the current Genes table by normalised gene symbol (genes no longer present lose their scores). Confirm first when Genes has rows: "Replace the N genes in the Genes table? Score values are kept for genes that are still there." |
| Scores | layout blocked: gene_column, r_column, score_p_column (optional), score names per block (editable, default short names "ALPHA SCORE" → "Alpha"); layout flat: gene_column + one row per score (name, r column, p column) | score pairs added to the current Genes table (same name, ignoring case → replaced), values joined **alias-aware** (§2.3) onto the Genes rows; the first sheet row per gene wins (duplicates warned). Genes of the sheet not in the Genes table → warning "2 genes are not in the Genes table: NOTCH (NOTCH1?), XYZ1." (with `GeneIndex.suggest`). Needs a Genes table with rows ("Fill the Genes table first."). |
| Pathways | long: gene_column + pathway_column; wide: gene_column + mark columns (or gene_column "" = one column per pathway listing genes) | Pathways rows replace the table (confirm when it has rows); order: pathways in first appearance, rows in sheet order. |
| Pathway check | name_column, modulated_column, total_column **or** unaffected_column (total = unaffected + modulated) | rows Pathway, Genes on panel, Modulated (replace). |
| Panel genes | gene_column, filter_column + filter_values (optional, e.g. Category = Endogenous) | unique genes (replace). |
| Links | from_column, to_column, group_column (optional) | rows Gene 1, Gene 2, Group (replace). |

**Fill** → `POST /api/circos/fill` (§4.1) → the UI replaces that fixed table with `table` in one undo step (`source` = file, sheet, kind, time) and shows `summary` + `warnings` in the dialog. **Over the example** (`example: true`) every fill starts from empty tables (`circosModel.fillBase` = `clearTables`, keeping only the style), so no made-up score, Pathways row, sector or text mixes with the user's data: the Genes table sent to the engine has no scores and no rows, no "Replace …?" question is asked, and the dialog says "The example data (made up) are cleared first, so they don't mix with yours. You can undo this." (`circosModel.applyFill`; one undo step). Any fill clears `example`. The engine reuses `circos_import` (read_file, guess, number parsing, blocked/long/wide/check/background/links converters, `GeneIndex`).

---

## 4. Engine API

All routes in `python-sidecar/circos.py`. JSON in / out. Failures are HTTP 200 envelopes `{ ok:false, error:"<plain sentence>", code }`; unexpected exceptions → `internal` "Something went wrong (…)", never a traceback.

### 4.1 Routes

| Route | Body → result | Notes |
|---|---|---|
| `POST /api/circos/import` (multipart `file`) | `ImportFileResponse` | unchanged |
| `POST /api/circos/import/guess` | `GuessRequest` → `GuessResponse` | unchanged (no UI caller in v2; kept) |
| `POST /api/circos/import/convert` | `ConvertRequest` → `ConvertResponse` | unchanged (no UI caller in v2; kept for `fill`) |
| `POST /api/circos/fill` **new** | `FillRequest` → `FillResponse` | §3.3; fast; ≤ 10 MB |
| `GET /api/circos/software` **new** | `CircosSoftware` | §4.6 |
| `GET /api/circos/genesets/releases` | `ReleasesResponse` | label of 7.4.1 is now "Reactome · MSigDB 7.4 (2021)" (recommended stays true) |
| `POST /api/circos/genesets/prepare`, `GET …/status/{id}` | unchanged | `current` without msigdbr / msigdbrdata → `missing_package`, error "MSigDB's current release needs the R packages msigdbr and msigdbrdata." |
| `POST /api/circos/pathways/search`, `/match` | unchanged | |
| `POST /api/circos/pathways/genes` | `MembershipRequest` → `MembershipResponse` | **adds `names`** (readable name per found pathway) |
| `POST /api/circos/resolve` | `ResolveRequest` → `ResolveResponse` | §4.4 additions; no `caption` |
| `POST /api/circos/render` | `RenderRequest` → `RenderResponse` | unchanged |

### 4.2 Import and fill

Import unchanged (xlsx via pandas/openpyxl, csv/tsv sniffing, cells → text, limits 20 000 rows / 500 columns). `fill(req) → FillResponse` (pure, in `circos_import.py`, unit-tested) validates `target` and the column names against the header row (`bad_request` "The column “X” is not in this sheet."), converts with the existing converters and returns the complete fixed table with the exact fixed id / name / role / headers of §2.2. Scores: names cleaned (trim, ≤ 40 chars, " r"/" p" endings removed), de-duplicated ("Alpha (2)"), at most 12 scores in total ("Only 12 scores fit on the figure; the rest were left out."). Numbers are kept as the original text (never reformatted), except linear → log2 fold changes.

### 4.3 Gene sets (`circos_genesets.py`)

Unchanged mechanics (release table; archived releases read from the pinned `R/sysdata.rda` of the CRAN-archive msigdbr tarball — single-member extraction, pinned SHA-256, downloads by R, constant URLs, never installing the old package; `current` via installed msigdbr + msigdbrdata with `R_USER_CACHE_DIR` inside the app data dir; cache `<app_data_dir>/circos/genesets/reactome-<release>.tsv` + `.json`; key()/abbreviation matching — the abbreviation table maps a few short names some tools print to the long Reactome names, e.g. "TLR9 cascade", "TCA cycle", "ESCRT", kept in step with the TS port in `circosModel.pathwayKey`; search ranking; alias rule §2.3).

| id | label | msigdb | needs |
|---|---|---|---|
| `current` | "Reactome · MSigDB {ver} (installed)" | from data, e.g. 2026.2 | R + msigdbr + msigdbrdata (~50 MB first time) |
| `7.5.1` | "Reactome · MSigDB 7.5.1 (2022)" | 7.5.1 | R only (~6 MB) |
| `7.4.1` | "Reactome · MSigDB 7.4 (2021)" (recommended) | 7.4 | R only (~6 MB) |
| `7.2.1` | "Reactome · MSigDB 7.2 (2020)" | 7.2 | R only |
| `7.0.1` | "Reactome · MSigDB 7.0 (2019)" | 7.0 | R only |

Pinned SHA-256 of `R/sysdata.rda`: 7.0.1 `028150d46d3d07af77a3c43b1d0677e25ae1caa7a8f23555fd7ca539f8d28a9b`, 7.2.1 `d3cdf1c056989406a01802fcb82b10c003f6c819b2e98b2a611c2695114bf141`, 7.4.1 `e352a7e471bce0eb211bc9017198a7f35555680358b3c12baee82771a5e20e3e`, 7.5.1 `0782ced6bcddb50dbcc3c6052a25a0938b2e4e3fb7c06a149b9fd348980046b0`. The R read script (archive layouts 7.4.1/7.5.1 vs ≤ 7.2.1) and the `current` script are as implemented in `circos_genesets.py` (`R_READ_ARCHIVE`, `R_CURRENT`). Release notes in the UI must not claim which release matches a particular dataset; the 7.4 recommendation is "an older release some analysis tools still use".

### 4.4 Resolve (`circos_layout.py`)

`resolve(project) → ResolveResponse` (pure Python, also used by render): normalise / clamp; Genes → GeneIndex → filter; positions, ordering, `max_genes_per_sector`; track values and scales; links; sector summaries (`set_size` / `in_background` from the cache or the Pathways table collection; `check`); centre (tokens §2.9); footer. Errors `nothing_to_draw` / `too_many_genes` (> 300 positions) as before; warnings > 150 positions and gene font < 5 pt.

**Additions** (contract):
- `tracks[].ring` (3, 4 … for shown tracks with columns; null otherwise) and `tracks[].scale = { kind, lo, hi, over_lo, over_hi }` exactly as drawn (null when the ring has no values).
- `links[].legend` = the drawn legend entries `[{ label, colour }]`; `links[].text` = a noun phrase that reads after "<n> ribbons join " / "<n> lines join " (empty for hidden layers or 0 links):
  - shared_gene, automatic legend, direction set: "the same gene in two pathways, coloured by whether it is up or down in <group>" ("…whether it goes up or down" when there is no group); no direction: "the same gene in two pathways"; typed legend: the typed text.
  - co_association, automatic: "genes that both have |r| ≥ 0.5 with <column>[ score]" (one column used) or "genes that both have |r| ≥ 0.5 with the same score" ("|value|" / "in the same column" rules of `_co_auto`), typed legend: "<typed>[: <columns used, ≤ 6>]"; then " (" + "; ".join(notes) + ")" with notes "pairs in different pathways only" (between_sectors_only) and "a gene in several pathways is linked from its first one" (endpoint first and a linked gene sits in several shown pathways).
  - table, automatic: "the gene pairs listed in the Links table" + " (coloured by group: A, B)" when groups colour it; typed legend: the typed text.
- `group` (the group used in "up / down in …"), `pathway_text` (the pathway source as printed, §2.5).
- `info` (neutral notes that need no action, e.g. other symbols shared by more than one gene, §2.3; shown on the Figure tab as information, not as a warning) and `alias_rows` (`[{ gene, as, sector_id }]`: gene ↔ pathway rows that matched a gene on the ring only through one of its other symbols, §2.3).
- `caption` removed (`_caption` deleted; tests updated).
- Version-1 `pathway_source.caption` (no `text`): used as text after removing a leading "Pathways:" and a final ".".

**Expected for the bundled example** (`exampleData.json`, project built by `circosModel.exampleProject()` / `circos_e2e.py`): genes_total **96**, genes_kept **63**, genes_on_ring **58**, positions **77**; sectors in order Collagen formation 12, TGF-beta receptor signalling 8, IL-10 signalling 12, Toll-like receptor cascades 14, Interferon gamma signalling 9, Apoptosis 13, Cell cycle checkpoints 9; links l-shared **20** (18 shared genes; UBE2D1 in 3 pathways), l-coscore **24** (none dropped); Ring 3 scale ±4, Ring 4 scale ±0.8 (no over); centre "Treated vs control / 20 vs 20 samples / 58 genes · 7 pathways"; footer as in §2.9; no warnings. (Made-up data: these numbers describe the example only.)

### 4.5 Render (`circos_plot.py`)

Unchanged: resolve → R script (§5) → `r_bridge.run_r` → `{b64, mime, file_name}`; preview PNG at `res = preview_px / max(W, H)`; export pdf (cairo_pdf), svg (svglite), png / tiff (`.mpfig_dev`, tiff LZW); errors `r_failed` (+ `r_log`), `missing_package` (circlize), `no_r`, `timeout`; file name `<project name or "Circos plot">.<ext>`. Legend entries for table links with groups come from `layout.links[].legend_entries` (no R change beyond the existing per-entry drawing).

### 4.6 Software versions

`GET /api/circos/software` → `{ app, r, circlize, msigdbr, msigdbrdata }`: app = `config.APP_VERSION`; the rest from one Rscript probe (`getRversion()`, `packageVersion(...)` with `tryCatch` → null), values validated `^[0-9]+([.-][0-9]+){0,4}$`, else null. Cached per Rscript path once r and circlize are known (missing msigdbr does not prevent caching only if the cache is refreshed after an install: clear the cache entry when an install job for `circos-msigdbr` finishes, or simply re-probe msigdbr when it was null). Never an error envelope; never HTTP 500. Implemented in `circos.py` (does not import or change `graph.py`).

---

## 5. The R script

Unchanged from version 1, generated by `circos_plot.py` from a fixed template:
- **Escaping**: strings only via `_resc()` (NUL dropped, lone surrogates → U+FFFD, `\` `"` escaped, control and every non-ASCII character as `\uXXXX` / `\U{XXXXXX}`: the script is pure ASCII); numbers via `_r_num()`; colours only `^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$`; fonts from the allowlist; enums from fixed tables. Per-position data as literal vectors. Never an R variable named `bg`.
- **Preamble**: UTF-8 locale loop, `library(circlize)`. **Fonts** scaled with `scale_text`.
- **Page**: `layout()` with a legend column clamped to [1.4 in, min(4.5, 0.27 W)]; fit loop for the circle radius, pathway label wrapping (measured, balanced, lower-half line order reversed, "(n genes)" joined when it fits; narrow sectors numbered), gene labels at the inner edge of the gene ring with the largest font ≤ the maximum that fits, centre text on a white rounded box drawn last (shrunk to 0.45 × the inner radius, left out above 0.7 × with `CENTRE_WARNING`), fit / ring-number warnings (`@@FIT`, `@@RINGLAB:off`), ring numbers in the start gap.
- **Rings**: pathway arcs → gene names → value tracks (heatmap / bars / points) → links (ribbons, then lines) → centre text.
- **Legends** drawn by hand: Pathways block, Links block (one key per `legend_entries` item), one colour bar per track with evenly spaced ticks including both ends ("≥ x" for over), the p note ("only p ≤ 0.05"), the sub-ring list, the NA key right under its bar. Title / footer via `mtext`, footer wrapped between sentences (balanced).

---

## 6. Packaging and R packages

### 6.1 Manifests (`r_packages.py`)

```
"circos":         {"cran": ["circlize"], "bioc": []}                                   # the tool's gate
"circos-msigdbr": {"cran": ["msigdbr"], "bioc": [], "universe": ["msigdbrdata"]}      # on demand, MSigDB "current" only
UNIVERSE_REPOS = {"msigdbrdata": "https://igordot.r-universe.dev"}
OPTIONAL_TABS  = {"circos-msigdbr"}   # needed(tab) does NOT merge "common" for these
```
`needed(tab)` returns common + the tab's packages, except for tabs in `OPTIONAL_TABS` (only their own). So `GET /api/analysis/check-packages?tab=circos-msigdbr` checks exactly msigdbr + msigdbrdata and `POST /api/analysis/install-packages {tab:"circos-msigdbr"}` installs msigdbr from P3M/CRAN then msigdbrdata from r-universe (`LAS_EXTRA_REPOS`). `GET /api/analysis/packages?tab=…` likewise. Other tabs unchanged.

### 6.2 When packages are needed (UI)

| Situation | Needs | Behaviour |
|---|---|---|
| Opening the tool (example, own tables, any figure) | R + circlize (+ common) | `<RPackageGate tab="circos">` as today |
| Pathways table has rows (table mode) | nothing more | — |
| MSigDB archived release (7.5.1 / 7.4 / 7.2 / 7.0) | R only | first-time download job as before |
| MSigDB `current`, cache ready (`ReleaseInfo.ready`) | nothing more | search / match / genes read the cached TSV |
| MSigDB `current`, not ready | msigdbr + msigdbrdata | before `prepare("current")` the store calls `checkPackages("circos-msigdbr")`; if any is missing, the Pathways step shows an inline box: "MSigDB's current release needs two R packages: msigdbr and msigdbrdata (about 60 MB the first time)." **Install** (→ `installPackages("circos-msigdbr")`, progress from `installStatus`, then prepare) and **Use MSigDB 7.4 instead** (switches release). A `prepare` that still returns `missing_package` shows the same box. Install errors show the job's error + Try again. |

Store additions: `msigdbrPkgs: { state: "unknown" | "checking" | "missing" | "installing" | "ok" | "error"; missing: string[]; progress: number; error: string | null }`, `checkMsigdbrPackages()`, `installMsigdbrPackages()`; `ensureRelease("current")` checks first. The check result is cached for the session per release use (re-checked after an install).

### 6.3 Other packaging

Python modules unchanged (`circos.py`, `circos_import.py`, `circos_genesets.py`, `circos_layout.py`, `circos_plot.py`; already hidden imports in `release.yml` and `las-engine.spec`). No new Python dependencies. `exampleData.json` is bundled by Vite (JSON import).

---

## 7. Save / open, migration, draft, first open

- Project file = `CircosProject` JSON (`.circos.json`, UTF-8, `JSON.stringify(project, null, 1)`). **Save project…** via `saveDownload`. **Open project…** (and dropping a `.circos.json` on the Data step) → `migrateProject()` → confirm "Replace the current plot?" when the current project has data and is not the example.
- **Local draft**: `localStorage["las.circos.project"]` (debounced 1 s; skipped with a one-time notice above 4 MB), restored on open. **First open = no draft → `exampleProject()`** (and `example: true`). A draft that fails to migrate → the example + notice "The saved draft couldn't be read; the example is shown."
- **New…** asks: "Start with **Empty tables** or the **Example data**?" (+ Cancel; "Save first if you want to keep the current plot." when it has data). Empty = `emptyProject()` (five empty tables with headers, no scores, the default rings / layers, filter defaults, default text with the token centre, Journal style, `pathway_source` msigdbr current). Example = `exampleProject()`.
- **A user's own data stays private**: they open their `.circos.json` once; it becomes the draft; nothing of theirs is in the app or the repository.
- `migrateProject(raw) → { ok: true, project, repaired, note? } | { ok: false, error }` (UI, unit-tested). Accepts `format "las-circos"` with version 1 or 2 ("This file isn't a circos plot from this app." / newer version → "…saved by a newer version of the app. Update the app to open it."). Version 2: repair as before, then `syncDerived`. **Version 1 → 2** (best effort, then `syncDerived`):
  1. Genes (v1 `genes_table_id` table, else the first role-genes table): `Gene` ← gene_column (else first column); `Other symbols` ← alias_column; `log2 FC` ← the first column titled like `Log Fold Change / log2FoldChange / logFC / log2FC / log2 fold change`, else a linear `Fold Change / FoldChange / FC` column converted to log2 (§3.3 rule, 4 decimals), else the v1 filter's fold-change column (converted when its scale is linear); `p-adj` ← the v1 filter's p column, else the first `p-Adj / padj / FDR / adj.P.Val / p.adj / q-value / qvalue`.
  2. Scores: every column of every v1 track **except** the Ring-3 column (the one from step 1) becomes a score pair, in track then column order: name = the column's label (cleaned, de-duplicated), r ← the column, p ← its `p_column` (blank when none). Values from another table are joined onto the Genes rows by normalised symbol, primary then alias (ambiguous aliases ignored; same rule as §2.3 without the universe). At most 12.
  3. Filter: enabled / p max / max_genes_per_sector kept; linear `min_abs` m → log2(m); log2 kept.
  4. Pathways: v1 `pathway_source.kind == "table"` → `t-pathways` (table mode) holds **only the pathways that were v1 sectors**, with the gene ↔ pathway pairs the old figure used: the v1 membership rows of those sectors (removed pairs left out, manual pairs kept; gene = the gene-table symbol), in sector order; when the v1 file has no live membership rows (genes never fetched), the gene-set table's rows of the sectors' pathways instead (removed pairs left out). Sectors keep ids, labels, colours, show, check_name; a sector with no rows is dropped. Pathways of the gene-set table that were not sectors are left out and counted in the note ("… 38 pathways of the gene-set table that were not on the plot"). v1 msigdbr → `t-pathways` empty; sectors and memberships kept as is (MSigDB mode). `caption` → `text` (leading "Pathways:" and final "." removed).
  5. Pathway check (v1 `pathway_check` table): rows `[name, unaffected + modulated, modulated]` (blank when not numbers). Panel genes (v1 `background`): the unique genes of its column. Links: the first v1 `table` link layer's table → `[from, to, ""]`, the layer becomes `l-table` (style kept).
  6. Tracks: the v1 track that holds the Ring-3 column → `k-log2fc` (style kept: label, kind, ring_height, scale, na_colour, cell_border, show, show_legend, legend_title, na_label); the first other track with columns → `k-scores` (style kept). Layers: the first `shared_gene` → `l-shared`, the first `co_association` → `l-coscore` (column indexes remapped to the new score order where possible, else "all"), styles kept. `style.gene_order_by` remapped (or null).
  7. Text: kept; `fig_label` "Fig. 1"; `groups` from a "<A> vs <B>" in the v1 genes table name or the Ring-3 label (names; n null), n from a centre line "<n1> vs <n2> samples" when present.
  8. Anything else (other tables, tracks, layers) is dropped, and `note` = one line, e.g. "Opened a plot from an older version and moved it to the new tables. Left out: 2 tables (Samples, Notes), 1 ring." Shown as an info notice after Open.
- Not entangled with the Graphs file machinery.
- When the source is MSigDB `current` and the installed version differs from the saved one: "Made with MSigDB 2026.2; this computer has 2026.3. Fetch the genes again?" (unchanged).

---

## 8. Figure text panel (automatic legend and methods)

### 8.1 Panel (`canvas/CircosTextPanel.tsx`)

Same look and behaviour as the Graphs `FigureTextPanel`: beside the figure when the canvas is ≥ 640 px wide (300 px wide, 340 px from 900 px), stacked below otherwise; collapsible (collapsed: a 36 px strip "Legend & methods"), open/closed remembered in `localStorage["las.circos.textPanel"]` ("open" / "closed", default open); header "Legend & methods" with **Copy both**; a **Figure label** field (placeholder "Fig. 1"; `text.fig_label`, undoable, coalesced; legend-only, never redraws the figure); two read-only blocks **Figure legend** (word count, warning at ≥ `LEGEND_WORDS_SOFT` 250 words citing `LEGEND_WORDS_HARD` 300, exactly as Graphs) and **Methods** (word count), each with **Copy**; then **Check before use** notes (not copied). While a resolve is running the previous text stays, dimmed ("Updating…"); with a resolve error the blocks are empty and the error is the first note. The UI may `export` `CopyButton`, `TextBlock` and `copyText` from `graph/FigureTextPanel.tsx` and import `countWords`, `joinList`, `LEGEND_WORDS_SOFT`, `LEGEND_WORDS_HARD` from `graph/figureText.ts`; no other change to Graphs files and no change in Graphs behaviour.

Software versions: `getCircosSoftware()` (`src/api/circos.ts`, `GET /api/circos/software`) loaded once per session and retried on the next mount while r or circlize is null (same policy as Graphs' `loadSoftware`); app version from Tauri `getVersion()` when available, else the engine's `app`.

### 8.2 Text (`circosText.ts`, pure, unit-tested)

`buildCircosText({ project, resolve, software }) → { legend, methods, notes }`; never throws (errors → empty text + a note). `resolve` must be `ok`; otherwise `{ legend: "", methods: "", notes: [resolve?.error ?? "The text appears when the figure can be drawn."] }`. Numbers formatted with `fmtNum` (≤ 3 significant digits, trailing zeros dropped, U+2212 minus). Group names as typed. All sentences end with ".". Plain words: "fold change", "adjusted p", "correlation (r)", no jargon such as "DEG", "ideogram", "chord".

Definitions: `G` = genes_on_ring; `P` = shown sectors with n_genes > 0; `g1`, `g2` = `text.groups[0/1].name` (trimmed; comparison = "g1 vs g2" when both); ring 3 = the resolve ring of `k-log2fc`, ring 4 = of `k-scores` (each only when shown, with columns and a ring number); `scores` = labels of k-scores columns; `pmax` = the p_max shared by all k-scores columns (else none).

**Legend** (sentences in this order, each only when its condition holds):
1. Prefix `"<fig_label> | "` when `fig_label` (tidied like Graphs `figLabel`) is non-empty.
2. Title: `text.title` trimmed (`end()` adds a full stop), left out when empty, when it is the default "Circos plot", or when it is only the start of sentence 3 (case-insensitive, ending at a word boundary, trailing full stop ignored) — so a new project never reads "Circos plot. Circos plot of …" (`legendTitle`).
3. What: `Circos plot of {G} genes in {P} pathways` + (ring 3 ? `, with their change in {comparison}` (no comparison: `, with their fold change`) : "") + (ring 4 ? `{ring 3 ? " and" : ", with"} their correlation with {joinList(scores)}` : "") + ".".
4. Rings: `Rings, from the outside in: 1, pathways` + (show_gene_counts ? ` (number of genes in brackets)` : "") + `; 2, gene names` + (positions > G ? ` (a gene in several pathways is shown in each)` : "") + per shown ring in ring order:
   - k-log2fc: `; {n}, log2 fold change` + (comparison ? `, {comparison}` : "") + ` ({colours}colour scale {lo} to {hi}{over})` where colours = `blue, lower in {g1}; red, higher in {g1}; ` when the scale's low/high are the defaults `#2166AC` / `#B2182B` and g1 is set (`blue, lower; red, higher; ` without g1), else "" ; over = `, values beyond shown at the ends` when over_lo or over_hi.
   - k-scores: `; {n}.1–{n}.{k}, correlation (r) with {joinList(scores)}, outer to inner` (k = 1: `; {n}, correlation (r) with {score}`) + (pmax ? `, shown where p ≤ {pmax}` : "") + ` ({colours}colour scale {lo} to {hi}{over}{na})` with colours = `blue, negative; red, positive; ` for default colours, na = `; light grey, {na_label with a lower-case first letter}` when na_label is set and the NA colour is greyish (engine `_is_greyish` rule), `; blank, {…}` otherwise.
   - Label overrides: if the user changed a ring's label from its default ("log2 FC" / "log2 FC (…)" for Ring 3; "Correlation with score (r)" for Ring 4), the label (trimmed of a trailing bracket) replaces "log2 fold change"; for Ring 4 it replaces "correlation (r) with {scores}" by `{label} ({scores})`, e.g. `4.1–4.4, Pearson r with clinical score (Score A, …), outer to inner`.
   - ends with ".".
5. Links (shown layers with n > 0, layer order): `Links: ` + items joined by "; " + "." where item = `{n} {ribbon|ribbons|line|lines} {joins|join} {links[].text}`.
6. Genes: filter enabled → `Genes shown: fold change at least {2^min_abs} in either direction and adjusted p ≤ {max} ({kept} of {total} genes)` + (max_genes_per_sector ? `; at most {N} per pathway, the largest changes first` : "") + `; {G} of them are in the pathways shown.`; disabled → `{G} of the {total} genes are in the pathways shown.`
7. Pathways: `pathway_text` non-empty → `Pathways: {pathway_text}.`; else table mode → `Pathways and their genes as listed in the Pathways table.`
8. Check (Pathway check set, ≥ 1 shown non-empty sector with `check`): differences → `Gene counts differ from the Pathway check for {joinList(label + " (" + n_genes + " here, " + modulated + " in the check)")}.`; none → `Gene counts match the Pathway check.`
9. Full names: shown non-empty sectors whose `full_name` (table mode: `pathway`) differs from the label after `key()` (TS port of the engine's spelling-insensitive `key`, §4.3) → `Full pathway names: {label} = {full_name}; …`.
10. Samples (any n given): `Samples: {g1}, n = {n1}; {g2}, n = {n2}.` (a group without n is left out).

**Methods**:
1. Filter on: `Genes were included when the absolute fold change was at least {2^m} (|log2 FC| ≥ {m}) and the adjusted p value was at most {max} ({kept} of {total} genes).` (+ ` At most {N} genes per pathway were kept, those with the largest change first.`). Off: `All {total} genes of the table were included.`
2. Pathways — table mode: `Gene–pathway pairs were taken from {pathway_text || "a gene–pathway list"}; genes were matched to them by symbol or by one of their other symbols, and a gene in several pathways is shown in each.` (the text is for a paper, so it never names the app's Pathways table) MSigDB mode: `Pathway gene sets were Reactome sets from MSigDB {version}` + (current & software.msigdbr ? `, read with the R package msigdbr {v}` : archived ? ` (data of the R package msigdbr {release})` : "") + `. Genes were matched to the gene sets by symbol, and by their other symbols only when a gene's own symbol is in none of the sets` + (manual/removed rows in shown sectors ? `; {a} gene–pathway pairs were added and {r} removed by hand` : "") + `.`
3. Correlations (ring 4 shown and pmax): `Correlation coefficients (r) are shown only where p ≤ {pmax}.`
4. Links (shown layers with n > 0): shared gene → `Ribbons join the same gene in different pathways.` (Lines if style line); co_association → `{Lines|Ribbons} join genes that both have |r| ≥ {min_abs} with the same score` + (endpoint first ? `, one end per gene (in its first pathway)` : "") + (between_sectors_only ? `, and never within one pathway` : "") + (same_sign ? `, only when both r have the same sign` : "") + `.` (value symbol "r" when the ring label mentions r / correlation, else "value"); table → `{Lines|Ribbons} join the gene pairs listed in the Links table.`
5. Software: `The figure was drawn with Lab Analysis Suite{ app} in R{ r} with the circlize package{ circlize}.` (each version only when it matches `^[0-9][0-9A-Za-z.\-]*$`).

**Notes** (shown, never copied): `project.example` → "These are made-up example data. Replace them with yours before using this text."; missing software → "Software versions are not available yet."; table mode with empty pathway text → "Add where the pathways come from (Pathways step → Pathway source) so readers know."; Ring 3 shown and no comparison → "Name the two groups in the Text step so the legend can say what the fold change compares."; genes placed under another symbol (shown memberships with matched_as, and resolve `alias_rows` of shown sectors) → "N genes are in a pathway under another symbol: TGFB1 as CED, … . Check them in the Pathways table." (MSigDB mode: "… in the Gene ↔ pathway tab."; one gene: "Check it …"; at most 6 named, then "and more"); always last: "Cite R and circlize as your journal requires."

### 8.3 Exact sample (the bundled example, `fig_label` "Fig. 1", software `{ app: "0.2.29", r: "4.6.1", circlize: "0.4.18" }`)

Legend:

> Fig. 1 | Example with made-up data: pathways, genes, expression change and score correlations. Circos plot of 58 genes in 7 pathways, with their change in Treated vs control and their correlation with Score A, Score B, Score C and Total score. Rings, from the outside in: 1, pathways (number of genes in brackets); 2, gene names (a gene in several pathways is shown in each); 3, log2 fold change, Treated vs control (blue, lower in Treated; red, higher in Treated; colour scale −4 to 4); 4.1–4.4, correlation (r) with Score A, Score B, Score C and Total score, outer to inner, shown where p ≤ 0.05 (blue, negative; red, positive; colour scale −0.8 to 0.8; light grey, not significant (p > 0.05) / not reported). Links: 20 ribbons join the same gene in two pathways, coloured by whether it is up or down in Treated; 24 lines join genes that both have |r| ≥ 0.5 with the same score (pairs in different pathways only; a gene in several pathways is linked from its first one). Genes shown: fold change at least 2 in either direction and adjusted p ≤ 0.01 (63 of 96 genes); 58 of them are in the pathways shown. Pathways: Reactome via MSigDB 7.4. Full pathway names: TGF-beta receptor signalling = Signaling by TGF-beta Receptor Complex; IL-10 signalling = Interleukin-10 signaling. Samples: Treated, n = 20; control, n = 20.

Methods:

> Genes were included when the absolute fold change was at least 2 (|log2 FC| ≥ 1) and the adjusted p value was at most 0.01 (63 of 96 genes). Gene–pathway pairs were taken from Reactome via MSigDB 7.4; genes were matched to them by symbol or by one of their other symbols, and a gene in several pathways is shown in each. Correlation coefficients (r) are shown only where p ≤ 0.05. Ribbons join the same gene in different pathways. Lines join genes that both have |r| ≥ 0.5 with the same score, one end per gene (in its first pathway), and never within one pathway. The figure was drawn with Lab Analysis Suite 0.2.29 in R 4.6.1 with the circlize package 0.4.18.

Notes: "These are made-up example data. Replace them with yours before using this text." · "Cite R and circlize as your journal requires."

`circosText.test.ts` asserts these two strings exactly from a project built by `exampleProject()` and a hand-written `ResolveResponse` with the §4.4 numbers (no engine), plus cases for: no groups, filter off, MSigDB mode (current with msigdbr, archived), hidden rings, no scores, one score, Pathway check differences / match, table links with groups, typed legend texts, fig_label "", missing software, resolve error.

---

## 9. The bundled example

- **Data**: `TauriApp/src/components/circos/exampleData.json` (shape `CircosExample` in contract.ts), generated by the committed `TauriApp/scripts/make_circos_example.py` (stdlib only, seed 20261212):
  `python TauriApp/scripts/make_circos_example.py --reactome <app data>/circos/genesets/reactome-7.4.1.tsv --out TauriApp/src/components/circos/exampleData.json`
  The `--reactome` file is the engine's own cache for release 7.4.1 (prepare it once in the app or the dev engine). Same input + seed → byte-identical output. The file's `_about` says the data are made up.
- **Content**: 96 genes (`Gene`, `Other symbols` for some, e.g. CXCL8 "IL8", PTGS2 "COX2", `log2 FC`, `p-adj`) and 4 score pairs **Score A, Score B, Score C, Total score**; all values invented (fold changes from pathway themes, r from two invented gene programmes plus noise, p from r with n = 40 by the Fisher z approximation, "<0.001" below 0.001, about 20 % of r/p blank = not reported). 7 Reactome pathways (MSigDB 7.4 memberships, 111 Pathways rows, every Genes row that is in them): Collagen formation · Signaling by TGF-beta Receptor Complex (label "TGF-beta receptor signalling") · Interleukin-10 signaling ("IL-10 signalling") · Toll-like Receptor Cascades ("Toll-like receptor cascades") · Interferon gamma signaling ("Interferon gamma signalling") · Apoptosis · Cell Cycle Checkpoints ("Cell cycle checkpoints"). Groups Treated 20 vs control 20; centre `{comparison}` / `{samples}` / `{genes} genes · {pathways} pathways`; pathway source "Reactome via MSigDB 7.4"; Ring 3 label "log2 FC (treated vs control)", Ring 4 label "Correlation with score (r)"; title "Example with made-up data: pathways, genes, expression change and score correlations".
- **Checked numbers** (design run, today's engine): 63 of 96 pass; 58 genes, 77 positions; sectors 12 / 8 / 12 / 14 / 9 / 13 / 9; 18 genes in more than one pathway (UBE2D1 in 3) → 20 shared-gene links; genes on the ring with |r| ≥ 0.5: Score A 5, Score B 5, Score C 1, Total score 6 → 24 co-correlation links (cap 60 not reached); log2 FC range −3.885 … 3.832 (scale ±4), r range −0.723 … 0.74 (scale ±0.8). It renders at the Journal size without warnings.
- **`circosModel.exampleProject()`**: `emptyProject()` + Genes rows/headers from `genes` and `scores`, Pathways rows, `syncDerived`, then: sector labels from `sector_labels`, colours = the Circos palette in order, `pathway_source.text`, `text.title` / `groups` / `centre`, Ring 3 / Ring 4 labels, `name`, `example: true`. Pure; unit-tested (resulting tables, sectors, rings, layers, and `JSON.stringify` stable).
- `scripts/circos_e2e.py` builds the same project in Python from the JSON (it does not run TS; keep the two in step — a unit test compares the e2e script's `EXPECT` with §4.4).

---

## 10. File ownership (no overlap)

### DESIGNER (done in this change)
- `docs/design/circos-spec.md` (this file), `TauriApp/src/components/circos/contract.ts` (v2 types), `TauriApp/scripts/make_circos_example.py` (new) and its output `TauriApp/src/components/circos/exampleData.json` (new). After this change the generator belongs to ENGINE and the JSON to UI (regenerate only with the script; any change to either needs the designer).

### ENGINE
- `TauriApp/python-sidecar/circos.py` (routes `/fill`, `/software`; MembershipResponse `names`)
- `TauriApp/python-sidecar/circos_import.py` (`fill()`; scrub examples/comments)
- `TauriApp/python-sidecar/circos_genesets.py` (release labels / notes; `missing_package` message; membership names)
- `TauriApp/python-sidecar/circos_layout.py` (§2.5–2.9, §4.4: `text`, tokens, groups, check `total_column`, table-link groups, `|FC|` footer, resolve additions, `_caption` removed; scrub comments)
- `TauriApp/python-sidecar/circos_plot.py` (comment scrub only, unless table-link legend entries need it)
- `TauriApp/python-sidecar/r_packages.py` (§6.1)
- `TauriApp/python-sidecar/tests/test_circos_import.py`, `test_circos_genesets.py`, `test_circos_layout.py`, `test_circos_render.py`, `test_r_packages_universe.py`, new `test_circos_fill.py`, new `test_circos_software.py` (probe parsing with a fake Rscript output; no R needed)
- `TauriApp/scripts/circos_e2e.py` (rewrite, §9/§11), `TauriApp/scripts/make_circos_example.py` (owner from now on; no change expected)

### UI
- `TauriApp/src/components/circos/**` except contract.ts / exampleData.json: `CircosView.tsx`, `CircosGrid.tsx` (fixed-header mode), `FillDialog.tsx` (new), `ColourField.tsx`, `circosModel.ts` (fixed tables, `syncDerived`, `exampleProject`, `emptyProject` v2, `migrateProject` v1→v2, score add/rename/remove, copy-into-Pathways, key()), `circosText.ts` (new), `canvas/FigurePane.tsx`, `canvas/DataPane.tsx`, `canvas/MembershipPane.tsx`, `canvas/CircosTextPanel.tsx` (new), `rail/*` (DataStep, GenesStep, PathwaysStep, RingsStep, LinksStep, TextStep, LayoutStep, ExportFooter, bits), `__tests__/*` (circosModel, circosStore, paste, navOrder, fakeEngine, new circosText.test.ts, new syncDerived/migrate tests); **delete** `ImportDialog.tsx`, `PasteDialog.tsx`
- `TauriApp/src/store/circosStore.ts` (syncDerived on every set, first-open example, New choice, msigdbr package state, software)
- `TauriApp/src/api/circos.ts` (`fill`, `software`)
- `TauriApp/src/components/graph/FigureTextPanel.tsx` (**only** adding `export` to `CopyButton`, `TextBlock`, `copyText`; nothing else)

No other file is changed by either side. The INTEGRATOR owns everything else (release notes, the private real-data project file and its checks — kept outside the repository).

### Privacy scrub (part of each side's files)
Remove from code, comments, tests and UI text every study-specific example: study / group / score names from earlier versions, file names of earlier inputs, the earlier worked-example counts, the earlier "unmatched gene" example (use NOTCH → NOTCH1 / NOTCH2), the earlier list of false alias pairs, and the env-gated real-data test (`RealData`, `WORKED_EXAMPLE`, `LAS_CIRCOS_DATA`, `LAS_CIRCOS_RELEASE_TSV`, and the test that compares the e2e `EXPECT` with them). Synthetic replacements: groups "Treated" / "Control", scores "Alpha" / "Beta" / "Gamma" / "Total" (blocks "ALPHA SCORE" …). UI text says "Pathway check" (not a product name); the importer may still name file formats it recognises in its guess note. `git grep` for the earlier terms must find nothing in the tree (§11 item 20).

---

## 11. Acceptance checklist

1. The nav shows "Circos plot" under Graphs ("Special graphs"); ⌘7/8/9 still open Graphs / Plate Mapper / Figures; Graphs behaves exactly as before (its Figure text panel unchanged).
2. **First open** with no draft (clear `localStorage["las.circos.project"]`): the example is loaded and the figure draws with only R + circlize installed and the network off; banner "Example data (made up) — replace it with yours." with Clear tables / New…; × hides it.
3. The Data tab shows the five tables with exactly the headers of §2.2; fixed headers can't be renamed or deleted; there is no add-column / use-row-as-header.
4. Pasting a block copied from Excel into Genes fills cells and adds rows; a pasted header row matching the headers is skipped; columns beyond the table are dropped with the note; one ⌘Z undoes the paste; the figure updates.
5. **Add score…** "Score E" adds `Score E r` / `Score E p` and a fifth Ring-4 sub-ring (4.5); rename "Score E" → "Score X" renames both columns and the sub-ring; Remove removes both and the sub-ring; Ring 4's own styling (colours, height override, label) survives all three; invalid names are refused with one plain line.
6. Gene filter default |FC| ≥ 2 (min_abs 1) and p-adj ≤ 0.01; "63 of 96 genes pass." on the example; typing fold change 1.5 stores log2(1.5).
7. Example resolve numbers match §4.4 exactly (UI chips: 58 genes, 77 positions, 7 pathways, 44 links).
8. Pathways in table mode: sectors = table pathways in first-appearance order; reorder / hide / relabel / recolour persist while the pathway stays in the table; deleting all rows of a pathway removes its sector; the Gene ↔ pathway tab shows the Pathways grid.
9. Clearing the Pathways table switches to MSigDB mode; with release 7.4 (R only) search, add and Fetch genes work offline after the first download; **Copy into the Pathways table** produces editable rows, switches to table mode, keeps labels / colours, and sets Pathway source "Reactome via MSigDB 7.4".
10. MSigDB **current** with msigdbr / msigdbrdata missing shows the install box (not the tool gate); Install installs exactly msigdbr (P3M/CRAN) + msigdbrdata (r-universe) and then prepares; "Use MSigDB 7.4 instead" switches. The tool gate (`tab="circos"`) asks only for circlize (+ common).
11. Pathway source text: typed text appears in the footer ("Pathways: <text>.") and the legend; empty in table mode → no pathway sentence and the note.
12. Groups Treated 20 / control 20 + the token centre render "Treated vs control / 20 vs 20 samples / 58 genes · 7 pathways"; clearing the n values drops the samples line; link legend "Shared gene, up in Treated".
13. Ring 4 "Show r only where p ≤" changes every sub-ring's p_max, the NA key text and the figure.
14. Links table rows with two Group values produce one colour and legend entry per group; rows with genes not on the ring are counted in a warning.
15. **Figure text panel** beside the figure (stacked when narrow), collapsible (remembered), Copy / Copy both, word counts with the 250 / 300 words warning, Figure label field; with the example and the sample software versions the text equals §8.3 exactly; it updates when the filter, groups, pathways, scores or links change; the Text step has no caption box any more; the figure's footer is unchanged.
16. `GET /api/circos/software` returns versions (null when unknown) and never fails; the methods sentence leaves unknown versions out.
17. **Fill from files…**: a gene sheet (log2 or linear FC) fills Genes and keeps score values by gene; a blocked correlation sheet fills score pairs joined alias-aware with an unmatched-gene warning and suggestions; long and wide gene-set sheets fill Pathways; a gene set analysis export fills Pathway check (total = unaffected + modulated); a probe list with a Category filter fills Panel genes; a links sheet fills Links. All synthetic in tests.
18. **Save → New (Empty) → Open** gives the same project and figure; a **version-1** file (synthetic fixture in the tests: genes table + blocked values table + gene-set table + check + background + samples) opens with Genes / scores / Pathways / Pathway check / Panel genes filled per §7, rings and layers keep their styling, and a one-line note names what was left out; a non-circos JSON is refused; the draft survives a restart.
19. Exports PDF / SVG / PNG / TIFF as before; preview and export have the same layout; nothing clipped at the Journal size with the example.
20. **Privacy**: `git grep -n -i -E` for the earlier study terms (the integrator keeps the list outside the repository) finds nothing in the tree; no test, fixture, script or comment contains a user's data, counts or paths; the only data shipped is `exampleData.json`, marked made up.
21. Engine tests pass (`python -m pytest tests -q` from `python-sidecar/`, R render tests when R + circlize are present); UI `vitest` and `tsc --noEmit` pass; `python TauriApp/scripts/make_circos_example.py …` reproduces `exampleData.json` byte for byte from a 7.4.1 cache.
22. **API script** (integrator): `python TauriApp/scripts/circos_e2e.py --engine http://127.0.0.1:<port> --out <dir>` (stdlib only) reads `src/components/circos/exampleData.json`, builds the v2 example project, calls `/software`, `/resolve` (asserts §4.4), `/fill` (scores: the example's Score A/B written as a synthetic blocked sheet, filled into a copy of the Genes table without scores → same cells), `/render` preview PNG + export PDF / SVG / PNG / TIFF → `Example circos plot.*` + `Example circos plot.circos.json` in `--out` (openable in the UI).

---

## Appendix A — decisions the implementers must not change without the designer

- The five fixed tables, their ids, names, roles and exact headers; score pairs `<score> r` / `<score> p` in the Genes table; no free columns; derived rings `k-log2fc` / `k-scores` and layers `l-shared` / `l-coscore` / `l-table` with user styling preserved (`syncDerived` on every change).
- The engine contract stays generic (CircosTable roles, tracks by column title); the engine accepts v1 and v2 projects.
- Table mode whenever the Pathways table has a row; MSigDB mode otherwise; "Copy into the Pathways table".
- First open = the made-up example; a user's data only via their own `.circos.json` + the local draft. Nothing of a user's data in the repository, ever.
- Gene filter stored as log2 (|log2 FC| ≥ 1, p-adj ≤ 0.01), shown and printed as "|FC| ≥ 2".
- The figure legend and methods are written by the UI (`circosText.ts`) from the project + resolve; the engine supplies facts (`ring`, `scale`, `links[].legend/text`, `group`, `pathway_text`) and no caption.
- R packages: the tool needs circlize only; msigdbr + msigdbrdata (r-universe, not msigdbdf) only for MSigDB current, installed on demand via the `circos-msigdbr` manifest; archived releases read from pinned `R/sysdata.rda` (R only, never installing the old package).
- Alias rule of §2.3; base-graphics legends drawn by hand (no ComplexHeatmap); ASCII-only R source with `\u` escapes, UTF-8 locale preamble, Arial default; Journal default size.
- Contract in `contract.ts` (snake_case, saved as is); envelopes `{ok, error, code}`; project files independent of the Graphs file machinery; tool registered at the end of `TOOLS` as a child of Graphs.

---

## Change log

- **Version 1 (exp-0.2.28)**: the tool with file imports (gene table, blocked values, gene sets, pathway check, background, samples), MSigDB release choice, layout fit, hand-drawn legends, footer and a "Copy caption" box. Figure reviews 1–3 tuned print size (Journal default), centre text box, link styles and legends, colour-bar ticks and limits (`nice_limit`, over-ends), balanced wrapping, pathway label wrapping, ring numbers.
- **Version 2**: fixed-header tables instead of required file imports (Fill from files… as a helper), project version 2 with migration, derived rings and links from score pairs, Pathways table mode + Copy into the Pathways table, groups and centre tokens, bundled made-up example on first open, automatic figure legend + methods panel (engine caption removed, `/api/circos/software`), msigdbr / msigdbrdata on demand, privacy scrub of the repository.
