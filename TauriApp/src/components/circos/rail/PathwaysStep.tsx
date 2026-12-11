import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, InputAdornment,
  LinearProgress, ListSubheader, MenuItem, Stack, TextField, Tooltip, Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import CloseIcon from "@mui/icons-material/Close";
import SearchIcon from "@mui/icons-material/Search";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import RefreshIcon from "@mui/icons-material/Refresh";
import { RailSection, RailHeading } from "../../shared/RailSection";
import { circosApi } from "../../../api/circos";
import { useCircosStore } from "../../../store/circosStore";
import type { GeneSetRelease, MatchResponse, PathwayHit, SectorSummary } from "../contract";
import { ColourField } from "../ColourField";
import {
  addSectors, autoPathwayText, checkNames, clearPathwaysTable, copyIntoPathwaysTable, genesTable, moveItem, pathwayMode,
  plural, removeSector, summaries,
} from "../circosModel";
import { CLIP_SELECTS, MOD, Note, useProject, type StepProps } from "./bits";

const CHECK_TIP = "The Pathway check came from another tool's pathway annotations. Edit the gene ↔ pathway rows to match if you need to.";

/** The Pathway check for one pathway: green when the counts agree, amber when not. */
export function CheckChip({ s }: { s: SectorSummary | undefined }) {
  if (!s?.check) return null;
  const c = s.check;
  return c.same ? (
    <Tooltip title={`Pathway check: ${c.modulated} modulated of ${c.total}`}>
      <Chip size="small" color="success" variant="outlined" label={`Check ${c.modulated} ✓`} sx={{ height: 20, fontSize: 11 }} />
    </Tooltip>
  ) : (
    <Tooltip title={CHECK_TIP}>
      <Chip size="small" color="warning" variant="outlined" label={`Check ${c.modulated} · here ${s.n_genes}`} sx={{ height: 20, fontSize: 11 }} />
    </Tooltip>
  );
}

