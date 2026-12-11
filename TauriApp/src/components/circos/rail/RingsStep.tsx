import { useState } from "react";
import {
  Box, Button, Collapse, FormControlLabel, IconButton, Stack, Switch, TextField, Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import { RailSection } from "../../shared/RailSection";
import { NumberField } from "../../shared/NumberField";
import { useCircosStore } from "../../../store/circosStore";
import type { Track, TrackKind } from "../contract";
import { ColourField } from "../ColourField";
import { DEFAULT_P_MAX, K_SCORES, MAX_SCORES, moveItem, setScoresPMax, sharedPMax, summaries } from "../circosModel";
import { Line, Note, Pick, fmt, useProject, type StepProps } from "./bits";

function TrackCard({ k, i, n, ringNo, setTrack, onMove }: {
  k: Track; i: number; n: number; ringNo: number | null;
  setTrack: (fn: (k: Track) => Track, coalesce?: string) => void;
  onMove: (to: number) => void;
}) {
  const [, setP] = useProject();
  const resolve = useCircosStore((s) => s.resolve);
  const setScoreDialog = useCircosStore((s) => s.setScoreDialog);
  const [open, setOpen] = useState(false);
  const info = resolve?.ok ? resolve.tracks.find((x) => x.id === k.id) : undefined;
  const sc = k.scale;
  const scores = k.id === K_SCORES;
  const pmax = scores ? sharedPMax(k.columns) : null;
  const ring = ringNo ?? i + 3;
  return (
    <Box sx={{ border: 1, borderColor: "divider", borderRadius: 1, p: 0.75, opacity: k.show ? 1 : 0.6 }}>
      <Stack direction="row" spacing={0.5} alignItems="center">
        <Typography variant="caption" color="text.secondary" sx={{ width: 46, flexShrink: 0 }}>Ring {ring}</Typography>
        <TextField variant="standard" value={k.label} fullWidth slotProps={{ htmlInput: { "aria-label": "Ring name", style: { fontSize: 13 } } }}
          onChange={(e) => setTrack((x) => ({ ...x, label: e.target.value }), `track-label:${k.id}`)} />
        <IconButton size="small" aria-label={k.show ? "Hide ring" : "Show ring"} onClick={() => setTrack((x) => ({ ...x, show: !x.show }))}>
          {k.show ? <VisibilityIcon sx={{ fontSize: 16 }} /> : <VisibilityOffIcon sx={{ fontSize: 16 }} />}
        </IconButton>
        <IconButton size="small" aria-label="Move out" disabled={i === 0} onClick={() => onMove(i - 1)}><ArrowUpwardIcon sx={{ fontSize: 16 }} /></IconButton>
        <IconButton size="small" aria-label="Move in" disabled={i === n - 1} onClick={() => onMove(i + 1)}><ArrowDownwardIcon sx={{ fontSize: 16 }} /></IconButton>
        <IconButton size="small" aria-label={open ? "Fewer settings" : "More settings"} onClick={() => setOpen(!open)}>
          {open ? <ExpandLessIcon sx={{ fontSize: 18 }} /> : <ExpandMoreIcon sx={{ fontSize: 18 }} />}
        </IconButton>
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ pl: 6.25 }}>
        {scores
          ? (k.columns.length ? `${k.columns.length} sub-ring${k.columns.length === 1 ? "" : "s"}: ${k.columns.map((c) => c.label).join(", ")}` : "No scores yet")
          : "log2 FC of the Genes table"}
        {info?.scale ? ` · ${fmt(info.scale.lo)} to ${fmt(info.scale.hi)}` : ""}
      </Typography>
      {scores && !k.columns.length && (
        <Stack direction="row" alignItems="center" spacing={1} sx={{ pl: 6.25, mt: 0.5 }}>
          <Note>Add a score to the Genes table to get this ring.</Note>
          <Button size="small" startIcon={<AddIcon />} onClick={() => setScoreDialog({ mode: "add" })}>Add score…</Button>
        </Stack>
      )}
      {scores && k.columns.length > 0 && (
        <Line>
          <Typography variant="body2" sx={{ pl: 6.25 }}>Show r only where p ≤</Typography>
          <NumberField size="small" value={pmax ?? DEFAULT_P_MAX} min={0} max={1} step={0.01} sx={{ width: 80 }}
            onCommit={(v) => setP((q) => setScoresPMax(q, v))} />
        </Line>
      )}
      <Collapse in={open} unmountOnExit>
        <Stack spacing={1.25} sx={{ mt: 1 }}>
          <Line>
            <Pick<TrackKind> label="Draw as" value={k.kind} width={120}
              options={[{ value: "heatmap", label: "Heat cells" }, { value: "bars", label: "Bars" }, { value: "points", label: "Points" }]}
              onChange={(v) => setTrack((x) => ({ ...x, kind: v }))} />
            <NumberField size="small" label="Height" value={k.ring_height} min={0.01} max={0.2} step={0.01} sx={{ width: 90 }}
              onCommit={(v) => setTrack((x) => ({ ...x, ring_height: v }))} />
          </Line>
          {scores && k.columns.length > 0 && (<>
            <Note>Sub-rings {ring}.1 … {ring}.{k.columns.length}, outer → inner, in the order of the score columns ({MAX_SCORES} at most). Rename or remove scores in the Genes table.</Note>
            {k.columns.map((c, j) => {
              const ci = info?.columns[j];
              return (
                <Box key={c.column} sx={{ borderLeft: 2, borderColor: "divider", pl: 1 }}>
                  <TextField size="small" label={`Label of ${ring}.${j + 1} (${c.column})`} value={c.label} fullWidth
                    onChange={(e) => setTrack((x) => ({ ...x, columns: x.columns.map((y, jj) => (jj === j ? { ...y, label: e.target.value } : y)) }), `track-col:${k.id}:${j}`)} />
                  {ci && (
                    <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.25 }}>
                      {ci.n_values} values on the ring{ci.range ? ` · ${fmt(ci.range[0])} to ${fmt(ci.range[1])}` : ""}
                    </Typography>
                  )}
                </Box>
              );
            })}
          </>)}
          <Line>
            <Pick label="Colours" value={sc.kind} width={130}
              options={[{ value: "diverging", label: "Around 0" }, { value: "sequential", label: "Low → high" }]}
              onChange={(v) => setTrack((x) => ({ ...x, scale: { ...x.scale, kind: v } }))} />
            <ColourField label="Low" value={sc.low} onChange={(c) => c && setTrack((x) => ({ ...x, scale: { ...x.scale, low: c } }), `low:${k.id}`)} />
            {sc.kind === "diverging" && <ColourField label="Middle (0)" value={sc.mid} onChange={(c) => c && setTrack((x) => ({ ...x, scale: { ...x.scale, mid: c } }), `mid:${k.id}`)} />}
            <ColourField label="High" value={sc.high} onChange={(c) => c && setTrack((x) => ({ ...x, scale: { ...x.scale, high: c } }), `high:${k.id}`)} />
          </Line>
          {sc.kind === "diverging" ? (
            <Line>
              <FormControlLabel label={<Typography variant="body2">Auto limit</Typography>}
                control={<Switch size="small" checked={sc.limit === "auto"} onChange={(e) => setTrack((x) => ({
                  ...x, scale: { ...x.scale, limit: e.target.checked ? "auto" : 1 },
                }))} />} />
              {sc.limit !== "auto" && (
                <NumberField size="small" label="± limit" value={sc.limit} min={0.0001} step={0.1} sx={{ width: 90 }}
                  onCommit={(v) => setTrack((x) => ({ ...x, scale: { ...x.scale, limit: v } }))} />
              )}
            </Line>
          ) : (
            <Line>
              {(["min", "max"] as const).map((key) => (
                <Stack key={key} direction="row" alignItems="center" spacing={0.5}>
                  <FormControlLabel sx={{ mr: 0 }} label={<Typography variant="body2">{key === "min" ? "Auto min" : "Auto max"}</Typography>}
                    control={<Switch size="small" checked={sc[key] === "auto"} onChange={(e) => setTrack((x) => ({
                      ...x, scale: { ...x.scale, [key]: e.target.checked ? "auto" : key === "min" ? 0 : 1 },
                    }))} />} />
                  {sc[key] !== "auto" && (
                    <NumberField size="small" value={sc[key] as number} step={0.1} sx={{ width: 80 }}
                      onCommit={(v) => setTrack((x) => ({ ...x, scale: { ...x.scale, [key]: v } }))} />
                  )}
                </Stack>
              ))}
            </Line>
          )}
          <Line>
            <ColourField label="Missing value colour" value={k.na_colour} onChange={(c) => c && setTrack((x) => ({ ...x, na_colour: c }), `na:${k.id}`)} />
            <TextField size="small" label="Missing value in the legend" placeholder="Not shown" value={k.na_label} sx={{ flexGrow: 1, minWidth: 170 }}
              onChange={(e) => setTrack((x) => ({ ...x, na_label: e.target.value }), `na-label:${k.id}`)} />
          </Line>
          <Line>
            <ColourField label="Cell border" allowNone value={k.cell_border}
              onChange={(c) => setTrack((x) => ({ ...x, cell_border: c }), `border:${k.id}`)} />
            <Typography variant="body2" color="text.secondary">Cell border</Typography>
          </Line>
          <Line>
            <FormControlLabel label={<Typography variant="body2">Colour bar</Typography>}
              control={<Switch size="small" checked={k.show_legend} onChange={(e) => setTrack((x) => ({ ...x, show_legend: e.target.checked }))} />} />
            {k.show_legend && (
              <TextField size="small" label="Colour-bar title" placeholder={k.label} value={k.legend_title} sx={{ flexGrow: 1, minWidth: 150 }}
                onChange={(e) => setTrack((x) => ({ ...x, legend_title: e.target.value }), `legend:${k.id}`)} />
            )}
          </Line>
        </Stack>
      </Collapse>
    </Box>
  );
}

