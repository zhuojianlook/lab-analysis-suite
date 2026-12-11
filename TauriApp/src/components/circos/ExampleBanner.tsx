import { Alert, Button, IconButton, Stack, Tooltip } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import { useCircosStore } from "../../store/circosStore";
import { clearTables } from "./circosModel";

/** "Example data (made up) — replace it with yours." with Clear tables / New… (spec §1). × only hides it. */
export function ExampleBanner() {
  const example = useCircosStore((s) => !!s.project.example);
  const setP = useCircosStore((s) => s.setProject);
  const setNewOpen = useCircosStore((s) => s.setNewOpen);
  if (!example) return null;
  return (
    <Alert severity="info" sx={{ py: 0.25, alignItems: "center" }}
      action={
        <Stack direction="row" spacing={0.5} alignItems="center">
          <Button color="inherit" size="small" onClick={() => setP((q) => clearTables(q))}>Clear tables</Button>
          <Button color="inherit" size="small" onClick={() => setNewOpen(true)}>New…</Button>
          <Tooltip title="Hide this note">
            <IconButton color="inherit" size="small" aria-label="Hide the example note"
              onClick={() => setP((q) => ({ ...q, example: false }), { undoable: false })}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      }>
      Example data (made up) — replace it with yours.
    </Alert>
  );
}
