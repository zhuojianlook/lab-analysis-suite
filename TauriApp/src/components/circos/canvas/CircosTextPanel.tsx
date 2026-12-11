import { useEffect, useMemo, useState } from "react";
import { Box, Divider, IconButton, Stack, TextField, Tooltip, Typography } from "@mui/material";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { circosApi } from "../../../api/circos";
import { useCircosStore } from "../../../store/circosStore";
import { CopyButton, TextBlock } from "../../graph/FigureTextPanel";
import type { CircosProject, CircosSoftware, ResolveResponse } from "../contract";
import { LEGEND_WORDS_SOFT, buildCircosText, type CircosFigureText } from "../circosText";

/* The automatic figure legend + methods beside the circos figure (spec §8.1): the same look and behaviour
   as the Graphs Legend & methods panel. The text is a pure function of the project and the engine's
   resolve answer (circosText.ts), so it is read-only and never drifts from the figure. */

const readPref = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const writePref = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
export const PREF_CIRCOS_TEXT_PANEL = "las.circos.textPanel";
export const readCircosTextOpen = () => readPref(PREF_CIRCOS_TEXT_PANEL) !== "closed";
export const writeCircosTextOpen = (open: boolean) => writePref(PREF_CIRCOS_TEXT_PANEL, open ? "open" : "closed");

// ── software versions (loaded once; retried on the next mount until R and circlize answer) ──
type Software = Partial<CircosSoftware> | null;
let swPromise: Promise<Software> | null = null;
let swResolved: Software = null;

async function tauriAppVersion(): Promise<string | null> {
  try {
    const m = await import("@tauri-apps/api/app");
    const v = await m.getVersion();
    return typeof v === "string" && v ? v : null;
  } catch {
    return null; // browser preview: no Tauri runtime
  }
}

function loadSoftware(): Promise<Software> {
  if (!swPromise) {
    swPromise = Promise.all([circosApi().software().catch(() => null), tauriAppVersion()]).then(([sw, app]) => {
      const v: Software = sw ? { ...sw, app: app || sw.app || null } : null;
      if (!sw || !sw.r || !sw.circlize) swPromise = null; // R may be installed / fixed while the app is open
      swResolved = v;
      return v;
    });
  }
  return swPromise;
}

/** Tests: forget the cached versions. */
export function _resetSoftwareForTests() { swPromise = null; swResolved = null; }

function useSoftware(): Software {
  const [sw, setSw] = useState<Software>(swResolved);
  useEffect(() => {
    let cancelled = false;
    void loadSoftware().then((v) => { if (!cancelled) setSw(v); });
    return () => { cancelled = true; };
  }, []);
  return sw;
}

const heading = { lineHeight: 1.6, fontSize: 10.5, letterSpacing: 0.8 } as const;

