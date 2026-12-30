import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import {
  Box, Button, Chip, IconButton, ListItemText, Menu, MenuItem, Stack, TextField, Tooltip, Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import DragIndicatorIcon from "@mui/icons-material/DragIndicator";
import EditNoteIcon from "@mui/icons-material/EditNote";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import type { QpcrExperiment, QpcrLibraryRun } from "../../api/client";
import { instrumentLabel } from "./qpcrLabels";
import { BOX_W, CANVAS_PAD, boxHeight, clampPos, experimentsOf, freeSpot } from "./experiments";

/** What is being dragged: a run (from the list or out of a box), or a box. */
type Drag =
  | { kind: "run"; run: string; from: number | null; x: number; y: number; over: number | "canvas" | null; started: boolean; sx: number; sy: number }
  | { kind: "box"; id: number; dx: number; dy: number; x: number; y: number; started: boolean; sx: number; sy: number };

const MOVE_PX = 4;   // a press that moves less than this is a click

export interface ExperimentsCanvasProps {
  experiments: QpcrExperiment[];
  runs: QpcrLibraryRun[];
  activeId: number | null;
  onOpen: (id: number | null) => void;
  onCreate: (e: { name?: string; x: number; y: number; runs: string[] }) => void;
  onUpdate: (e: { id: number; name?: string; x?: number; y?: number; runs?: string[] }) => void;
  onDelete: (id: number) => void;
  onEditRun: (run: QpcrLibraryRun) => void;
}

/** The Experiments canvas: runs of the library on the left, experiments as
 *  boxes on a free canvas. Drag a run onto a box to add it (a run can be in
 *  several), onto empty canvas to start a new experiment with it; drag a box
 *  by its title to move it. "Open" analyses that experiment on its own. */
export function QpcrExperiments({ experiments, runs, activeId, onOpen, onCreate, onUpdate, onDelete, onEditRun }: ExperimentsCanvasProps) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [filter, setFilter] = useState("");
  const [renaming, setRenaming] = useState<{ id: number; text: string } | null>(null);
  const [menu, setMenu] = useState<{ el: HTMLElement; id: number; confirm: boolean } | null>(null);
  const [addMenu, setAddMenu] = useState<{ el: HTMLElement; run: string } | null>(null);
  /** "Rename" picked in the ⋮ menu: the name field opens once the menu has
   *  fully closed, or the closing menu takes the keyboard focus back from it. */
  const pendingRename = useRef<number | null>(null);
  const renameInput = useRef<HTMLInputElement | null>(null);
  const renamingId = renaming?.id ?? null;
  // Put the cursor in the name field, all of it selected so typing replaces it.
  useEffect(() => {
    if (renamingId === null) return;
    // preventScroll: the canvas stays where it is.
    const focus = () => { const el = renameInput.current; if (el) { el.focus({ preventScroll: true }); el.select(); } };
    focus();
    // Once more next frame, in case something (a closing menu) took the focus back.
    const raf = requestAnimationFrame(() => { if (document.activeElement !== renameInput.current) focus(); });
    return () => cancelAnimationFrame(raf);
  }, [renamingId]);
  const startRename = (id: number) => {
    const ex = experiments.find((x) => x.id === id);
    if (ex) setRenaming({ id: ex.id, text: ex.name });
  };

  const byName = new Map(runs.map((r) => [r.name, r]));
  const setD = (d: Drag | null) => { dragRef.current = d; setDrag(d); };

  // Where a point (client coords) is on the canvas, in canvas coords.
  const toCanvas = (cx: number, cy: number) => {
    const el = canvasRef.current!;
    const r = el.getBoundingClientRect();
    return { x: cx - r.left + el.scrollLeft, y: cy - r.top + el.scrollTop };
  };
  const hit = (cx: number, cy: number): number | "canvas" | null => {
    const el = document.elementFromPoint(cx, cy) as HTMLElement | null;
    const box = el?.closest<HTMLElement>("[data-exp-id]");
    if (box) return Number(box.dataset.expId);
    return el?.closest("[data-exp-canvas]") ? "canvas" : null;
  };

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const started = d.started || Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > MOVE_PX;
      if (d.kind === "run") setD({ ...d, x: e.clientX, y: e.clientY, started, over: started ? hit(e.clientX, e.clientY) : null });
      else setD({ ...d, x: e.clientX, y: e.clientY, started });
    };
    const up = (e: PointerEvent) => {
      const d = dragRef.current;
      setD(null);
      if (!d || !d.started) return;
      if (d.kind === "run") {
        const target = hit(e.clientX, e.clientY);
        if (typeof target === "number") {
          const ex = experiments.find((x) => x.id === target);
          if (ex && !ex.runs.includes(d.run)) onUpdate({ id: ex.id, runs: [...ex.runs, d.run] });
        } else if (target === "canvas" && d.from === null) {
          const p = toCanvas(e.clientX, e.clientY);
          onCreate({ ...clampPos(p.x - BOX_W / 2, p.y - 20), runs: [d.run] });
        }
      } else {
        const p = toCanvas(e.clientX, e.clientY);
        const pos = clampPos(p.x - d.dx, p.y - d.dy);
        onUpdate({ id: d.id, ...pos });
      }
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setD(null); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!drag, experiments]);

  const startRun = (e: RPointerEvent, run: string, from: number | null) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    setD({ kind: "run", run, from, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, over: null, started: false });
  };
  const startBox = (e: RPointerEvent, ex: QpcrExperiment) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input")) return;
    e.preventDefault();
    const p = toCanvas(e.clientX, e.clientY);
    setD({ kind: "box", id: ex.id, dx: p.x - ex.x, dy: p.y - ex.y, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, started: false });
  };

  const boxPos = (ex: QpcrExperiment) => {
    if (drag?.kind === "box" && drag.id === ex.id && drag.started && canvasRef.current) {
      const p = toCanvas(drag.x, drag.y);
      return clampPos(p.x - drag.dx, p.y - drag.dy);
    }
    return { x: ex.x, y: ex.y };
  };

  const newExperiment = () => onCreate({ ...freeSpot(experiments, canvasRef.current?.clientWidth ?? 900), runs: [] });

  const commitRename = () => {
    if (!renaming) return;
    const t = renaming.text.trim();
    const ex = experiments.find((x) => x.id === renaming.id);
    if (t && ex && t !== ex.name) onUpdate({ id: ex.id, name: t });
    setRenaming(null);
  };

  const q = filter.trim().toLowerCase();
  const listed = q ? runs.filter((r) => r.name.toLowerCase().includes(q)) : runs;
  const extentW = Math.max(0, ...experiments.map((e) => e.x + BOX_W)) + 400;
  const extentH = Math.max(0, ...experiments.map((e) => e.y + boxHeight(e.runs.length))) + 300;
  const dragging = drag?.started ? drag : null;

  const runBadges = (r: QpcrLibraryRun): ReactNode => (
    <>
      {!!r.n_edited && (
        <Tooltip title={`${r.n_edited} well${r.n_edited > 1 ? "s" : ""} edited by hand`}>
          <Box component="span" sx={{ color: "warning.main", fontSize: 11, flexShrink: 0 }}>✎ {r.n_edited}</Box>
        </Tooltip>
      )}
    </>
  );

  return (
    // Narrow windows stack the rail above the canvas, so nothing gives this a
    // height there: keep a usable minimum instead of collapsing to nothing.
    <Box sx={{ display: "flex", gap: 2, flexGrow: 1, minHeight: { xs: 520, md: 0 }, userSelect: dragging ? "none" : undefined }}>
      {/* library runs */}
      <Box sx={{ width: 270, flexShrink: 0, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <Typography variant="overline" color="text.secondary" sx={{ fontSize: 10.5, letterSpacing: 0.8 }}>
          Runs · {runs.length}
        </Typography>
        {runs.length > 6 && (
          <TextField size="small" placeholder="Filter runs" value={filter} onChange={(e) => setFilter(e.target.value)} sx={{ mb: 0.75 }} />
        )}
        <Stack spacing={0.5} sx={{ overflowY: "auto", minHeight: 0, pr: 0.5 }}>
          {listed.map((r) => {
            const inExps = experimentsOf(experiments, r.name);
            return (
              <Box key={r.id} onPointerDown={(e) => startRun(e, r.name, null)}
                sx={{
                  display: "flex", alignItems: "center", gap: 0.5, p: 0.75, pl: 0.25, borderRadius: 1, border: 1, borderColor: "divider",
                  bgcolor: "background.paper", cursor: "grab", touchAction: "none",
                  opacity: dragging?.kind === "run" && dragging.run === r.name && dragging.from === null ? 0.5 : 1,
                  "&:hover": { borderColor: "text.disabled" },
                }}>
                <DragIndicatorIcon sx={{ fontSize: 18, color: "text.disabled" }} />
                <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                  <Stack direction="row" spacing={0.75} alignItems="center">
                    <Typography variant="body2" noWrap title={r.name}>{r.name}</Typography>
                    {runBadges(r)}
                  </Stack>
                  <Typography variant="caption" color="text.secondary" noWrap component="div">
                    {r.source === "manual" ? "manual" : instrumentLabel(r)} · {r.samples.length} samples · {r.genes.length} genes
                    {inExps.length ? ` · in ${inExps.length}` : ""}
                  </Typography>
                </Box>
                <Tooltip title="Edit values (names and values of single wells)">
                  <IconButton size="small" aria-label={`Edit values of ${r.name}`} onClick={() => onEditRun(r)}>
                    <EditNoteIcon sx={{ fontSize: 18 }} />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Add to an experiment">
                  <IconButton size="small" aria-label={`Add ${r.name} to an experiment`} onClick={(e) => setAddMenu({ el: e.currentTarget, run: r.name })}>
                    <AddIcon sx={{ fontSize: 18 }} />
                  </IconButton>
                </Tooltip>
              </Box>
            );
          })}
          {!runs.length && <Typography variant="body2" color="text.secondary">Add runs to the library first (Data, on the left).</Typography>}
        </Stack>
      </Box>

      {/* canvas */}
      <Box sx={{ flexGrow: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
          <Button size="small" variant="outlined" startIcon={<AddIcon />} onClick={newExperiment} sx={{ whiteSpace: "nowrap", flexShrink: 0 }}>
            New experiment
          </Button>
          <Box sx={{ flexGrow: 1 }} />
          {activeId !== null && (
            <Button size="small" color="inherit" onClick={() => onOpen(null)} sx={{ whiteSpace: "nowrap" }}>Close experiment (all runs)</Button>
          )}
        </Stack>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
          Drag runs onto an experiment (a run can be in several), or onto empty space to start a new one. Drag an
          experiment by its title to move it; double-click the title to rename it. Open an experiment to analyse it on
          its own — its figure names, sample order and colours are its own. Edit values (✎) changes the run itself, so
          every experiment that uses it.
        </Typography>
        <Box ref={canvasRef} data-exp-canvas=""
          sx={{
            position: "relative", flexGrow: 1, minHeight: 0, overflow: "auto", borderRadius: 1, border: 1,
            borderColor: dragging?.kind === "run" && dragging.over === "canvas" && dragging.from === null ? "primary.main" : "divider",
            backgroundColor: "#1a1a1c",
            backgroundImage: "radial-gradient(#3a3a3c 1px, transparent 1px)", backgroundSize: "20px 20px",
          }}>
          <Box data-exp-canvas="" sx={{ position: "relative", width: extentW, height: extentH, minWidth: "100%", minHeight: "100%" }}>
            {!experiments.length && (
              <Typography variant="body2" color="text.secondary" sx={{ position: "absolute", left: CANVAS_PAD + 4, top: CANVAS_PAD + 4, maxWidth: 380 }}>
                No experiments yet. Click “New experiment”, or drag a run from the list onto this space.
              </Typography>
            )}
            {experiments.map((ex) => {
              const pos = boxPos(ex);
              const active = ex.id === activeId;
              const over = dragging?.kind === "run" && dragging.over === ex.id;
              const missing = ex.runs.filter((n) => !byName.has(n));
              return (
                <Box key={ex.id} data-exp-id={ex.id}
                  sx={{
                    position: "absolute", left: pos.x, top: pos.y, width: BOX_W, borderRadius: 1.5,
                    bgcolor: "background.paper", border: 2,
                    borderColor: over ? "primary.main" : active ? "success.main" : "divider",
                    boxShadow: dragging?.kind === "box" && dragging.id === ex.id ? 8 : 2,
                    zIndex: dragging?.kind === "box" && dragging.id === ex.id ? 5 : 1,
                  }}>
                  <Box onPointerDown={(e) => startBox(e, ex)}
                    sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 1, py: 0.5, borderBottom: 1, borderColor: "divider", cursor: "move", touchAction: "none" }}>
                    {renaming?.id === ex.id ? (
                      <TextField size="small" fullWidth value={renaming.text} variant="standard" inputRef={renameInput}
                        onChange={(e) => setRenaming({ id: ex.id, text: e.target.value })}
                        onBlur={commitRename}
                        onKeyDown={(e) => { if (e.key === "Enter") commitRename(); if (e.key === "Escape") setRenaming(null); }}
                        slotProps={{ htmlInput: { "aria-label": "Experiment name", maxLength: 120 } }} />
                    ) : (
                      <Typography variant="subtitle2" noWrap sx={{ flexGrow: 1 }} title={ex.name}
                        onDoubleClick={() => startRename(ex.id)}>{ex.name}</Typography>
                    )}
                    {active && <Chip size="small" color="success" label="open" sx={{ height: 18, fontSize: 10 }} />}
                    <IconButton size="small" aria-label={`More for ${ex.name}`} onClick={(e) => { pendingRename.current = null; setMenu({ el: e.currentTarget, id: ex.id, confirm: false }); }}>
                      <MoreVertIcon sx={{ fontSize: 17 }} />
                    </IconButton>
                  </Box>
                  <Stack spacing={0.25} sx={{ p: 0.75, minHeight: 44 }}>
                    {ex.runs.filter((n) => byName.has(n)).map((n) => {
                      const r = byName.get(n)!;
                      return (
                        <Box key={n} onPointerDown={(e) => startRun(e, n, ex.id)}
                          sx={{ display: "flex", alignItems: "center", gap: 0.5, pl: 0.75, borderRadius: 1, bgcolor: "action.hover", cursor: "grab", touchAction: "none" }}>
                          <Typography variant="body2" noWrap sx={{ flexGrow: 1, minWidth: 0 }} title={n}>{n}</Typography>
                          {runBadges(r)}
                          <Tooltip title="Edit values">
                            <IconButton size="small" aria-label={`Edit values of ${n}`} onClick={() => onEditRun(r)} sx={{ p: 0.4 }}>
                              <EditNoteIcon sx={{ fontSize: 16 }} />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title={`Take out of ${ex.name} (stays in the library)`}>
                            <IconButton size="small" aria-label={`Take ${n} out of ${ex.name}`} sx={{ p: 0.4 }}
                              onClick={() => onUpdate({ id: ex.id, runs: ex.runs.filter((x) => x !== n) })}>
                              <CloseIcon sx={{ fontSize: 15 }} />
                            </IconButton>
                          </Tooltip>
                        </Box>
                      );
                    })}
                    {!ex.runs.length && (
                      <Typography variant="caption" color="text.secondary" sx={{ py: 1, textAlign: "center" }}>Drop runs here</Typography>
                    )}
                    {!!missing.length && (
                      <Typography variant="caption" color="text.disabled">{missing.length} run{missing.length > 1 ? "s" : ""} no longer in the library</Typography>
                    )}
                  </Stack>
                  <Box sx={{ px: 0.75, pb: 0.75 }}>
                    <Button fullWidth size="small" variant={active ? "text" : "contained"} disabled={active || !ex.runs.some((n) => byName.has(n))}
                      onClick={() => onOpen(ex.id)}>
                      {active ? "Open now" : "Open"}
                    </Button>
                  </Box>
                </Box>
              );
            })}
          </Box>
        </Box>
      </Box>

      {/* the dragged run, following the pointer */}
      {dragging?.kind === "run" && (
        <Box sx={{
          position: "fixed", left: dragging.x + 10, top: dragging.y + 6, zIndex: 2000, pointerEvents: "none",
          px: 1, py: 0.5, borderRadius: 1, bgcolor: "primary.dark", color: "#fff", boxShadow: 6, fontSize: 13, maxWidth: 260,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        }}>
          {dragging.run}
          {typeof dragging.over === "number" ? ` → ${experiments.find((x) => x.id === dragging.over)?.name ?? ""}`
            : dragging.over === "canvas" && dragging.from === null ? " → new experiment" : ""}
        </Box>
      )}

      {/* No focus back to the ⋮ button: it would take focus from the rename field at once. */}
      <Menu anchorEl={menu?.el} open={!!menu} onClose={() => setMenu(null)} disableRestoreFocus
        slotProps={{ transition: { onExited: () => { const id = pendingRename.current; pendingRename.current = null; if (id !== null) startRename(id); } } }}>
        {menu && !menu.confirm && [
          <MenuItem key="o" dense disabled={menu.id === activeId} onClick={() => { onOpen(menu.id); setMenu(null); }}>Open</MenuItem>,
          <MenuItem key="r" dense onClick={() => { pendingRename.current = menu.id; setMenu(null); }}>Rename</MenuItem>,
          <MenuItem key="d" dense sx={{ color: "error.main" }} onClick={() => setMenu({ ...menu, confirm: true })}>Delete experiment…</MenuItem>,
        ]}
        {menu?.confirm && [
          <MenuItem key="q" dense disabled sx={{ "&.Mui-disabled": { opacity: 1 }, whiteSpace: "normal", maxWidth: 300 }}>
            <ListItemText primary={`Delete “${experiments.find((x) => x.id === menu.id)?.name}”?`}
              secondary="Its runs stay in the library; its figure names, order and colours are lost." />
          </MenuItem>,
          <MenuItem key="y" dense sx={{ color: "error.main" }} onClick={() => { onDelete(menu.id); setMenu(null); }}>Delete</MenuItem>,
          <MenuItem key="n" dense onClick={() => setMenu(null)}>Cancel</MenuItem>,
        ]}
      </Menu>

      <Menu anchorEl={addMenu?.el} open={!!addMenu} onClose={() => setAddMenu(null)}>
        {addMenu && experiments.map((ex) => (
          <MenuItem key={ex.id} dense disabled={ex.runs.includes(addMenu.run)}
            onClick={() => { onUpdate({ id: ex.id, runs: [...ex.runs, addMenu.run] }); setAddMenu(null); }}>
            {ex.name}{ex.runs.includes(addMenu.run) ? " (already in)" : ""}
          </MenuItem>
        ))}
        {addMenu && (
          <MenuItem dense onClick={() => {
            onCreate({ ...freeSpot(experiments, canvasRef.current?.clientWidth ?? 900), runs: [addMenu.run] });
            setAddMenu(null);
          }}>
            New experiment with this run
          </MenuItem>
        )}
      </Menu>
    </Box>
  );
}
