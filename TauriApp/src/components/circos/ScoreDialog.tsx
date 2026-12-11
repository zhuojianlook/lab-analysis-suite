import { useEffect, useState } from "react";
import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, TextField } from "@mui/material";
import { useCircosStore } from "../../store/circosStore";
import { addScore, genesTable, removeScore, renameScore, scoreNameError, scoresOf } from "./circosModel";

/** Add a score (two columns "<name> r", "<name> p"), rename one, or confirm removing one (spec §2.2). */
export function ScoreDialog() {
  const dialog = useCircosStore((s) => s.scoreDialog);
  const setDialog = useCircosStore((s) => s.setScoreDialog);
  const setP = useCircosStore((s) => s.setProject);
  const project = useCircosStore((s) => s.project);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setName(dialog?.mode === "rename" ? dialog.name : "");
    setError(null);
  }, [dialog]);
  const close = () => setDialog(null);
  const scores = scoresOf(genesTable(project));

  if (dialog?.mode === "remove") {
    return (
      <Dialog open onClose={close}>
        <DialogTitle>Remove the score “{dialog.name}”?</DialogTitle>
        <DialogContent>
          <DialogContentText>Its two columns ({dialog.name} r, {dialog.name} p) and its ring go. You can undo this.</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={close}>Cancel</Button>
          <Button color="error" variant="contained" onClick={() => { setP((q) => removeScore(q, dialog.name)); close(); }}>Remove</Button>
        </DialogActions>
      </Dialog>
    );
  }

  const rename = dialog?.mode === "rename" ? dialog.name : undefined;
  const submit = () => {
    const err = scoreNameError(name, scores, rename);
    if (err) { setError(err); return; }
    let failed: string | null = null;
    setP((q) => {
      const r = rename !== undefined ? renameScore(q, rename, name) : addScore(q, name);
      if ("error" in r) { failed = r.error; return q; }
      return r.project;
    });
    if (failed) { setError(failed); return; }
    close();
  };

  return (
    <Dialog open={!!dialog} onClose={close} maxWidth="xs" fullWidth>
      <DialogTitle>{rename !== undefined ? `Rename the score “${rename}”` : "Add a score"}</DialogTitle>
      <DialogContent>
        <DialogContentText variant="body2" sx={{ mb: 1.5 }}>
          {rename !== undefined
            ? "Both columns and the ring follow the new name."
            : "Adds two columns to the Genes table: the correlation r and its p value. Each score is one ring on the figure."}
        </DialogContentText>
        <TextField autoFocus fullWidth size="small" label="Score name" placeholder="e.g. Score A" value={name}
          error={!!error} helperText={error ?? (name.trim() ? `Columns: ${name.trim()} r, ${name.trim()} p` : " ")}
          onChange={(e) => { setName(e.target.value); setError(null); }}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }}
          slotProps={{ htmlInput: { maxLength: 60 } }} />
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>Cancel</Button>
        <Button variant="contained" onClick={submit}>{rename !== undefined ? "Rename" : "Add"}</Button>
      </DialogActions>
    </Dialog>
  );
}
