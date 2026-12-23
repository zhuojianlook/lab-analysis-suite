/* The "QC curves" canvas tab: one run at a time — amplification (ΔRn log /
   linear, Rn) and melt (−dF/dT, F) curves, a plate map and a table of wells
   with their QC flags. Wells can be selected in any of the three and omitted
   (left out of the analysis, still shown greyed) or included again. QuantStudio
   runs also get their analysis settings here, previewed live before saving.

   Runs without curves (LightCycler, manual entry) show the plate map and the
   table only, so their wells can be omitted too (`mode="wells"` is that view
   on its own, used from the Cp values tab).

   Omit and Apply save the run under the same name with a NEW id; the parent
   re-ticks it by name (`onLibrary`). */

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  Alert, Box, Button, Chip, CircularProgress, FormControlLabel, LinearProgress, MenuItem, Stack, Switch, TextField,
  ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from "@mui/material";
import TuneIcon from "@mui/icons-material/Tune";
import { DataGrid, type GridColDef, type GridRowSelectionModel } from "@mui/x-data-grid";
import {
  getQpcrCurves, getQpcrQc, omitQpcrWells, reanalyseQpcrRun,
  type CtSettings, type QpcrCurvesResponse, type QpcrLibrary, type QpcrLibraryRun, type QpcrQcResponse, type QpcrQcWell,
} from "../../api/client";
import { QcCurveChart, type ChartHLine, type ChartMarker, type ChartSeries } from "./QcCurveChart";
import { PlateQcMap, type PlateColour } from "./PlateQcMap";
import { QpcrRunSettings } from "./QpcrRunSettings";
import { ampStatusLabel, flagInfo, instrumentLabel } from "./qpcrLabels";
import {
  LOG_FLOOR, OMITTED_COLOR, PLOT_MODES, baselineCorrect, compareWells, deltaFromMedian, flagColor, fmt, interpAt, isAmpMode,
  isMeltMode, markerCycle, plateGeometry, replicateStats, resolveGene, sampleColors, seriesFor, shownRunChange, visibleWells,
  wellFlags,
  type GeneChoice, type QcPlotMode,
} from "./qcCurves";
import { DEFAULT_CT_SETTINGS, defaultCtSettings, methodNote, settingsKey, settingsProblems } from "./qpcrSettings";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const THRESHOLD_COLOR = "#d1d1d6";

/** A request from the run list to open one run's settings (`n` changes each time). */
export type SettingsRequest = { runId: number; n: number } | null;

