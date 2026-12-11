import { useCallback, useRef, useState, type ReactNode } from "react";
import { Alert, Box, Button, Chip, CircularProgress, Collapse, Stack, Typography } from "@mui/material";
import DonutLargeIcon from "@mui/icons-material/DonutLarge";
import GridOnIcon from "@mui/icons-material/GridOn";
import { useCircosStore } from "../../../store/circosStore";
import { figureCounts, genesTable, plural } from "../circosModel";
import { ExampleBanner } from "../ExampleBanner";
import { CircosTextPanel, readCircosTextOpen, writeCircosTextOpen } from "./CircosTextPanel";

/** Canvas width from which the Legend & methods panel sits beside the figure (as in Graphs). */
const SIDE_PANEL_MIN_WIDTH = 640;
/** Below this canvas width the side panel is narrower, to leave the figure room. */
const SIDE_PANEL_WIDE_FROM = 900;

const CanvasNote = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <Box sx={{ flexGrow: 1, display: "grid", placeItems: "center", py: 6 }}>
    <Stack alignItems="center" spacing={1.5} sx={{ maxWidth: 440, textAlign: "center" }}>
      <DonutLargeIcon sx={{ fontSize: 40, color: "text.disabled" }} />
      <Typography variant="body2" color="text.secondary">{children}</Typography>
      {action}
    </Stack>
  </Box>
);

/** Width of an element, tracked with a ResizeObserver (callback ref). */
function useElementWidth(): [(el: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setWidth(w);
    });
    obs.observe(el);
    ro.current = obs;
  }, []);
  return [ref, width];
}

/** The live preview (the same layout as the export, only smaller) and the Legend & methods panel. */
export function FigurePane() {
  const project = useCircosStore((s) => s.project);
  const preview = useCircosStore((s) => s.preview);
  const resolve = useCircosStore((s) => s.resolve);
  const resolving = useCircosStore((s) => s.resolving);
  const refreshNow = useCircosStore((s) => s.refreshNow);
  const setCanvasTab = useCircosStore((s) => s.setCanvasTab);
  const [details, setDetails] = useState(false);
  const [textOpen, setTextOpen] = useState(readCircosTextOpen);
  const [canvasRef, canvasWidth] = useElementWidth();

  const g = genesTable(project);
  if (!g || !g.rows.some((r) => (r[0] ?? "").trim())) {
    return (
      <Stack spacing={1.25} sx={{ flexGrow: 1 }}>
        <ExampleBanner />
        <CanvasNote action={<Button variant="outlined" size="small" startIcon={<GridOnIcon />} onClick={() => setCanvasTab("data")}>Go to the tables</Button>}>
          Type or paste your genes into the Genes table (Data tab). The figure appears here and updates as you change things.
        </CanvasNote>
      </Stack>
    );
  }
  if (!project.sectors.some((s) => s.show)) {
    return (
      <CanvasNote>
        Now add pathways: fill the Pathways table, or choose Reactome pathways in step 3. The figure appears here and updates as you change things.
      </CanvasNote>
    );
  }
  const resolveError = resolve && !resolve.ok ? resolve.error : null;
  const counts = figureCounts(project, resolve);
  const warnings = [...(resolve?.ok ? resolve.warnings : []), ...preview.warnings.filter((w) => !(resolve?.ok && resolve.warnings.includes(w)))];
  const side = canvasWidth >= SIDE_PANEL_MIN_WIDTH;
  const panelWidth = canvasWidth >= SIDE_PANEL_WIDE_FROM ? 340 : 300;

  const figure = (
    <Stack spacing={1.25} sx={{ minHeight: 0, minWidth: 0, flex: side ? "1 1 0" : "0 0 auto" }}>
      <ExampleBanner />
      {resolveError ? (
        <Alert severity="warning">{resolveError}</Alert>
      ) : preview.error ? (
        <Alert severity="error" action={<Stack direction="row" spacing={0.5}>
          {preview.r_log && <Button color="inherit" size="small" onClick={() => setDetails(!details)}>{details ? "Hide details" : "Show details"}</Button>}
          <Button color="inherit" size="small" onClick={refreshNow}>Try again</Button>
        </Stack>}>
          {preview.error}
          <Collapse in={details}>
            <Box component="pre" sx={{ m: 0, mt: 1, fontSize: 11, whiteSpace: "pre-wrap", maxHeight: 220, overflow: "auto" }}>{preview.r_log}</Box>
          </Collapse>
        </Alert>
      ) : null}
      {warnings.length > 0 && <Alert severity="warning">{warnings.map((w) => <div key={w}>{w}</div>)}</Alert>}
      {resolve?.ok && (resolve.info?.length ?? 0) > 0 && (
        <Alert severity="info" variant="outlined">{resolve.info!.map((w) => <div key={w}>{w}</div>)}</Alert>
      )}
      {resolve?.ok && (
        <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
          <Chip size="small" variant="outlined" label={plural(resolve.genes_on_ring, "gene")} />
          <Chip size="small" variant="outlined" label={plural(resolve.positions, "position")} />
          {counts && <Chip size="small" variant="outlined" label={`${counts.pathways} pathway${counts.pathways === 1 ? "" : "s"}`} />}
          {counts && counts.links > 0 && (
            <Chip size="small" variant="outlined" label={`${counts.links} link${counts.links === 1 ? "" : "s"}`} />
          )}
        </Stack>
      )}
      {preview.b64 ? (
        <Box sx={{ position: "relative", alignSelf: "flex-start", maxWidth: "100%" }}>
          <Box component="img" src={`data:image/png;base64,${preview.b64}`} alt="Circos plot preview"
            sx={{
              display: "block", maxWidth: "100%", maxHeight: side || !textOpen ? "calc(100vh - 190px)" : "min(calc(100vh - 190px), 55vh)",
              width: "auto", objectFit: "contain", border: 1, borderColor: "divider", borderRadius: 1, background: "#fff",
            }} />
          {preview.busy && (
            <Box sx={{ position: "absolute", inset: 0, bgcolor: "rgba(28,28,30,0.35)", display: "grid", placeItems: "center", borderRadius: 1 }}>
              <CircularProgress size={28} />
            </Box>
          )}
        </Box>
      ) : preview.busy ? (
        <Box sx={{ flexGrow: 1, display: "grid", placeItems: "center", minHeight: 240 }}>
          <Stack alignItems="center" spacing={1.5}>
            <CircularProgress size={28} />
            <Typography variant="body2" color="text.secondary">Drawing the circos plot in R…</Typography>
          </Stack>
        </Box>
      ) : !preview.error && !resolveError ? (
        <CanvasNote>The figure appears here in a moment.</CanvasNote>
      ) : null}
    </Stack>
  );

  return (
    <Box ref={canvasRef} sx={{ display: "flex", flexDirection: side ? "row" : "column", gap: 2, alignItems: side ? "flex-start" : "stretch", minHeight: 0 }}>
      {figure}
      <CircosTextPanel project={project} resolve={resolve} busy={resolving} side={side} panelWidth={panelWidth} open={textOpen}
        onToggle={(o) => { setTextOpen(o); writeCircosTextOpen(o); }} />
    </Box>
  );
}
