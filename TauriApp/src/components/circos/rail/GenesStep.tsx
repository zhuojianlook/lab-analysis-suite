import { useState } from "react";
import { Checkbox, FormControlLabel, Stack, Switch, Typography } from "@mui/material";
import { RailSection } from "../../shared/RailSection";
import { NumberField } from "../../shared/NumberField";
import { useCircosStore } from "../../../store/circosStore";
import type { GeneFilter } from "../contract";
import { countKept, foldFromLog2, genesTable, log2FromFold, summaries } from "../circosModel";
import { Line, Note, useProject, type StepProps } from "./bits";

/** Step 2: which genes of the Genes table go on the ring: |FC| ≥ x (stored as log2) and adjusted p ≤ y. */
export function GenesStep({ step, expanded, onToggle }: StepProps) {
  const [p, setP] = useProject();
  const resolve = useCircosStore((s) => s.resolve);
  const [fcNote, setFcNote] = useState<{ text: string; n: number } | null>(null);
  const g = genesTable(p);
  const f = p.filter;
  const setF = (patch: Partial<GeneFilter>) => setP((q) => ({ ...q, filter: { ...q.filter, ...patch } }));
  const sum = summaries(p, resolve);
  const local = g ? countKept(g, f) : { kept: 0, total: 0 };
  if (!g || !local.total) {
    return (
      <RailSection step={step} title="Genes on the ring" summary={sum.genes} expanded={expanded} onToggle={onToggle}>
        <Note>Fill the Genes table in step 1 first.</Note>
      </RailSection>
    );
  }
  const kept = resolve?.ok && resolve.genes_total === local.total ? resolve.genes_kept : local.kept;
  const minAbs = f.fold_change?.min_abs ?? 1;
  const pMax = f.p?.max ?? 0.01;

  return (
    <RailSection step={step} title="Genes on the ring" summary={sum.genes} done={kept > 0} expanded={expanded} onToggle={onToggle}>
      <Stack spacing={1.25}>
        <FormControlLabel label="Only genes that pass the filter"
          control={<Switch size="small" checked={f.enabled} onChange={(e) => setF({ enabled: e.target.checked })} />} />
        {f.enabled && (<>
          <Line>
            <NumberField key={`fc-${fcNote?.n ?? 0}`} size="small" label="Fold change at least" value={foldFromLog2(minAbs)} step={0.5} sx={{ width: 150 }}
              helperText={`|log2 FC| ≥ ${Number(minAbs.toPrecision(3))}, up or down`}
              onCommit={(v) => {
                const l = log2FromFold(v);
                if (l === null) { setFcNote((x) => ({ text: "A fold change of at least 1.", n: (x?.n ?? 0) + 1 })); return; }
                setFcNote(null);
                setF({ fold_change: { column: "log2 FC", scale: "log2", min_abs: l } });
              }} />
            <NumberField size="small" label="Adjusted p at most" value={pMax} min={0} max={1} step={0.01} sx={{ width: 140 }}
              onCommit={(v) => setF({ p: { column: "p-adj", max: v } })} />
          </Line>
          {fcNote && <Typography variant="caption" color="error">{fcNote.text}</Typography>}
        </>)}
        <Line>
          <FormControlLabel sx={{ mr: 0 }} label={<Typography variant="body2">At most</Typography>}
            control={<Checkbox size="small" checked={f.max_genes_per_sector !== null}
              onChange={(e) => setF({ max_genes_per_sector: e.target.checked ? 20 : null })} />} />
          <NumberField size="small" value={f.max_genes_per_sector ?? 20} min={1} max={500} sx={{ width: 80 }}
            disabled={f.max_genes_per_sector === null} onCommit={(v) => setF({ max_genes_per_sector: Math.round(v) })} />
          <Typography variant="body2">genes per pathway</Typography>
        </Line>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {f.enabled ? `${kept} of ${local.total} genes pass.` : `All ${local.total} genes are used.`}
        </Typography>
        {f.max_genes_per_sector !== null && <Note>The genes with the largest change are kept.</Note>}
      </Stack>
    </RailSection>
  );
}