export function QpcrQcView({
  runs, mode = "qc", onLibrary, settingsRequest = null,
}: {
  /** The ticked runs. */
  runs: QpcrLibraryRun[];
  mode?: "qc" | "wells";
  /** Adopt a new library listing and tick these run names (omit / apply give the run a new id). */
  onLibrary: (lib: QpcrLibrary, retick: string[]) => void;
  settingsRequest?: SettingsRequest;
}) {
  const curvesAllowed = mode === "qc";
  // The run is remembered by name: omit / apply give it a new id.
  const [runName, setRunName] = useState<string | null>(null);
  const run = runs.find((r) => r.name === runName)
    ?? (curvesAllowed ? runs.find((r) => r.has_curves) : undefined) ?? runs[0];
  const runId = run?.id ?? null;
  const hasCurves = curvesAllowed && !!run?.has_curves;

  const [qc, setQc] = useState<QpcrQcResponse | null>(null);
  const [qcErr, setQcErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const qcSeq = useRef(0);

  // undefined = not chosen yet (first gene of a run with curves), null = "All genes".
  const [geneChoice, setGeneChoice] = useState<GeneChoice>(undefined);
  const [plotMode, setPlotMode] = useState<QcPlotMode>("amp-log");
  const [colourBy, setColourBy] = useState<"sample" | "flag">("sample");
  const [plateColour, setPlateColour] = useState<PlateColour>("value");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [showOmitted, setShowOmitted] = useState(true);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [hovered, setHovered] = useState<string | null>(null);

  const curvesCache = useRef(new Map<string, QpcrCurvesResponse>());
  const [curves, setCurves] = useState<QpcrCurvesResponse | null>(null);
  const [curvesKey, setCurvesKey] = useState("");
  /** Run name + gene of `curves`: they stay usable while the same run reloads under a new id. */
  const [curvesTag, setCurvesTag] = useState("");
  const [curvesErr, setCurvesErr] = useState<string | null>(null);
  const curvesSeq = useRef(0);

  // settings panel
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draft, setDraft] = useState<CtSettings>(DEFAULT_CT_SETTINGS);
  const [preview, setPreview] = useState<{ key: string; qc: QpcrQcResponse } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);
  const previewSeq = useRef(0);
  const pendingSettings = useRef<number | null>(null);

  const [acting, setActing] = useState(false);
  const [note, setNote] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  // ── load the run's QC data ───────────────────────────────────────────────
  useEffect(() => {
    setPreview(null);
    setSelected(new Set());
    setHovered(null);
    if (runId === null) { setQc(null); return; }
    const seq = ++qcSeq.current;
    setLoading(true);
    setQcErr(null);
    getQpcrQc(runId)
      .then((res) => { if (seq === qcSeq.current) setQc(res); })
      .catch((e) => { if (seq === qcSeq.current) { setQc(null); setQcErr(errMsg(e)); } })
      .finally(() => { if (seq === qcSeq.current) setLoading(false); });
  }, [runId]);

  const qcReady = qc && qc.run.id === runId ? qc : null;
  // Omit / apply give the run a new id: until its results arrive, keep showing
  // the old ones (same name) so the view doesn't blank or lose its place.
  const reloading = !qcReady && !!qc && !!run && qc.run.name === run.name;
  const qcView = qcReady ?? (reloading ? qc : null);
  const shown = preview && qcReady ? preview.qc : qcView;
  const savedKey = qcReady ? settingsKey(withDefaults(qcReady.settings)) : "";
  const draftKey = settingsKey(draft);
  const dirty = settingsOpen && !!qcReady && draftKey !== savedKey;
  const problems = settingsOpen ? settingsProblems(draft, qcReady?.run.n_cycles) : [];
  const previewShown = !!preview && preview.key === draftKey;

  // Genes in the run (QuantStudio: the analysis' gene list; otherwise from the wells).
  // null while the run's results are loading.
  const geneList = useMemo(() => {
    if (!shown) return null;
    const g = shown.genes.length ? shown.genes.map((x) => x.gene) : [...new Set(shown.wells.map((w) => w.gene))];
    return g.sort((a, b) => a.localeCompare(b));
  }, [shown]);
  const genes = geneList ?? [];
  // The gene shown (undefined until the run's genes are known).
  const gene = resolveGene(geneChoice, geneList, hasCurves);

  // ── curves (per gene, cached per run id) ─────────────────────────────────
  // Only fetched once this run id's results are in and the gene is settled.
  const wantKey = hasCurves && runId !== null && qcReady && gene !== undefined ? `${runId}|${gene ?? "*"}` : "";
  const wantTag = run && gene !== undefined ? `${run.name}\u0000${gene ?? "*"}` : "";
  useEffect(() => {
    if (!wantKey || runId === null) {
      // Keep the old curves while the same run reloads under a new id.
      if (!reloading) { ++curvesSeq.current; setCurves(null); setCurvesKey(""); setCurvesTag(""); }
      return;
    }
    const tag = wantTag;
    const hit = curvesCache.current.get(wantKey);
    if (hit) { ++curvesSeq.current; setCurves(hit); setCurvesKey(wantKey); setCurvesTag(tag); setCurvesErr(null); return; }
    const seq = ++curvesSeq.current;
    setCurvesErr(null);
    getQpcrCurves({ run_id: runId, ...(gene ? { genes: [gene] } : {}), kind: "both" })
      .then((res) => {
        curvesCache.current.set(wantKey, res);
        if (seq === curvesSeq.current) { setCurves(res); setCurvesKey(wantKey); setCurvesTag(tag); }
      })
      .catch((e) => { if (seq === curvesSeq.current) setCurvesErr(errMsg(e)); });
  }, [wantKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Old runs' curves are never needed again (a changed run has a new id).
  useEffect(() => {
    for (const k of [...curvesCache.current.keys()]) if (!k.startsWith(`${runId}|`)) curvesCache.current.delete(k);
  }, [runId]);
  const curvesFresh = !!wantKey && curvesKey === wantKey;
  const curvesLoading = !!wantKey && !curvesFresh && !curvesErr;
  // The curves on screen: this run id's, or the same run and gene's from before an omit / apply.
  const curvesShown = curves && (curvesFresh || (!!wantTag && curvesTag === wantTag)) ? curves : null;

  // ── settings: open, live preview, apply ──────────────────────────────────
  // The run (by name) the settings draft belongs to.
  const draftFor = useRef<string | null>(null);
  const openSettings = (q: QpcrQcResponse) => {
    draftFor.current = q.run.name;
    setDraft(withDefaults(q.settings));
    setSettingsErr(null);
    setPreview(null);
    setSettingsOpen(true);
  };
  useEffect(() => {
    if (!settingsRequest || mode !== "qc") return;
    const r = runs.find((x) => x.id === settingsRequest.runId);
    if (!r) return;
    setRunName(r.name);
    if (qcReady && qcReady.run.id === r.id) openSettings(qcReady);
    else pendingSettings.current = r.id;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsRequest?.n]);
  useEffect(() => {
    if (qcReady && pendingSettings.current === qcReady.run.id) {
      pendingSettings.current = null;
      openSettings(qcReady);
    }
  }, [qcReady]);
  // Another run shown (picked, or unticked): close the panel (its draft belongs
  // to the old run) and drop the note about the old run. A new id for the same
  // run (after omit / apply) keeps both.
  const shownName = run?.name ?? null;
  const prevName = useRef(shownName);
  useEffect(() => {
    const change = shownRunChange(prevName.current, shownName, draftFor.current);
    prevName.current = shownName;
    if (!change) return;
    if (change.clearNote) setNote(null);
    if (change.closeSettings) closeSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownName]);

  const runPreview = async (s: CtSettings, key: string) => {
    if (runId === null || !qcReady) return;
    const seq = ++previewSeq.current;
    setPreviewing(true);
    setSettingsErr(null);
    try {
      const res = await reanalyseQpcrRun(runId, { ...qcReady.settings, ...s }, true);
      if (seq === previewSeq.current) setPreview({ key, qc: res });
    } catch (e) {
      if (seq === previewSeq.current) setSettingsErr(errMsg(e));
    } finally {
      if (seq === previewSeq.current) setPreviewing(false);
    }
  };
  // Live preview, debounced; back to the saved results when the draft matches them.
  useEffect(() => {
    if (!settingsOpen) return;
    if (!dirty) { ++previewSeq.current; setPreview(null); setPreviewing(false); return; }
    if (problems.length || preview?.key === draftKey) return;
    const s = draft;
    const t = setTimeout(() => { void runPreview(s, draftKey); }, 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, settingsOpen, dirty, problems.length]);

  const closeSettings = () => {
    ++previewSeq.current;
    setPreviewing(false);
    setPreview(null);
    setSettingsOpen(false);
  };

  const applySettings = async () => {
    if (runId === null || !qcReady || !run) return;
    setApplying(true);
    setSettingsErr(null);
    try {
      const res = await reanalyseQpcrRun(runId, { ...qcReady.settings, ...draft }, false);
      ++previewSeq.current;
      setPreview(null);
      setSettingsOpen(false);
      onLibrary(res, res.replaced?.length ? res.replaced : [run.name]);
      setNote({ tone: "success", text: `Re-analysed ${run.name} with the new settings. Re-run the analysis to update the fold change figure.` });
    } catch (e) {
      setSettingsErr(errMsg(e));
    } finally {
      setApplying(false);
    }
  };

  // ── omit / include ───────────────────────────────────────────────────────
  const setOmitted = async (omitted: boolean) => {
    if (runId === null || !run || !shown || !qcReady) return;
    const byWell = new Map(shown.wells.map((w) => [w.well, w]));
    const wells = [...selected].filter((w) => byWell.has(w) && byWell.get(w)!.omitted !== omitted).sort(compareWells);
    if (!wells.length) return;
    setActing(true);
    setNote(null);
    try {
      const res = await omitQpcrWells(runId, wells, omitted);
      onLibrary(res, [run.name]);
      setNote({
        tone: "success",
        text: omitted
          ? `Omitted ${wells.length} well${wells.length > 1 ? "s" : ""} from ${run.name}. They stay on the plate (grey) but are left out of the analysis and the graphs.`
          : `Included ${wells.length} well${wells.length > 1 ? "s" : ""} of ${run.name} again.`,
      });
    } catch (e) {
      setNote({ tone: "error", text: errMsg(e) });
    } finally {
      setActing(false);
    }
  };

  // ── derived view data ────────────────────────────────────────────────────
  const valueWord = shown?.run.value_label ?? run?.value_label ?? "Cp";
  const isQs = shown?.run.instrument === "QuantStudio";
  const vendor = shown?.run.ct_source === "vendor";
  const wellBy = useMemo(() => new Map((shown?.wells ?? []).map((w) => [w.well, w])), [shown]);
  const geneWells = useMemo(() => (shown?.wells ?? []).filter((w) => !gene || w.gene === gene), [shown, gene]);
  const stats = useMemo(() => replicateStats(shown?.wells ?? []), [shown]);
  const colours = useMemo(() => sampleColors([...new Set((shown?.wells ?? []).map((w) => w.sample))].sort((a, b) => a.localeCompare(b))), [shown]);
  const thresholds = useMemo(() => {
    const m = new Map<string, number>();
    for (const [g, v] of Object.entries(curvesShown?.thresholds ?? {})) m.set(g, v);
    for (const g of shown?.genes ?? []) if (g.threshold != null) m.set(g.gene, g.threshold);
    return m;
  }, [shown, curvesShown]);

  // A previewed baseline changes ΔRn: recompute it from Rn for the wells whose baseline changed.
  const drnOverride = useMemo(() => {
    if (!preview || !curvesShown || !qcReady) return undefined;
    const saved = new Map(qcReady.wells.map((w) => [w.well, w.baseline]));
    const m = new Map<string, number[]>();
    for (const a of curvesShown.amp) {
      const b = wellBy.get(a.well)?.baseline;
      const s = saved.get(a.well);
      if (b && (!s || s[0] !== b[0] || s[1] !== b[1])) {
        const d = baselineCorrect(curvesShown.cycles, a.rn, b);
        if (d) m.set(a.well, d);
      }
    }
    return m;
  }, [preview, curvesShown, qcReady, wellBy]);

  const shownWellSet = useMemo(
    () => new Set(visibleWells(geneWells, { flaggedOnly, showOmitted }).map((w) => w.well)),
    [geneWells, flaggedOnly, showOmitted],
  );

  const chart = useMemo(() => {
    if (!curvesShown || !shown) return null;
    const logY = plotMode === "amp-log";
    const base = seriesFor(plotMode, curvesShown, drnOverride).filter((s) => shownWellSet.has(s.id));
    const series: ChartSeries[] = base.map((s) => {
      const w = wellBy.get(s.id)!;
      return {
        ...s,
        color: w.omitted ? OMITTED_COLOR : colourBy === "flag" ? flagColor(w) : colours.get(w.sample) ?? "#8e8e93",
        dashed: w.omitted,
      };
    });
    const markers: ChartMarker[] = [];
    const hlines: ChartHLine[] = [];
    const genesShown = gene ? [gene] : [...new Set(base.map((s) => wellBy.get(s.id)!.gene))];
    if (isAmpMode(plotMode)) {
      if (plotMode !== "rn") {
        for (const g of genesShown) {
          const t = thresholds.get(g);
          if (t != null && t > 0) hlines.push({ y: logY ? Math.log10(t) : t, color: THRESHOLD_COLOR, label: `${genesShown.length > 1 ? `${g} ` : ""}threshold ${t.toFixed(3)}` });
        }
      }
      for (const s of series) {
        const w = wellBy.get(s.id)!;
        // Vendor runs: the dot marks the app's own crossing, which is on the curve.
        const mc = markerCycle(w, vendor);
        if (!mc) continue;
        const t = thresholds.get(w.gene);
        const y = plotMode === "rn" ? interpAt(s.x, s.y, mc.x) : t != null && t > 0 ? (logY ? Math.log10(t) : t) : interpAt(s.x, s.y, mc.x);
        if (y == null) continue;
        markers.push({ id: w.well, x: mc.x, y, color: s.color, shape: mc.used ? "circle" : "diamond" });
      }
    } else {
      for (const s of series) {
        const w = wellBy.get(s.id)!;
        w.tm.forEach(([tm, rel], i) => {
          const y = interpAt(s.x, s.y, tm);
          if (y != null) markers.push({ id: w.well, x: tm, y, color: s.color, shape: i === 0 || rel >= 0.999 ? "circle" : "diamond" });
        });
      }
    }
    const mode = PLOT_MODES.find((m) => m.value === plotMode)!;
    return {
      series, markers, hlines, logY,
      xLabel: isMeltMode(plotMode) ? "Temperature (°C)" : "Cycle",
      yLabel: plotMode === "amp-log" ? "ΔRn (log scale)" : plotMode === "amp-lin" ? "ΔRn" : plotMode === "rn" ? "Rn (SYBR / ROX)"
        : plotMode === "melt-d" ? "−dF/dT" : "Fluorescence (F / ROX)",
      help: mode.help,
    };
  }, [curvesShown, shown, plotMode, drnOverride, shownWellSet, wellBy, colourBy, colours, gene, thresholds, vendor]);

  // ── selection ────────────────────────────────────────────────────────────
  // Stable callbacks: the chart is memoised and re-renders on every hover otherwise.
  const pickChart = useCallback((id: string | null, additive: boolean) => {
    if (!id) { if (!additive) setSelected(new Set()); return; }
    setSelected((prev) => {
      if (!additive) return prev.size === 1 && prev.has(id) ? new Set() : new Set([id]);
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const pickPlate = (wells: string[], additive: boolean) => {
    setSelected((prev) => {
      if (!additive) return wells.length === 1 && prev.size === 1 && prev.has(wells[0]) ? new Set() : new Set(wells);
      const next = new Set(prev);
      const allIn = wells.every((w) => next.has(w));
      wells.forEach((w) => (allIn ? next.delete(w) : next.add(w)));
      return next;
    });
  };
  const selWells = [...selected].map((w) => wellBy.get(w)).filter((w): w is QpcrQcWell => !!w);
  const nToOmit = selWells.filter((w) => !w.omitted).length;
  const nToInclude = selWells.filter((w) => w.omitted).length;
  const blockOmit = settingsOpen && dirty;

  const tooltip = useCallback((id: string): ReactNode => {
    const w = wellBy.get(id);
    if (!w) return id;
    const f = wellFlags(w);
    return (
      <>
        <div><b>{w.well}</b> · {w.gene} · {w.sample}{w.omitted ? " · omitted" : ""}</div>
        <div>{valueWord} {w.ct == null ? "undetermined" : fmt(w.ct)}{w.ct == null && w.ct_raw != null ? ` (crossed at ${fmt(w.ct_raw)})` : ""}
          {vendor && w.ct_raw != null ? ` · app ${fmt(w.ct_raw)}` : ""}</div>
        {w.tm.length > 0 && <div>Tm {w.tm.map(([t]) => `${t.toFixed(1)} °C`).join(", ")}</div>}
        {f.length > 0 && <div style={{ color: "#e0a44a" }}>{f.map((c) => flagInfo(c).short).join(" · ")}</div>}
      </>
    );
  }, [wellBy, valueWord, vendor]);

  // ── table ────────────────────────────────────────────────────────────────
  const tableRows = useMemo(
    () => (flaggedOnly ? visibleWells(geneWells, { flaggedOnly: true, showOmitted: true }) : geneWells)
      .map((w) => ({ id: w.well, ...w, delta: deltaFromMedian(w, stats), allFlags: wellFlags(w) })),
    [geneWells, flaggedOnly, stats],
  );
  type Row = (typeof tableRows)[number];
  const columns = useMemo((): GridColDef<Row>[] => [
    { field: "well", headerName: "Well", width: 70, sortComparator: (a, b) => compareWells(String(a), String(b)) },
    { field: "gene", headerName: "Gene", width: 110 },
    { field: "sample", headerName: "Sample", flex: 1, minWidth: 110 },
    {
      field: "ct", headerName: valueWord, width: 96, type: "number",
      renderCell: (p) => (p.row.ct == null ? <Typography variant="caption" color="text.secondary">Undetermined</Typography> : fmt(p.row.ct)),
    },
    ...(isQs ? [{
      field: "ct_raw", headerName: vendor ? "App Ct" : "Crossing", width: 86, type: "number" as const,
      description: vendor ? "The Ct calculated by Lab Analysis Suite (the Ct column is the QuantStudio software's)"
        : "Where the curve crossed the threshold, even if the well failed the amplification checks",
      valueFormatter: (v: number | null) => fmt(v),
    }] : []),
    {
      field: "delta", headerName: "Δ vs median", width: 96, type: "number",
      description: `This well's ${valueWord} minus the median of its gene × sample replicates (omitted wells don't count)`,
      valueFormatter: (v: number | null) => {
        if (v == null) return "–";
        const r = Math.round(v * 100) / 100;
        return r === 0 ? "0.00" : `${r > 0 ? "+" : ""}${r.toFixed(2)}`;
      },
    },
    ...(isQs ? [
      { field: "amp_status", headerName: "Curve", width: 128, valueFormatter: (v: number | null) => ampStatusLabel(v) },
      {
        field: "tm", headerName: "Tm (°C)", width: 92, sortable: false,
        valueFormatter: (v: [number, number][]) => (v?.length ? v.map(([t]) => t.toFixed(1)).join(", ") : "–"),
      },
    ] as GridColDef<Row>[] : []),
    {
      field: "allFlags", headerName: "Flags", flex: 1.4, minWidth: 160, sortable: false,
      renderCell: (p) => (
        <Stack direction="row" spacing={0.5} sx={{ height: "100%", alignItems: "center", overflow: "hidden" }}>
          {p.row.allFlags.map((c) => {
            const info = flagInfo(c);
            return (
              <Tooltip key={c} title={info.help}>
                <Chip size="small" variant="outlined" label={info.short}
                  color={info.severity === "error" ? "error" : info.severity === "warn" ? "warning" : "info"}
                  sx={{ height: 18, fontSize: 10.5 }} />
              </Tooltip>
            );
          })}
        </Stack>
      ),
    },
    {
      field: "omitted", headerName: "", width: 80, valueFormatter: (v: boolean) => (v ? "Omitted" : ""),
    },
  ], [valueWord, isQs, vendor]);
  const rowSelection = useMemo(() => [...selected] as GridRowSelectionModel, [selected]);
  const gridSlotProps = useMemo(() => ({
    row: {
      onMouseEnter: (e: ReactMouseEvent<HTMLElement>) => setHovered(e.currentTarget.dataset.id ?? null),
      onMouseLeave: () => setHovered(null),
    },
  }), []);

  // ── render ───────────────────────────────────────────────────────────────
  if (!runs.length) {
    return <Typography variant="body2" color="text.secondary">Tick a run in the library first.</Typography>;
  }

  const panelQc = qcReady ?? qcView;
  const geom = shown ? plateGeometry(shown.run.plate_rows, shown.run.plate_cols, shown.wells.map((w) => w.well)) : null;
  const geneInfo = new Map((shown?.genes ?? []).map((g) => [g.gene, g]));

  const header = (
    <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
      {runs.length > 1 ? (
        <TextField select size="small" label="Run" value={run?.name ?? ""} onChange={(e) => setRunName(e.target.value)} sx={{ minWidth: 220 }}
          slotProps={{ select: { renderValue: (v) => String(v) } }}>
          {runs.map((r) => (
            <MenuItem key={r.id} value={r.name}>
              <Box sx={{ display: "flex", width: "100%", gap: 1 }}>
                <Box component="span" sx={{ flexGrow: 1 }}>{r.name}</Box>
                <Typography variant="caption" color="text.secondary">{instrumentLabel(r)}</Typography>
              </Box>
            </MenuItem>
          ))}
        </TextField>
      ) : (
        <Typography variant="subtitle2">{run?.name}</Typography>
      )}
      {run && <Chip size="small" variant="outlined" label={instrumentLabel(run)} sx={{ height: 20, fontSize: 11 }} />}
      {genes.length > 0 && (
        <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap" sx={{ flexGrow: 1 }}>
          {!hasCurves || genes.length > 1 ? (
            <Chip size="small" label="All genes" color={gene === null ? "primary" : "default"} variant={gene === null ? "filled" : "outlined"}
              onClick={() => setGeneChoice(null)} />
          ) : null}
          {genes.map((g) => {
            const gi = geneInfo.get(g);
            const warn = !!gi?.flags.length;
            const tip = gi ? [
              gi.threshold != null ? `threshold ${gi.threshold.toFixed(3)} ΔRn (${gi.threshold_mode === "fixed" ? "manual" : "auto"})` : "no threshold",
              `${gi.n_amp} amplified wells`, gi.tm_ref != null ? `usual Tm ${gi.tm_ref.toFixed(1)} °C` : "",
              ...gi.flags.map((f) => flagInfo(f).help),
            ].filter(Boolean).join(" · ") : "";
            return (
              <Tooltip key={g} title={tip}>
                <Chip size="small" label={g} onClick={() => setGeneChoice(g)}
                  color={gene === g ? "primary" : warn ? "warning" : "default"} variant={gene === g ? "filled" : "outlined"} />
              </Tooltip>
            );
          })}
        </Stack>
      )}
    </Stack>
  );

  const methodStrip = shown && (
    <Stack direction="row" spacing={1} alignItems="center"
      sx={{ px: 1.25, py: 0.5, borderRadius: 1, bgcolor: "action.hover" }}>
      <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>{methodNote(shown)}</Typography>
      {isQs && curvesAllowed && !settingsOpen && (
        <Button size="small" startIcon={<TuneIcon />} onClick={() => qcReady && openSettings(qcReady)} disabled={!qcReady}>
          Settings…
        </Button>
      )}
    </Stack>
  );

  const chartPanel = hasCurves && (
    <Box sx={{ flexGrow: 1, minWidth: 0, overflow: "hidden" }}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mb: 0.75 }}>
        <ToggleButtonGroup exclusive size="small" value={plotMode} onChange={(_, v) => { if (v) setPlotMode(v); }}>
          {PLOT_MODES.map((m) => (
            <ToggleButton key={m.value} value={m.value} disabled={isMeltMode(m.value) && shown?.run.has_melt === false}
              sx={{ px: 1, py: 0.25, textTransform: "none" }}>
              <Tooltip title={m.help}><span>{m.label}</span></Tooltip>
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <TextField select size="small" label="Colour by" value={colourBy} onChange={(e) => setColourBy(e.target.value as "sample" | "flag")} sx={{ width: 120 }}>
          <MenuItem value="sample">Sample</MenuItem>
          <MenuItem value="flag">QC flag</MenuItem>
        </TextField>
        <FormControlLabel sx={{ mr: 0 }} control={<Switch size="small" checked={showOmitted} onChange={(e) => setShowOmitted(e.target.checked)} />}
          label={<Typography variant="body2">Show omitted</Typography>} />
      </Stack>
      {curvesErr ? (
        <Alert severity="error">Couldn't load the curves: {curvesErr}</Alert>
      ) : chart ? (
        chart.series.length ? (
          <QcCurveChart series={chart.series} markers={chart.markers} hlines={chart.hlines} logY={chart.logY}
            yFloor={chart.logY ? Math.log10(LOG_FLOOR) : undefined}
            xLabel={chart.xLabel} yLabel={chart.yLabel} selected={selected} hovered={hovered}
            onHover={setHovered} onPick={pickChart} tooltip={tooltip} height={360} updating={curvesLoading || reloading} />
        ) : (
          <Box sx={{ height: 360, display: "grid", placeItems: "center" }}>
            <Typography variant="body2" color="text.secondary">No wells to show{flaggedOnly ? " — none are flagged" : ""}.</Typography>
          </Box>
        )
      ) : (
        <Box sx={{ height: 360, display: "grid", placeItems: "center" }}><CircularProgress size={24} /></Box>
      )}
      {chart && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.25 }}>
          {isAmpMode(plotMode)
            ? vendor
              ? "Dots: where each curve crosses the threshold set by Lab Analysis Suite (the Ct column is the QuantStudio software's own; diamonds: no Ct). "
              : `Dots: ${valueWord} where each curve crosses the threshold (diamonds: crossed but inconclusive). `
            : "Dots: melt peaks (diamonds: extra peaks). "}
          Hover a line for details; click to select (Shift-click adds).
        </Typography>
      )}
    </Box>
  );

  const platePanel = shown && geom && (
    <Box sx={{ flexShrink: 0 }}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.75 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>Plate ({geom.rows * geom.cols} wells)</Typography>
        <ToggleButtonGroup exclusive size="small" value={plateColour} onChange={(_, v) => { if (v) setPlateColour(v); }}>
          <ToggleButton value="value" sx={{ px: 1, py: 0.25, textTransform: "none" }}>{valueWord}</ToggleButton>
          <ToggleButton value="flag" sx={{ px: 1, py: 0.25, textTransform: "none" }}>Flags</ToggleButton>
        </ToggleButtonGroup>
      </Stack>
      <PlateQcMap rows={geom.rows} cols={geom.cols} wells={shown.wells} colourBy={plateColour} focusGene={gene ?? null}
        selected={selected} hovered={hovered} onHover={setHovered} onPick={pickPlate} valueWord={valueWord} />
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5, maxWidth: 420 }}>
        Click a well to select it; drag across wells to select a block; Shift-click adds.
      </Typography>
    </Box>
  );

  const actions = (
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
      <Typography variant="body2" sx={{ minWidth: 90 }}>{selected.size ? `${selected.size} selected` : "No wells selected"}</Typography>
      <Tooltip title={blockOmit ? "Apply or close the new settings first" : "Leave these wells out of the analysis and the graphs (they stay visible here, greyed)"}>
        <span>
          <Button size="small" variant="outlined" color="warning" disabled={!nToOmit || acting || blockOmit || !qcReady} onClick={() => void setOmitted(true)}>
            Omit{nToOmit ? ` ${nToOmit}` : ""}
          </Button>
        </span>
      </Tooltip>
      <Tooltip title={blockOmit ? "Apply or close the new settings first" : "Use these wells in the analysis again"}>
        <span>
          <Button size="small" variant="outlined" disabled={!nToInclude || acting || blockOmit || !qcReady} onClick={() => void setOmitted(false)}>
            Include again{nToInclude ? ` ${nToInclude}` : ""}
          </Button>
        </span>
      </Tooltip>
      <Button size="small" color="inherit" disabled={!selected.size} onClick={() => setSelected(new Set())}>Clear selection</Button>
      {acting && <CircularProgress size={14} />}
      <Box sx={{ flexGrow: 1 }} />
      <FormControlLabel sx={{ mr: 0 }} control={<Switch size="small" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} />}
        label={<Typography variant="body2">Flagged only</Typography>} />
    </Stack>
  );

  return (
    <Stack spacing={1.25} sx={{ flexShrink: 0 }}>
      {header}
      {loading && <LinearProgress />}
      {qcErr && <Alert severity="error">Couldn't load the run's wells: {qcErr}</Alert>}
      {methodStrip}
      {mode === "qc" && run && !run.has_curves && shown && (
        <Typography variant="caption" color="text.secondary">
          {run.name} has no curves ({instrumentLabel(run)}). Pick a QuantStudio run above to see curves; wells of this run can still be omitted below.
        </Typography>
      )}
      {preview && previewShown && (
        <Alert severity="info" sx={{ py: 0 }}>Preview of the new settings — not saved. Apply them in the settings panel, or close it to discard.</Alert>
      )}
      {note && <Alert severity={note.tone} onClose={() => setNote(null)} sx={{ py: 0 }}>{note.text}</Alert>}
      {shown && (
        <Stack direction={{ xs: "column", lg: "row" }} spacing={2} alignItems={{ xs: "stretch", lg: "flex-start" }}>
          {chartPanel}
          {settingsOpen && panelQc ? (
            <Box sx={{ alignSelf: "stretch", maxHeight: 520, display: "flex" }}>
              <QpcrRunSettings qc={panelQc} shownGenes={shown.genes} draft={draft} onChange={setDraft} dirty={dirty}
                previewing={previewing} previewShown={previewShown} applying={applying} problems={problems} error={settingsErr}
                onPreview={() => void runPreview(draft, draftKey)} onApply={() => void applySettings()}
                onReset={() => setDraft(defaultCtSettings(panelQc.file_settings))} onClose={closeSettings} />
            </Box>
          ) : platePanel}
        </Stack>
      )}
      {shown && settingsOpen && platePanel}
      {shown && actions}
      {shown && (
        <Box sx={{ height: 340, width: "100%" }}>
          <DataGrid rows={tableRows} columns={columns} density="compact" checkboxSelection disableRowSelectionOnClick
            rowSelectionModel={rowSelection}
            onRowSelectionModelChange={(m) => setSelected(new Set(m.map(String)))}
            getRowClassName={(p) => (p.row.omitted ? "qc-omitted" : "")}
            initialState={{ sorting: { sortModel: [{ field: "well", sort: "asc" }] } }}
            slotProps={gridSlotProps}
            sx={{ "& .qc-omitted": { opacity: 0.5, fontStyle: "italic" } }}
            pageSizeOptions={[50, 100, 400]} />
        </Box>
      )}
    </Stack>
  );
}

/** The engine's settings with any missing key filled from the defaults. */
function withDefaults(s: Partial<CtSettings> | null | undefined): CtSettings {
  return { ...DEFAULT_CT_SETTINGS, ...(s ?? {}), genes: { ...(s?.genes ?? {}) } };
}
