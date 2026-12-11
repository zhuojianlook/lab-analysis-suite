import { FormControlLabel, Stack, Switch, TextField, Typography } from "@mui/material";
import { RailSection, RailHeading } from "../../shared/RailSection";
import { useCircosStore } from "../../../store/circosStore";
import type { CircosText } from "../contract";
import { summaries } from "../circosModel";
import { Line, Note, useProject, type StepProps } from "./bits";

type Group = CircosText["groups"][number];

/** n of a group as typed: an integer 1–100000, else null. */
export function parseGroupN(raw: string): number | null {
  const s = raw.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 100000 ? n : null;
}

/** Step 6: name, title, the two groups compared, centre text, footer. The figure legend is in the
 *  Legend & methods panel beside the figure. */
export function TextStep({ step, expanded, onToggle }: StepProps) {
  const [p, setP] = useProject();
  const resolve = useCircosStore((s) => s.resolve);
  const sum = summaries(p, resolve);
  const t = p.text;
  const setT = (patch: Partial<CircosText>, key?: string) => setP((q) => ({ ...q, text: { ...q.text, ...patch } }), key ? { coalesce: key } : undefined);
  const groups: Group[] = [0, 1].map((i) => t.groups[i] ?? { name: "", n: null });
  const setGroup = (i: number, patch: Partial<Group>) => setP((q) => {
    const gs: Group[] = [0, 1].map((j) => q.text.groups[j] ?? { name: "", n: null });
    gs[i] = { ...gs[i], ...patch };
    const keep = gs.some((x) => x.name.trim() || x.n !== null) ? gs : [];
    return { ...q, text: { ...q.text, groups: keep } };
  }, { coalesce: `group:${i}:${Object.keys(patch)[0]}` });

  return (
    <RailSection step={step} title="Text" summary={sum.text} expanded={expanded} onToggle={onToggle}>
      <Stack spacing={1.5}>
        <TextField size="small" label="Name (used for file names)" value={p.name}
          onChange={(e) => setP((q) => ({ ...q, name: e.target.value }), { coalesce: "name" })} />
        <FormControlLabel label={<Typography variant="body2">Title on the figure</Typography>}
          control={<Switch size="small" checked={t.show_title} onChange={(e) => setT({ show_title: e.target.checked })} />} />
        <TextField size="small" label="Title" value={t.title} multiline maxRows={3}
          helperText={t.show_title ? "Also starts the figure legend." : "Not drawn on the figure; it starts the figure legend (journals put the title there)."}
          onChange={(e) => setT({ title: e.target.value }, "title")} />

        <RailHeading>Groups compared</RailHeading>
        <Note>log2 FC = group 1 compared with group 2. Used in the centre text, the link legend and the figure legend.</Note>
        {groups.map((g, i) => (
          <Line key={i}>
            <TextField size="small" label={`Group ${i + 1}`} placeholder={i === 0 ? "e.g. Treated" : "e.g. control"} value={g.name}
              sx={{ flex: "1 1 150px" }} slotProps={{ inputLabel: { shrink: true } }}
              onChange={(e) => setGroup(i, { name: e.target.value })} />
            <TextField size="small" label="Samples (n)" value={g.n === null ? "" : String(g.n)} sx={{ width: 110 }}
              slotProps={{ htmlInput: { inputMode: "numeric" }, inputLabel: { shrink: true } }}
              onChange={(e) => setGroup(i, { n: parseGroupN(e.target.value) })} />
          </Line>
        ))}

        <TextField size="small" label="Centre text" value={t.centre} multiline minRows={3} maxRows={6} onChange={(e) => setT({ centre: e.target.value }, "centre")}
          helperText={resolve?.ok && resolve.centre ? `Shows: ${resolve.centre.replace(/\n/g, " / ")}` : undefined} />
        <Note>{"{comparison} group 1 vs group 2 · {samples} n1 vs n2 samples · {genes} genes on the ring · {positions} gene positions · {pathways} pathways · {release} e.g. MSigDB 7.4. An empty line is left out."}</Note>
        <FormControlLabel label={<Typography variant="body2">Gene count under each pathway name</Typography>}
          control={<Switch size="small" checked={t.show_gene_counts} onChange={(e) => setT({ show_gene_counts: e.target.checked })} />} />
        <FormControlLabel label={<Typography variant="body2">Automatic footer (one line)</Typography>}
          control={<Switch size="small" checked={t.footer_auto} onChange={(e) => setT({
            footer_auto: e.target.checked,
            ...(!e.target.checked && !t.footer && resolve?.ok ? { footer: resolve.footer } : {}),
          })} />} />
        {t.footer_auto ? (
          resolve?.ok && resolve.footer ? <Note>{resolve.footer}</Note> : null
        ) : (
          <TextField size="small" label="Footer" value={t.footer} multiline minRows={2} maxRows={6} onChange={(e) => setT({ footer: e.target.value }, "footer")}
            helperText="Empty = no footer." />
        )}
        <Note>The figure legend and methods text are in the Legend &amp; methods panel beside the figure.</Note>
      </Stack>
    </RailSection>
  );
}