/** "Add from the Pathway check list": match its names to gene sets, tick the ones for the figure (in order). */
function CheckListDialog({ open, onClose, release }: { open: boolean; onClose: () => void; release: GeneSetRelease }) {
  const [p, setP] = useProject();
  const ensure = useCircosStore((s) => s.ensureRelease);
  const fetchMemberships = useCircosStore((s) => s.fetchMemberships);
  const [res, setRes] = useState<MatchResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const namesKey = checkNames(p).join("\n");
  const names = useMemo(() => (namesKey ? namesKey.split("\n") : []), [namesKey]);
  const modulated = useMemo(() => {
    const ref = p.pathway_check;
    const t = ref && p.tables.find((x) => x.id === ref.table_id);
    const out = new Map<string, string>();
    if (!ref || !t) return out;
    const n = t.columns.indexOf(ref.name_column), m = t.columns.indexOf(ref.modulated_column);
    for (const r of t.rows) out.set((r[n] ?? "").trim(), r[m] ?? "");
    return out;
  }, [p.pathway_check, p.tables]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setRes(null);
    setPicked([]);
    setBusy(true);
    (async () => {
      if (!(await ensure(release))) { if (alive) setBusy(false); return; }
      const r = await circosApi().match({ release, names });
      if (!alive) return;
      setRes(r);
      setChosen(Object.fromEntries(r.ok ? r.matches.filter((m) => m.pathway).map((m) => [m.name, m.pathway!]) : []));
      setBusy(false);
    })();
    return () => { alive = false; };
  }, [open, release, names, ensure]);

  const have = new Set(p.sectors.map((s) => s.pathway));
  const add = () => {
    if (!res?.ok) return;
    const nameOf = (gs: string) => res.matches.flatMap((m) => m.candidates).find((c) => c.pathway === gs)?.name;
    const items = picked.map((name) => ({ pathway: chosen[name], label: name, check_name: name, full_name: nameOf(chosen[name]) }))
      .filter((x) => x.pathway);
    let ids: string[] = [];
    setP((q) => { const r = addSectors(q, items); ids = r.added.map((s) => s.id); return r.project; });
    if (ids.length) void fetchMemberships(ids);
    onClose();
  };
  const matched = res?.ok ? res.matches.filter((m) => chosen[m.name]).length : 0;

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth sx={CLIP_SELECTS}>
      <DialogTitle sx={{ pb: 1 }}>Add pathways from the Pathway check list</DialogTitle>
      <DialogContent dividers>
        {busy && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={14} /><Typography variant="body2">Matching names…</Typography></Stack>}
        {res && !res.ok && <Alert severity="error">{res.error}</Alert>}
        {res?.ok && (<>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {matched} of {res.matches.length} names found. Tick the pathways for the figure in the order you want them on the circle.
          </Typography>
          <Box sx={{ "& .row": { display: "grid", gridTemplateColumns: "34px 26px minmax(0, 1fr) minmax(0, 1fr) 70px", alignItems: "center", gap: 1, py: 0.25, borderBottom: 1, borderColor: "divider" } }}>
            <Box className="row" sx={{ color: "text.secondary", fontSize: 12 }}>
              <span /><span>#</span><span>Pathway check</span><span>Gene set</span><span>Modulated</span>
            </Box>
            {res.matches.map((m) => {
              const ix = picked.indexOf(m.name);
              const already = !!chosen[m.name] && have.has(chosen[m.name]);
              const opts = m.candidates.length ? m.candidates : [];
              return (
                <Box key={m.name} className="row">
                  <Checkbox size="small" checked={ix >= 0 || already} disabled={already || !chosen[m.name]}
                    slotProps={{ input: { "aria-label": m.name } }}
                    onChange={(e) => setPicked((x) => (e.target.checked ? [...x, m.name] : x.filter((y) => y !== m.name)))} />
                  <Typography variant="caption" color="primary">{ix >= 0 ? ix + 1 : ""}</Typography>
                  <Typography variant="body2">{m.name}</Typography>
                  <Box sx={{ minWidth: 0 }}>
                    {opts.length > 0 || m.pathway ? (
                      <TextField select size="small" fullWidth value={chosen[m.name] ?? ""} variant="standard"
                        onChange={(e) => setChosen((c) => ({ ...c, [m.name]: e.target.value }))}
                        slotProps={{ select: { displayEmpty: true } }}>
                        <MenuItem value=""><em>Not used</em></MenuItem>
                        {m.pathway && !opts.some((o) => o.pathway === m.pathway) && <MenuItem value={m.pathway}>{m.pathway}</MenuItem>}
                        {opts.map((o: PathwayHit) => <MenuItem key={o.pathway} value={o.pathway}>{o.name}</MenuItem>)}
                      </TextField>
                    ) : <Typography variant="caption" color="warning.main">Not found</Typography>}
                    {m.how && m.how !== "exact" && chosen[m.name] === m.pathway && (
                      <Typography variant="caption" color="text.secondary">matched by {m.how === "spelling" ? "spelling" : m.how === "abbreviation" ? "short name" : "start of name"}</Typography>
                    )}
                  </Box>
                  <Typography variant="body2" color="text.secondary">{modulated.get(m.name) ?? ""}</Typography>
                </Box>
              );
            })}
          </Box>
        </>)}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={!picked.length} onClick={add}>Add {picked.length || ""} pathway{picked.length === 1 ? "" : "s"}</Button>
      </DialogActions>
    </Dialog>
  );
}

