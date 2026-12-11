import { useState } from "react";
import { Alert, Button, CircularProgress, Divider, MenuItem, Snackbar, Stack, TextField } from "@mui/material";
import DownloadIcon from "@mui/icons-material/Download";
import CollectionsIcon from "@mui/icons-material/Collections";
import { saveDownload, utf8ToB64 } from "../../../api/client";
import { circosApi } from "../../../api/circos";
import { useCircosStore } from "../../../store/circosStore";
import { useFiguresStore } from "../../../store/figuresStore";
import type { RenderFormat } from "../contract";
import { fileName } from "../circosModel";

const FORMATS: { value: RenderFormat; label: string }[] = [
  { value: "pdf", label: "PDF" }, { value: "svg", label: "SVG" }, { value: "png", label: "PNG" }, { value: "tiff", label: "TIFF" },
];

/** Save the project as plain JSON (native Save dialog in the app). */
export async function saveProjectFile(): Promise<boolean> {
  const p = useCircosStore.getState().project;
  return saveDownload(fileName(p.name, "circos.json"), utf8ToB64(JSON.stringify(p, null, 1)), "application/json");
}

/** Rail footer: export the figure, send it to Figures, save / open / new project. */
export function ExportFooter({ onOpen, onNew }: { onOpen: () => void; onNew: () => void }) {
  const project = useCircosStore((s) => s.project);
  const preview = useCircosStore((s) => s.preview);
  const [format, setFormat] = useState<RenderFormat>("pdf");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const canDraw = !!preview.b64;

  const exportFigure = async () => {
    setBusy(true);
    setMsg(null);
    const res = await circosApi().render({ project, format, purpose: "export" });
    if (!res.ok) { setBusy(false); setMsg({ tone: "error", text: res.error ?? "The figure couldn't be exported." }); return; }
    try {
      const ext = format === "tiff" ? "tiff" : format;
      const saved = await saveDownload(res.file_name || fileName(project.name, ext), res.b64, res.mime || "application/octet-stream");
      if (saved) setMsg({ tone: "success", text: `Saved ${res.file_name || fileName(project.name, ext)}.` });
    } catch (e) {
      setMsg({ tone: "error", text: `Couldn't save the file (${e instanceof Error ? e.message : String(e)}).` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack spacing={1}>
      <Stack direction="row" spacing={1}>
        <TextField select size="small" value={format} onChange={(e) => setFormat(e.target.value as RenderFormat)} sx={{ width: 104, flexShrink: 0 }}
          slotProps={{ htmlInput: { "aria-label": "Export format" } }}>
          {FORMATS.map((f) => <MenuItem key={f.value} value={f.value}>{f.label}</MenuItem>)}
        </TextField>
        <Button variant="contained" fullWidth disabled={busy || !canDraw} startIcon={busy ? <CircularProgress size={14} color="inherit" /> : <DownloadIcon />}
          onClick={() => void exportFigure()}>
          Export{format === "png" || format === "tiff" ? ` (${project.style.dpi} dpi)` : ""}
        </Button>
      </Stack>
      <Button size="small" startIcon={<CollectionsIcon />} disabled={!canDraw}
        onClick={() => {
          if (!preview.b64) return;
          useFiguresStore.getState().add(preview.b64, project.name || "Circos plot", "Circos");
          setMsg({ tone: "success", text: "Added to Figures." });
        }}>Add to Figures</Button>
      <Divider />
      <Stack direction="row" spacing={0.5} justifyContent="space-between">
        <Button size="small" onClick={() => void (async () => {
          try {
            if (await saveProjectFile()) setMsg({ tone: "success", text: `Saved ${fileName(useCircosStore.getState().project.name, "circos.json")}.` });
          } catch (e) {
            setMsg({ tone: "error", text: `Couldn't save the project (${e instanceof Error ? e.message : String(e)}).` });
          }
        })()}>Save project…</Button>
        <Button size="small" onClick={onOpen}>Open project…</Button>
        <Button size="small" color="inherit" onClick={onNew}>New…</Button>
      </Stack>
      {/* A toast, not an inline alert: an alert here would push the buttons above it up under the pointer. */}
      <Snackbar open={!!msg} autoHideDuration={msg?.tone === "error" ? null : 4000} onClose={(_, r) => { if (r !== "clickaway") setMsg(null); }}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        {msg ? <Alert severity={msg.tone} onClose={() => setMsg(null)}>{msg.text}</Alert> : <span />}
      </Snackbar>
    </Stack>
  );
}