/** Step 4: the two value rings, derived from the Genes table: Ring 3 = log2 FC, Ring 4 = one sub-ring per score. */
export function RingsStep({ step, expanded, onToggle }: StepProps) {
  const [p, setP] = useProject();
  const resolve = useCircosStore((s) => s.resolve);
  const sum = summaries(p, resolve);
  const setTrack = (id: string) => (fn: (k: Track) => Track, coalesce?: string) =>
    setP((q) => ({ ...q, tracks: q.tracks.map((k) => (k.id === id ? fn(k) : k)) }), coalesce ? { coalesce } : undefined);
  return (
    <RailSection step={step} title="Rings" summary={sum.rings} done={p.tracks.some((k) => k.show && k.columns.length)} expanded={expanded} onToggle={onToggle}>
      <Stack spacing={1}>
        <Note>Ring 1 is the pathway arcs and Ring 2 the gene names. The value rings follow, outer → inner; they come from the Genes table.</Note>
        {p.tracks.map((k, i) => (
          <TrackCard key={k.id} k={k} i={i} n={p.tracks.length} setTrack={setTrack(k.id)}
            ringNo={resolve?.ok ? resolve.tracks.find((x) => x.id === k.id)?.ring ?? null : null}
            onMove={(to) => setP((q) => ({ ...q, tracks: moveItem(q.tracks, i, to) }))} />
        ))}
      </Stack>
    </RailSection>
  );
}
