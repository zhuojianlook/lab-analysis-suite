import { useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, Snackbar, Stack,
  Tab, Tabs, Tooltip, Typography,
} from "@mui/material";
import DonutLargeIcon from "@mui/icons-material/DonutLarge";
import GridOnIcon from "@mui/icons-material/GridOn";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import UndoIcon from "@mui/icons-material/Undo";
import RedoIcon from "@mui/icons-material/Redo";
import { Workspace } from "../shared/Workspace";
import { newProject, useCircosStore, type CanvasTab } from "../../store/circosStore";
import type { CircosProject } from "./contract";
import { hasContent, migrateProject } from "./circosModel";
import { CLIP_SELECTS } from "./rail/bits";
import { DataStep } from "./rail/DataStep";
import { GenesStep } from "./rail/GenesStep";
import { PathwaysStep } from "./rail/PathwaysStep";
import { RingsStep } from "./rail/RingsStep";
import { LinksStep } from "./rail/LinksStep";
import { TextStep } from "./rail/TextStep";
import { LayoutStep } from "./rail/LayoutStep";
import { ExportFooter } from "./rail/ExportFooter";
import { FillDialog } from "./FillDialog";
import { ScoreDialog } from "./ScoreDialog";
import { FigurePane } from "./canvas/FigurePane";
import { DataPane } from "./canvas/DataPane";
import { MembershipPane } from "./canvas/MembershipPane";

type Step = "data" | "genes" | "pathways" | "rings" | "links" | "text" | "size";
const MOD = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "⌘" : "Ctrl+";

const isTextField = (el: Element | null) =>
  !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el as HTMLElement).isContentEditable);

