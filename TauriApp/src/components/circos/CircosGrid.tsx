import { memo, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent } from "react";
import { Box, Button, IconButton, Stack, Tooltip, Typography } from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import type { CircosTable } from "./contract";
import { MAX_ROWS, T_GENES, deleteRows, parseScores, pasteFixed, setCell, splitPaste } from "./circosModel";

const GUTTER = 46;
const ROW_H = 27;
const VIRTUAL_FROM = 500;
const WINDOW = 100;
const COL_W = 120;

const Row = memo(function Row({ r, row, nCols, selected, onCell, onRowClick, readOnly, isNew }: {
  r: number; row: string[] | undefined; nCols: number; selected: boolean; readOnly?: boolean; isNew?: boolean;
  onCell: (r: number, c: number, v: string) => void;
  onRowClick: (r: number, shift: boolean) => void;
}) {
  const cells = [];
  for (let c = 0; c < nCols; c++) {
    cells.push(
      <td key={c}>
        <input data-gr={r} data-gc={c} value={row?.[c] ?? ""} readOnly={readOnly} aria-label={`Row ${r + 1}, column ${c + 1}`}
          placeholder={isNew && c === 0 ? "New row" : undefined}
          onChange={(e) => onCell(r, c, e.target.value)} style={{ width: COL_W - 8 }} />
      </td>,
    );
  }
  return (
    <tr className={selected ? "sel" : isNew ? "new" : undefined}>
      <td className="gutter">
        {isNew ? <span className="rownum-new">+</span> : (
          <button type="button" className="rownum" aria-pressed={selected} aria-label={`Select row ${r + 1}`}
            onClick={(e) => onRowClick(r, e.shiftKey)}>{r + 1}</button>
        )}
      </td>
      {cells}
    </tr>
  );
});

/** Spreadsheet grid for one of the circos tool's fixed tables (spec §3.1): the headers are fixed (score
 *  headers of the Genes table have a menu: rename / remove), there is always one blank new row under the
 *  last one, a block pasted from Excel fills cells right and down and adds rows, rows can be selected and
 *  deleted. Large tables render only the rows in view. */
