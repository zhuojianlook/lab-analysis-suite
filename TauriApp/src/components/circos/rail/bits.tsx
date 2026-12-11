import type { ReactNode } from "react";
import { MenuItem, Stack, TextField, Typography } from "@mui/material";
import { useCircosStore, type SetOptions } from "../../../store/circosStore";
import type { CircosProject } from "../contract";

/** The project and its setter (every rail step uses these). */
export function useProject(): [CircosProject, (fn: (p: CircosProject) => CircosProject, opts?: SetOptions) => void] {
  const p = useCircosStore((s) => s.project);
  const set = useCircosStore((s) => s.setProject);
  return [p, set];
}

/** Props every rail step takes from CircosView. */
export interface StepProps {
  step: number;
  expanded: boolean;
  onToggle: (open: boolean) => void;
}

/** The app's global CSS lets select text overflow (for other tools); in this
 *  tool's narrow rail and dialogs long names must end in "…" instead of
 *  running over the arrow and the next field. */
export const CLIP_SELECTS = { "& .MuiSelect-select": { overflow: "hidden !important", textOverflow: "ellipsis" } } as const;

export const Note = ({ children }: { children: ReactNode }) => (
  <Typography variant="caption" color="text.secondary" component="div" sx={{ lineHeight: 1.5 }}>{children}</Typography>
);

export const Line = ({ children }: { children: ReactNode }) => (
  <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">{children}</Stack>
);

/** A small select of plain options. */
export function Pick<T extends string>({ label, value, options, onChange, width = 150, disabled }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; width?: number; disabled?: boolean;
}) {
  return (
    <TextField select size="small" label={label} value={value} disabled={disabled} sx={{ width }}
      onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>)}
    </TextField>
  );
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "⌘" on a Mac, "Ctrl+" elsewhere (for "⌘Z undoes it"). */
export const MOD = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "⌘" : "Ctrl+";

/** Short number for ranges / limits. */
export const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toPrecision(2)).replace(/^-/, "−");