/** Search the gene sets by name; + adds a pathway. */
function PathwaySearch({ release }: { release: GeneSetRelease }) {
  const [p, setP] = useProject();
  const ensure = useCircosStore((s) => s.ensureRelease);
  const fetchMemberships = useCircosStore((s) => s.fetchMemberships);
  const [q, setQ] = useState("");
  const [items, setItems] = useState<PathwayHit[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  // While the msigdbr box above asks to install, its message replaces the search's; after the
  // install the search runs again.
  const pkState = useCircosStore((s) => s.msigdbrPkgs.state);
  const pkBox = release === "current" && (pkState === "missing" || pkState === "installing" || pkState === "error");
  const g = genesTable(p);
  const bg = p.background;
  const bgTable = bg ? p.tables.find((t) => t.id === bg.table_id) : undefined;
  const filterKey = JSON.stringify(p.filter);

  useEffect(() => {
    if (!q.trim()) { setItems(null); setError(null); return; }
    const my = ++seq.current;
    setBusy(true);
    const t = setTimeout(async () => {
      const req = {
        release, query: q, limit: 50, sort: "relevance" as const,
        ...(g ? { genes_table: g, filter: p.filter } : {}),
        ...(bg && bgTable ? { background: { ...bg, table: bgTable } } : {}),
      };
      let r = await circosApi().search(req);
      if (!r.ok && r.code === "not_ready" && (await ensure(release))) r = await circosApi().search(req);
      if (my !== seq.current) return;
      setBusy(false);
      if (!r.ok) { setError(r.error ?? "The search didn't work."); setItems(null); return; }
      setError(null);
      setItems(r.items);
      setTotal(r.total);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, release, g, filterKey, bgTable, pkState === "ok"]);

  const have = new Set(p.sectors.map((s) => s.pathway));
  const add = (h: PathwayHit) => {
    let ids: string[] = [];
    setP((x) => { const r = addSectors(x, [{ pathway: h.pathway, label: h.name, full_name: h.name }]); ids = r.added.map((s) => s.id); return r.project; });
    if (ids.length) void fetchMemberships(ids);
  };
  return (
    <Stack spacing={0.75}>
      <TextField size="small" placeholder="Search pathways, e.g. signalling vegf" value={q} onChange={(e) => setQ(e.target.value)}
        slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment>,
          endAdornment: busy ? <CircularProgress size={14} /> : q ? <IconButton size="small" aria-label="Clear search" onClick={() => setQ("")}><CloseIcon fontSize="small" /></IconButton> : null } }} />
      {error && !pkBox && <Alert severity="error">{error}</Alert>}
      {items && (
        <Box sx={{ maxHeight: 240, overflow: "auto", border: 1, borderColor: "divider", borderRadius: 1 }}>
          {items.length === 0 && <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>No pathway found.</Typography>}
          {items.map((h) => {
            const n = h.hits_kept ?? h.hits;
            return (
              <Stack key={h.pathway} direction="row" alignItems="center" spacing={1} sx={{ px: 1, py: 0.5, borderBottom: 1, borderColor: "divider" }}>
                <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                  <Typography variant="body2" sx={{ lineHeight: 1.3 }}>{h.name}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {n !== null ? `${n} of your genes · ` : ""}{h.set_size} in the set{h.in_background !== null ? ` · ${h.in_background} on the panel` : ""}
                  </Typography>
                </Box>
                <IconButton size="small" aria-label={`Add ${h.name}`} disabled={have.has(h.pathway)} onClick={() => add(h)}><AddIcon fontSize="small" /></IconButton>
              </Stack>
            );
          })}
          {total > (items?.length ?? 0) && <Typography variant="caption" color="text.secondary" sx={{ p: 1, display: "block" }}>{total - items.length} more — type more words to narrow down.</Typography>}
        </Box>
      )}
    </Stack>
  );
}