export function CircosGrid({
  table, onChange, onUndo, onRedo, onNote, onScoreMenu, maxHeight, readOnly,
}: {
  table: CircosTable;
  onChange: (fn: (t: CircosTable) => CircosTable, coalesce?: string) => void;
  onUndo: () => boolean;
  onRedo: () => boolean;
  onNote?: (text: string) => void;
  /** Genes table: the menu of a score header (rename / remove). */
  onScoreMenu?: (score: string, anchor: HTMLElement) => void;
  maxHeight: string;
  readOnly?: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);
  const nRows = table.rows.length;
  const nCols = table.columns.length;
  const total = readOnly ? nRows : nRows + 1; // + the blank new row

  useEffect(() => { setSel(new Set()); setAnchor(null); }, [table.id]);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    setViewH(el.clientHeight || 600);
  }, [maxHeight]);

  // Score headers: "<name> r" → name (the r column carries the menu; the p column says so too).
  const scoreAt = new Map<number, string>();
  if (table.id === T_GENES) {
    for (const s of parseScores(table.columns).scores) {
      scoreAt.set(table.columns.indexOf(`${s} r`), s);
      scoreAt.set(table.columns.indexOf(`${s} p`), s);
    }
  }

  const virtual = total > VIRTUAL_FROM;
  const first = virtual ? Math.max(0, Math.floor(scrollTop / ROW_H) - 20) : 0;
  const last = virtual ? Math.min(total, first + Math.max(WINDOW, Math.ceil(viewH / ROW_H) + 40)) : total;

  const onCell = useRef((r: number, c: number, v: string) => { void r; void c; void v; });
  onCell.current = (r, c, v) => onChange((t) => setCell(t, r, c, v), `cell:${table.id}:${r}:${c}`);
  const cellCb = useRef((r: number, c: number, v: string) => onCell.current(r, c, v)).current;

  const rowClick = useRef((r: number, shift: boolean) => { void r; void shift; });
  rowClick.current = (r, shift) => {
    if (shift && anchor !== null) {
      const lo = Math.min(anchor, r), hi = Math.max(anchor, r);
      const s = new Set<number>();
      for (let i = lo; i <= hi; i++) s.add(i);
      setSel(s);
      return;
    }
    setAnchor(r);
    setSel((s) => {
      const n = new Set(s);
      if (n.has(r)) n.delete(r); else n.add(r);
      return n;
    });
  };
  const rowCb = useRef((r: number, shift: boolean) => rowClick.current(r, shift)).current;

  const focusAt = (r: number, c: number) => {
    const root = boxRef.current;
    if (!root || c < 0 || c >= nCols || r < 0 || r >= total) return false;
    const el = root.querySelector<HTMLInputElement>(`input[data-gr="${r}"][data-gc="${c}"]`);
    if (el) { el.focus(); el.select(); return true; }
    // Outside the rendered window: scroll there, then focus.
    root.scrollTop = Math.max(0, r * ROW_H - root.clientHeight / 2);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const e2 = root.querySelector<HTMLInputElement>(`input[data-gr="${r}"][data-gc="${c}"]`);
      e2?.focus();
      e2?.select();
    }));
    return true;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLInputElement;
    if (el.tagName !== "INPUT" || el.dataset.gr === undefined) return;
    const r = Number(el.dataset.gr), c = Number(el.dataset.gc);
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && e.key.toLowerCase() === "z") {
      if (e.shiftKey ? onRedo() : onUndo()) e.preventDefault();
      return;
    }
    if (mod || e.altKey) return;
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
    let moved = false;
    switch (e.key) {
      case "Enter": moved = focusAt(e.shiftKey ? r - 1 : r + 1, c); break;
      case "Tab": moved = focusAt(r, e.shiftKey ? c - 1 : c + 1); break;
      case "ArrowUp": moved = focusAt(r - 1, c); break;
      case "ArrowDown": moved = focusAt(r + 1, c); break;
      case "ArrowLeft": if (atStart) moved = focusAt(r, c - 1); break;
      case "ArrowRight": if (atEnd) moved = focusAt(r, c + 1); break;
      default: return;
    }
    if (moved) e.preventDefault();
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLInputElement;
    if (el.tagName !== "INPUT" || el.dataset.gr === undefined || readOnly) return;
    const text = e.clipboardData.getData("text/plain");
    if (!/[\t\n]/.test(text)) return; // one value pastes normally
    e.preventDefault();
    const grid = splitPaste(text);
    const r = Number(el.dataset.gr), c = Number(el.dataset.gc);
    const res = pasteFixed(table, r, c, grid);
    if (res.cells) onChange(() => res.table);
    const parts = [`Pasted ${res.cells} cell${res.cells === 1 ? "" : "s"}.`];
    if (res.skippedHeader) parts.push("The header row was left out.");
    if (res.droppedCols) {
      parts.push(`${res.droppedCols} column${res.droppedCols === 1 ? " was" : "s were"} not pasted: this table's columns are fixed${table.id === T_GENES ? " (Add score… adds score columns)" : ""}.`);
    }
    if (res.clipped) parts.push(`Rows after ${MAX_ROWS} were cut off.`);
    onNote?.(parts.join(" "));
  };

  const rows = [];
  for (let r = first; r < last; r++) {
    rows.push(<Row key={r} r={r} row={table.rows[r]} nCols={nCols} selected={sel.has(r)} onCell={cellCb} onRowClick={rowCb}
      readOnly={readOnly} isNew={r === nRows} />);
  }
  const nSel = sel.size;

  return (
    <Stack spacing={1} sx={{ minHeight: 0, minWidth: 0 }}>
      <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
        <Button size="small" color="error" startIcon={<DeleteOutlineIcon />} disabled={readOnly || !nSel}
          onClick={() => { const s = new Set(sel); onChange((t) => deleteRows(t, s)); setSel(new Set()); }}>
          {nSel > 1 ? `Delete ${nSel} rows` : "Delete row"}
        </Button>
        <Box sx={{ flexGrow: 1 }} />
        <Typography variant="caption" color="text.secondary">
          {nRows} row{nRows === 1 ? "" : "s"} · type, or paste a block copied from Excel · click row numbers to select (Shift for a range)
        </Typography>
      </Stack>
      <Box
        ref={boxRef}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onScroll={virtual ? (e) => setScrollTop((e.target as HTMLDivElement).scrollTop) : undefined}
        sx={{
          overflow: "auto", maxHeight, border: 1, borderColor: "divider", borderRadius: 1, alignSelf: "flex-start", maxWidth: "100%",
          "& table": { borderCollapse: "separate", borderSpacing: 0, fontSize: 12 },
          "& td, & th": { p: 0, borderRight: "1px solid #3a3a3c", borderBottom: "1px solid #3a3a3c", bgcolor: "#1f1f21" },
          "& thead th": { position: "sticky", top: 0, zIndex: 2, bgcolor: "#2c2c2e", height: 34, px: 0.75, fontWeight: 600, textAlign: "left" },
          "& .gutter": { position: "sticky", left: 0, zIndex: 1, width: GUTTER, minWidth: GUTTER, bgcolor: "#2c2c2e", textAlign: "center" },
          "& thead .gutter": { zIndex: 3 },
          "& tr.sel td": { bgcolor: "#26303c" },
          "& tr.new td": { bgcolor: "#1a1a1c" },
          "& input": {
            height: 26, boxSizing: "border-box", px: 0.75, border: "1px solid transparent", outline: "none",
            bgcolor: "transparent", color: "text.primary", font: "inherit", fontVariantNumeric: "tabular-nums",
          },
          "& input::placeholder": { color: "text.disabled", opacity: 1 },
          "& input:focus": { borderColor: "primary.main", bgcolor: "#2a3442" },
          "& .rownum": {
            width: "100%", height: 26, border: 0, bgcolor: "transparent", color: "text.secondary", font: "inherit",
            fontSize: 11, cursor: "pointer", "&:hover": { color: "text.primary", bgcolor: "action.hover" },
          },
          "& .rownum-new": { color: "text.disabled", fontSize: 12 },
          "& tr.sel .rownum": { color: "primary.main", fontWeight: 700 },
        }}
      >
        <table>
          <thead>
            <tr>
              <th className="gutter" />
              {table.columns.map((title, c) => {
                const score = scoreAt.get(c);
                return (
                  <th key={c} style={{ minWidth: COL_W }} data-gc={c} title={score ? `Score “${score}”` : "This column's title is fixed."}>
                    <Stack direction="row" alignItems="center" spacing={0.25}>
                      <Box component="span" sx={{ flexGrow: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</Box>
                      {score && onScoreMenu && !readOnly && title.endsWith(" r") && (
                        <Tooltip title={`Rename or remove the score “${score}”`}>
                          <IconButton size="small" aria-label={`Options for score ${score}`} sx={{ p: 0.25 }}
                            onClick={(e: MouseEvent<HTMLButtonElement>) => onScoreMenu(score, e.currentTarget)}>
                            <MoreVertIcon sx={{ fontSize: 15 }} />
                          </IconButton>
                        </Tooltip>
                      )}
                    </Stack>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {virtual && first > 0 && <tr style={{ height: first * ROW_H }}><td colSpan={nCols + 1} /></tr>}
            {rows}
            {virtual && last < total && <tr style={{ height: (total - last) * ROW_H }}><td colSpan={nCols + 1} /></tr>}
          </tbody>
        </table>
      </Box>
    </Stack>
  );
}
