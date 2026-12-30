import { memo, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import {
  Alert, Autocomplete, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton,
  Stack, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import UndoIcon from "@mui/icons-material/Undo";
import {
  editQpcrWells, getQpcrTable, type QpcrRunUpdateResult, type QpcrTable, type QpcrTableRow,
} from "../../api/client";
import {
  EDIT_FIELDS, sortRows, type RowOrder, countInvalid, countUnsaved, differsFromFile, draftChanges, fileText, isBlock, isInvalid, isUnsaved,
  shownText, withCell, withFileValues, withPasted, withReplaced, type Draft, type EditField,
} from "./runEdits";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Edited cells (the value differs from the file) are amber; a cell typed in
// and not saved yet also has a blue underline; a cell that can't be saved is red.
const EDITED_BG = "rgba(255, 179, 0, 0.16)";
const EDITED_BORDER = "rgba(255, 179, 0, 0.55)";

interface CellProps {
  row: QpcrTableRow; f: EditField; ri: number; ci: number; text: string; file: string;
  edited: boolean; unsaved: boolean; invalid: boolean; valueWord: string; readOnly: boolean;
  onChange: (row: QpcrTableRow, f: EditField, text: string) => void;
}

const Cell = memo(function Cell({ row, f, ri, ci, text, file, edited, unsaved, invalid, valueWord, readOnly, onChange }: CellProps) {
  const label = f === "cp" ? valueWord : f === "sample" ? "Sample" : "Gene";
  const tip = invalid ? (f === "cp" ? `Not a ${valueWord} value (a number from 0 to 100, or empty for undetermined)` : "A name can't be empty")
    : edited ? `In the file: ${file === "" ? (f === "cp" ? "undetermined" : "(empty)") : file}${unsaved ? " · not saved yet" : ""}`
      : "";
  return (
    <td className={invalid ? "invalid" : edited ? "edited" : undefined}>
      <Tooltip title={tip} placement="top" disableInteractive enterDelay={300}>
        <input
          data-er={ri} data-ec={ci}
          className={unsaved ? "unsaved" : undefined}
          aria-label={`${label}, well ${row.well ?? row.key}`}
          aria-invalid={invalid || undefined}
          value={text}
          readOnly={readOnly}
          placeholder={f === "cp" ? "Undet." : undefined}
          spellCheck={false}
          onChange={(e) => onChange(row, f, e.target.value)}
          style={{ textAlign: f === "cp" ? "right" : "left", width: f === "cp" ? 84 : f === "sample" ? 200 : 140 }}
        />
      </Tooltip>
    </td>
  );
});

/** Correct a run's sample names, gene names and values well by well, like a
 *  spreadsheet. Edits are kept apart from the file's values: every edited
 *  cell is highlighted (hover shows what the file said) and can be put back.
 *  The change applies to the run itself, so every experiment that uses it. */
export function QpcrRunEditor({ runId, open, usedBy, onClose, onSaved }: {
  runId: number | null; open: boolean;
  /** Names of the experiments that use this run (shown so the user knows what a change affects). */
  usedBy: string[];
  onClose: () => void;
  onSaved: (res: QpcrRunUpdateResult) => void;
}) {
  const [table, setTable] = useState<QpcrTable | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Draft>({});
  const [filter, setFilter] = useState("");
  const [onlyEdited, setOnlyEdited] = useState(false);
  const [order, setOrder] = useState<RowOrder>("sample");
  /** The wells listed under "Edited": taken when the list is shown, so a row
   *  doesn't vanish while it is being typed in. */
  const [editedKeys, setEditedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmClose, setConfirmClose] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [rField, setRField] = useState<"sample" | "gene">("sample");
  const [rFrom, setRFrom] = useState<string | null>(null);
  const [rTo, setRTo] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  /** The run id the table was loaded for (a save gives the run a new id). */
  const loadedFor = useRef<number | null>(null);

  const load = async (id: number) => {
    setLoadErr(null);
    try {
      const t = await getQpcrTable(id);
      loadedFor.current = id;
      setTable(t);
    } catch (e) {
      setLoadErr(errMsg(e));
    }
  };

  useEffect(() => {
    if (!open || runId === null) return;
    if (loadedFor.current === runId && table) return;
    setTable(null); setDraft({}); setFilter(""); setOnlyEdited(false); setSaveErr(null); setNote(null); setConfirmClose(false);
    setRFrom(null); setRTo("");
    void load(runId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, runId]);

  const rows = table?.rows ?? [];
  const vw = table?.run.value_label ?? "Ct";
  const q = filter.trim().toLowerCase();
  // Filtered on the saved values (not what is being typed), so a row stays put while it is edited.
  // Sorted the same way: by sample, then gene, so a sample's replicates of a gene sit together.
  const shown = useMemo(() => sortRows(rows, order).filter((r) => {
    if (onlyEdited && !editedKeys.has(r.key)) return false;
    if (!q) return true;
    return [r.well ?? r.key, r.sample, r.gene].some((t) => t.toLowerCase().includes(q));
  }), [rows, order, q, onlyEdited, editedKeys]);
  const showEdited = (on: boolean) => {
    if (on) setEditedKeys(new Set(rows.filter((r) => EDIT_FIELDS.some((f) => differsFromFile(draft, r, f))).map((r) => r.key)));
    setOnlyEdited(on);
  };

  const nUnsaved = countUnsaved(draft, rows);
  const nInvalid = countInvalid(draft, rows);
  const nEdited = rows.filter((r) => EDIT_FIELDS.some((f) => differsFromFile(draft, r, f))).length;
  const editedShown = shown.filter((r) => EDIT_FIELDS.some((f) => differsFromFile(draft, r, f)));

  const onChange = (row: QpcrTableRow, f: EditField, text: string) => setDraft((d) => withCell(d, row, f, text));

  const names = (field: "sample" | "gene") => [...new Set(rows.map((r) => shownText(draft, r, field).trim()))].sort((a, b) => a.localeCompare(b));

  const applyReplace = () => {
    if (saving || !rFrom || !rTo.trim() || rTo.trim() === rFrom) return;
    const n = rows.filter((r) => shownText(draft, r, rField).trim() === rFrom).length;
    setDraft((d) => withReplaced(d, rows, rField, rFrom, rTo.trim()));
    setNote(`${rField === "sample" ? "Sample" : "Gene"} “${rFrom}” → “${rTo.trim()}” in ${n} well${n !== 1 ? "s" : ""} — save to keep it.`);
    setRFrom(null); setRTo("");
  };

  const save = async () => {
    if (!table) return;
    const changes = draftChanges(draft, rows);
    if (!changes.length) return;
    setSaving(true);
    setSaveErr(null);
    try {
      const res = await editQpcrWells(table.run.id, changes);
      loadedFor.current = res.run_id;   // the parent now passes the new id: don't start over
      onSaved(res);
      setDraft({});
      setNote(`Saved ${changes.length} well${changes.length !== 1 ? "s" : ""}. Re-run the analysis to see the change.`);
      await load(res.run_id);
      if (onlyEdited) setOnlyEdited(false);
    } catch (e) {
      setSaveErr(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  const close = () => {
    if (saving) return;   // wait for the save (its result reopens the table)
    if (nUnsaved && !confirmClose) { setConfirmClose(true); return; }
    setConfirmClose(false);
    onClose();
  };

  // ── keyboard + paste, like the Graphs data table ─────────────────────────
  const focusAt = (r: number, c: number) => {
    const el = boxRef.current?.querySelector<HTMLInputElement>(`input[data-er="${r}"][data-ec="${c}"]`);
    if (!el) return false;
    el.focus(); el.select();
    return true;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLInputElement;
    if (el.tagName !== "INPUT" || el.dataset.er === undefined) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const r = Number(el.dataset.er), c = Number(el.dataset.ec);
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
    let moved = false;
    switch (e.key) {
      case "Enter": moved = focusAt(e.shiftKey ? r - 1 : r + 1, c); break;
      case "ArrowUp": moved = focusAt(r - 1, c); break;
      case "ArrowDown": moved = focusAt(r + 1, c); break;
      case "ArrowLeft": if (atStart) moved = focusAt(r, c - 1); break;
      case "ArrowRight": if (atEnd) moved = focusAt(r, c + 1); break;
      case "Escape": {
        // Escape puts the cell back to what is saved (a second Escape closes).
        const row = shown[r], f = EDIT_FIELDS[c];
        if (!saving && row && f && draft[row.key]?.[f] !== undefined) {
          e.preventDefault(); e.stopPropagation();
          setDraft((d) => withCell(d, row, f, shownText({}, row, f)));
        }
        return;
      }
      default: return;
    }
    if (moved) e.preventDefault();
  };
  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLInputElement;
    if (el.tagName !== "INPUT" || el.dataset.er === undefined) return;
    if (saving) { e.preventDefault(); return; }
    const text = e.clipboardData.getData("text/plain");
    if (!isBlock(text)) return;
    e.preventDefault();
    const res = withPasted(draft, shown, Number(el.dataset.er), Number(el.dataset.ec), text);
    setDraft(res.draft);
    setNote(`Pasted ${res.cells} cell${res.cells !== 1 ? "s" : ""} into the rows as listed (${order === "well" ? "plate order" : "by sample, then gene"}) — check them, then save.`);
  };

  const colTitle: Record<EditField, string> = { sample: "Sample", gene: "Gene", cp: vw };

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="md" PaperProps={{ sx: { height: "88vh" } }}>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.5, pr: 1 }}>
        <Box sx={{ minWidth: 0, flexGrow: 1 }}>
          <Typography variant="h6" noWrap component="div">Edit values · {table?.run.name ?? "…"}</Typography>
          <Typography variant="caption" color="text.secondary" component="div">
            Correct sample names, gene names and {vw} values well by well. The file's values are kept: edited cells are
            highlighted (hover to see the original) and can be put back any time.
            {usedBy.length > 1 ? ` This run is in ${usedBy.length} experiments (${usedBy.join(", ")}); edits change it in all of them.`
              : usedBy.length === 1 ? ` Edits change this run everywhere it is used, including “${usedBy[0]}”.` : ""}
          </Typography>
        </Box>
        <IconButton aria-label="Close" onClick={close} disabled={saving}><CloseIcon /></IconButton>
      </DialogTitle>
      <DialogContent dividers sx={{ display: "flex", flexDirection: "column", gap: 1.25, minHeight: 0 }}>
        {loadErr && <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => runId !== null && void load(runId)}>Retry</Button>}>{loadErr}</Alert>}
        {!table && !loadErr && <Stack alignItems="center" sx={{ py: 6 }}><CircularProgress size={22} /></Stack>}
        {table && (
          <>
            <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
              <TextField size="small" placeholder="Find a well, sample or gene" value={filter} onChange={(e) => setFilter(e.target.value)} sx={{ width: 240 }} />
              <ToggleButtonGroup size="small" exclusive value={onlyEdited ? "edited" : "all"} onChange={(_, v) => v && showEdited(v === "edited")}>
                <ToggleButton value="all" sx={{ px: 1.25, textTransform: "none" }}>All {rows.length} wells</ToggleButton>
                <ToggleButton value="edited" sx={{ px: 1.25, textTransform: "none" }} disabled={!nEdited && !onlyEdited}>Edited ({nEdited})</ToggleButton>
              </ToggleButtonGroup>
              <ToggleButtonGroup size="small" exclusive value={order} onChange={(_, v) => v && setOrder(v)} aria-label="Order of the wells">
                <ToggleButton value="sample" sx={{ px: 1.25, textTransform: "none" }}
                  title="By sample, then gene, then well: a sample's replicates of a gene sit together">Sample › gene</ToggleButton>
                <ToggleButton value="well" sx={{ px: 1.25, textTransform: "none" }}
                  title="In plate order, as the file lists the wells">Plate order</ToggleButton>
              </ToggleButtonGroup>
              <Box sx={{ flexGrow: 1 }} />
              <Tooltip title={editedShown.length ? "Show the file's values in every edited well listed (then save)" : ""}>
                <span>
                  <Button size="small" startIcon={<UndoIcon />} disabled={!editedShown.length || saving}
                    onClick={() => setDraft((d) => withFileValues(d, editedShown))}>
                    Put back {q || onlyEdited ? "listed" : "all"} edits
                  </Button>
                </span>
              </Tooltip>
            </Stack>
            <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap
              sx={{ p: 1, borderRadius: 1, bgcolor: "action.hover" }}>
              <Typography variant="body2" sx={{ mr: 0.5 }}>Rename in every well:</Typography>
              <ToggleButtonGroup size="small" exclusive value={rField} onChange={(_, v) => { if (v) { setRField(v); setRFrom(null); } }}>
                <ToggleButton value="sample" sx={{ px: 1, textTransform: "none" }}>Sample</ToggleButton>
                <ToggleButton value="gene" sx={{ px: 1, textTransform: "none" }}>Gene</ToggleButton>
              </ToggleButtonGroup>
              <Autocomplete size="small" options={names(rField)} value={rFrom} onChange={(_, v) => setRFrom(v)} sx={{ width: 200 }}
                renderInput={(p) => <TextField {...p} placeholder={rField === "sample" ? "Sample now" : "Gene now"} />} />
              <Typography variant="body2">→</Typography>
              <Autocomplete size="small" freeSolo options={names(rField).filter((n) => n !== rFrom)} inputValue={rTo}
                onInputChange={(_, v) => setRTo(v)} sx={{ width: 200 }}
                renderInput={(p) => <TextField {...p} placeholder="New name"
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyReplace(); } }} />} />
              <Button size="small" variant="outlined" disabled={saving || !rFrom || !rTo.trim() || rTo.trim() === rFrom} onClick={applyReplace}>Apply</Button>
            </Stack>
            {note && <Alert severity="info" onClose={() => setNote(null)} sx={{ py: 0 }}>{note}</Alert>}
            <Box ref={boxRef} onKeyDown={onKeyDown} onPaste={onPaste}
              sx={{
                flexGrow: 1, minHeight: 0, overflow: "auto", border: 1, borderColor: "divider", borderRadius: 1,
                "& table": { borderCollapse: "separate", borderSpacing: 0, fontSize: 12.5 },
                "& td, & th": { p: 0, borderRight: "1px solid #3a3a3c", borderBottom: "1px solid #3a3a3c", bgcolor: "#1f1f21" },
                "& thead th": { position: "sticky", top: 0, zIndex: 2, bgcolor: "#2c2c2e", height: 30, px: 1, fontWeight: 500, textAlign: "left" },
                "& td.well": { px: 1, color: "text.secondary", fontVariantNumeric: "tabular-nums", minWidth: 52 },
                "& td.edited": { bgcolor: EDITED_BG, boxShadow: `inset 0 0 0 1px ${EDITED_BORDER}` },
                "& td.invalid": { boxShadow: "inset 0 0 0 1px #ff453a" },
                "& tr.omitted td": { opacity: 0.55 },
                "& input": {
                  height: 28, boxSizing: "border-box", px: 0.75, border: "1px solid transparent", outline: "none",
                  bgcolor: "transparent", color: "text.primary", font: "inherit", fontVariantNumeric: "tabular-nums",
                },
                "& input.unsaved": { borderBottomColor: "#64a8ff", fontStyle: "italic" },
                "& input:focus": { borderColor: "primary.main", bgcolor: "#2a3442" },
                "& input::placeholder": { color: "#6e6e73" },
              }}>
              <table>
                <thead>
                  <tr>
                    <th>Well</th>
                    {EDIT_FIELDS.map((f) => <th key={f}>{colTitle[f]}</th>)}
                    <th style={{ width: 44 }} />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r, ri) => {
                    const changed = EDIT_FIELDS.some((f) => differsFromFile(draft, r, f));
                    return (
                      <tr key={r.key} className={r.omitted ? "omitted" : undefined}>
                        <td className="well">
                          {r.well ?? r.key}
                          {r.omitted && <Typography component="span" variant="caption" color="text.disabled" sx={{ ml: 0.5 }}>omitted</Typography>}
                        </td>
                        {EDIT_FIELDS.map((f, ci) => (
                          <Cell key={f} row={r} f={f} ri={ri} ci={ci} text={shownText(draft, r, f)} file={fileText(r, f)}
                            edited={differsFromFile(draft, r, f)} unsaved={isUnsaved(draft, r, f)} invalid={isInvalid(draft, r, f)}
                            valueWord={vw} readOnly={saving} onChange={onChange} />
                        ))}
                        <td style={{ textAlign: "center" }}>
                          {changed && (
                            <Tooltip title="Put this well back as the file has it">
                              <IconButton size="small" disabled={saving} aria-label={`Put well ${r.well ?? r.key} back as the file has it`}
                                onClick={() => setDraft((d) => withFileValues(d, [r]))} sx={{ p: 0.4 }}>
                                <UndoIcon sx={{ fontSize: 16 }} />
                              </IconButton>
                            </Tooltip>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!shown.length && (
                <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
                  {onlyEdited ? "No edited wells." : `No wells match “${filter.trim()}”.`}
                </Typography>
              )}
            </Box>
            <Typography variant="caption" color="text.secondary">
              Enter / arrow keys move between cells; paste a block copied from a spreadsheet (Sample, Gene, {vw} columns) into a
              cell to fill the rows from there, in the order listed (use Plate order for a sheet laid out by well); Esc undoes a cell. Leave a {vw} cell empty for undetermined. Omitted wells stay omitted.
            </Typography>
          </>
        )}
        {saveErr && <Alert severity="error" onClose={() => setSaveErr(null)}>{saveErr}</Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3 }}>
        <Typography variant="body2" color={nInvalid ? "error" : "text.secondary"} sx={{ flexGrow: 1 }}>
          {confirmClose ? `Close without saving ${nUnsaved} change${nUnsaved !== 1 ? "s" : ""}?`
            : nInvalid ? `${nInvalid} cell${nInvalid !== 1 ? "s" : ""} can't be saved (red)`
              : nUnsaved ? `${nUnsaved} change${nUnsaved !== 1 ? "s" : ""} not saved`
                : nEdited ? `${nEdited} edited well${nEdited !== 1 ? "s" : ""}` : "No edits"}
        </Typography>
        {confirmClose ? (
          <>
            <Button color="inherit" onClick={() => setConfirmClose(false)}>Keep editing</Button>
            <Button color="error" onClick={() => { setConfirmClose(false); setDraft({}); onClose(); }}>Discard</Button>
          </>
        ) : (
          <>
            <Button color="inherit" disabled={!nUnsaved || saving} onClick={() => setDraft({})}>Discard changes</Button>
            <Button variant="contained" disabled={!nUnsaved || !!nInvalid || saving || !table}
              onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
