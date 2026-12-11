import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, MenuItem, Stack, Tab, Tabs,
  TextField, Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import { circosApi } from "../../api/circos";
import { FileDropZone } from "../shared/FileDropZone";
import { useCircosStore } from "../../store/circosStore";
import type { FillRequest, FillResponse, FillTarget, ImportKind, ImportSheet } from "./contract";
import {
  FC_NAMES, LOG2_NAMES, PADJ_NAMES, T_CHECK, T_GENES, T_LINKS, T_PANEL, T_PATHWAYS, applyFill, fillBase, filledRows, findColumn,
  genesTable, tableById,
} from "./circosModel";
import { CLIP_SELECTS } from "./rail/bits";

const ACCEPT = ".xlsx,.xlsm,.xls,.csv,.tsv,.txt";
const PREVIEW_ROWS = 40;

type Target = FillTarget | "none";
export const TARGET_LABELS: Record<Target, string> = {
  genes: "Genes", scores: "Scores (added to the Genes table)", pathways: "Pathways", pathway_check: "Pathway check",
  panel: "Panel genes", links: "Links", none: "Don't use",
};
const TARGET_TABLE: Record<FillTarget, string> = {
  genes: T_GENES, scores: T_GENES, pathways: T_PATHWAYS, pathway_check: T_CHECK, panel: T_PANEL, links: T_LINKS,
};

/** The table a guessed sheet kind goes into (spec §3.3). */
export function targetForKind(kind: ImportKind): Target {
  switch (kind) {
    case "genes": return "genes";
    case "blocked": return "scores";
    case "gene_sets_long": case "gene_sets_wide": return "pathways";
    case "pathway_check": return "pathway_check";
    case "background": return "panel";
    case "links": return "links";
    default: return "none";
  }
}

/** Column titles as the engine reads them (circos_import.table_from_grid): fully empty columns dropped,
 *  empty titles → "Column N", repeats (ignoring case) → "x (2)". */
export function sheetColumns(grid: string[][], h: number): string[] {
  if (!grid.length) return [];
  const g = grid.slice(Math.max(0, Math.min(h, grid.length - 1)));
  const width = g.reduce((w, r) => Math.max(w, r.length), 0);
  const keep: number[] = [];
  for (let j = 0; j < width; j++) if (g.some((r) => (r[j] ?? "").trim())) keep.push(j);
  const seen = new Set<string>();
  return keep.map((j, k) => {
    const base = (g[0][j] ?? "").trim().replace(/\n/g, " ") || `Column ${k + 1}`;
    let t = base;
    for (let n = 2; seen.has(t.toLowerCase()); n++) t = `${base} (${n})`;
    seen.add(t.toLowerCase());
    return t;
  });
}