/** The pathways on the circle: colour, label, show / hide, order, (MSigDB mode) remove, counts. */
function SectorList({ removable }: { removable: boolean }) {
  const [p, setP] = useProject();
  const resolve = useCircosStore((s) => s.resolve);
  const byId = new Map((resolve?.ok ? resolve.sectors : []).map((s) => [s.id, s]));
  const setSector = (id: string, patch: Record<string, unknown>, coalesce?: string) =>
    setP((q) => ({ ...q, sectors: q.sectors.map((s) => (s.id === id ? { ...s, ...patch } : s)) }), coalesce ? { coalesce } : undefined);
  const checkList = new Set(checkNames(p));
  const counts = new Map<string, number>();
  for (const m of p.memberships) if (!m.removed) counts.set(m.sector_id, (counts.get(m.sector_id) ?? 0) + 1);
  return (
    <Stack spacing={0.5}>
      {p.sectors.map((s, i) => {
        const sum = byId.get(s.id);
        return (
          <Box key={s.id} sx={{ border: 1, borderColor: "divider", borderRadius: 1, px: 0.75, py: 0.5, opacity: s.show ? 1 : 0.55 }}>
            <Stack direction="row" spacing={0.75} alignItems="center">
              <ColourField value={s.colour} label="Pathway colour" size={18} onChange={(c) => c && setSector(s.id, { colour: c }, `colour:${s.id}`)} />
              <TextField variant="standard" value={s.label} fullWidth multiline maxRows={4}
                slotProps={{ htmlInput: { "aria-label": "Label on the figure", style: { fontSize: 13 } } }}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLElement).blur(); } }}
                onChange={(e) => setSector(s.id, {
                  label: e.target.value.replace(/\n/g, " "),
                  // Keep the link to the Pathway check row when its name is shortened.
                  ...(!s.check_name && checkList.has(s.label) ? { check_name: s.label } : {}),
                }, `label:${s.id}`)} />
              <IconButton size="small" aria-label={s.show ? "Hide" : "Show"} onClick={() => setSector(s.id, { show: !s.show })}>
                {s.show ? <VisibilityIcon sx={{ fontSize: 16 }} /> : <VisibilityOffIcon sx={{ fontSize: 16 }} />}
              </IconButton>
              <IconButton size="small" aria-label="Move up" disabled={i === 0} onClick={() => setP((q) => ({ ...q, sectors: moveItem(q.sectors, i, i - 1) }))}>
                <ArrowUpwardIcon sx={{ fontSize: 16 }} />
              </IconButton>
              <IconButton size="small" aria-label="Move down" disabled={i === p.sectors.length - 1} onClick={() => setP((q) => ({ ...q, sectors: moveItem(q.sectors, i, i + 1) }))}>
                <ArrowDownwardIcon sx={{ fontSize: 16 }} />
              </IconButton>
              {removable && <IconButton size="small" aria-label="Remove" onClick={() => setP((q) => removeSector(q, s.id))}><CloseIcon sx={{ fontSize: 16 }} /></IconButton>}
            </Stack>
            <Stack direction="row" spacing={0.75} alignItems="center" sx={{ pl: 3.25, mt: 0.25 }} useFlexGap flexWrap="wrap">
              <Typography variant="caption" color="text.secondary">
                {sum ? `${sum.n_genes} on the ring` : `${counts.get(s.id) ?? 0} genes`}
                {sum?.set_size != null ? ` · ${sum.set_size} in the set` : ""}{sum?.in_background != null ? ` · ${sum.in_background} on the panel` : ""}
              </Typography>
              <CheckChip s={sum} />
            </Stack>
          </Box>
        );
      })}
    </Stack>
  );
}


/** MSigDB's current release needs msigdbr + msigdbrdata (spec §6.2): Install, or use MSigDB 7.4 instead. */
function MsigdbrBox({ onUse74 }: { onUse74: () => void }) {
  const pk = useCircosStore((s) => s.msigdbrPkgs);
  const install = useCircosStore((s) => s.installMsigdbrPackages);
  if (pk.state !== "missing" && pk.state !== "installing" && pk.state !== "error") return null;
  if (pk.state === "installing") {
    return (
      <Box>
        <Typography variant="body2" sx={{ mb: 0.5 }}>Installing msigdbr and msigdbrdata… (this can take a few minutes)</Typography>
        <LinearProgress variant={pk.progress > 0 ? "determinate" : "indeterminate"} value={Math.round(pk.progress * 100)} />
      </Box>
    );
  }
  return (
    <Alert severity={pk.state === "error" ? "error" : "info"} action={
      <Stack spacing={0.5}>
        <Button color="inherit" size="small" variant="outlined" onClick={() => void install()}>{pk.state === "error" ? "Try again" : "Install"}</Button>
        <Button color="inherit" size="small" onClick={onUse74}>Use MSigDB 7.4 instead</Button>
      </Stack>
    }>
      {pk.state === "error" && pk.error ? `${pk.error} ` : ""}
      MSigDB's current release needs two R packages: msigdbr and msigdbrdata (about 60 MB the first time).
    </Alert>
  );
}

/** Step 3: the pathways. Table mode when the Pathways table has rows (its pathways are the sectors);
 *  otherwise MSigDB Reactome (release, search, fetch, "Copy into the Pathways table"). */
