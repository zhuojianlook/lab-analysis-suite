import { useState } from "react";
import {
  Box, Checkbox, Collapse, FormControlLabel, IconButton, Slider, Stack, Switch, TextField, Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import { RailSection } from "../../shared/RailSection";
import { NumberField } from "../../shared/NumberField";
import { useCircosStore } from "../../../store/circosStore";
import type { CircosProject, LinkLayer, LinkRule } from "../contract";
import { ColourField } from "../ColourField";
import { summaries, withRule } from "../circosModel";
import { Line, Note, Pick, useProject, type StepProps } from "./bits";

function RuleFields({ p, l, setRule }: { p: CircosProject; l: LinkLayer; setRule: (r: LinkRule) => void }) {
  const r = l.rule;
  if (r.kind === "shared_gene") {
    return (
      <Stack spacing={1}>
        <Note>Coloured by the gene's log2 FC: the first colour for up, the second for down.</Note>
        <Pick label="Pairs" value={r.pairs} width={170}
          options={[{ value: "all", label: "Every pair" }, { value: "chain", label: "Next pathway only" }]}
          onChange={(v) => setRule({ ...r, pairs: v })} />
      </Stack>
    );
  }
  if (r.kind === "co_association") {
    const k = p.tracks.find((x) => x.id === r.track_id);
    const cols = k?.columns ?? [];
    const chosen = r.columns === "all" ? cols.map((_, j) => j) : r.columns;
    return (
      <Stack spacing={1}>
        <Line>
          <NumberField size="small" label="|r| at least" value={r.min_abs} min={0} step={0.05} sx={{ width: 100 }} onCommit={(v) => setRule({ ...r, min_abs: v })} />
          <Typography variant="body2" color="text.secondary">with the same score</Typography>
        </Line>
        {!cols.length && <Note>Add a score to the Genes table first.</Note>}
        {cols.length > 1 && (
          <Stack direction="row" useFlexGap flexWrap="wrap">
            {cols.map((c, j) => (
              <FormControlLabel key={j} label={<Typography variant="body2">{c.label}</Typography>}
                control={<Checkbox size="small" checked={chosen.includes(j)} onChange={(e) => {
                  const next = e.target.checked ? [...chosen, j].sort((a, b) => a - b) : chosen.filter((x) => x !== j);
                  setRule({ ...r, columns: next.length === cols.length ? "all" : next });
                }} />} />
            ))}
          </Stack>
        )}
        <Stack>
          <FormControlLabel label={<Typography variant="body2">Only between different pathways</Typography>}
            control={<Switch size="small" checked={r.between_sectors_only} onChange={(e) => setRule({ ...r, between_sectors_only: e.target.checked })} />} />
          <FormControlLabel label={<Typography variant="body2">Only same sign (both + or both −)</Typography>}
            control={<Switch size="small" checked={r.same_sign} onChange={(e) => setRule({ ...r, same_sign: e.target.checked })} />} />
          <FormControlLabel label={<Typography variant="body2">One end per gene (its first pathway)</Typography>}
            control={<Switch size="small" checked={r.endpoint === "first"} onChange={(e) => setRule({ ...r, endpoint: e.target.checked ? "first" : "all" })} />} />
        </Stack>
      </Stack>
    );
  }
  return <Note>The gene pairs of the Links table; one colour and legend entry per Group.</Note>;
}

function LayerCard({ p, l, setLayer }: { p: CircosProject; l: LinkLayer; setLayer: (fn: (l: LinkLayer) => LinkLayer, coalesce?: string) => void }) {
  const resolve = useCircosStore((s) => s.resolve);
  const [open, setOpen] = useState(false);
  const count = resolve?.ok ? resolve.links.find((x) => x.id === l.id) : undefined;
  const shared = l.rule.kind === "shared_gene";
  return (
    <Box sx={{ border: 1, borderColor: "divider", borderRadius: 1, p: 0.75, opacity: l.show ? 1 : 0.6 }}>
      <Stack direction="row" spacing={0.5} alignItems="center">
        <Switch size="small" checked={l.show} onChange={(e) => setLayer((x) => ({ ...x, show: e.target.checked }))} slotProps={{ input: { "aria-label": "Show links" } }} />
        <TextField variant="standard" value={l.label} fullWidth slotProps={{ htmlInput: { "aria-label": "Link layer name", style: { fontSize: 13 } } }}
          onChange={(e) => setLayer((x) => ({ ...x, label: e.target.value }), `link-label:${l.id}`)} />
        <ColourField label={shared ? "Colour (up)" : "Colour"} value={l.colour} size={18} onChange={(c) => c && setLayer((x) => ({ ...x, colour: c }), `lc:${l.id}`)} />
        {shared && <ColourField label="Colour (down)" value={l.colour_down ?? "#2874A6"} size={18} onChange={(c) => c && setLayer((x) => ({ ...x, colour_down: c }), `lcd:${l.id}`)} />}
        <IconButton size="small" aria-label={open ? "Fewer settings" : "More settings"} onClick={() => setOpen(!open)}>
          {open ? <ExpandLessIcon sx={{ fontSize: 18 }} /> : <ExpandMoreIcon sx={{ fontSize: 18 }} />}
        </IconButton>
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ pl: 5.5 }}>
        {count ? `${count.n} links${count.n_dropped ? ` (${count.n_dropped} more not shown)` : ""}` : "—"}
      </Typography>
      <Collapse in={open} unmountOnExit>
        <Stack spacing={1.25} sx={{ mt: 1 }}>
          <RuleFields p={p} l={l} setRule={(rule) => setLayer((x) => withRule(x, rule))} />
          <Line>
            <Pick label="Draw as" value={l.style} width={110}
              options={[{ value: "ribbon", label: "Ribbons" }, { value: "line", label: "Lines" }]}
              onChange={(v) => setLayer((x) => ({ ...x, style: v, width: v === "ribbon" ? 0.6 : 2 }))} />
            <NumberField size="small" label={l.style === "ribbon" ? "Width (cell)" : "Line width"} value={l.width}
              min={l.style === "ribbon" ? 0.1 : 0.5} max={l.style === "ribbon" ? 1 : 4} step={0.1} sx={{ width: 100 }}
              onCommit={(v) => setLayer((x) => ({ ...x, width: v }))} />
          </Line>
          <Box sx={{ px: 1 }}>
            <Typography variant="caption" color="text.secondary">Opacity {Math.round(l.alpha * 100)} %</Typography>
            <Slider size="small" value={l.alpha} min={0.05} max={1} step={0.05} aria-label="Opacity"
              onChange={(_, v) => setLayer((x) => ({ ...x, alpha: v as number }), `alpha:${l.id}`)} />
          </Box>
          <Line>
            <FormControlLabel sx={{ mr: 0 }} label={<Typography variant="body2">At most</Typography>}
              control={<Checkbox size="small" checked={l.max_links !== null} onChange={(e) => setLayer((x) => ({ ...x, max_links: e.target.checked ? 60 : null }))} />} />
            <NumberField size="small" value={l.max_links ?? 60} min={1} max={100000} sx={{ width: 90 }} disabled={l.max_links === null}
              onCommit={(v) => setLayer((x) => ({ ...x, max_links: Math.round(v) }))} />
            <Typography variant="body2">links{l.rule.kind === "co_association" ? " (strongest first)" : ""}</Typography>
          </Line>
          {l.rule.kind === "co_association" && (
            <FormControlLabel label={<Typography variant="body2">One colour per column</Typography>}
              control={<Switch size="small" checked={!!l.colour_by_column} onChange={(e) => setLayer((x) => ({ ...x, colour_by_column: e.target.checked }))} />} />
          )}
          <TextField size="small" label="Legend text" placeholder="Automatic" value={l.legend_label}
            slotProps={{ inputLabel: { shrink: true } }}
            onChange={(e) => setLayer((x) => ({ ...x, legend_label: e.target.value }), `ll:${l.id}`)} />
        </Stack>
      </Collapse>
    </Box>
  );
}

/** Step 5: the link layers drawn inside the rings (derived: shared genes, co-correlation, the Links table). */
export function LinksStep({ step, expanded, onToggle }: StepProps) {
  const [p, setP] = useProject();
  const resolve = useCircosStore((s) => s.resolve);
  const sum = summaries(p, resolve);
  const setLayer = (id: string) => (fn: (l: LinkLayer) => LinkLayer, coalesce?: string) =>
    setP((q) => ({ ...q, links: q.links.map((l) => (l.id === id ? fn(l) : l)) }), coalesce ? { coalesce } : undefined);
  return (
    <RailSection step={step} title="Links" summary={sum.links} done={p.links.some((l) => l.show)} expanded={expanded} onToggle={onToggle}>
      <Stack spacing={1}>
        {p.links.map((l) => <LayerCard key={l.id} p={p} l={l} setLayer={setLayer(l.id)} />)}
        <Note>Layers are drawn in this order (the first at the bottom). Rows in the Links table (More data) add a third layer.</Note>
      </Stack>
    </RailSection>
  );
}