/** Graphs → Special graphs → Circos plot: rail of steps + live canvas (Figure, Data, Gene ↔ pathway). */
export function CircosView() {
  const rootRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const project = useCircosStore((s) => s.project);
  const canvasTab = useCircosStore((s) => s.canvasTab);
  const setCanvasTab = useCircosStore((s) => s.setCanvasTab);
  const replaceProject = useCircosStore((s) => s.replaceProject);
  const setLive = useCircosStore((s) => s.setLive);
  const undo = useCircosStore((s) => s.undo);
  const redo = useCircosStore((s) => s.redo);
  const canUndo = useCircosStore((s) => s.undoStack.length > 0);
  const canRedo = useCircosStore((s) => s.redoStack.length > 0);
  const busy = useCircosStore((s) => s.preview.busy || s.resolving);
  const draftTooLarge = useCircosStore((s) => s.draftTooLarge);
  const notice = useCircosStore((s) => s.notice);
  const setNotice = useCircosStore((s) => s.setNotice);
  const newOpen = useCircosStore((s) => s.newOpen);
  const setNewOpen = useCircosStore((s) => s.setNewOpen);
  const [open, setOpen] = useState<Record<Step, boolean>>(() => ({
    data: true, genes: false, pathways: false, rings: false, links: false, text: false, size: false,
  }));
  const [confirm, setConfirm] = useState<{ text: string; ok: string; run: () => void } | null>(null);

  // Live resolve / preview only while the tool is open.
  useEffect(() => { setLive(true); return () => setLive(false); }, [setLive]);
  useEffect(() => { if (draftTooLarge) setNotice({ tone: "info", text: "This plot is too large to keep as a draft. Use Save project… to keep it." }); }, [draftTooLarge, setNotice]);

  // ⌘Z / ⇧⌘Z while this tool is shown and the focus is not in a text field (the grid handles its own).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "z") return;
      const root = rootRef.current;
      if (!root || root.getClientRects().length === 0) return; // another tool is shown
      if (isTextField(document.activeElement)) return;
      if (document.querySelector(".MuiDialog-root")) return;
      if (e.shiftKey ? redo() : undo()) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  const toggle = (s: Step) => (o: boolean) => setOpen((x) => ({ ...x, [s]: o }));

  const askReplace = (text: string, ok: string, run: () => void) => {
    if (hasContent(useCircosStore.getState().project)) setConfirm({ text, ok, run });
    else run();
  };

  const openProjectFile = async (f: File) => {
    let text: string;
    try { text = await f.text(); } catch { setNotice({ tone: "error", text: `Couldn't read ${f.name}.` }); return; }
    const r = migrateProject(text);
    if (!r.ok) { setNotice({ tone: "error", text: r.error }); return; }
    const load = (p: CircosProject) => {
      replaceProject({ ...p, example: false });
      setCanvasTab("figure");
      setNotice(r.note
        ? { tone: "info", text: `Opened ${f.name}. ${r.note}` }
        : { tone: "success", text: `Opened ${f.name}.${r.repaired ? " Some parts were repaired." : ""}` });
    };
    askReplace("Replace the current plot? (Save it first if you want to keep it.)", "Replace", () => load(r.project));
  };

  const startNew = (kind: "empty" | "example") => {
    newProject(kind);
    setCanvasTab(kind === "empty" ? "data" : "figure");
    setOpen({ data: true, genes: false, pathways: false, rings: false, links: false, text: false, size: false });
  };

  const tabSx = { minHeight: 44 };
  const rail = (
    <>
      <DataStep step={1} expanded={open.data} onToggle={toggle("data")} onOpenProjectFile={(f) => void openProjectFile(f)} />
      <GenesStep step={2} expanded={open.genes} onToggle={toggle("genes")} />
      <PathwaysStep step={3} expanded={open.pathways} onToggle={toggle("pathways")} />
      <RingsStep step={4} expanded={open.rings} onToggle={toggle("rings")} />
      <LinksStep step={5} expanded={open.links} onToggle={toggle("links")} />
      <TextStep step={6} expanded={open.text} onToggle={toggle("text")} />
      <LayoutStep step={7} expanded={open.size} onToggle={toggle("size")} />
    </>
  );
  const footer = (
    <ExportFooter
      onOpen={() => fileRef.current?.click()}
      onNew={() => setNewOpen(true)} />
  );

  return (
    <Box ref={rootRef} data-testid="circos-view" sx={{ height: "100%", ...CLIP_SELECTS }}>
      <Workspace rail={rail} railFooter={footer} railWidth={380}>
        <Box sx={{ display: "flex", alignItems: "center", px: 2, borderBottom: 1, borderColor: "divider", flexShrink: 0, minHeight: 44 }}>
          <Tabs value={canvasTab} onChange={(_, v: CanvasTab) => setCanvasTab(v)} variant="scrollable" scrollButtons={false} sx={{ ...tabSx, flexShrink: 0 }}>
            <Tab value="figure" label="Figure" icon={<DonutLargeIcon sx={{ fontSize: 18 }} />} iconPosition="start" sx={tabSx} />
            <Tab value="data" label="Data" icon={<GridOnIcon sx={{ fontSize: 18 }} />} iconPosition="start" sx={tabSx} />
            <Tab value="membership" label="Gene ↔ pathway" icon={<AccountTreeOutlinedIcon sx={{ fontSize: 18 }} />} iconPosition="start" sx={tabSx} />
          </Tabs>
          <Box sx={{ flexGrow: 1, minWidth: 8 }} />
          {busy && (
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mr: 1.5 }}>
              <CircularProgress size={12} />
              <Typography variant="caption" color="text.secondary">Updating…</Typography>
            </Stack>
          )}
          <Typography variant="caption" color="text.secondary" noWrap sx={{ mr: 1 }}>
            {project.style.width_in} × {project.style.height_in} in
          </Typography>
          <Tooltip title={`Undo (${MOD}Z)`}><span><IconButton size="small" aria-label="Undo" disabled={!canUndo} onClick={() => undo()}><UndoIcon fontSize="small" /></IconButton></span></Tooltip>
          <Tooltip title={`Redo (⇧${MOD}Z)`}><span><IconButton size="small" aria-label="Redo" disabled={!canRedo} onClick={() => redo()}><RedoIcon fontSize="small" /></IconButton></span></Tooltip>
        </Box>
        <Box sx={{ p: 2, flexGrow: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          {canvasTab === "figure" ? <FigurePane /> : canvasTab === "data" ? <DataPane /> : <MembershipPane />}
        </Box>
      </Workspace>

      <input ref={fileRef} type="file" hidden accept=".json"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void openProjectFile(f); }} />

      <Dialog open={newOpen} onClose={() => setNewOpen(false)}>
        <DialogTitle>New plot</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Start with empty tables or with the example data (made up)?
            {hasContent(project) ? " Save first if you want to keep the current plot." : ""}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setNewOpen(false)}>Cancel</Button>
          <Button onClick={() => { setNewOpen(false); startNew("example"); }}>Example data</Button>
          <Button variant="contained" onClick={() => { setNewOpen(false); startNew("empty"); }}>Empty tables</Button>
        </DialogActions>
      </Dialog>
      <FillDialog />
      <ScoreDialog />
      <Dialog open={!!confirm} onClose={() => setConfirm(null)}>
        <DialogContent><DialogContentText>{confirm?.text}</DialogContentText></DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant="contained" color="warning" onClick={() => { const c = confirm; setConfirm(null); c?.run(); }}>{confirm?.ok}</Button>
        </DialogActions>
      </Dialog>
      <Snackbar open={!!notice} autoHideDuration={notice?.tone === "error" ? null : 5000} onClose={(_, r) => { if (r !== "clickaway") setNotice(null); }}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        {notice ? <Alert severity={notice.tone} onClose={() => setNotice(null)}>{notice.text}</Alert> : <span />}
      </Snackbar>
    </Box>
  );
}
