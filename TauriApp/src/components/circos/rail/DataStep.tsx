import { useState, type ReactNode } from "react";
import { Box, Button, Collapse, Stack, Typography } from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import { RailSection } from "../../shared/RailSection";
import { FileDropZone } from "../../shared/FileDropZone";
import { useCircosStore } from "../../../store/circosStore";
import type { CircosTable } from "../contract";
import {
  MAX_SCORES, T_CHECK, T_GENES, T_LINKS, T_PANEL, T_PATHWAYS, countKept, filledRows, scoresOf, summaries, tableById,
} from "../circosModel";
import { ExampleBanner } from "../ExampleBanner";
import { Note, plural, useProject, type StepProps } from "./bits";

const ACCEPT = ".json,.xlsx,.xlsm,.xls,.csv,.tsv,.txt";

/** One table of the list: name, what is in it, Show. */
function TableRow({ t, detail, first, children }: { t: CircosTable | undefined; detail: string; first?: boolean; children?: ReactNode }) {
  const selectTable = useCircosStore((s) => s.selectTable);
  const setCanvasTab = useCircosStore((s) => s.setCanvasTab);
  if (!t) return null;
  return (
    <Box sx={{ px: 1, py: 0.5, borderTop: first ? 0 : 1, borderColor: "divider" }}>
      <Stack direction="row" alignItems="center" spacing={1}>
        <Box sx={{ minWidth: 0, flexGrow: 1 }}>
          <Typography variant="body2">{t.name}</Typography>
          <Typography variant="caption" color="text.secondary" noWrap component="div" title={t.source?.file ? `Filled from ${t.source.file}` : undefined}>
            {detail}{t.source?.file ? ` · from ${t.source.file}` : ""}
          </Typography>
        </Box>
        <Button size="small" onClick={() => { selectTable(t.id); setCanvasTab("data"); }}>Show</Button>
      </Stack>
      {children}
    </Box>
  );
}

/** Step 1: the fixed tables (type or paste in the Data tab), Add score…, Fill from files…, open a saved plot. */
export function DataStep({ step, expanded, onToggle, onOpenProjectFile }: StepProps & { onOpenProjectFile: (f: File) => void }) {
  const [p] = useProject();
  const resolve = useCircosStore((s) => s.resolve);
  const setFill = useCircosStore((s) => s.setFill);
  const setScoreDialog = useCircosStore((s) => s.setScoreDialog);
  const [more, setMore] = useState(false);
  const g = tableById(p, T_GENES);
  const pw = tableById(p, T_PATHWAYS);
  const nGenes = g ? countKept(g, { ...p.filter, enabled: false }).total : 0;
  const nScores = scoresOf(g).length;
  const pwRows = filledRows(pw);
  const nPathways = new Set((pw?.rows ?? []).map((r) => (r[1] ?? "").trim()).filter(Boolean)).size;
  const sum = summaries(p, resolve);
  const optional = [T_CHECK, T_PANEL, T_LINKS].map((id) => tableById(p, id));
  const optionalRows = optional.reduce((n, t) => n + filledRows(t), 0);

  const onFiles = (files: File[]) => {
    const json = files.filter((f) => /\.json$/i.test(f.name));
    const other = files.filter((f) => !/\.json$/i.test(f.name));
    if (json[0]) onOpenProjectFile(json[0]);
    if (other.length) setFill({ files: other });
  };

  return (
    <RailSection step={step} title="Data" summary={sum.data} done={nGenes > 0} expanded={expanded} onToggle={onToggle}>
      <Stack spacing={1.25}>
        <ExampleBanner />
        <Note>Type or paste your data into these tables in the Data tab (copy a block in Excel and paste it into a cell).</Note>
        <Box sx={{ border: 1, borderColor: "divider", borderRadius: 1 }}>
          <TableRow t={g} first detail={nGenes ? `${plural(nGenes, "gene")} · ${plural(nScores, "score")}` : "empty"}>
            <Stack direction="row" spacing={0.5} sx={{ mt: 0.25 }}>
              <Button size="small" startIcon={<AddIcon />} disabled={nScores >= MAX_SCORES} onClick={() => setScoreDialog({ mode: "add" })}>Add score…</Button>
              <Button size="small" startIcon={<UploadFileIcon />} onClick={() => setFill({ files: [] })}>Fill from files…</Button>
            </Stack>
          </TableRow>
          <TableRow t={pw} detail={pwRows ? `${plural(pwRows, "row")} · ${plural(nPathways, "pathway")}` : "empty: pathways from MSigDB (step 3)"} />
          <Box sx={{ borderTop: 1, borderColor: "divider" }}>
            <Button size="small" fullWidth sx={{ justifyContent: "flex-start", px: 1 }} onClick={() => setMore(!more)}
              endIcon={more ? <ExpandLessIcon /> : <ExpandMoreIcon />}>
              More data (optional){!more && optionalRows ? ` · ${plural(optionalRows, "row")}` : ""}
            </Button>
          </Box>
          <Collapse in={more} unmountOnExit>
            {optional.map((t) => <TableRow key={t?.id} t={t} detail={filledRows(t) ? plural(filledRows(t), "row") : "empty"} />)}
          </Collapse>
        </Box>
        <FileDropZone accept={ACCEPT} onFiles={onFiles} title="Drop a file here or click to choose"
          hint="A saved plot (.circos.json) opens; an Excel or CSV file goes to Fill from files…" />
      </Stack>
    </RailSection>
  );
}
