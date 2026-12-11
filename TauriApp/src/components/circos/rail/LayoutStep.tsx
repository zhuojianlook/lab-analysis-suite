import { Box, Button, FormControlLabel, MenuItem, Stack, Switch, TextField, Typography } from "@mui/material";
import { RailSection, RailHeading } from "../../shared/RailSection";
import { NumberField } from "../../shared/NumberField";
import { useCircosStore } from "../../../store/circosStore";
import type { CircosStyle, FontFamily } from "../contract";
import { Swatches } from "../../graph/PalettePicker";
import { FONTS, SECTOR_PALETTES, SIZE_PRESETS, applySizePreset, sizePresetOf, summaries, type SizePreset } from "../circosModel";
import { Line, Note, Pick, useProject, type StepProps } from "./bits";

const FONT_LABELS: [keyof CircosStyle["font"], string][] = [
  ["title", "Title"], ["sector", "Pathways"], ["gene", "Genes (max)"], ["centre", "Centre"], ["legend", "Legend"], ["footer", "Footer"],
];

/** Step 7: size, fonts, spacing, order, palette. */
export function LayoutStep({ step, expanded, onToggle }: StepProps) {
  const [p, setP] = useProject();
  const resolve = useCircosStore((s) => s.resolve);
  const sum = summaries(p, resolve);
  const st = p.style;
  const setS = (patch: Partial<CircosStyle>) => setP((q) => ({ ...q, style: { ...q.style, ...patch } }));
  const orderBy = st.gene_order_by ? `${st.gene_order_by.track_id}:${st.gene_order_by.column_index}` : "";
  return (
    <RailSection step={step} title="Size & fonts" summary={sum.size} expanded={expanded} onToggle={onToggle}>
      <Stack spacing={1.25}>
        <Line>
          {(Object.keys(SIZE_PRESETS) as SizePreset[]).map((k) => (
            <Button key={k} size="small" variant={sizePresetOf(p) === k ? "contained" : "outlined"} disableElevation
              onClick={() => setP((q) => applySizePreset(q, k))}>{SIZE_PRESETS[k].label}</Button>
          ))}
        </Line>
        {sizePresetOf(p) === "journal" && <Note>{st.width_in} × {st.height_in} in (180 mm page width), fonts 6–9 pt as printed, no title: the figure legend is in the Legend &amp; methods panel beside the figure.</Note>}
        {sizePresetOf(p) === "poster" && <Note>For slides and posters. Shrunk to a journal page, its text gets too small: use Journal for papers.</Note>}
        <Line>
          <NumberField size="small" label="Width (in)" value={st.width_in} min={4} max={30} step={0.5} sx={{ width: 100 }} onCommit={(v) => setS({ width_in: v })} />
          <NumberField size="small" label="Height (in)" value={st.height_in} min={4} max={30} step={0.5} sx={{ width: 100 }} onCommit={(v) => setS({ height_in: v })} />
          <NumberField size="small" label="dpi (PNG/TIFF)" value={st.dpi} min={72} max={1200} step={50} sx={{ width: 110 }} onCommit={(v) => setS({ dpi: Math.round(v) })} />
        </Line>
        <Line>
          <Pick<FontFamily> label="Font" value={st.font_family} width={170} options={FONTS.map((f) => ({ value: f, label: f }))} onChange={(v) => setS({ font_family: v })} />
          <Pick label="Legend" value={st.legend} width={110} options={[{ value: "right", label: "Right" }, { value: "none", label: "None" }]} onChange={(v) => setS({ legend: v })} />
          <Pick label="Background" value={st.background} width={130} options={[{ value: "white", label: "White" }, { value: "transparent", label: "Transparent" }]} onChange={(v) => setS({ background: v })} />
        </Line>
        <RailHeading>Font sizes (pt)</RailHeading>
        <FormControlLabel label={<Typography variant="body2">Shrink text with smaller figures</Typography>}
          control={<Switch size="small" checked={st.scale_text} onChange={(e) => setS({ scale_text: e.target.checked })} />} />
        {st.scale_text && (st.width_in < 12 || st.height_in < 10) && (
          <Note>Sizes below are for 12 × 10 in; at this size they print at about {Math.round(Math.min(1, st.width_in / 12, st.height_in / 10) * 100)}% (not below 5 pt).</Note>
        )}
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 1 }}>
          {FONT_LABELS.map(([k, label]) => (
            <NumberField key={k} size="small" label={label} value={st.font[k]} min={4} max={36} step={0.5}
              onCommit={(v) => setS({ font: { ...st.font, [k]: v } })} />
          ))}
        </Box>
        <RailHeading>Circle</RailHeading>
        <Line>
          <NumberField size="small" label="Gap (°)" value={st.gap_deg} min={0.5} max={15} step={0.5} sx={{ width: 90 }} onCommit={(v) => setS({ gap_deg: v })} />
          <NumberField size="small" label="Start (°)" value={st.start_deg} min={0} max={360} step={5} sx={{ width: 90 }} onCommit={(v) => setS({ start_deg: v })} />
          <NumberField size="small" label="Arc thickness" value={st.sector_ring_height} min={0.01} max={0.1} step={0.005} sx={{ width: 110 }} onCommit={(v) => setS({ sector_ring_height: v })} />
        </Line>
        <FormControlLabel label={<Typography variant="body2">Ring numbers in the gap (3, 4.1…)</Typography>}
          control={<Switch size="small" checked={st.ring_labels} onChange={(e) => setS({ ring_labels: e.target.checked })} />} />
        <Line>
          <Pick label="Genes in a pathway by" value={st.gene_order} width={170}
            options={[{ value: "value", label: "Value" }, { value: "name", label: "Name (A → Z)" }, { value: "as_entered", label: "Table order" }]}
            onChange={(v) => setS({ gene_order: v })} />
          {st.gene_order === "value" && (
            <TextField select size="small" label="Value from" value={orderBy} sx={{ width: 170 }}
              slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
              onChange={(e) => {
                const [tid, ci] = e.target.value.split(":");
                setS({ gene_order_by: e.target.value ? { track_id: tid, column_index: Number(ci) } : null });
              }}>
              <MenuItem value=""><em>First ring</em></MenuItem>
              {p.tracks.flatMap((k) => k.columns.map((c, j) => (
                <MenuItem key={`${k.id}:${j}`} value={`${k.id}:${j}`}>{k.columns.length > 1 ? `${k.label} · ${c.label}` : k.label}</MenuItem>
              )))}
            </TextField>
          )}
        </Line>
        {st.gene_order === "value" && (
          <FormControlLabel label={<Typography variant="body2">High → low</Typography>}
            control={<Switch size="small" checked={st.gene_order_desc} onChange={(e) => setS({ gene_order_desc: e.target.checked })} />} />
        )}
        <RailHeading>Pathway colours</RailHeading>
        <Line>
          <TextField select size="small" label="Palette" value={st.palette in SECTOR_PALETTES ? st.palette : ""} sx={{ width: 170 }}
            onChange={(e) => setS({ palette: e.target.value })}>
            {Object.entries(SECTOR_PALETTES).map(([name, cols]) => (
              <MenuItem key={name} value={name}><Stack spacing={0.25}><span>{name}</span><Swatches colors={cols} width={120} height={8} /></Stack></MenuItem>
            ))}
          </TextField>
          <Button size="small" disabled={!p.sectors.length} onClick={() => setP((q) => {
            const pal = SECTOR_PALETTES[q.style.palette] ?? Object.values(SECTOR_PALETTES)[0];
            return { ...q, sectors: q.sectors.map((s, i) => ({ ...s, colour: pal[i % pal.length] })) };
          })}>Apply to all pathways</Button>
        </Line>
      </Stack>
    </RailSection>
  );
}
