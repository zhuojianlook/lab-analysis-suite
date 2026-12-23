/* Analysis settings of one QuantStudio run: baseline, threshold (run-wide and
   per gene), smoothing, inconclusive wells and the late-Ct flag. Shown beside
   the QC curves; every change is previewed there (nothing is saved) until
   Apply. The draft and the preview live in QpcrQcView. */

import {
  Alert, Box, Button, CircularProgress, Divider, FormControlLabel, IconButton, MenuItem, Stack, Switch, TextField,
  ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import type { CtGeneSettings, CtMode, CtSettings, QpcrQcGene, QpcrQcResponse } from "../../api/client";
import { NumberField } from "../shared/NumberField";
import { RailHeading } from "../shared/RailSection";
import { cleanGenes, describeFileSettings, roundSig } from "./qpcrSettings";
import { flagInfo } from "./qpcrLabels";

type GeneChoice = "run" | CtMode;

const thr = (v: number | null | undefined) => (v == null ? "–" : v.toFixed(3));

export function QpcrRunSettings({
  qc, shownGenes, draft, onChange, dirty, previewing, previewShown, applying, problems, error, onPreview, onApply, onReset, onClose,
}: {
  /** The saved analysis (file settings, plate, genes). */
  qc: QpcrQcResponse;
  /** Gene results currently shown (the preview's when there is one). */
  shownGenes: QpcrQcGene[];
  draft: CtSettings;
  onChange: (next: CtSettings) => void;
  /** The draft differs from the saved settings. */
  dirty: boolean;
  previewing: boolean;
  /** The QC view currently shows the preview of this draft. */
  previewShown: boolean;
  applying: boolean;
  problems: string[];
  error: string | null;
  onPreview: () => void;
  onApply: () => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const nCycles = qc.run.n_cycles ?? 60;
  const set = (patch: Partial<CtSettings>) => onChange({ ...draft, ...patch });
  const setGene = (gene: string, patch: Partial<CtGeneSettings>) => {
    const cur = { ...(draft.genes?.[gene] ?? {}), ...patch };
    onChange({ ...draft, genes: cleanGenes({ ...(draft.genes ?? {}), [gene]: cur }) });
  };
  const fileText = describeFileSettings(qc.file_settings);
  const geneBy = new Map(shownGenes.map((g) => [g.gene, g]));

  return (
    <Box sx={{ width: 360, flexShrink: 0, border: 1, borderColor: "divider", borderRadius: 1, display: "flex", flexDirection: "column", minHeight: 0, maxHeight: "100%" }}>
      <Stack direction="row" alignItems="center" sx={{ px: 1.5, py: 0.75, borderBottom: 1, borderColor: "divider" }}>
        <Typography variant="subtitle2" sx={{ flexGrow: 1 }} noWrap>Analysis settings · {qc.run.name}</Typography>
        <IconButton size="small" aria-label="Close the settings" onClick={onClose}><CloseIcon sx={{ fontSize: 18 }} /></IconButton>
      </Stack>
      <Box sx={{ px: 1.5, pb: 1.5, overflowY: "auto", flexGrow: 1 }}>
        {fileText && (
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
            {fileText} — shown for information; the app uses the settings below.
          </Typography>
        )}

        <RailHeading>Baseline</RailHeading>
        <ToggleButtonGroup fullWidth exclusive size="small" value={draft.baseline_mode}
          onChange={(_, v) => { if (v) set({ baseline_mode: v }); }}>
          <ToggleButton value="auto">Auto (per well)</ToggleButton>
          <ToggleButton value="fixed">Fixed cycles</ToggleButton>
        </ToggleButtonGroup>
        {draft.baseline_mode === "fixed" ? (
          <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
            <NumberField size="small" label="From cycle" value={draft.baseline_start} min={1} max={nCycles} step={1}
              onCommit={(v) => set({ baseline_start: Math.round(v) })} />
            <NumberField size="small" label="To cycle" value={draft.baseline_end} min={2} max={nCycles} step={1}
              onCommit={(v) => set({ baseline_end: Math.round(v) })} />
          </Stack>
        ) : (
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
            Each well's baseline ends a few cycles before its curve starts to rise, so early wells aren't biased.
          </Typography>
        )}

        <RailHeading>Threshold</RailHeading>
        <ToggleButtonGroup fullWidth exclusive size="small" value={draft.threshold_mode}
          onChange={(_, v) => { if (v) set({ threshold_mode: v }); }}>
          <ToggleButton value="auto">Auto (per gene)</ToggleButton>
          <ToggleButton value="fixed">Manual</ToggleButton>
        </ToggleButtonGroup>
        {draft.threshold_mode === "fixed" ? (
          <NumberField size="small" label="Threshold (ΔRn), all genes" value={draft.threshold} min={0.0001} max={100} step={0.01}
            onCommit={(v) => set({ threshold: v })} sx={{ mt: 1, width: 200 }} />
        ) : (
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
            Set in the middle of the exponential phase of each gene's amplified wells.
          </Typography>
        )}

        <RailHeading>Other</RailHeading>
        <FormControlLabel sx={{ ml: -0.5, display: "flex" }}
          control={<Switch size="small" checked={!!draft.smoothing} onChange={(e) => set({ smoothing: e.target.checked })} />}
          label={<Typography variant="body2">Smooth the curves</Typography>} />
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.75 }}>
          Averages each cycle with its neighbours. Off by default: it shifts every Ct slightly earlier.
        </Typography>
        <FormControlLabel sx={{ ml: -0.5, display: "flex" }}
          control={<Switch size="small" checked={!!draft.keep_inconclusive} onChange={(e) => set({ keep_inconclusive: e.target.checked })} />}
          label={<Typography variant="body2">Use the Ct of inconclusive wells</Typography>} />
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.75 }}>
          Inconclusive wells crossed the threshold but failed the amplification checks. Off: they count as undetermined.
        </Typography>
        <Stack direction="row" spacing={1} alignItems="center">
          <NumberField size="small" label="Late Ct at" value={draft.late_ct} min={1} max={nCycles} step={0.5}
            onCommit={(v) => set({ late_ct: v })} sx={{ width: 110 }} />
          <Typography variant="caption" color="text.secondary">Wells at or above it get a “Late Ct” flag (still used).</Typography>
        </Stack>

        {qc.genes.length > 0 && (
          <>
            <RailHeading>Per gene</RailHeading>
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.75 }}>
              “Run setting” follows the choices above. The current threshold of each gene is shown on the right.
            </Typography>
            <Stack spacing={1} divider={<Divider flexItem />}>
              {qc.genes.map(({ gene }) => {
                const o = draft.genes?.[gene] ?? {};
                const g = geneBy.get(gene);
                const tChoice: GeneChoice = o.threshold_mode ?? "run";
                const bChoice: GeneChoice = o.baseline_mode ?? "run";
                return (
                  <Box key={gene}>
                    <Stack direction="row" alignItems="center" spacing={1}>
                      <Typography variant="body2" sx={{ fontWeight: 600, flexGrow: 1 }} noWrap>{gene}</Typography>
                      {g?.flags.map((f) => (
                        <Tooltip key={f} title={flagInfo(f).help}>
                          <Typography variant="caption" color="warning.main">{flagInfo(f).short}</Typography>
                        </Tooltip>
                      ))}
                      <Typography variant="caption" color="text.secondary" noWrap>
                        now {thr(g?.threshold)} ({g?.threshold_mode === "fixed" ? "manual" : "auto"})
                        {g?.threshold_mode === "fixed" && g.threshold_auto != null ? ` · auto = ${thr(g.threshold_auto)}` : ""}
                      </Typography>
                    </Stack>
                    <Stack direction="row" spacing={1} sx={{ mt: 0.75 }}>
                      <TextField select size="small" label="Threshold" value={tChoice} sx={{ width: 130 }}
                        onChange={(e) => {
                          const v = e.target.value as GeneChoice;
                          setGene(gene, v === "run" ? { threshold_mode: undefined, threshold: undefined }
                            : { threshold_mode: v, threshold: v === "fixed" ? (o.threshold ?? roundSig(g?.threshold ?? draft.threshold)) : undefined });
                        }}>
                        <MenuItem value="run">Run setting</MenuItem>
                        <MenuItem value="auto">Auto</MenuItem>
                        <MenuItem value="fixed">Manual</MenuItem>
                      </TextField>
                      {tChoice === "fixed" && (
                        <NumberField size="small" label="ΔRn" value={o.threshold ?? draft.threshold} min={0.0001} max={100} step={0.01}
                          onCommit={(v) => setGene(gene, { threshold: v })} sx={{ width: 100 }} />
                      )}
                    </Stack>
                    <Stack direction="row" spacing={1} sx={{ mt: 0.75 }}>
                      <TextField select size="small" label="Baseline" value={bChoice} sx={{ width: 130 }}
                        onChange={(e) => {
                          const v = e.target.value as GeneChoice;
                          setGene(gene, v === "fixed"
                            ? { baseline_mode: v, baseline_start: o.baseline_start ?? draft.baseline_start, baseline_end: o.baseline_end ?? draft.baseline_end }
                            : { baseline_mode: v === "run" ? undefined : v, baseline_start: undefined, baseline_end: undefined });
                        }}>
                        <MenuItem value="run">Run setting</MenuItem>
                        <MenuItem value="auto">Auto</MenuItem>
                        <MenuItem value="fixed">Fixed</MenuItem>
                      </TextField>
                      {bChoice === "fixed" && (
                        <>
                          <NumberField size="small" label="From" value={o.baseline_start ?? draft.baseline_start} min={1} max={nCycles} step={1}
                            onCommit={(v) => setGene(gene, { baseline_start: Math.round(v) })} sx={{ width: 76 }} />
                          <NumberField size="small" label="To" value={o.baseline_end ?? draft.baseline_end} min={2} max={nCycles} step={1}
                            onCommit={(v) => setGene(gene, { baseline_end: Math.round(v) })} sx={{ width: 76 }} />
                        </>
                      )}
                    </Stack>
                  </Box>
                );
              })}
            </Stack>
          </>
        )}
      </Box>
      <Box sx={{ px: 1.5, py: 1, borderTop: 1, borderColor: "divider" }}>
        {problems.map((p) => <Alert key={p} severity="warning" sx={{ mb: 1, py: 0 }}>{p}</Alert>)}
        {error && <Alert severity="error" sx={{ mb: 1, py: 0 }}>{error}</Alert>}
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.75 }}>
          {!dirty ? "These are the saved settings."
            : previewing ? "Working out the preview…"
              : previewShown ? "The curves and table show a preview — nothing is saved until you apply."
                : "Changed — the preview updates in a moment."}
        </Typography>
        <Stack direction="row" spacing={1} alignItems="center">
          <Tooltip title="Back to the app's defaults (auto baseline and threshold, smoothing off)">
            <Button size="small" color="inherit" onClick={onReset} disabled={applying}>Reset to defaults</Button>
          </Tooltip>
          <Box sx={{ flexGrow: 1 }} />
          <Button size="small" onClick={onPreview} disabled={!dirty || previewing || previewShown || applying || problems.length > 0}>Preview</Button>
          <Button size="small" variant="contained" onClick={onApply} disabled={!dirty || applying || problems.length > 0}
            startIcon={applying ? <CircularProgress size={12} color="inherit" /> : undefined}>
            Apply
          </Button>
        </Stack>
      </Box>
    </Box>
  );
}