const isBlockHeader = (r: string[]) => r.length >= 2 && !!(r[0] ?? "").trim() && !r.slice(1).some((c) => (c ?? "").trim());
/** "ALPHA SCORE" → "Alpha" (circos_import.short_block_name). */
export function shortBlockName(s: string): string {
  const t = s.trim().replace(/\s+score$/i, "").trim() || s.trim();
  return t.split(/\s+/).map((w) => w.slice(0, 1).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}
/** Block names (rows with only the first cell filled) below the header row. */
export function blockNames(grid: string[][], h: number): string[] {
  const out: string[] = [];
  for (const r of grid.slice(h + 1)) if (isBlockHeader(r)) { const n = r[0].trim(); if (!out.includes(n)) out.push(n); }
  return out;
}

/** The pickers' starting values for a sheet and a target (from the engine's guess and the column titles). */
export function initialRequest(sheet: ImportSheet, target: Target, h: number): Partial<FillRequest> {
  const cols = sheetColumns(sheet.grid, h);
  const o = sheet.guess.options;
  const has = (c: string | undefined) => (c && cols.includes(c) ? c : undefined);
  const find = (re: RegExp) => cols.find((c) => re.test(c));
  const gene = has(o.gene_column) ?? findColumn(cols, ["Gene", "Name", "Symbol", "Gene symbol", "Probe Name"]) ?? cols[0];
  switch (target) {
    case "genes": {
      const log2 = findColumn(cols, LOG2_NAMES);
      const lin = findColumn(cols, FC_NAMES);
      return {
        gene_column: gene, alias_column: has(o.alias_column) ?? findColumn(cols, ["Other symbols", "Alias", "Aliases", "Synonyms"]),
        fc_column: log2 ?? lin, fc_scale: log2 || !lin ? "log2" : "linear", p_column: findColumn(cols, PADJ_NAMES),
      };
    }
    case "scores": {
      const blocked = sheet.guess.kind === "blocked" || blockNames(sheet.grid, h).length >= 2;
      if (blocked) {
        const v = (o.block_value_columns ?? []).filter((c) => cols.includes(c));
        return {
          layout: "blocked", gene_column: gene,
          r_column: v[0] ?? find(/coef|corr|^r$|rho/i), score_p_column: v[1] ?? find(/p[- ._]?val|^p$/i),
          score_names: Object.fromEntries(blockNames(sheet.grid, h).map((b) => [b, shortBlockName(b)])),
        };
      }
      const pairs = cols.flatMap((c) => {
        const m = /^(.*\S)\s+r$/i.exec(c);
        if (!m) return [];
        const p = cols.find((x) => x.toLowerCase() === `${m[1]} p`.toLowerCase());
        return [{ name: m[1], r_column: c, ...(p ? { p_column: p } : {}) }];
      });
      return { layout: "flat", gene_column: gene, score_pairs: pairs };
    }
    case "pathways":
      if (sheet.guess.kind === "gene_sets_wide") {
        return { pathways_layout: "wide", gene_column: o.gene_column === "" ? "" : gene, mark_columns: (o.mark_columns ?? []).filter((c) => cols.includes(c)) };
      }
      return { pathways_layout: "long", gene_column: gene, pathway_column: has(o.pathway_column) ?? findColumn(cols, ["Pathway", "Gene set", "Gene Set", "gs_name"]) };
    case "pathway_check": {
      const total = findColumn(cols, ["Genes on panel", "Total", "Total genes"]);
      return {
        name_column: has(o.name_column) ?? findColumn(cols, ["Pathway", "Name", "Gene Set"]) ?? cols[0],
        modulated_column: has(o.modulated_column) ?? find(/modulated/i),
        ...(total ? { total_column: total } : { unaffected_column: has(o.unaffected_column) ?? find(/unaffected/i) }),
      };
    }
    case "panel":
      return { gene_column: gene, ...(has(o.filter_column) ? { filter_column: o.filter_column, filter_values: o.filter_values ?? [] } : {}) };
    case "links":
      return {
        from_column: has(o.from_column) ?? cols[0], to_column: has(o.to_column) ?? cols[1],
        ...(has(o.group_column_links) ? { group_column: o.group_column_links } : {}),
      };
    default:
      return {};
  }
}

/** The fields a target needs before Fill can run; "" = ready. */
export function missingField(target: Target, r: Partial<FillRequest>): string {
  switch (target) {
    case "genes": return !r.gene_column ? "the gene column" : !r.fc_column ? "the fold change column" : "";
    case "scores":
      if (!r.gene_column) return "the gene column";
      if (r.layout === "blocked") return r.r_column ? "" : "the r column";
      return r.score_pairs?.some((x) => x.name.trim() && x.r_column) ? "" : "at least one score";
    case "pathways":
      if (r.pathways_layout === "wide") return r.mark_columns?.length ? "" : "the pathway columns";
      return !r.gene_column ? "the gene column" : !r.pathway_column ? "the pathway column" : "";
    case "pathway_check":
      return !r.name_column ? "the pathway name column" : !r.modulated_column ? "the modulated column"
        : !r.total_column && !r.unaffected_column ? "the genes-on-panel or unaffected column" : "";
    case "panel": return r.gene_column ? "" : "the gene column";
    case "links": return r.from_column && r.to_column ? "" : "both gene columns";
    default: return "";
  }
}

function ColSelect({ label, value, columns, onChange, none }: {
  label: string; value: string | undefined; columns: string[]; onChange: (v: string | undefined) => void; none?: string;
}) {
  const v = value !== undefined && columns.includes(value) ? value : "";
  return (
    <TextField select size="small" label={label} value={v} sx={{ minWidth: 190 }} slotProps={{ select: { displayEmpty: none !== undefined }, inputLabel: { shrink: true } }}
      onChange={(e) => onChange(e.target.value || undefined)}>
      {none !== undefined && <MenuItem value=""><em>{none}</em></MenuItem>}
      {columns.map((c) => <MenuItem key={c} value={c}>{c}</MenuItem>)}
    </TextField>
  );
}

interface Source { file: string; sheets: ImportSheet[] }

/** "Fill from files…" (spec §3.3): a file sheet → one of the fixed tables, through the engine's /fill. */
export function FillDialog() {
  const fill = useCircosStore((s) => s.fill);
  const setFill = useCircosStore((s) => s.setFill);
  const project = useCircosStore((s) => s.project);
  const setP = useCircosStore((s) => s.setProject);
  const [queue, setQueue] = useState<File[]>([]);
  const [source, setSource] = useState<Source | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [sheetIx, setSheetIx] = useState(0);
  const [target, setTarget] = useState<Target>("none");
  const [h, setH] = useState(0);
  const [req, setReq] = useState<Partial<FillRequest>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FillResponse | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const opened = useRef(false);

  // Opening: start with the dropped files (if any).
  useEffect(() => {
    if (fill && !opened.current) {
      opened.current = true;
      setSource(null); setReadError(null); setResult(null); setConfirm(null);
      setQueue(fill.files);
    }
    if (!fill) opened.current = false;
  }, [fill]);

  // Read the next file of the queue.
  useEffect(() => {
    if (!queue.length || reading) return;
    const f = queue[0];
    setReading(true);
    setReadError(null);
    void circosApi().importFile(f).then((res) => {
      setReading(false);
      setQueue((q) => q.slice(1));
      if (!res.ok || !res.sheets?.length) { setReadError(`${f.name}: ${res.error ?? "No table found in this file."}`); return; }
      setSource({ file: res.file || f.name, sheets: res.sheets });
      setSheetIx(0);
    });
  }, [queue, reading]);

  const sheet = source?.sheets[sheetIx] ?? null;
  // A new sheet: start from the engine's guess.
  useEffect(() => {
    if (!sheet) return;
    const t = targetForKind(sheet.guess.kind);
    const hh = sheet.guess.options.header_row ?? 0;
    setTarget(t); setH(hh); setReq(initialRequest(sheet, t, hh)); setResult(null); setConfirm(null);
  }, [sheet]);

  const columns = useMemo(() => (sheet ? sheetColumns(sheet.grid, h) : []), [sheet, h]);
  const set = (patch: Partial<FillRequest>) => { setReq((r) => ({ ...r, ...patch })); setResult(null); };
  const changeTarget = (t: Target) => { setTarget(t); if (sheet) setReq(initialRequest(sheet, t, h)); setResult(null); setConfirm(null); };
  const changeHeader = (r: number) => { setH(r); if (sheet) setReq(initialRequest(sheet, target, r)); setResult(null); };

  // The example is cleared before a fill (applyFill): questions and the Genes table sent are about that.
  const base = useMemo(() => fillBase(project), [project]);
  const g = genesTable(base);
  const genesRows = filledRows(g);
  const close = () => setFill(null);
  const missing = missingField(target, req);
  const needsGenes = target === "scores" && genesRows === 0;

  const run = async (asked = false) => {
    if (!sheet || !source || target === "none" || missing || !g) return;
    const tableId = TARGET_TABLE[target];
    const current = tableById(base, tableId);
    if (!asked && target !== "scores" && filledRows(current) > 0) {
      setConfirm(target === "genes"
        ? `Replace the ${genesRows} genes in the Genes table? Score values are kept for genes that are still there.`
        : `Replace the ${filledRows(current)} rows of the ${current?.name ?? ""} table?`);
      return;
    }
    setConfirm(null);
    setBusy(true);
    const body: FillRequest = {
      ...req, target, grid: sheet.grid, header_row: h, genes: g, file: source.file, sheet: sheet.name,
      ...(target === "scores" && req.layout === "flat" ? { score_pairs: (req.score_pairs ?? []).filter((x) => x.name.trim() && x.r_column) } : {}),
    };
    const res = await circosApi().fill(body);
    setBusy(false);
    setResult(res);
    if (!res.ok || !res.table) return;
    const table = res.table;
    setP((q) => applyFill(q, { ...table, id: tableId }));
  };

  const pickers = (() => {
    switch (target) {
      case "genes":
        return (<>
          <ColSelect label="Gene symbol" value={req.gene_column} columns={columns} onChange={(v) => set({ gene_column: v })} />
          <ColSelect label="Other symbols" none="None" value={req.alias_column} columns={columns} onChange={(v) => set({ alias_column: v })} />
          <ColSelect label="Fold change" value={req.fc_column} columns={columns} onChange={(v) => set({ fc_column: v })} />
          <TextField select size="small" label="The fold change is" value={req.fc_scale ?? "log2"} sx={{ minWidth: 190 }}
            onChange={(e) => set({ fc_scale: e.target.value as "log2" | "linear" })}>
            <MenuItem value="log2">a log2 fold change</MenuItem>
            <MenuItem value="linear">a linear fold change</MenuItem>
          </TextField>
          <ColSelect label="Adjusted p" none="None" value={req.p_column} columns={columns} onChange={(v) => set({ p_column: v })} />
        </>);
      case "scores":
        return (<>
          <TextField select size="small" label="Layout" value={req.layout ?? "blocked"} sx={{ minWidth: 190 }}
            onChange={(e) => { const lay = e.target.value as "blocked" | "flat"; if (sheet) setReq({ ...initialRequest({ ...sheet, guess: { ...sheet.guess, kind: lay === "blocked" ? "blocked" : "plain" } }, "scores", h), layout: lay }); }}>
            <MenuItem value="blocked">One block per score</MenuItem>
            <MenuItem value="flat">One row per gene, score columns</MenuItem>
          </TextField>
          <ColSelect label="Gene symbol" value={req.gene_column} columns={columns} onChange={(v) => set({ gene_column: v })} />
          {(req.layout ?? "blocked") === "blocked" ? (<>
            <ColSelect label="Correlation (r)" value={req.r_column} columns={columns} onChange={(v) => set({ r_column: v })} />
            <ColSelect label="p value" none="None" value={req.score_p_column} columns={columns} onChange={(v) => set({ score_p_column: v })} />
            {Object.keys(req.score_names ?? {}).length > 0 && (
              <Box sx={{ width: "100%" }}>
                <Typography variant="caption" color="text.secondary">Score names (one per block)</Typography>
                <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mt: 0.5 }}>
                  {Object.entries(req.score_names ?? {}).map(([block, nm]) => (
                    <TextField key={block} size="small" label={block} value={nm} sx={{ width: 180 }}
                      onChange={(e) => set({ score_names: { ...req.score_names, [block]: e.target.value } })} />
                  ))}
                </Stack>
              </Box>
            )}
          </>) : (
            <Box sx={{ width: "100%" }}>
              <Typography variant="caption" color="text.secondary">Scores</Typography>
              <Stack spacing={0.75} sx={{ mt: 0.5 }}>
                {(req.score_pairs ?? []).map((sp, i) => (
                  <Stack key={i} direction="row" spacing={1} alignItems="center">
                    <TextField size="small" label="Score name" value={sp.name} sx={{ width: 170 }}
                      onChange={(e) => set({ score_pairs: (req.score_pairs ?? []).map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                    <ColSelect label="r" value={sp.r_column} columns={columns}
                      onChange={(v) => set({ score_pairs: (req.score_pairs ?? []).map((x, j) => (j === i ? { ...x, r_column: v ?? "" } : x)) })} />
                    <ColSelect label="p" none="None" value={sp.p_column} columns={columns}
                      onChange={(v) => set({ score_pairs: (req.score_pairs ?? []).map((x, j) => (j === i ? { ...x, p_column: v } : x)) })} />
                    <IconButton size="small" aria-label="Remove this score" onClick={() => set({ score_pairs: (req.score_pairs ?? []).filter((_, j) => j !== i) })}>
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </Stack>
                ))}
                <Button size="small" startIcon={<AddIcon />} sx={{ alignSelf: "flex-start" }}
                  onClick={() => set({ score_pairs: [...(req.score_pairs ?? []), { name: "", r_column: "" }] })}>Score</Button>
              </Stack>
            </Box>
          )}
        </>);
      case "pathways":
        return (<>
          <TextField select size="small" label="Layout" value={req.pathways_layout ?? "long"} sx={{ minWidth: 190 }}
            onChange={(e) => set({ pathways_layout: e.target.value as "long" | "wide" })}>
            <MenuItem value="long">One row per gene and pathway</MenuItem>
            <MenuItem value="wide">One column per pathway</MenuItem>
          </TextField>
          {(req.pathways_layout ?? "long") === "long" ? (<>
            <ColSelect label="Gene symbol" value={req.gene_column} columns={columns} onChange={(v) => set({ gene_column: v })} />
            <ColSelect label="Pathway" value={req.pathway_column} columns={columns} onChange={(v) => set({ pathway_column: v })} />
          </>) : (<>
            <ColSelect label="Gene symbol" none="None – each column lists genes" value={req.gene_column} columns={columns}
              onChange={(v) => set({ gene_column: v ?? "" })} />
            <Box sx={{ width: "100%" }}>
              <Typography variant="caption" color="text.secondary">Pathway columns</Typography>
              <Stack direction="row" useFlexGap flexWrap="wrap" spacing={0.5} sx={{ mt: 0.5 }}>
                {columns.filter((c) => c !== req.gene_column).map((c) => {
                  const on = (req.mark_columns ?? []).includes(c);
                  return <Chip key={c} size="small" label={c} variant={on ? "filled" : "outlined"} color={on ? "primary" : "default"}
                    onClick={() => set({ mark_columns: on ? (req.mark_columns ?? []).filter((x) => x !== c) : [...(req.mark_columns ?? []), c] })} />;
                })}
              </Stack>
            </Box>
          </>)}
        </>);
      case "pathway_check":
        return (<>
          <ColSelect label="Pathway name" value={req.name_column} columns={columns} onChange={(v) => set({ name_column: v })} />
          <ColSelect label="Modulated genes" value={req.modulated_column} columns={columns} onChange={(v) => set({ modulated_column: v })} />
          <ColSelect label="Genes on panel (total)" none="None" value={req.total_column} columns={columns}
            onChange={(v) => set({ total_column: v, ...(v ? { unaffected_column: undefined } : {}) })} />
          {!req.total_column && (
            <ColSelect label="Unaffected genes" none="None" value={req.unaffected_column} columns={columns} onChange={(v) => set({ unaffected_column: v })} />
          )}
        </>);
      case "panel": {
        const fc = req.filter_column ? columns.indexOf(req.filter_column) : -1;
        const values = fc < 0 || !sheet ? [] : [...new Set(sheet.grid.slice(h + 1).map((r) => (r[fc] ?? "").trim()).filter(Boolean))].slice(0, 30);
        return (<>
          <ColSelect label="Gene symbol" value={req.gene_column} columns={columns} onChange={(v) => set({ gene_column: v })} />
          <ColSelect label="Keep only rows where" none="All rows" value={req.filter_column} columns={columns}
            onChange={(v) => set({ filter_column: v, filter_values: [] })} />
          {req.filter_column && (
            <Stack direction="row" useFlexGap flexWrap="wrap" spacing={0.5} sx={{ width: "100%" }}>
              {values.map((v) => {
                const on = (req.filter_values ?? []).includes(v);
                return <Chip key={v} size="small" label={v} color={on ? "primary" : "default"} variant={on ? "filled" : "outlined"}
                  onClick={() => set({ filter_values: on ? (req.filter_values ?? []).filter((x) => x !== v) : [...(req.filter_values ?? []), v] })} />;
              })}
            </Stack>
          )}
        </>);
      }
      case "links":
        return (<>
          <ColSelect label="Gene 1" value={req.from_column} columns={columns} onChange={(v) => set({ from_column: v })} />
          <ColSelect label="Gene 2" value={req.to_column} columns={columns} onChange={(v) => set({ to_column: v })} />
          <ColSelect label="Group (colour)" none="None" value={req.group_column} columns={columns} onChange={(v) => set({ group_column: v })} />
        </>);
      default:
        return (
          <Typography variant="body2" color="text.secondary">
            {sheet?.guess.kind === "samples" ? "This looks like a sample list. Type the group sizes in the Text step." : "This sheet is not used."}
          </Typography>
        );
    }
  })();

  const grid = sheet?.grid ?? [];
  const nShow = Math.min(grid.length, PREVIEW_ROWS);
  const width = grid.reduce((w, r) => Math.max(w, r.length), 0);
  const done = !!result?.ok;

  return (
    <Dialog open={!!fill} onClose={(_, reason) => { if (reason !== "backdropClick") close(); }} maxWidth="lg" fullWidth sx={CLIP_SELECTS}>
      <DialogTitle sx={{ pb: 1 }}>Fill from files{source ? ` — ${source.file}` : "…"}</DialogTitle>
      <DialogContent dividers sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
        <Typography variant="body2" color="text.secondary">
          Puts the data of a file into one of the tables (Genes, scores, Pathways, …). You can also type or paste into the tables directly.
        </Typography>
        <FileDropZone accept={ACCEPT} multiple={false} onFiles={(fs) => { setSource(null); setResult(null); setQueue(fs.slice(0, 1)); }}
          title={source ? "Choose another file" : "Drop a file here or click to choose"} hint="Excel (.xlsx, .xls) or CSV / TSV" />
        {reading && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={14} /><Typography variant="body2">Reading…</Typography></Stack>}
        {readError && <Alert severity="error">{readError}</Alert>}
        {source && source.sheets.length > 1 && (
          <Tabs value={sheetIx} onChange={(_, v) => setSheetIx(v)} variant="scrollable" sx={{ minHeight: 36 }}>
            {source.sheets.map((s, i) => <Tab key={i} value={i} label={s.name} sx={{ minHeight: 36, textTransform: "none" }} />)}
          </Tabs>
        )}
        {sheet && (<>
          <Typography variant="body2" color="text.secondary">
            {sheet.guess.note}{sheet.truncated ? " Only the first 20 000 rows / 500 columns were read." : ""}
          </Typography>
          <Box sx={{
            maxHeight: 220, overflow: "auto", border: 1, borderColor: "divider", borderRadius: 1,
            "& table": { borderCollapse: "collapse", fontSize: 12 },
            "& td": { px: 0.75, py: 0.25, borderRight: "1px solid #3a3a3c", borderBottom: "1px solid #3a3a3c", whiteSpace: "nowrap", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" },
            "& td.num": { color: "text.secondary", textAlign: "right", cursor: "pointer", bgcolor: "#2c2c2e", position: "sticky", left: 0 },
            "& tr.head td": { fontWeight: 700, bgcolor: "#26303c" },
            "& tr.above td:not(.num)": { color: "text.disabled" },
          }}>
            <table>
              <tbody>
                {grid.slice(0, nShow).map((row, r) => (
                  <tr key={r} className={r === h ? "head" : r < h ? "above" : undefined}>
                    <td className="num" title="Use this row as the column titles" onClick={() => changeHeader(r)}>{r + 1}</td>
                    {Array.from({ length: width }, (_, c) => <td key={c} title={row[c] ?? ""}>{row[c] ?? ""}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </Box>
          <Typography variant="caption" color="text.secondary">
            {sheet.n_rows} rows × {sheet.n_cols} columns. Row {h + 1} has the column titles (click a row number to change it).
          </Typography>
          <Stack direction="row" spacing={1.5} useFlexGap flexWrap="wrap" alignItems="flex-start">
            <TextField select size="small" label="Put into" value={target} sx={{ minWidth: 260 }} onChange={(e) => changeTarget(e.target.value as Target)}>
              {(Object.keys(TARGET_LABELS) as Target[]).map((t) => <MenuItem key={t} value={t}>{TARGET_LABELS[t]}</MenuItem>)}
            </TextField>
            {pickers}
          </Stack>
          {project.example && target !== "none" && !result?.ok && (
            <Alert severity="info">The example data (made up) are cleared first, so they don't mix with yours. You can undo this.</Alert>
          )}
          {needsGenes && <Alert severity="info">Fill the Genes table first: score values are matched to its genes.</Alert>}
          {confirm && (
            <Alert severity="warning" action={<>
              <Button color="inherit" size="small" onClick={() => void run(true)}>Replace</Button>
              <Button color="inherit" size="small" onClick={() => setConfirm(null)}>Cancel</Button>
            </>}>{confirm} You can undo this.</Alert>
          )}
          {result && !result.ok && <Alert severity="error">{result.error ?? "The table couldn't be filled."}</Alert>}
          {result?.ok && (
            <Stack spacing={0.75}>
              <Alert severity="success">Filled the {target === "scores" ? "Genes" : TARGET_LABELS[target as FillTarget]} table. {result.summary}</Alert>
              {result.warnings.map((w) => <Alert key={w} severity="warning">{w}</Alert>)}
            </Stack>
          )}
        </>)}
      </DialogContent>
      <DialogActions>
        {missing && target !== "none" && sheet && <Typography variant="caption" color="text.secondary" sx={{ mr: "auto", pl: 1 }}>Choose {missing}.</Typography>}
        <Button onClick={close}>{done ? "Done" : "Cancel"}</Button>
        <Button variant="contained" disabled={!sheet || target === "none" || !!missing || busy || needsGenes || done}
          startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined} onClick={() => void run()}>
          Fill
        </Button>
      </DialogActions>
    </Dialog>
  );
}