export function PathwaysStep({ step, expanded, onToggle }: StepProps) {
  const [p, setP] = useProject();
  const resolve = useCircosStore((s) => s.resolve);
  const releases = useCircosStore((s) => s.releases);
  const releasesError = useCircosStore((s) => s.releasesError);
  const loadReleases = useCircosStore((s) => s.loadReleases);
  const prepare = useCircosStore((s) => s.prepare);
  const ensure = useCircosStore((s) => s.ensureRelease);
  const switchRelease = useCircosStore((s) => s.switchRelease);
  const fetchMemberships = useCircosStore((s) => s.fetchMemberships);
  const fetching = useCircosStore((s) => s.fetching);
  const selectTable = useCircosStore((s) => s.selectTable);
  const setCanvasTab = useCircosStore((s) => s.setCanvasTab);
  const [checkList, setCheckList] = useState(false);
  const [note, setNote] = useState<{ tone: "warning" | "success"; text: string } | null>(null);

  const mode = pathwayMode(p);
  useEffect(() => { if (!releases && mode === "msigdbr") void loadReleases(); }, [releases, loadReleases, mode]);

  const src = p.pathway_source;
  const release: GeneSetRelease = src.release ?? "current";
  // MSigDB's current release: say at once when msigdbr / msigdbrdata are missing (not only on the first search).
  const pkState = useCircosStore((s) => s.msigdbrPkgs.state);
  const checkPkgs = useCircosStore((s) => s.checkMsigdbrPackages);
  const currentReady = !!releases?.find((r) => r.id === "current")?.ready;
  useEffect(() => {
    if (expanded && mode === "msigdbr" && release === "current" && releases && !currentReady && pkState === "unknown") void checkPkgs();
  }, [expanded, mode, release, releases, currentReady, pkState, checkPkgs]);
  const g = genesTable(p);
  const sum = summaries(p, resolve);
  const info = releases?.find((r) => r.id === release);
  const current = releases?.find((r) => r.id === "current");
  const preparingThis = prepare && prepare.release === release && mode === "msigdbr" ? prepare : null;
  const releaseList = releases ?? [];
  const hasGenes = !!g?.rows.some((r) => (r[0] ?? "").trim());
  const canCopy = mode === "msigdbr" && p.memberships.some((m) => !m.removed);

  const choose = async (r: GeneSetRelease) => {
    setNote(null);
    if (r === release) return;
    const msg = await switchRelease(r);
    if (msg) setNote({ tone: "warning", text: msg });
  };
  const refetch = async () => { setNote(null); const msg = await fetchMemberships(); if (msg) setNote({ tone: "warning", text: msg }); };
  const mismatch = mode === "msigdbr" && release === "current" && src.msigdb_version && current?.ready && current.msigdb_version
    && current.msigdb_version !== src.msigdb_version && p.sectors.length > 0;

  const sourceField = (
    <TextField size="small" label="Pathway source" value={src.text}
      placeholder={mode === "msigdbr" ? `Automatic: ${autoPathwayText(src)}` : "e.g. Reactome via MSigDB 7.4"}
      helperText="Printed in the footer and the figure legend."
      slotProps={{ inputLabel: { shrink: true } }}
      onChange={(e) => setP((q) => ({ ...q, pathway_source: { ...q.pathway_source, text: e.target.value } }), { coalesce: "pathway-source" })} />
  );

  return (
    <RailSection step={step} title="Pathways" summary={sum.pathways} done={p.sectors.some((s) => s.show)} expanded={expanded} onToggle={onToggle}>
      {mode === "table" ? (
        <Stack spacing={1.25}>
          <RailHeading first>From the Pathways table</RailHeading>
          <Note>Each pathway of the Pathways table is a sector, in the order they first appear. Reorder, hide, rename or recolour them here.</Note>
          <SectorList removable={false} />
          {resolve?.ok && (
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {plural(resolve.positions, "gene position")} · {plural(resolve.genes_on_ring, "gene")} · {plural(p.sectors.filter((s) => s.show).length, "pathway")}
            </Typography>
          )}
          {sourceField}
          <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
            <Button size="small" onClick={() => { selectTable("t-pathways"); setCanvasTab("data"); }}>Show the table</Button>
            <Button size="small" color="warning" onClick={() => setP((q) => clearPathwaysTable(q))}>Clear the Pathways table</Button>
          </Stack>
          <Note>To use MSigDB instead, clear the Pathways table ({MOD}Z undoes it).</Note>
        </Stack>
      ) : (
        <Stack spacing={1.25}>
          <TextField select size="small" label="Gene sets" value={releaseList.some((r) => r.id === release) ? release : ""}
            onChange={(e) => void choose(e.target.value as GeneSetRelease)} disabled={!releases}
            slotProps={{ select: { renderValue: (v) => releaseList.find((r) => r.id === String(v))?.label ?? String(v) } }}
            helperText={info?.note}>
            <ListSubheader>Reactome (MSigDB)</ListSubheader>
            {releaseList.map((r) => (
              <MenuItem key={r.id} value={r.id} sx={{ whiteSpace: "normal" }}>
                <Box>
                  <Typography variant="body2">{r.label}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {r.ready ? "On this computer" : r.id === "current" ? "Needs the R packages msigdbr and msigdbrdata" : `First use downloads about ${r.download_mb} MB`}
                  </Typography>
                </Box>
              </MenuItem>
            ))}
          </TextField>
          {releasesError && <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void loadReleases()}>Try again</Button>}>{releasesError}</Alert>}
          {release === "current" && <MsigdbrBox onUse74={() => void choose("7.4.1")} />}
          {preparingThis && !preparingThis.error && (
            <Box>
              <Typography variant="body2" sx={{ mb: 0.5 }}>
                {preparingThis.status?.message || `Downloading gene sets (first time only${info ? `, about ${info.download_mb} MB` : ""})…`}
              </Typography>
              <LinearProgress variant={preparingThis.status ? "determinate" : "indeterminate"} value={Math.round((preparingThis.status?.progress ?? 0) * 100)} />
            </Box>
          )}
          {preparingThis?.error && (
            <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void (async () => {
              if (await ensure(release) && p.sectors.length) await refetch();
            })()}>Try again</Button>}>
              {preparingThis.error}
            </Alert>
          )}
          {mismatch && (
            <Alert severity="info" action={<Button color="inherit" size="small" onClick={() => void (async () => {
              setP((q) => ({ ...q, pathway_source: { ...q.pathway_source, msigdb_version: current!.msigdb_version! } }));
              await refetch();
            })()}>Fetch again</Button>}>
              Made with MSigDB {src.msigdb_version}; this computer has {current!.msigdb_version}. Fetch the genes again?
            </Alert>
          )}

          {!hasGenes && <Note>Fill the Genes table in step 1 to see how many of your genes are in each pathway.</Note>}
          <RailHeading>Add pathways</RailHeading>
          {p.pathway_check && (
            <Button size="small" variant="outlined" onClick={() => setCheckList(true)} sx={{ alignSelf: "flex-start" }}>Add from the Pathway check list</Button>
          )}
          <PathwaySearch release={release} />

          {p.sectors.length > 0 && (<>
            <Stack direction="row" alignItems="center">
              <RailHeading>On the circle (clockwise)</RailHeading>
              <Box sx={{ flexGrow: 1 }} />
              <Tooltip title="Fetch the genes of these pathways again (genes you removed stay removed)">
                <span>
                  <Button size="small" startIcon={fetching ? <CircularProgress size={12} /> : <RefreshIcon sx={{ fontSize: 16 }} />} disabled={fetching || !hasGenes}
                    onClick={() => void refetch()}>Fetch genes</Button>
                </span>
              </Tooltip>
            </Stack>
            <SectorList removable />
            {resolve?.ok && (
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {plural(resolve.positions, "gene position")} · {plural(resolve.genes_on_ring, "gene")} · {plural(p.sectors.filter((s) => s.show).length, "pathway")}
              </Typography>
            )}
            <Tooltip title="The fetched gene ↔ pathway pairs become rows of the Pathways table, which you can edit.">
              <span>
                <Button size="small" variant="outlined" disabled={!canCopy} sx={{ alignSelf: "flex-start" }} onClick={() => {
                  let n = 0;
                  setP((q) => { const r = copyIntoPathwaysTable(q); n = r.rows; return r.project; });
                  if (n) setNote({ tone: "success", text: `Copied ${n} gene ↔ pathway rows into the Pathways table. Edit them there.` });
                }}>Copy into the Pathways table</Button>
              </span>
            </Tooltip>
          </>)}
          {sourceField}
        </Stack>
      )}
      {note && <Alert severity={note.tone} onClose={() => setNote(null)} sx={{ mt: 1.25 }}>{note.text}</Alert>}
      {mode === "msigdbr" && <CheckListDialog open={checkList} onClose={() => setCheckList(false)} release={release} />}
    </RailSection>
  );
}
