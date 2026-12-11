import { useMemo, useState } from "react";
import { Alert, Box, Button, Chip, Menu, MenuItem, Stack, Typography } from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import { useCircosStore } from "../../../store/circosStore";
import type { CircosTable } from "../contract";
import { CircosGrid } from "../CircosGrid";
import { FIXED_IDS, MAX_SCORES, T_CHECK, T_GENES, T_LINKS, T_PANEL, T_PATHWAYS, filledRows, scoresOf, tableHints } from "../circosModel";
import { ExampleBanner } from "../ExampleBanner";

const HELP: Record<string, string> = {
  [T_GENES]: "One row per gene. Other symbols: other names of the gene, separated by , ; or |. Each score has an r and a p column; leave r blank when there is no value.",
  [T_PATHWAYS]: "One row per gene and pathway. When this table has rows, its pathways are the sectors of the circle.",
  [T_CHECK]: "Optional: gene counts per pathway from another tool, to compare with the figure. Genes on panel = all genes of the pathway on the panel; Modulated = how many passed that tool's filter.",
  [T_PANEL]: "Optional: every gene on the panel (used for pathway sizes).",
  [T_LINKS]: "Optional: pairs of genes to join with a line; one colour per Group.",
};

/** The grid of one fixed table, with its hints (used by the Data tab and the Gene ↔ pathway tab). */
export function FixedTableEditor({ table, maxHeight }: { table: CircosTable; maxHeight: string }) {
  const setP = useCircosStore((s) => s.setProject);
  const undo = useCircosStore((s) => s.undo);
  const redo = useCircosStore((s) => s.redo);
  const setScoreDialog = useCircosStore((s) => s.setScoreDialog);
  const [note, setNote] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ el: HTMLElement; score: string } | null>(null);
  const hints = useMemo(() => tableHints(table), [table]);
  const change = (fn: (x: CircosTable) => CircosTable, coalesce?: string) =>
    setP((q) => {
      let hit = false;
      const tables = q.tables.map((x) => {
        if (x.id !== table.id) return x;
        const n = fn(x);
        hit = n !== x;
        return n;
      });
      return hit ? { ...q, tables } : q;
    }, coalesce ? { coalesce } : undefined);

  return (
    <Stack spacing={1} sx={{ minHeight: 0, minWidth: 0 }}>
      {note && <Alert severity="info" onClose={() => setNote(null)} sx={{ py: 0 }}>{note}</Alert>}
      <CircosGrid table={table} onChange={change} onUndo={undo} onRedo={redo} onNote={setNote} maxHeight={maxHeight}
        onScoreMenu={table.id === T_GENES ? (score, el) => setMenu({ el, score }) : undefined} />
      {hints.length > 0 && (
        <Box component="ul" sx={{ m: 0, pl: 2.25 }}>
          {hints.map((h) => <Typography key={h} component="li" variant="caption" color="warning.main">{h}</Typography>)}
        </Box>
      )}
      <Menu anchorEl={menu?.el} open={!!menu} onClose={() => setMenu(null)}>
        <MenuItem dense onClick={() => { if (menu) setScoreDialog({ mode: "rename", name: menu.score }); setMenu(null); }}>Rename score…</MenuItem>
        <MenuItem dense sx={{ color: "error.main" }} onClick={() => { if (menu) setScoreDialog({ mode: "remove", name: menu.score }); setMenu(null); }}>
          Remove score
        </MenuItem>
      </Menu>
    </Stack>
  );
}

/** The Data tab: the five fixed tables, one at a time, editable like a spreadsheet. */
export function DataPane() {
  const project = useCircosStore((s) => s.project);
  const selected = useCircosStore((s) => s.selectedTableId);
  const selectTable = useCircosStore((s) => s.selectTable);
  const setScoreDialog = useCircosStore((s) => s.setScoreDialog);
  const setFill = useCircosStore((s) => s.setFill);
  const tables = FIXED_IDS.map((id) => project.tables.find((t) => t.id === id)).filter((t): t is CircosTable => !!t);
  const t = tables.find((x) => x.id === selected) ?? tables[0];
  if (!t) return null;
  const nScores = scoresOf(t).length;

  return (
    <Stack spacing={1.25} sx={{ minHeight: 0, minWidth: 0 }}>
      <ExampleBanner />
      <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap" alignItems="center">
        {tables.map((x) => {
          const n = filledRows(x);
          return (
            <Chip key={x.id} size="small" label={n ? `${x.name} · ${n}` : x.name} color={x.id === t.id ? "primary" : "default"}
              variant={x.id === t.id ? "filled" : "outlined"} onClick={() => selectTable(x.id)} />
          );
        })}
        <Box sx={{ flexGrow: 1 }} />
        {t.id === T_GENES && (
          <Button size="small" startIcon={<AddIcon />} disabled={nScores >= MAX_SCORES} onClick={() => setScoreDialog({ mode: "add" })}>Add score…</Button>
        )}
        <Button size="small" startIcon={<UploadFileIcon />} onClick={() => setFill({ files: [] })}>Fill from files…</Button>
      </Stack>
      <Typography variant="caption" color="text.secondary">{HELP[t.id]}</Typography>
      <FixedTableEditor table={t} maxHeight="calc(100vh - 290px)" />
    </Stack>
  );
}