export function CircosTextPanel({ project, resolve, busy, side, panelWidth = 340, open, onToggle }: {
  project: CircosProject;
  resolve: ResolveResponse | null;
  /** A resolve is running: the previous text stays, dimmed. */
  busy: boolean;
  /** Beside the figure (true) or stacked below it (false). */
  side: boolean;
  panelWidth?: number;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const software = useSoftware();
  const setP = useCircosStore((s) => s.setProject);
  const built = useMemo<CircosFigureText>(() => buildCircosText({ project, resolve, software }), [project, resolve, software]);
  // While a resolve runs, keep the previous text (dimmed) instead of flashing an empty panel.
  const [settled, setSettled] = useState<CircosFigureText>(built);
  useEffect(() => { if (!busy) setSettled(built); }, [busy, built]);
  const text = busy ? settled : built;
  const empty = !text.legend && !text.methods;
  const both = [text.legend, text.methods].filter(Boolean).join("\n\n");

  if (!open) {
    if (side) {
      return (
        <Box sx={{ width: 36, flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 1, pt: 0.5,
          border: 1, borderColor: "divider", borderRadius: 1, bgcolor: "background.paper", alignSelf: "stretch", cursor: "pointer" }}
          onClick={() => onToggle(true)}>
          <Tooltip title="Show the figure legend & methods" placement="left">
            <IconButton size="small" aria-label="Show the figure legend and methods"><ChevronLeftIcon fontSize="small" /></IconButton>
          </Tooltip>
          <Typography variant="caption" color="text.secondary" sx={{ writingMode: "vertical-rl", letterSpacing: 0.5, userSelect: "none" }}>
            Legend &amp; methods
          </Typography>
        </Box>
      );
    }
    return (
      <Box sx={{ border: 1, borderColor: "divider", borderRadius: 1, bgcolor: "background.paper", px: 1.5, py: 0.5,
        display: "flex", alignItems: "center", cursor: "pointer" }} onClick={() => onToggle(true)}>
        <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>Legend &amp; methods</Typography>
        <IconButton size="small" aria-label="Show the figure legend and methods"><ExpandMoreIcon fontSize="small" /></IconButton>
      </Box>
    );
  }

  return (
    <Box component="section" aria-label="Figure legend and methods" data-testid="circos-text-panel"
      sx={{
        border: 1, borderColor: "divider", borderRadius: 1, bgcolor: "background.paper",
        ...(side ? { width: panelWidth, flexShrink: 0, maxHeight: "calc(100vh - 170px)", overflow: "auto" } : { width: "100%" }),
      }}>
      <Stack direction="row" alignItems="center" spacing={1}
        sx={{ px: 1.5, py: 0.75, borderBottom: 1, borderColor: "divider", position: side ? "sticky" : "static", top: 0,
          bgcolor: "background.paper", zIndex: 1 }}>
        <Typography variant="subtitle2" noWrap sx={{ flexGrow: 1, minWidth: 0 }}>Legend &amp; methods</Typography>
        {!empty && <CopyButton text={both} label="Copy both" what="the legend and the methods" disabled={busy} />}
        <Tooltip title="Hide">
          <IconButton size="small" onClick={() => onToggle(false)} aria-label="Hide the figure legend and methods">
            {side ? <ChevronRightIcon fontSize="small" /> : <ExpandLessIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
      </Stack>

      <Stack spacing={1.75} sx={{ p: 1.5 }}>
        {!empty && (
          <Box>
            <TextField size="small" label="Figure label" placeholder="Fig. 1" value={project.text.fig_label} fullWidth={side}
              onChange={(e) => setP((q) => ({ ...q, text: { ...q.text, fig_label: e.target.value } }), { coalesce: "fig_label" })}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { maxLength: 60, spellCheck: false } }} />
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5, lineHeight: 1.4 }}>
              Starts the legend; saved with the plot. Does not redraw the figure.
            </Typography>
          </Box>
        )}
        <Stack spacing={1.75} sx={{ opacity: busy ? 0.6 : 1, transition: "opacity 0.15s" }}>
          {busy && <Typography variant="caption" color="text.secondary" component="div">Updating… (copy is available when done)</Typography>}
          {empty ? (
            <Typography variant="body2" color="text.secondary">{text.notes[0] ?? "The text appears when the figure can be drawn."}</Typography>
          ) : (
            <>
              <TextBlock heading="Figure legend" text={text.legend} what="the figure legend" disabled={busy} warnOver={LEGEND_WORDS_SOFT} />
              <TextBlock heading="Methods" text={text.methods} what="the methods" disabled={busy} />
              {text.notes.length > 0 && (
                <>
                  <Divider />
                  <Box>
                    <Typography variant="overline" color="text.secondary" component="div" sx={{ ...heading, mb: 0.25 }}>Check before use</Typography>
                    <Box component="ul" sx={{ m: 0, pl: 2.25, listStyleType: "disc", "& li::marker": { color: "text.secondary" } }}>
                      {text.notes.map((n, i) => (
                        <Typography key={i} component="li" variant="caption" color="text.secondary" sx={{ display: "list-item", mb: 0.5 }}>{n}</Typography>
                      ))}
                    </Box>
                    <Typography variant="caption" color="text.disabled" component="div" sx={{ mt: 0.5 }}>
                      Written from the tables and the figure settings; updates as they change. Notes are not copied.
                    </Typography>
                  </Box>
                </>
              )}
            </>
          )}
        </Stack>
      </Stack>
    </Box>
  );
}
