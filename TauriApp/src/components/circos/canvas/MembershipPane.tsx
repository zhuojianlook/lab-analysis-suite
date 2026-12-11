import { useMemo, useState } from "react";
import {
  Autocomplete, Box, Button, Chip, FormControlLabel, IconButton, MenuItem, Stack, Switch, TextField, Tooltip, Typography,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import UndoIcon from "@mui/icons-material/Undo";
import { useCircosStore } from "../../../store/circosStore";
import { T_PATHWAYS, addManualMembership, genesTable, pathwayMode, setMembershipRemoved, tableById } from "../circosModel";
import { CheckChip } from "../rail/PathwaysStep";
import { FixedTableEditor } from "./DataPane";

const MAX_SHOWN = 1500;
const norm = (s: string) => s.trim().replace(/\*$/, "").toUpperCase();

/** The gene ↔ pathway list. Table mode: the Pathways table itself. MSigDB mode: the fetched rows, where a
 *  gene can be removed from a pathway or added by hand. */
export function MembershipPane() {
  const project = useCircosStore((s) => s.project);
  if (pathwayMode(project) === "table") {
    const t = tableById(project, T_PATHWAYS);
    return (
      <Stack spacing={1.25} sx={{ minHeight: 0, minWidth: 0 }}>
        <Typography variant="caption" color="text.secondary">In table mode the Pathways table is the gene ↔ pathway list.</Typography>
        {t && <FixedTableEditor table={t} maxHeight="calc(100vh - 260px)" />}
      </Stack>
    );
  }
  return <FetchedMemberships />;
}

function FetchedMemberships() {
  const project = useCircosStore((s) => s.project);
  const setP = useCircosStore((s) => s.setProject);
  const resolve = useCircosStore((s) => s.resolve);
  const [sector, setSector] = useState<string>("all");
  const [showRemoved, setShowRemoved] = useState(true);
  const [gene, setGene] = useState<string | null>("");
  const [addTo, setAddTo] = useState<string>("");

  const g = genesTable(project);
  const genes = useMemo(() => {
    if (!g) return [];
    const c = g.columns.indexOf(g.gene_column ?? g.columns[0]);
    return c < 0 ? [] : [...new Set(g.rows.map((r) => (r[c] ?? "").trim()).filter(Boolean))];
  }, [g]);
  const onRing = useMemo(() => {
    const m = new Map<string, Set<string>>();
    if (resolve?.ok) for (const s of resolve.sectors) m.set(s.id, new Set(s.genes.map(norm)));
    return m;
  }, [resolve]);
  const sectors = new Map(project.sectors.map((s) => [s.id, s]));
  const rows = project.memberships.filter((m) => (sector === "all" || m.sector_id === sector) && (showRemoved || !m.removed));
  const nRemoved = project.memberships.filter((m) => m.removed).length;
  const sum = resolve?.ok ? new Map(resolve.sectors.map((s) => [s.id, s])) : new Map();
  const target = addTo || (sector !== "all" ? sector : project.sectors[0]?.id ?? "");

  if (!project.sectors.length) {
    return (
      <Box sx={{ flexGrow: 1, display: "grid", placeItems: "center" }}>
        <Typography variant="body2" color="text.secondary">Fill the Pathways table, or choose Reactome pathways in step 3: their genes are listed here, and you can change them.</Typography>
      </Box>
    );
  }
  return (
    <Stack spacing={1.25} sx={{ minHeight: 0 }}>
      <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
        <TextField select size="small" label="Pathway" value={sector} sx={{ width: 260 }} onChange={(e) => setSector(e.target.value)}>
          <MenuItem value="all">All pathways</MenuItem>
          {project.sectors.map((s) => <MenuItem key={s.id} value={s.id}>{s.label}</MenuItem>)}
        </TextField>
        <FormControlLabel label={<Typography variant="body2">Show removed ({nRemoved})</Typography>}
          control={<Switch size="small" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} />} />
        {sector !== "all" && <CheckChip s={sum.get(sector)} />}
      </Stack>
      <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
        <Autocomplete freeSolo size="small" options={genes} value={gene} sx={{ width: 180 }}
          onInputChange={(_, v) => setGene(v)} onChange={(_, v) => setGene(v)}
          renderInput={(params) => <TextField {...params} label="Gene" />} />
        <TextField select size="small" label="to pathway" value={target} sx={{ width: 240 }} onChange={(e) => setAddTo(e.target.value)}>
          {project.sectors.map((s) => <MenuItem key={s.id} value={s.id}>{s.label}</MenuItem>)}
        </TextField>
        <Button size="small" variant="outlined" disabled={!gene?.trim() || !target}
          onClick={() => { const v = (gene ?? "").trim(); setP((q) => ({ ...q, memberships: addManualMembership(q.memberships, v, target) })); setGene(""); }}>
          Add
        </Button>
        <Typography variant="caption" color="text.secondary">Genes you remove stay removed when the genes are fetched again.</Typography>
      </Stack>
      <Box sx={{
        overflow: "auto", maxHeight: "calc(100vh - 280px)", border: 1, borderColor: "divider", borderRadius: 1, alignSelf: "flex-start", maxWidth: "100%",
        "& table": { borderCollapse: "collapse", fontSize: 12.5 },
        "& th": { position: "sticky", top: 0, bgcolor: "#2c2c2e", textAlign: "left", fontWeight: 500, px: 1, py: 0.5, zIndex: 1 },
        "& td": { px: 1, py: 0.25, borderBottom: "1px solid #3a3a3c" },
        "& tr.removed td.g, & tr.removed td.p": { textDecoration: "line-through", color: "text.disabled" },
      }}>
        <table>
          <thead><tr><th>Gene</th><th>Pathway</th><th>Matched as</th><th>On ring</th><th>Source</th><th /></tr></thead>
          <tbody>
            {rows.slice(0, MAX_SHOWN).map((m) => {
              const s = sectors.get(m.sector_id);
              const ring = !m.removed && onRing.get(m.sector_id)?.has(norm(m.gene));
              return (
                <tr key={`${m.sector_id}|${m.gene}`} className={m.removed ? "removed" : undefined}>
                  <td className="g">{m.gene}</td>
                  <td className="p">
                    <Stack direction="row" spacing={0.75} alignItems="center">
                      <Box sx={{ width: 10, height: 10, borderRadius: 0.5, bgcolor: s?.colour ?? "#999", flexShrink: 0 }} />
                      <span>{s?.label ?? m.sector_id}</span>
                    </Stack>
                  </td>
                  <td>{m.matched_as ?? ""}</td>
                  <td>{m.removed ? "" : resolve?.ok ? (ring ? "Yes" : <Typography variant="caption" color="text.secondary">Filtered out</Typography>) : ""}</td>
                  <td>{m.manual ? <Chip size="small" label="Added by hand" sx={{ height: 18, fontSize: 11 }} /> : "MSigDB"}</td>
                  <td>
                    {m.removed ? (
                      <Tooltip title="Restore"><IconButton size="small" aria-label={`Restore ${m.gene}`}
                        onClick={() => setP((q) => ({ ...q, memberships: setMembershipRemoved(q.memberships, m.gene, m.sector_id, false) }))}>
                        <UndoIcon sx={{ fontSize: 16 }} /></IconButton></Tooltip>
                    ) : (
                      <Tooltip title="Remove from this pathway"><IconButton size="small" aria-label={`Remove ${m.gene}`}
                        onClick={() => setP((q) => ({ ...q, memberships: setMembershipRemoved(q.memberships, m.gene, m.sector_id, true) }))}>
                        <CloseIcon sx={{ fontSize: 16 }} /></IconButton></Tooltip>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length > MAX_SHOWN && <Typography variant="caption" color="text.secondary" sx={{ p: 1, display: "block" }}>Showing the first {MAX_SHOWN} of {rows.length} rows. Pick a pathway to see the rest.</Typography>}
        {!rows.length && <Typography variant="body2" color="text.secondary" sx={{ p: 1.5 }}>None of your genes are in this pathway.</Typography>}
      </Box>
    </Stack>
  );
}
