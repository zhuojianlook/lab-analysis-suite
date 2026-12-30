import { Fragment, useEffect, useMemo, useRef, useState, type HTMLAttributes, type Key, type KeyboardEvent, type ReactNode } from "react";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  LinearProgress,
  MenuItem,
  Slider,
  Stack,
  Switch,
  Tab,
  Tabs,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import GridOnIcon from "@mui/icons-material/GridOn";
import GridViewIcon from "@mui/icons-material/GridView";
import InsertChartOutlinedIcon from "@mui/icons-material/InsertChartOutlined";
import ScatterPlotIcon from "@mui/icons-material/ScatterPlot";
import TableChartIcon from "@mui/icons-material/TableChart";
import RefreshIcon from "@mui/icons-material/Refresh";
import ShowChartIcon from "@mui/icons-material/ShowChart";
import TuneIcon from "@mui/icons-material/Tune";
import EditNoteIcon from "@mui/icons-material/EditNote";
import WorkspacesOutlinedIcon from "@mui/icons-material/WorkspacesOutlined";
import {
  analyzeQpcr,
  createQpcrExperiment,
  deleteQpcrExperiment,
  deleteQpcrRun,
  getQpcrExperiments,
  getQpcrLibrary,
  updateQpcrExperiment,
  importQpcrRuns,
  plotQpcr,
  plotQpcrCp,
  saveQpcrManualRun,
  type QpcrAnalyzeResult,
  type QpcrExcludedWell,
  type QpcrExperiment,
  type QpcrLibrary,
  type QpcrLibraryRun,
} from "../../api/client";
import type { RunRResponse } from "../../api/types";
import { useQpcrManualStore, type QpcrRecord } from "../../store/qpcrManualStore";
import { RecordTable } from "../shared/RecordTable";
import { PlotResult } from "../shared/PlotResult";
import { Workspace } from "../shared/Workspace";
import { CanvasBoundary } from "../shared/CanvasBoundary";
import { RailHeading, RailSection } from "../shared/RailSection";
import { FileDropZone } from "../shared/FileDropZone";
import { NumberField } from "../shared/NumberField";
import { QpcrManualEntry } from "./QpcrManualEntry";
import { QpcrOverview } from "./QpcrOverview";
import { assignColors, buildDataset, notDetected, pick } from "./qpcrData";
import { GeneOrderList } from "./GeneOrderList";
import { QpcrQcView, type SettingsRequest } from "./QpcrQcView";
import { QPCR_ACCEPT, QPCR_DROP_HINT, classifyQpcrFile, dropProblems, importSummary } from "./qpcrPairing";
import { instrumentLabel, rawValuesTitle, valueLabel, type ValueWord } from "./qpcrLabels";
import {
  applyShownOrder, orderGenes, panelKey, PREF_SAMPLE_ORDER, readGeneOrderStore, readOrderStore, refsFirst, savedOrderFor,
  withSavedOrder, writeGeneOrderStore, writeOrderStore,
} from "./geneOrder";
import {
  displayName, duplicateNames, isRenamed, labelsFor, readSampleNames, withName, withoutNames, writeSampleNames, type SampleNames,
} from "./sampleNames";
import { QPCR_PALETTES, paletteColors } from "./qpcrPalettes";
import {
  PREF_ACTIVE_EXPERIMENT, experimentsOf, freshExperimentName, parsePrefs, prefsJson, type ExperimentPrefs,
} from "./experiments";
import { QpcrExperiments } from "./QpcrExperiments";
import { QpcrRunEditor } from "./QpcrRunEditor";
import { useFiguresStore } from "../../store/figuresStore";
import type { SendChoice } from "../shared/PlotResult";

const DEFAULT_PALETTE = QPCR_PALETTES[0].colors;

const readActiveExperiment = (): number | null => {
  try { const v = Number(localStorage.getItem(PREF_ACTIVE_EXPERIMENT)); return Number.isInteger(v) && v > 0 ? v : null; } catch { return null; }
};
const writeActiveExperiment = (id: number | null) => {
  try { if (id === null) localStorage.removeItem(PREF_ACTIVE_EXPERIMENT); else localStorage.setItem(PREF_ACTIVE_EXPERIMENT, String(id)); } catch { /* ignore */ }
};

/** Common qPCR reference genes — pre-selected as the reference when present. */
const HOUSEKEEPING = /^(GAPDH|ACTB|B2M|HPRT1?|RPLP0|TBP|PPIA|GUSB|YWHAZ|UBC|HMBS|SDHA|PGK1|RPL13A|18S|RN18S1?)$/i;

const MOD_KEY = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "⌘" : "Ctrl";

// Which library runs are ticked — remembered between launches (best-effort).
const PREF_INCLUDED = "las.qpcr.includedRuns";
const readIncluded = (): number[] | null => {
  try { const v = localStorage.getItem(PREF_INCLUDED); return v ? (JSON.parse(v) as number[]) : null; } catch { return null; }
};
const writeIncluded = (ids: Iterable<number>) => {
  try { localStorage.setItem(PREF_INCLUDED, JSON.stringify([...ids])); } catch { /* ignore */ }
};

type Step = "data" | "analysis" | "figure";
type StepError = { step: Step; msg: string } | null;
/** `boKey`: the inputs that decide which wells best of three leaves out. */
type Selection = { genes: string[]; refs: string[]; samples: string[]; key: string; boKey: string };
type CanvasTab = "experiments" | "overview" | "cp" | "figure" | "results" | "qc";

/** A figure response; `notes` = what the engine had to leave off the figure. */
type PlotResult = RunRResponse & { notes?: string[]; size?: { width: number; height: number } };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function nowLabel() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Caption + slider with the current value shown on the right. */
function LabeledSlider({
  label, value, onChange, min, max, step, format,
}: {
  label: string; value: number; onChange: (v: number) => void;
  min: number; max: number; step: number; format?: (v: number) => string;
}) {
  return (
    <Box sx={{ px: 0.5, mt: 0.5 }}>
      <Stack direction="row" justifyContent="space-between">
        <Typography variant="caption" color="text.secondary">{label}</Typography>
        <Typography variant="caption">{format ? format(value) : value}</Typography>
      </Stack>
      <Slider value={value} min={min} max={max} step={step} onChange={(_, v) => onChange(v as number)} sx={{ py: 1 }} />
    </Box>
  );
}

const Grid2 = ({ children }: { children: ReactNode }) => (
  <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1 }}>{children}</Box>
);

/** Two quick-select links shown under a multi-select. */
function QuickPicks({ onAll, onClear, allLabel }: { onAll: () => void; onClear: () => void; allLabel: string }) {
  return (
    <Stack direction="row" spacing={0.5} sx={{ mt: 0.25 }}>
      <Button size="small" onClick={onAll} sx={{ minWidth: 0, px: 0.75 }}>{allLabel}</Button>
      <Button size="small" color="inherit" onClick={onClear} sx={{ minWidth: 0, px: 0.75, color: "text.secondary" }}>Clear</Button>
    </Stack>
  );
}

/** Autocomplete option with a right-aligned note (run coverage, Cp warning). */
function OptionRow({ props, label, note, warn, alias }: {
  props: HTMLAttributes<HTMLLIElement> & { key?: Key }; label: string; note: string; warn?: string;
  /** The name it has on the figures, when the user gave it one. */
  alias?: string;
}) {
  const { key, ...rest } = props;
  return (
    <li key={key} {...rest}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, width: "100%" }}>
        <Box component="span" sx={{ flexGrow: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
          {label}
          {alias && <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.75 }}>“{alias}”</Typography>}
        </Box>
        {warn && <Typography variant="caption" color="warning.main" noWrap>{warn}</Typography>}
        <Typography variant="caption" color="text.secondary" noWrap>{note}</Typography>
      </Box>
    </li>
  );
}

/** Guidance shown on the canvas before there is anything to show. */
function CanvasEmpty({ active, action }: { active: number; action?: ReactNode }) {
  const steps = [
    "Add runs to the library — drop LightCycler *_qpcr.txt or QuantStudio *_qpcr.eds files with their *_platemap.txt, or type Cp values on a plate. They stay in the library for next time.",
    "Tick the runs to analyse, choose reference and target genes, the control and the samples to compare, then run ΔΔCt.",
    "Style the figure on the left — it re-renders live — and export it as PNG or TIFF.",
  ];
  return (
    <Box sx={{ flexGrow: 1, display: "grid", placeItems: "center", py: 6 }}>
      <Box sx={{ maxWidth: 480 }}>
        <InsertChartOutlinedIcon sx={{ fontSize: 40, color: "text.disabled" }} />
        <Typography variant="h6" sx={{ mt: 1, mb: 1 }}>qPCR ΔΔCt analysis</Typography>
        {steps.map((t, i) => (
          <Stack key={t} direction="row" spacing={1.5} sx={{ mt: 1.5, opacity: i === active ? 1 : 0.5 }}>
            <Box
              sx={{
                width: 22, height: 22, flexShrink: 0, borderRadius: "50%", display: "grid", placeItems: "center",
                fontSize: 11, fontWeight: 700, border: "1.5px solid",
                borderColor: i === active ? "primary.main" : "divider",
                color: i === active ? "primary.main" : "text.secondary",
              }}
            >
              {i + 1}
            </Box>
            <Typography variant="body2">{t}</Typography>
          </Stack>
        ))}
        {action && <Box sx={{ mt: 3 }}>{action}</Box>}
      </Box>
    </Box>
  );
}

/** A rendered figure that stays visible (dimmed) while a newer one renders. */
function FigureView({ result, busy, baseName, fitHeight, sendChoices }: {
  result: RunRResponse; busy: boolean; baseName: string; fitHeight: string; sendChoices?: SendChoice[];
}) {
  return (
    <Box sx={{ position: "relative", alignSelf: "flex-start", maxWidth: "100%" }}>
      <PlotResult result={result} baseName={baseName} fitHeight={fitHeight} sendChoices={sendChoices} />
      {busy && (
        <Box sx={{ position: "absolute", inset: 0, bgcolor: "rgba(28,28,30,0.35)", display: "grid", placeItems: "center", borderRadius: 1 }}>
          <CircularProgress size={28} />
        </Box>
      )}
    </Box>
  );
}

const Rendering = ({ what }: { what: string }) => (
  <Box sx={{ flexGrow: 1, display: "grid", placeItems: "center" }}>
    <Stack alignItems="center" spacing={1.5}>
      <CircularProgress size={28} />
      <Typography variant="body2" color="text.secondary">Rendering the {what} in R…</Typography>
    </Stack>
  </Box>
);

/** `s` with line-break opportunities after "_", "-" and "." (long sample names
 *  wrap at their parts, not mid-word). */
function breakAfterSeparators(s: string): ReactNode {
  const parts = s.match(/[^_.-]*[_.-]|[^_.-]+$/g) ?? [s];
  return parts.length < 2 ? s : parts.map((p, i) => <Fragment key={i}>{p}{i < parts.length - 1 && <wbr />}</Fragment>);
}

/** The wells best of three left out, grouped by run (the run name heads its
 *  group in full, so two plates are easy to tell apart): gene, sample, well, value. */
function LeftOutTable({ rows, vl }: { rows: QpcrExcludedWell[]; vl: ValueWord }) {
  const cell = { py: 0.25, pr: 0.75, fontSize: 12, verticalAlign: "top" as const, overflowWrap: "anywhere" as const };
  const runs: string[] = [];
  const byRun = new Map<string, QpcrExcludedWell[]>();
  for (const r of rows) {
    const k = r.Run ?? "";
    if (!byRun.has(k)) { byRun.set(k, []); runs.push(k); }
    byRun.get(k)!.push(r);
  }
  return (
    <Box sx={{ mt: 0.5, maxHeight: 260, overflowY: "auto" }}>
      <Box component="table" sx={{
        borderCollapse: "collapse", width: "100%", tableLayout: "fixed",
        "& th": { ...cell, textAlign: "left", fontWeight: 600 }, "& td": cell, "& .num": { textAlign: "right", pr: 0 },
        "& .run": { pt: 0.75, fontWeight: 600, borderBottom: 1, borderColor: "divider" },
      }}>
        <colgroup><col style={{ width: "24%" }} /><col style={{ width: "46%" }} /><col style={{ width: "13%" }} /><col style={{ width: "17%" }} /></colgroup>
        <thead><tr><th>Gene</th><th>Sample</th><th>Well</th><th className="num">{vl}</th></tr></thead>
        <tbody>
          {runs.map((run) => (
            <Fragment key={run}>
              <tr><td colSpan={4} className="run">{run || "–"}</td></tr>
              {byRun.get(run)!.map((r, i) => (
                <tr key={i}>
                  <td title={r.Step === "reference" ? `${r.Gene} (reference gene, trimmed within its run)` : undefined}>
                    {r.Gene}{r.Step === "reference" ? " (ref)" : ""}
                  </td>
                  <td>{breakAfterSeparators(r.Sample)}</td>
                  <td>{r.Well ?? "–"}</td>
                  <td className="num">{r.Cp == null ? "–" : r.Cp.toFixed(2)}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </Box>
    </Box>
  );
}

export function QpcrView() {
  // ── run library ───────────────────────────────────────────────────────────
  const [library, setLibrary] = useState<QpcrLibraryRun[] | null>(null);
  const [libraryPath, setLibraryPath] = useState("");
  /** Ticked runs when no experiment is open (an experiment keeps its own, in its prefs). */
  const [includedAll, setIncludedAll] = useState<ReadonlySet<number>>(() => new Set());
  const [experiments, setExperiments] = useState<QpcrExperiment[]>([]);
  /** null until the experiments have loaded (nothing is created before). */
  const [expLoaded, setExpLoaded] = useState(false);
  const experimentsRef = useRef<QpcrExperiment[]>([]);
  experimentsRef.current = experiments;
  const [activeExpId, setActiveExpId] = useState<number | null>(readActiveExperiment);
  /** The run whose values are open in the editor. */
  const [editRunId, setEditRunId] = useState<number | null>(null);
  const [sendingPanels, setSendingPanels] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importNote, setImportNote] = useState<{ tone: "success" | "warning"; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [runFilter, setRunFilter] = useState("");
  const [cpLimit, setCpLimit] = useState(35);
  const [excludeHigh, setExcludeHigh] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualName, setManualName] = useState("");
  const [manualErr, setManualErr] = useState<string | null>(null);
  const [savingManual, setSavingManual] = useState(false);
  const savedAs = useQpcrManualStore((s) => s.savedAs);

  // ── analysis ──────────────────────────────────────────────────────────────
  const [useCommon, setUseCommon] = useState(true);
  const [refGenes, setRefGenes] = useState<string[]>([]);
  const [targetGenes, setTargetGenes] = useState<string[]>([]);
  const [control, setControl] = useState<string>("");
  const [experimental, setExperimental] = useState<string[]>([]);
  const [method, setMethod] = useState<"auto" | "ttest" | "anova">("auto");
  const [bestOfThree, setBestOfThree] = useState(false);
  const [showLeftOut, setShowLeftOut] = useState(false);
  const [analysis, setAnalysis] = useState<QpcrAnalyzeResult | null>(null);
  const [analyzedSel, setAnalyzedSel] = useState<Selection | null>(null);
  const [analysisWarnings, setAnalysisWarnings] = useState<string[]>([]);

  // ── figure ────────────────────────────────────────────────────────────────
  const [layout, setLayout] = useState<"grouped" | "faceted">("grouped");
  const [plotType, setPlotType] = useState<"bar" | "violin" | "box" | "dot">("bar");
  const [showRefs, setShowRefs] = useState(false);
  /** The user's gene order (view-only; see geneOrder.ts), per gene panel. */
  const [geneOrderStore, setGeneOrderStore] = useState(readGeneOrderStore);
  /** The user's sample order on the figures (view-only too), per set of samples. */
  const [globalSampleOrder, setGlobalSampleOrder] = useState(() => readOrderStore(PREF_SAMPLE_ORDER));
  const [sampleLabels, setSampleLabels] = useState(false);
  /** null = automatic: "Vs control only" for panels with many samples (ANOVA), else all pairs. */
  const [bracketsChoice, setBracketsChoice] = useState<"all" | "control" | null>(null);
  const [theme, setTheme] = useState<"prism" | "classic" | "minimal">("prism");
  const [errorType, setErrorType] = useState<"SD" | "SEM">("SD");
  const [showPoints, setShowPoints] = useState(true);
  const [pointSize, setPointSize] = useState(1);
  const [barWidth, setBarWidth] = useState(0.7);
  const [sigLevel, setSigLevel] = useState(0.05);
  const [hideNs, setHideNs] = useState(true);
  const [title, setTitle] = useState("Fold change per gene");
  const [xlabel, setXlabel] = useState("Gene");
  const [ylabel, setYlabel] = useState("Fold change");
  const [fontSize, setFontSize] = useState(14);
  /** Colours with no experiment open (and the defaults every sample gets). */
  const [globalColors, setGlobalColors] = useState<Record<string, string>>({});
  /** Names on the figures with no experiment open (display only; the data keep the original names). Remembered. */
  const [globalNames, setGlobalNames] = useState<SampleNames>(readSampleNames);
  const [paletteReverse, setPaletteReverse] = useState(false);
  const [plotWidth, setPlotWidth] = useState(1200);
  const [plotHeight, setPlotHeight] = useState(800);
  /** Panel per gene: let the figure grow taller (never shorter) when the panels need room. */
  const [autoHeight, setAutoHeight] = useState(true);
  const [dpi, setDpi] = useState(150);
  const [exportFormat, setExportFormat] = useState<"png" | "tiff">("png");
  const [transparent, setTransparent] = useState(false);
  const [plot, setPlot] = useState<RunRResponse | null>(null);
  const [liveUpdate, setLiveUpdate] = useState(true);
  const [cpPlot, setCpPlot] = useState<RunRResponse | null>(null);
  /** Open a QuantStudio run's analysis settings on the QC curves tab. */
  const [settingsReq, setSettingsReq] = useState<SettingsRequest>(null);
  const [omitOpen, setOmitOpen] = useState(false);

  // ── ui ────────────────────────────────────────────────────────────────────
  const [open, setOpen] = useState<Record<Step, boolean>>({ data: true, analysis: false, figure: false });
  const [canvasTab, setCanvasTab] = useState<CanvasTab>("overview");
  const canvasTopRef = useRef<HTMLDivElement>(null);
  // Arrange: open the Experiments tab and, when the window is narrow enough that
  // the canvas sits below the rail, scroll down to it so the click shows.
  const showExperiments = () => {
    setCanvasTab("experiments");
    requestAnimationFrame(() => {
      const el = canvasTopRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight - 160) el.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  };
  const [analyzing, setAnalyzing] = useState(false);
  const [plotting, setPlotting] = useState(false);
  const [cpPlotting, setCpPlotting] = useState(false);
  const [err, setErr] = useState<StepError>(null);

  const plotSeq = useRef(0);
  const cpSeq = useRef(0);
  /** Params key of the last requested fold-change render; null until the first one. */
  const figKey = useRef<string | null>(null);
  /** Params key of the fold-change figure on screen (set when a render succeeds). */
  const renderedKey = useRef<string | null>(null);
  /** The settings the fold-change figure on screen was drawn with ("each gene separately" uses them). */
  const renderedParams = useRef<ReturnType<typeof buildParams> | null>(null);
  /** Params key of the last requested Cp render. */
  const cpKeyRendered = useRef<string | null>(null);

  // ── derived data ──────────────────────────────────────────────────────────
  const runs = library ?? [];
  // ── experiments: the open one decides which runs are shown and keeps its own
  // ticks, figure names, sample order and colours (see experiments.ts) ──────
  const activeExp = activeExpId === null || !expLoaded ? null : experiments.find((e) => e.id === activeExpId) ?? null;
  const prefs: ExperimentPrefs | null = useMemo(() => (activeExp ? parsePrefs(activeExp.prefs) : null), [activeExp]);
  /** The runs in view: the open experiment's, else the whole library. */
  const scopeRuns = activeExp ? runs.filter((r) => activeExp.runs.includes(r.name)) : runs;
  const includedIds: ReadonlySet<number> = activeExp && prefs
    ? new Set(scopeRuns.filter((r) => !prefs.off.includes(r.name)).map((r) => r.id))
    : includedAll;
  const sampleNames: SampleNames = prefs ? prefs.sample_names : globalNames;
  const sampleOrderStore = prefs ? prefs.sample_order : globalSampleOrder;
  const colors: Record<string, string> = prefs ? { ...globalColors, ...prefs.colors } : globalColors;

  // Per-experiment choices are saved shortly after the last change.
  const prefsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPrefs = useRef<{ id: number; prefs: Record<string, unknown> } | null>(null);
  const flushPrefs = async () => {
    if (prefsTimer.current) { clearTimeout(prefsTimer.current); prefsTimer.current = null; }
    const p = pendingPrefs.current;
    pendingPrefs.current = null;
    if (!p) return;
    try { await updateQpcrExperiment({ id: p.id, prefs: p.prefs }); } catch (e) { setErr({ step: "data", msg: `Couldn't save the experiment's settings: ${errMsg(e)}` }); }
  };
  useEffect(() => {
    // Save before the window goes away or is hidden (a closing app may not wait for the timer).
    const now = () => { void flushPrefs(); };
    const hidden = () => { if (document.visibilityState === "hidden") now(); };
    window.addEventListener("pagehide", now);
    window.addEventListener("beforeunload", now);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", now);
      window.removeEventListener("beforeunload", now);
      document.removeEventListener("visibilitychange", hidden);
      now();
    };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const updatePrefs = (f: (p: ExperimentPrefs) => ExperimentPrefs) => {
    if (!activeExp) return;
    const id = activeExp.id;
    // Several changes before the next render build on each other.
    const base = pendingPrefs.current?.id === id ? pendingPrefs.current.prefs : activeExp.prefs;
    const next = prefsJson(f(parsePrefs(base)));
    if (pendingPrefs.current && pendingPrefs.current.id !== id) void flushPrefs();
    pendingPrefs.current = { id, prefs: next };
    setExperiments((prev) => prev.map((e) => (e.id === id ? { ...e, prefs: next } : e)));
    if (prefsTimer.current) clearTimeout(prefsTimer.current);
    prefsTimer.current = setTimeout(() => { void flushPrefs(); }, 300);
  };
  const setSampleNames = (f: (prev: SampleNames) => SampleNames) => {
    if (activeExp) updatePrefs((p) => ({ ...p, sample_names: f(p.sample_names) }));
    else setGlobalNames((prev) => { const next = f(prev); writeSampleNames(next); return next; });
  };
  const setColors = (f: (prev: Record<string, string>) => Record<string, string>) => {
    if (activeExp) {
      updatePrefs((p) => {
        // The experiment keeps a colour for each of its samples (not a
        // difference from the All-runs colours, which can change).
        const next = f({ ...globalColors, ...p.colors });
        const keep = new Set([...Object.keys(p.colors), ...ds.samples]);
        return { ...p, colors: Object.fromEntries(Object.entries(next).filter(([k]) => keep.has(k))) };
      });
    }
    else setGlobalColors(f);
  };

  const includedKey = [...includedIds].sort((a, b) => a - b).join(",");
  const ds = useMemo(
    () => buildDataset(runs.filter((r) => includedIds.has(r.id))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [library, includedKey],
  );
  const genes = useCommon ? ds.genesCommon : ds.genesAll;
  /** "Cp" (LightCycler / manual), "Ct" (QuantStudio) or "Cq" (a mix) — display only. */
  const vl = valueLabel(ds.runs);
  const anyCurves = ds.runs.some((r) => r.has_curves);
  const samples = ds.samples;
  const sampleOrder = control ? [control, ...experimental] : experimental;
  // Gene order: what the user arranged, for the genes in the ticked runs.
  const orderKey = panelKey(ds.genesAll);
  const savedOrder = savedOrderFor(geneOrderStore, orderKey);
  const saveOrder = (order: string[]) => {
    const next = withSavedOrder(geneOrderStore, orderKey, order, ds.genesAll);
    writeGeneOrderStore(next);
    setGeneOrderStore(next);
  };
  /** Genes on the fold-change graph for these choices, in the user's order. */
  const plottedGenes = (genesSel: string[], refsSel: string[]) =>
    orderGenes(savedOrder, showRefs ? [...refsSel.filter((r) => !genesSel.includes(r)), ...genesSel] : genesSel,
      showRefs ? refsSel : []);   // a reference gene not yet arranged goes first
  const shownGenes = plottedGenes(targetGenes, refGenes);
  // The Cp graph keeps the reference genes first, each group in the user's order.
  const cpGenes = targetGenes.length
    ? refsFirst(savedOrder, [...refGenes, ...targetGenes.filter((g) => !refGenes.includes(g))], refGenes)
    : orderGenes(savedOrder, ds.genesAll);
  // Sample order: what the user arranged, for the samples in the ticked runs.
  // Samples never arranged keep the order they were picked in (control first).
  const sampleKey = panelKey(ds.samples);
  const savedSamples = savedOrderFor(sampleOrderStore, sampleKey);
  const saveSampleOrder = (order: string[]) => {
    if (activeExp) {
      updatePrefs((p) => ({ ...p, sample_order: withSavedOrder(p.sample_order, sampleKey, order, ds.samples) }));
      return;
    }
    const next = withSavedOrder(globalSampleOrder, sampleKey, order, ds.samples);
    writeOrderStore(PREF_SAMPLE_ORDER, next);
    setGlobalSampleOrder(next);
  };
  const orderSamples = (list: readonly string[]) => orderGenes(savedSamples, list);
  const cpSamples = orderSamples(experimental.length ? sampleOrder : samples);
  const lowCp = useMemo(
    () => notDetected(ds.runs, ds.genesAll, cpSamples, cpLimit),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ds, cpSamples.join("\u0000"), cpLimit],
  );
  // Everything that changes the analysis input (not view-only switches).
  // (The gene order is view-only and not part of it.)
  const selKey = JSON.stringify([refGenes, targetGenes, sampleOrder, method, ds.runIds, excludeHigh ? cpLimit : null, bestOfThree]);
  // What decides the wells best of three leaves out (not the targets or the
  // samples compared: each gene x sample is trimmed on its own).
  const boKey = JSON.stringify([ds.runIds, refGenes, excludeHigh ? cpLimit : null, bestOfThree]);
  const stale = !!analysis && analyzedSel?.key !== selKey;
  const canAnalyze = ds.runs.length > 0 && refGenes.length > 0 && targetGenes.length > 0 && !!control && experimental.length > 0;
  const toggle = (s: Step) => (o: boolean) => setOpen((p) => ({ ...p, [s]: o }));

  // Panel per gene with many samples: every Tukey pair is too many brackets
  // for a panel, so only the comparisons with the control are drawn unless
  // the user picks "All pairs".
  const manyPairs = layout === "faceted" && (analyzedSel?.samples.length ?? 0) > 4 && !!analysis?.anova_tukey_results.length;
  const bracketsMode = bracketsChoice ?? (manyPairs ? "control" : "all");
  const buildParams = (sel: Selection) => ({
    gene_order: plottedGenes(sel.genes, sel.refs),
    sample_order: orderSamples(sel.samples), control: sel.samples[0], colors: pick(colors, sel.samples), labels: labelsFor(sampleNames, sel.samples),
    error_type: errorType, layout, plot_type: plotType, show_points: showPoints,
    point_size: pointSize, bar_width: barWidth, theme, significance_level: sigLevel,
    hide_ns: hideNs, title, xlabel, ylabel, font_size: fontSize, value_label: vl,
    width: plotWidth, height: plotHeight, dpi, export_format: exportFormat, transparent,
    // Only sent when they change the figure, so toggling them elsewhere doesn't re-render.
    ...(layout === "faceted" && sampleLabels ? { sample_labels: true } : {}),
    ...(layout === "faceted" && autoHeight ? { auto_height: true } : {}),
    ...(bracketsMode === "control" ? { brackets: "control" } : {}),
  });
  const paramsKey = analyzedSel ? JSON.stringify(buildParams(analyzedSel)) : "";

  // Wells best of three left out, marked on the Cp graph — exactly the set the
  // current analysis used. Kept while only the targets or samples changed
  // (that doesn't change which wells are left out); dropped once the runs,
  // reference genes, Cp limit or the switch change.
  const leftOut: QpcrExcludedWell[] = analysis && analyzedSel?.boKey === boKey ? analysis.excluded_wells ?? [] : [];
  const cpParams = {
    run_ids: ds.runIds, gene_order: cpGenes, sample_order: cpSamples, reference_genes: refGenes, cp_limit: cpLimit, value_label: vl, title: rawValuesTitle(vl),
    colors: pick(colors, cpSamples), labels: labelsFor(sampleNames, cpSamples), theme, point_size: pointSize,
    font_size: fontSize, width: plotWidth, height: plotHeight, dpi, export_format: exportFormat, transparent,
    ...(leftOut.length ? { excluded_wells: leftOut.map(({ Run, Well, Gene, Sample, Cp }) => ({ Run, Well, Gene, Sample, Cp })) } : {}),
  };
  const cpKey = JSON.stringify(cpParams);

  // ── library actions ───────────────────────────────────────────────────────

  /** Adopt a library listing; optionally tick the runs named in `include`. */
  const adoptLibrary = (lib: QpcrLibrary, include: string[] = []) => {
    setLibrary(lib.runs);
    setLibraryPath(lib.path);
    setIncludedAll((prev) => {
      const ids = new Set(lib.runs.map((r) => r.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      lib.runs.forEach((r) => { if (include.includes(r.name)) next.add(r.id); });
      writeIncluded(next);
      return next;
    });
  };

  const loadExperiments = async () => {
    try {
      const res = await getQpcrExperiments();
      setExperiments(res.experiments);
      setExpLoaded(true);
    } catch (e) {
      setErr({ step: "data", msg: `Couldn't open the experiments: ${errMsg(e)}` });
    }
  };

  /** Open an experiment (null: all runs). */
  const openExperiment = (id: number | null) => {
    void flushPrefs();
    setActiveExpId(id);
    writeActiveExperiment(id);
    if (id !== null) { setCanvasTab("overview"); setOpen((p) => ({ ...p, data: true })); }
  };

  const createExperiment = async (e: { name?: string; x: number; y: number; runs: string[] }) => {
    if (!expLoaded) { void loadExperiments(); return; }
    await flushPrefs();
    try {
      const res = await createQpcrExperiment({ name: e.name ?? freshExperimentName(experiments), x: e.x, y: e.y, runs: e.runs });
      setExperiments(res.experiments);
    } catch (err) {
      setErr({ step: "data", msg: errMsg(err) });
    }
  };

  /** Change an experiment's name, place or runs (shown at once, then saved). */
  const updateExperiment = async (e: { id: number; name?: string; x?: number; y?: number; runs?: string[] }) => {
    // A run taken out is no longer "unticked" there: added back later, it comes in ticked.
    const pruned = (prefs: Record<string, unknown>, runs: string[]) => {
      const p = parsePrefs(prefs);
      return p.off.every((n) => runs.includes(n)) ? prefs : prefsJson({ ...p, off: p.off.filter((n) => runs.includes(n)) });
    };
    if (e.runs && pendingPrefs.current?.id === e.id) pendingPrefs.current = { id: e.id, prefs: pruned(pendingPrefs.current.prefs, e.runs) };
    setExperiments((prev) => prev.map((x) => (x.id === e.id
      ? { ...x, ...(e.name !== undefined ? { name: e.name } : {}), ...(e.x !== undefined ? { x: e.x } : {}),
        ...(e.y !== undefined ? { y: e.y } : {}), ...(e.runs !== undefined ? { runs: e.runs, prefs: pruned(x.prefs, e.runs) } : {}) }
      : x)));
    try {
      await updateQpcrExperiment(e);
    } catch (err) {
      setErr({ step: "data", msg: errMsg(err) });
      void loadExperiments();
    }
  };

  const removeExperiment = async (id: number) => {
    await flushPrefs();
    if (id === activeExpId) openExperiment(null);
    try {
      setExperiments((await deleteQpcrExperiment(id)).experiments);
    } catch (err) {
      setErr({ step: "data", msg: errMsg(err) });
    }
  };

  /** New runs while an experiment is open join it (the experiment open when
   *  the import started, as it is now — not as it was then). */
  const addToOpenExperiment = (names: string[], id: number | null = activeExp?.id ?? null) => {
    const ex = id === null ? undefined : experimentsRef.current.find((e) => e.id === id);
    if (!ex || !names.length) return "";
    const add = names.filter((n) => !ex.runs.includes(n));
    if (add.length) void updateExperiment({ id: ex.id, runs: [...ex.runs, ...add] });
    return ` Added to “${ex.name}”.`;
  };

  const loadLibrary = async () => {
    setErr(null);
    try {
      const lib = await getQpcrLibrary();
      const saved = readIncluded();
      const ids = new Set(lib.runs.map((r) => r.id));
      setLibrary(lib.runs);
      setLibraryPath(lib.path);
      setIncludedAll(new Set(saved === null ? ids : saved.filter((id) => ids.has(id))));
    } catch (e) {
      setErr({ step: "data", msg: `Couldn't open the run library: ${errMsg(e)}` });
    }
  };
  useEffect(() => { void loadLibrary(); void loadExperiments(); }, []);

  const importFiles = async (dropped: File[]) => {
    setErr(null);
    setImportNote(null);
    // The same name as both a LightCycler .txt and a QuantStudio .eds: leave that
    // run out (the engine would refuse it too) and say why.
    const clash = dropProblems(dropped.map((f) => f.name));
    const clashStems = new Set(clash.length
      ? dropped.map((f) => classifyQpcrFile(f.name)).filter((c, _, all) =>
        all.some((o) => o.kind === "lc-qpcr" && o.stem.toLowerCase() === c.stem.toLowerCase())
        && all.some((o) => o.kind === "qs-eds" && o.stem.toLowerCase() === c.stem.toLowerCase())).map((c) => c.stem.toLowerCase())
      : []);
    const fs = dropped.filter((f) => !clashStems.has(classifyQpcrFile(f.name).stem.toLowerCase()));
    if (!fs.length) { setImportNote({ tone: "warning", text: clash.join(". ") + "." }); return; }
    setImporting(true);
    try {
      // (the All-runs ticks: an open experiment keeps its own, by run name)
      const tickedBefore = new Set(runs.filter((r) => includedAll.has(r.id)).map((r) => r.name));
      const expAtStart = activeExp?.id ?? null;
      const res = await importQpcrRuns(fs);
      // New runs are ticked; a replaced run (new id) keeps the tick state it had.
      adoptLibrary(res, [...res.added, ...res.replaced.filter((n) => tickedBefore.has(n))]);
      const sum = importSummary({ ...res, errors: [...clash, ...res.errors] });
      const joined = addToOpenExperiment(res.added, expAtStart);
      setImportNote(joined && sum ? { ...sum, text: sum.text + joined } : sum);
      if (res.added.length || res.replaced.length) setOpen((p) => ({ ...p, analysis: true }));
    } catch (e) {
      setErr({ step: "data", msg: errMsg(e) });
    } finally {
      setImporting(false);
    }
  };

  /** After omitting wells or re-analysing a run on the QC view: the run has a
   *  new id under the same name, so it is re-ticked by name (analyses that used
   *  it become stale through the changed run ids). */
  const adoptChangedRun = (lib: QpcrLibrary, names: string[]) =>
    adoptLibrary(lib, names.filter((n) => runs.some((r) => r.name === n && includedAll.has(r.id))));

  /** Open a QuantStudio run's analysis settings (on the QC curves tab). */
  const openRunSettings = (r: QpcrLibraryRun) => {
    if (!includedIds.has(r.id)) toggleRun(r.id);
    setCanvasTab("qc");
    setSettingsReq((p) => ({ runId: r.id, n: (p?.n ?? 0) + 1 }));
  };

  const removeRun = async (id: number) => {
    setConfirmDelete(null);
    const name = runs.find((r) => r.id === id)?.name;
    try {
      adoptLibrary(await deleteQpcrRun(id));
      // The engine took the run out of every experiment too.
      if (name) {
        setExperiments((prev) => prev.map((e) => {
          if (!e.runs.includes(name)) return e;
          const p = parsePrefs(e.prefs);
          return { ...e, runs: e.runs.filter((n) => n !== name), prefs: prefsJson({ ...p, off: p.off.filter((n) => n !== name) }) };
        }));
      }
    } catch (e) {
      setErr({ step: "data", msg: errMsg(e) });
    }
  };

  const toggleRun = (id: number) => {
    if (activeExp) {
      const name = runs.find((r) => r.id === id)?.name;
      if (name) updatePrefs((p) => ({ ...p, off: p.off.includes(name) ? p.off.filter((n) => n !== name) : [...p.off, name] }));
      return;
    }
    setIncludedAll((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      writeIncluded(next);
      return next;
    });
  };

  const setAllRuns = (on: boolean) => {
    if (activeExp) { updatePrefs((p) => ({ ...p, off: on ? [] : scopeRuns.map((r) => r.name) })); return; }
    const next = new Set(on ? runs.map((r) => r.id) : []);
    writeIncluded(next);
    setIncludedAll(next);
  };

  /** An unused "Manual <date time>" run name. */
  const freshManualName = () => {
    let name = `Manual ${nowLabel()}`;
    for (let n = 2; runs.some((r) => r.name === name); n++) name = `Manual ${nowLabel()} (${n})`;
    return name;
  };

  /** The library run the plate in the editor was last saved as, if it still exists. */
  const savedManualRun = savedAs ? runs.find((r) => r.name === savedAs && r.source === "manual") : undefined;

  const openManual = () => {
    // Re-opening a plate that was saved keeps its name, so saving an edit
    // replaces that run instead of adding a duplicate next to it.
    const hasWells = Object.values(useQpcrManualStore.getState().values.Cp).some((v) => v.trim() !== "");
    setManualName(hasWells && savedManualRun ? savedManualRun.name : freshManualName());
    setManualErr(null);
    setManualOpen(true);
  };

  // "Clear" in the plate editor starts a new plate (savedAs -> null): give it a
  // new name, or saving it would overwrite the plate that was saved before.
  const prevSavedAs = useRef(savedAs);
  useEffect(() => {
    if (manualOpen && prevSavedAs.current && !savedAs && manualName.trim() === prevSavedAs.current) {
      setManualName(freshManualName());
    }
    prevSavedAs.current = savedAs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedAs]);

  const saveManual = async (records: QpcrRecord[]) => {
    await flushPrefs();   // a rename rewrites experiments' settings in the engine
    const name = manualName.trim();
    if (!name) { setManualErr("Give the plate a name."); return; }
    setSavingManual(true);
    setManualErr(null);
    try {
      // A changed name for a saved plate is a rename: the old run is removed.
      const res = await saveQpcrManualRun(name, records, savedManualRun && savedManualRun.name !== name ? savedManualRun.name : null);
      if (res.error) { setManualErr(res.error); return; }
      useQpcrManualStore.getState().setSavedAs(name);
      // A renamed plate stays in its experiments (the engine moved it): rename
      // it here in the same update, so an open experiment never shows a
      // moment without it (that would drop the analysis choices it supplies).
      const old = res.renamed_from;
      if (old) {
        setExperiments((prev) => prev.map((e) => {
          if (!e.runs.includes(old)) return e;
          const p = parsePrefs(e.prefs);
          return {
            ...e, runs: [...new Set(e.runs.map((n) => (n === old ? name : n)))],
            prefs: prefsJson({ ...p, off: [...new Set(p.off.map((n) => (n === old ? name : n)))] }),
          };
        }));
      }
      adoptLibrary(res, [name]);
      setManualOpen(false);
      if (old) void loadExperiments();
      const joined = !res.replaced && !res.renamed_from ? addToOpenExperiment([name]) : "";
      setImportNote({
        tone: "success",
        text: (res.renamed_from ? `Renamed ${res.renamed_from} to ${name}.` : `${res.replaced ? "Updated" : "Added"} ${name}.`) + joined
          + (res.notes?.length ? ` ${res.notes.join(" ")}` : ""),
      });
      setOpen((p) => ({ ...p, analysis: true }));
    } catch (e) {
      setManualErr(errMsg(e));
    } finally {
      setSavingManual(false);
    }
  };

  // When the included runs change: drop choices that no longer exist in any
  // ticked run, keep colours, and default the reference gene. (A changed run set
  // also marks a finished analysis as stale via selKey.) The "Only genes in
  // every run" switch only narrows the pickers — it never deletes choices. A
  // default reference must be in EVERY ticked run (normalising runs to different
  // references biases the fold change), so it comes from genesCommon.
  const datasetKey = JSON.stringify([ds.genesAll, ds.genesCommon, ds.samples]);
  useEffect(() => {
    const geneSet = new Set(ds.genesAll);
    const sampleSet = new Set(ds.samples);
    const keptRefs = refGenes.filter((g) => geneSet.has(g));
    const refs = keptRefs.length ? keptRefs : ds.genesCommon.filter((g) => HOUSEKEEPING.test(g));
    setRefGenes(refs);
    setTargetGenes((prev) => prev.filter((g) => geneSet.has(g) && !refs.includes(g)));
    setControl((prev) => (sampleSet.has(prev) ? prev : ""));
    setExperimental((prev) => prev.filter((s) => sampleSet.has(s)));
    // Colours are only ever added, so an existing figure keeps its look.
    setGlobalColors((prev) => assignColors(prev, ds.samples, DEFAULT_PALETTE));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetKey]);

  // An open experiment keeps its own colour for each of its samples: a sample
  // it has none for yet takes the current one, once (later changes in All
  // runs then leave the experiment's figures alone).
  useEffect(() => {
    if (!activeExp || !prefs) return;
    const missing = ds.samples.filter((smp) => !(smp in prefs.colors) && globalColors[smp]);
    if (missing.length) {
      updatePrefs((p) => ({ ...p, colors: { ...Object.fromEntries(missing.map((smp) => [smp, globalColors[smp]])), ...p.colors } }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeExp?.id, datasetKey, globalColors]);

  // ── analysis + figures ────────────────────────────────────────────────────

  const runPlot = async (a: QpcrAnalyzeResult, sel: Selection) => {
    if (!a.summary?.length) return;
    const params = buildParams(sel);
    const seq = ++plotSeq.current;
    figKey.current = JSON.stringify(params);
    setPlotting(true);
    setErr((e) => (e?.step === "figure" ? null : e));
    try {
      const res = await plotQpcr({
        summary: a.summary,
        points: (a.analysis_data ?? []).map((r) => ({ Gene: r.Gene, Sample: r.Sample, value: r.Fold_Change })),
        ttest_results: a.ttest_results,
        anova_tukey_results: a.anova_tukey_results,
        ...params,
      });
      if (seq === plotSeq.current) {
        setPlot(res);
        renderedKey.current = res.success ? JSON.stringify(params) : null;
        renderedParams.current = res.success ? params : null;
      }
    } catch (e) {
      if (seq === plotSeq.current) setErr({ step: "figure", msg: errMsg(e) });
    } finally {
      if (seq === plotSeq.current) setPlotting(false);
    }
  };

  /** Panel per gene → Figures: each gene drawn as a figure of its own (same
   *  style, sample names, colours and brackets), one Figures item per gene. */
  const sendPanelsToFigures = async () => {
    const params = renderedParams.current;
    if (!analysis || !params || sendingPanels) return;
    const genesOn = params.gene_order;
    // About the size one panel has in the whole figure, never tiny.
    const cols = Math.max(1, Math.ceil(Math.sqrt(genesOn.length)));
    const w = Math.max(480, Math.min(plotWidth, Math.round(plotWidth / cols)));
    const h = Math.round(w * 1.1);   // the legend sits under a single panel
    const failed: string[] = [];
    try {
      for (const [i, g] of genesOn.entries()) {
        setSendingPanels(`${i + 1} of ${genesOn.length}`);
        try {
          const res = await plotQpcr({
            summary: analysis.summary,
            points: (analysis.analysis_data ?? []).map((r) => ({ Gene: r.Gene, Sample: r.Sample, value: r.Fold_Change })),
            ttest_results: analysis.ttest_results, anova_tukey_results: analysis.anova_tukey_results,
            ...params, gene_order: [g], title: "", width: w, height: h,
          });
          const png = res.success ? res.plots?.[0] : undefined;
          if (png) useFiguresStore.getState().add(png, `qpcr_${g}`, "qpcr_plot");
          else failed.push(g);
        } catch {
          failed.push(g);
        }
      }
    } finally {
      setSendingPanels(null);
    }
    setErr(failed.length ? { step: "figure", msg: `Couldn't draw ${failed.join(", ")} on its own; the other panels are in Figures.` } : null);
  };

  const runAnalysis = async () => {
    if (!canAnalyze || analyzing) return;
    setAnalyzing(true);
    setErr(null);
    setAnalysisWarnings([]);
    try {
      const res = await analyzeQpcr({
        run_ids: ds.runIds, cp_max: excludeHigh ? cpLimit : null,
        reference_genes: refGenes, target_genes: targetGenes, control, experimental, method,
        ...(bestOfThree ? { best_of_three: true } : {}),
      });
      setAnalysisWarnings(res.warnings ?? []);
      if (res.error) { setErr({ step: "analysis", msg: res.error }); return; }
      const sel: Selection = { genes: targetGenes, refs: refGenes, samples: sampleOrder, key: selKey, boKey };
      setAnalysis(res);
      setAnalyzedSel(sel);
      setShowLeftOut(false);
      setPlot(null);
      // Keep the Analysis step open when samples were left out, so the warning is seen
      // (or best of three left wells out, so that count is seen).
      setOpen({ data: false, analysis: !!res.warnings?.length || !!res.excluded_wells?.length, figure: true });
      setCanvasTab("figure");
      void runPlot(res, sel); // render straight away
    } catch (e) {
      setErr({ step: "analysis", msg: errMsg(e) });
    } finally {
      setAnalyzing(false);
    }
  };

  // Live preview: once a figure exists, re-render (debounced) whenever a
  // figure setting changes. Stale responses are dropped by plotSeq.
  useEffect(() => {
    // Not while stale: the data behind this analysis changed, so re-rendering it
    // would refresh an out-of-date figure (the canvas says to re-run instead).
    if (!liveUpdate || stale || !analysis || !analyzedSel || figKey.current === null || paramsKey === figKey.current) return;
    const t = setTimeout(() => { void runPlot(analysis, analyzedSel); }, 650);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey, liveUpdate, analysis, analyzedSel, stale]);

  const renderCp = async (params: typeof cpParams, key: string) => {
    const seq = ++cpSeq.current;
    cpKeyRendered.current = key;
    setCpPlotting(true);
    try {
      const res = await plotQpcrCp(params);
      if (seq !== cpSeq.current) return;
      setCpPlot(res);
      if (!res.success) cpKeyRendered.current = null; // let the next change (or Re-render) retry
    } catch (e) {
      if (seq !== cpSeq.current) return;
      setCpPlot({ success: false, stdout: "", stderr: errMsg(e), plots: [], tables: [] });
      cpKeyRendered.current = null;
    } finally {
      if (seq === cpSeq.current) setCpPlotting(false);
    }
  };

  // The Cp graph renders while its tab is open and follows the selection,
  // the Cp limit and the shared style settings.
  useEffect(() => {
    if (canvasTab !== "cp" || !ds.runIds.length || cpKey === cpKeyRendered.current) return;
    const params = cpParams;
    // First render right away; later ones debounced (also while one is in flight).
    // Skip if Re-render already drew this exact graph during the wait.
    const t = setTimeout(() => { if (cpKeyRendered.current !== cpKey) void renderCp(params, cpKey); }, cpPlot || cpPlotting ? 500 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cpKey, canvasTab]);

  // Swap the x-axis label default unless the user typed one: "Gene" for the
  // single graph; none for panels (samples are named by the legend there).
  const changeLayout = (v: "grouped" | "faceted") => {
    setLayout(v);
    setXlabel((cur) => (cur === "Gene" || cur === "Sample" || cur === "") ? (v === "grouped" ? "Gene" : "") : cur);
  };

  const applyPalette = (name: string) => {
    const pal = QPCR_PALETTES.find((p) => p.name === name);
    if (!pal) return;
    const order = analyzedSel ? orderSamples(analyzedSel.samples) : cpSamples;
    const cols = paletteColors(pal, order.length, paletteReverse);
    setColors((prev) => ({ ...prev, ...Object.fromEntries(order.map((s, i) => [s, cols[i]])) }));
  };

  const render = () => { if (analysis && analyzedSel && !stale) void runPlot(analysis, analyzedSel); };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
    e.preventDefault();
    if (analysis && !stale) render();
    else if (canAnalyze && !analyzing) void runAnalysis();
  };

  // The QC curves tab needs a ticked run with curves.
  useEffect(() => { if (canvasTab === "qc" && !anyCurves) setCanvasTab("overview"); }, [canvasTab, anyCurves]);
  // A settings request is for one visit of the tab (re-opening the tab later doesn't re-open the settings).
  useEffect(() => { if (canvasTab !== "qc") setSettingsReq(null); }, [canvasTab]);

  // ── rail sections ─────────────────────────────────────────────────────────

  const stepError = (s: Step) =>
    err?.step === s ? <Alert severity="error" onClose={() => setErr(null)} sx={{ mt: 1.5 }}>{err.msg}</Alert> : null;

  const dataSummary = !library ? "Opening the run library…"
    : !runs.length ? "Library is empty — add runs"
      : `${activeExp ? `${activeExp.name} · ` : ""}${ds.runs.length} of ${scopeRuns.length} run${scopeRuns.length !== 1 ? "s" : ""} · ${ds.wells} wells · ${samples.length} samples`;

  const testName = analysis?.anova_tukey_results.length ? "ANOVA + Tukey"
    : analysis?.ttest_results.length ? "t-test" : "no test";
  const analysisSummary = analysis && analyzedSel
    ? `${analyzedSel.genes.length} gene${analyzedSel.genes.length > 1 ? "s" : ""} × ${analyzedSel.samples.length} samples · ${testName}${analysis.best_of_three_note ? ` · best of three (${analysis.excluded_wells?.length ?? 0} left out)` : ""}${analysisWarnings.length ? " · samples left out" : ""}${stale ? " · changed" : ""}`
    : ds.runs.length ? "Pick genes and samples" : "Tick at least one run";

  // The filter box only exists above 6 runs; ignore a leftover filter below that.
  const filter = scopeRuns.length > 6 ? runFilter.trim().toLowerCase() : "";
  const shownRuns = filter ? scopeRuns.filter((r) => r.name.toLowerCase().includes(filter)) : scopeRuns;
  const editRun = editRunId === null ? undefined : runs.find((r) => r.id === editRunId);
  // Name the instrument on every imported run once the library holds more than one kind.
  const mixedInstruments = new Set(runs.filter((r) => r.source !== "manual").map((r) => instrumentLabel(r))).size > 1;

  const dataSection = (
    <RailSection step={1} title="Data" summary={dataSummary} done={ds.runs.length > 0}
      expanded={open.data} onToggle={toggle("data")}>
      <FileDropZone accept={QPCR_ACCEPT} onFiles={importFiles} title="Add runs to the library" hint={QPCR_DROP_HINT} />
      <Button fullWidth size="small" startIcon={<GridOnIcon />} onClick={openManual} sx={{ mt: 0.75 }}>
        Enter a plate manually
      </Button>
      {importing && <LinearProgress sx={{ mt: 1 }} />}
      {importNote && (
        <Alert severity={importNote.tone} onClose={() => setImportNote(null)} sx={{ mt: 1 }}>{importNote.text}</Alert>
      )}

      <RailHeading>Experiment</RailHeading>
      <Stack direction="row" spacing={0.75} alignItems="center">
        <TextField select size="small" fullWidth value={activeExp ? String(activeExp.id) : "all"}
          onChange={(e) => openExperiment(e.target.value === "all" ? null : Number(e.target.value))}
          slotProps={{ htmlInput: { "aria-label": "Experiment" } }}>
          <MenuItem value="all">All runs (no experiment)</MenuItem>
          {experiments.map((ex) => (
            <MenuItem key={ex.id} value={String(ex.id)}>
              {ex.name}
              <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
                {ex.runs.filter((n) => runs.some((r) => r.name === n)).length} runs
              </Typography>
            </MenuItem>
          ))}
        </TextField>
        <Tooltip title="Group runs into experiments (Experiments tab)">
          <Button size="small" startIcon={<WorkspacesOutlinedIcon />} onClick={showExperiments} sx={{ flexShrink: 0 }}>
            Arrange
          </Button>
        </Tooltip>
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        {activeExp ? "Only this experiment's runs are shown and analysed; its figure names, sample order and colours are its own."
          : experiments.length ? "Every run in the library. Open an experiment to analyse its runs on their own."
            : "Group runs into experiments on the Experiments tab to analyse one experiment at a time."}
      </Typography>

      <Stack direction="row" alignItems="center" sx={{ mt: 2, mb: 0.5 }}>
        <Typography variant="overline" color="text.secondary" sx={{ fontSize: 10.5, letterSpacing: 0.8, lineHeight: 1.6, flexGrow: 1 }}>
          {activeExp ? `Runs in ${activeExp.name}` : "Library"}{scopeRuns.length ? ` · ${scopeRuns.length} run${scopeRuns.length > 1 ? "s" : ""}` : ""}
        </Typography>
        {scopeRuns.length > 1 && (
          <>
            <Button size="small" onClick={() => setAllRuns(true)} sx={{ minWidth: 0, px: 0.75 }}>All</Button>
            <Button size="small" color="inherit" onClick={() => setAllRuns(false)} sx={{ minWidth: 0, px: 0.75, color: "text.secondary" }}>None</Button>
          </>
        )}
      </Stack>
      {scopeRuns.length > 6 && (
        <TextField size="small" fullWidth placeholder="Filter runs" value={runFilter}
          onChange={(e) => setRunFilter(e.target.value)} sx={{ mb: 0.75 }} />
      )}
      {library && !runs.length && (
        <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
          No runs yet. Runs you add are saved here and stay available next time.
        </Typography>
      )}
      {library && !!runs.length && activeExp && !scopeRuns.length && (
        <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
          No runs in this experiment yet — drag runs onto it on the Experiments tab.
        </Typography>
      )}
      {filter && !shownRuns.length && (
        <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>No runs match “{runFilter.trim()}”.</Typography>
      )}
      <Stack spacing={0.25}>
        {shownRuns.map((r) => (
          <Box key={r.id} sx={{ display: "flex", alignItems: "center", gap: 0.5, borderRadius: 1, pr: 0.5, "&:hover": { bgcolor: "action.hover" } }}>
            <Checkbox size="small" checked={includedIds.has(r.id)} onChange={() => toggleRun(r.id)}
              slotProps={{ input: { "aria-label": `Include ${r.name}` } }} sx={{ p: 0.75 }} />
            <Box sx={{ minWidth: 0, flexGrow: 1, cursor: "pointer", py: 0.25 }} onClick={() => toggleRun(r.id)}>
              <Stack direction="row" spacing={0.75} alignItems="center">
                <Typography variant="body2" noWrap>{r.name}</Typography>
                {r.source === "manual" ? <Chip size="small" variant="outlined" label="manual" sx={{ height: 17, fontSize: 10 }} />
                  : (r.has_curves || mixedInstruments) && (
                    <Chip size="small" variant="outlined" label={instrumentLabel(r)} sx={{ height: 17, fontSize: 10 }} />
                  )}
                {!!r.n_edited && (
                  <Tooltip title={`${r.n_edited} well${r.n_edited > 1 ? "s" : ""} edited by hand — see Edit values`}>
                    <Box component="span" sx={{ color: "warning.main", fontSize: 11, flexShrink: 0 }}>✎ {r.n_edited}</Box>
                  </Tooltip>
                )}
                {!!r.n_flagged && (
                  <Tooltip title={`${r.n_flagged} well${r.n_flagged > 1 ? "s" : ""} with QC flags — see the QC curves tab`}>
                    <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.4, color: "warning.main", fontSize: 11, flexShrink: 0 }}>
                      <Box component="span" sx={{ width: 7, height: 7, borderRadius: "50%", bgcolor: "warning.main" }} />
                      {r.n_flagged}
                    </Box>
                  </Tooltip>
                )}
              </Stack>
              <Typography variant="caption" color="text.secondary" noWrap component="div">
                {r.n_wells} wells · {r.genes.length} genes · {r.samples.length} samples{r.n_omitted ? ` · ${r.n_omitted} omitted` : ""}
              </Typography>
            </Box>
            {confirmDelete !== r.id && (
              <Tooltip title="Edit values (fix names and values of single wells)">
                <IconButton size="small" aria-label={`Edit values of ${r.name}`} onClick={() => setEditRunId(r.id)}>
                  <EditNoteIcon sx={{ fontSize: 18 }} />
                </IconButton>
              </Tooltip>
            )}
            {r.has_curves && confirmDelete !== r.id && (
              <Tooltip title="Analysis settings (threshold, baseline)">
                <IconButton size="small" aria-label={`Analysis settings for ${r.name}`} onClick={() => openRunSettings(r)}>
                  <TuneIcon sx={{ fontSize: 17 }} />
                </IconButton>
              </Tooltip>
            )}
            {confirmDelete === r.id ? (
              <>
                <Button size="small" color="error" onClick={() => removeRun(r.id)} sx={{ minWidth: 0, px: 0.75 }}>Remove</Button>
                <Button size="small" color="inherit" onClick={() => setConfirmDelete(null)} sx={{ minWidth: 0, px: 0.75 }}>Keep</Button>
              </>
            ) : activeExp ? (
              <Tooltip title={`Take out of ${activeExp.name} (stays in the library)`}>
                <IconButton size="small" aria-label={`Take ${r.name} out of ${activeExp.name}`}
                  onClick={() => void updateExperiment({ id: activeExp.id, runs: activeExp.runs.filter((n) => n !== r.name) })}>
                  <CloseIcon sx={{ fontSize: 17 }} />
                </IconButton>
              </Tooltip>
            ) : (
              <Tooltip title="Remove from library">
                <IconButton size="small" aria-label={`Remove ${r.name} from the library`} onClick={() => setConfirmDelete(r.id)}>
                  <DeleteOutlineIcon sx={{ fontSize: 17 }} />
                </IconButton>
              </Tooltip>
            )}
          </Box>
        ))}
      </Stack>

      <RailHeading>{vl} limit</RailHeading>
      <Stack direction="row" spacing={1} alignItems="center">
        <NumberField size="small" label={`${vl} limit`} value={cpLimit} onCommit={setCpLimit} min={10} max={45} step={0.5} sx={{ width: 96 }} />
        <FormControlLabel sx={{ mr: 0 }}
          control={<Switch size="small" checked={excludeHigh} onChange={(e) => setExcludeHigh(e.target.checked)} />}
          label={<Typography variant="body2">Exclude wells at or above it</Typography>} />
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        Wells at or above the limit (and undetermined wells) count as not detected. The {vl} values graph marks it with a dotted line.
      </Typography>
      {libraryPath && (
        <Typography variant="caption" color="text.disabled" component="div" sx={{ mt: 1, wordBreak: "break-all" }}>
          Library file: {libraryPath}
        </Typography>
      )}
      {stepError("data")}
      {!library && err?.step === "data" && (
        <Button size="small" startIcon={<RefreshIcon />} onClick={() => { void loadLibrary(); void loadExperiments(); }} sx={{ mt: 1 }}>Retry</Button>
      )}
    </RailSection>
  );

  const runsOf = (n: number | undefined) => `${n ?? 0}/${ds.runs.length} runs`;
  const geneOption = (props: HTMLAttributes<HTMLLIElement> & { key?: Key }, g: string) => {
    const low = lowCp.get(g);
    return <OptionRow props={props} label={g} note={runsOf(ds.geneRuns.get(g))}
      warn={low ? `≥ ${vl} ${cpLimit} in ${low.length}` : undefined} />;
  };
  const sampleOption = (props: HTMLAttributes<HTMLLIElement> & { key?: Key }, s: string) =>
    <OptionRow props={props} label={s} note={runsOf(ds.sampleRuns.get(s))}
      alias={displayName(sampleNames, s) !== s ? displayName(sampleNames, s) : undefined} />;
  const lowTargets = targetGenes.filter((g) => lowCp.has(g));
  // A reference that's absent — or only undetermined — in some ticked run.
  const refsMissing = refGenes.filter((g) => (ds.geneDetectedRuns.get(g) ?? 0) < ds.runs.length);
  // With the scope switch on, keep current choices selectable even if they
  // aren't in every run (the switch narrows the list; it never removes choices).
  const withChosen = (opts: string[], chosen: string[]) => [...opts, ...chosen.filter((g) => !opts.includes(g))];

  const analysisSection = (
    <RailSection step={2} title="Analysis" summary={analysisSummary} done={!!analysis && !stale}
      disabled={!ds.runs.length} expanded={open.analysis} onToggle={toggle("analysis")}>
      {ds.runs.length > 1 && (
        <FormControlLabel sx={{ ml: -0.5, mb: 0.5 }}
          control={<Switch size="small" checked={useCommon} onChange={(e) => setUseCommon(e.target.checked)} />}
          label={<Typography variant="body2">Only genes in every run ({ds.genesCommon.length} of {ds.genesAll.length})</Typography>} />
      )}
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1.25 }}>
        The lists show how many of the {ds.runs.length} ticked runs contain each gene or sample — the Overview tab maps them in full.
      </Typography>
      <Stack spacing={1.5}>
        <Box>
          <Autocomplete multiple size="small" limitTags={4} options={withChosen(genes, refGenes)} value={refGenes} renderOption={geneOption}
            onChange={(_, v) => { setRefGenes(v); setTargetGenes((t) => t.filter((g) => !v.includes(g))); }}
            renderInput={(p) => <TextField {...p} label="Reference (housekeeping) genes" />} />
          {refsMissing.length > 0 && (
            <Typography variant="caption" color="warning.main" component="div" sx={{ mt: 0.25 }}>
              {refsMissing.join(", ")} {refsMissing.length > 1 ? "aren't" : "isn't"} detected in every ticked run — samples
              without {refsMissing.length > 1 ? "them" : "it"} are left out, so every run is normalised the same way.
            </Typography>
          )}
        </Box>
        <Box>
          <Autocomplete multiple size="small" limitTags={6} options={withChosen(genes, targetGenes).filter((g) => !refGenes.includes(g))}
            value={targetGenes} onChange={(_, v) => setTargetGenes(v)} renderOption={geneOption}
            renderInput={(p) => <TextField {...p} label="Target genes" />} />
          <QuickPicks allLabel="All non-reference" onClear={() => setTargetGenes([])}
            onAll={() => setTargetGenes(genes.filter((g) => !refGenes.includes(g)))} />
          {lowTargets.length > 0 && (
            <Typography variant="caption" color="warning.main" component="div">
              {lowTargets.join(", ")} {lowTargets.length > 1 ? "are" : "is"} at or above {vl} {cpLimit} in some samples — see {vl} values.
            </Typography>
          )}
        </Box>
        <TextField select size="small" label="Control (calibrator) sample" value={control}
          // The menu items carry a run-coverage caption; show only the name once chosen.
          slotProps={{ select: { renderValue: (v) => v as string } }}
          onChange={(e) => { setControl(e.target.value); setExperimental((x) => x.filter((s) => s !== e.target.value)); }}>
          {samples.map((s) => (
            <MenuItem key={s} value={s}>
              <Box sx={{ display: "flex", width: "100%", gap: 1 }}>
                <Box component="span" sx={{ flexGrow: 1 }}>
                  {s}
                  {displayName(sampleNames, s) !== s && (
                    <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.75 }}>“{displayName(sampleNames, s)}”</Typography>
                  )}
                </Box>
                <Typography variant="caption" color="text.secondary">{runsOf(ds.sampleRuns.get(s))}</Typography>
              </Box>
            </MenuItem>
          ))}
        </TextField>
        <Box>
          <Autocomplete multiple size="small" limitTags={6} options={samples.filter((s) => s !== control)}
            value={experimental} onChange={(_, v) => setExperimental(v)} renderOption={sampleOption}
            renderInput={(p) => <TextField {...p} label="Compare against control" helperText="Plotted after the control; rearrange under Figure › Sample order" />} />
          <QuickPicks allLabel="All others" onClear={() => setExperimental([])}
            onAll={() => setExperimental(samples.filter((s) => s !== control))} />
        </Box>
      </Stack>

      <RailHeading>Replicates</RailHeading>
      <FormControlLabel sx={{ ml: -0.5 }}
        control={<Switch size="small" checked={bestOfThree} onChange={(e) => setBestOfThree(e.target.checked)} />}
        label={<Typography variant="body2">Pick best of three values</Typography>} />
      <Typography variant="caption" color="text.secondary" component="div">
        Where a gene has 4 or more replicates for a sample, keep the 3 closest values. With several runs, each well
        is first normalised to its own run's reference genes; reference genes are trimmed within each run only.
        Fewer values means a smaller spread and smaller P values, so report the wells left out.
      </Typography>

      <RailHeading>Statistics</RailHeading>
      <ToggleButtonGroup fullWidth exclusive size="small" value={method}
        onChange={(_, v) => { if (v) setMethod(v); }}>
        <ToggleButton value="auto">Auto</ToggleButton>
        <ToggleButton value="ttest">t-test</ToggleButton>
        <ToggleButton value="anova">ANOVA</ToggleButton>
      </ToggleButtonGroup>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        {method === "auto" ? "Welch t-test for two groups, ANOVA + Tukey HSD for three or more."
          : method === "ttest" ? "Welch t-test of each sample against the control."
          : "One-way ANOVA with Tukey HSD post-hoc comparisons."}
        {excludeHigh ? ` Wells at or above ${vl} ${cpLimit} are excluded.` : ""}
      </Typography>

      <Button fullWidth variant="contained" sx={{ mt: 2 }} disabled={!canAnalyze || analyzing} onClick={runAnalysis}
        startIcon={analyzing ? <CircularProgress size={14} color="inherit" /> : undefined}>
        {analysis && !stale ? "Re-run analysis" : "Run ΔΔCt analysis"}
      </Button>
      {!canAnalyze && ds.runs.length > 0 && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.75 }}>
          Needs {[!refGenes.length && "a reference gene", !targetGenes.length && "a target gene",
            !control && "a control sample", !experimental.length && "a sample to compare"]
            .filter(Boolean).join(", ")}.
        </Typography>
      )}
      {stale && (
        <Typography variant="caption" color="warning.main" component="div" sx={{ mt: 0.75 }}>
          Runs or selections changed since the last run — re-run to update the figure.
        </Typography>
      )}
      {analysis?.best_of_three_note && !stale && (
        <Alert severity="info" sx={{ mt: 1.5, "& .MuiAlert-message": { width: "100%", minWidth: 0 } }}>
          <div>{analysis.best_of_three_note}</div>
          {!!analysis.excluded_wells?.length && (
            <Button size="small" color="inherit" onClick={() => setShowLeftOut((v) => !v)} sx={{ ml: -0.75, mt: 0.25, minWidth: 0 }}>
              {showLeftOut ? "Hide wells" : "Show wells"}
            </Button>
          )}
          {showLeftOut && <LeftOutTable rows={analysis.excluded_wells ?? []} vl={vl} />}
        </Alert>
      )}
      {analysisWarnings.length > 0 && (
        <Alert severity="warning" onClose={() => setAnalysisWarnings([])} sx={{ mt: 1.5 }}>
          {analysisWarnings.map((w) => <div key={w}>{w}</div>)}
        </Alert>
      )}
      {stepError("analysis")}
    </RailSection>
  );

  const plotSamples = analyzedSel ? orderSamples(analyzedSel.samples) : cpSamples;
  /** The fold-change figure's height as drawn (panel per gene may fit it) —
   *  only while the figure on screen was made with the current settings. */
  const figH = !plotting && plot?.success && renderedKey.current === paramsKey ? (plot as PlotResult).size?.height : undefined;
  const dupNames = duplicateNames(sampleNames, plotSamples);
  const plotControl = analyzedSel?.samples[0] ?? control;
  const figureSection = (
    <RailSection step={3} title="Figure" done={!!plot?.success} disabled={!analysis}
      summary={analysis ? `${layout === "grouped" ? "Single graph" : "Panel per gene"} · ${plotType} · ${theme}` : "Run the analysis first"}
      expanded={open.figure} onToggle={toggle("figure")}>
      <RailHeading first>Layout</RailHeading>
      <ToggleButtonGroup fullWidth exclusive size="small" value={layout}
        onChange={(_, v) => { if (v) changeLayout(v); }}>
        <ToggleButton value="grouped">Single graph</ToggleButton>
        <ToggleButton value="faceted">Panel per gene</ToggleButton>
      </ToggleButtonGroup>
      <ToggleButtonGroup fullWidth exclusive size="small" value={plotType} sx={{ mt: 1 }}
        onChange={(_, v) => { if (v) setPlotType(v); }}>
        <ToggleButton value="bar">Bar</ToggleButton>
        <ToggleButton value="violin">Violin</ToggleButton>
        <ToggleButton value="box">Box</ToggleButton>
        <ToggleButton value="dot">Dot</ToggleButton>
      </ToggleButtonGroup>
      <Tooltip placement="right" title={`ΔΔCt normalises each sample to the reference, so a single reference gene sits at ≈ 1 everywhere. Its raw ${vl} (stability across samples) is on the ${vl} values tab.`}>
        <FormControlLabel sx={{ ml: -0.5, mt: 0.5 }}
          control={<Switch size="small" checked={showRefs} onChange={(e) => setShowRefs(e.target.checked)} />}
          label={<Typography variant="body2">Show reference genes</Typography>} />
      </Tooltip>
      {layout === "faceted" && (
        <FormControlLabel sx={{ ml: -0.5, display: "flex" }}
          control={<Switch size="small" checked={sampleLabels} onChange={(e) => setSampleLabels(e.target.checked)} />}
          label={<Typography variant="body2">Sample names under the panels</Typography>} />
      )}

      {shownGenes.length > 1 && (
        <>
          <Stack direction="row" alignItems="center" sx={{ mt: 2, mb: 0.25 }}>
            <Typography variant="overline" color="text.secondary" sx={{ fontSize: 10.5, letterSpacing: 0.8, lineHeight: 1.6, flexGrow: 1 }}>
              Gene order
            </Typography>
            <Tooltip title="Sort alphabetically">
              <Button size="small" onClick={() => saveOrder(applyShownOrder(savedOrder, [...shownGenes].sort((a, b) => a.localeCompare(b))))}
                sx={{ minWidth: 0, px: 0.75 }}>A–Z</Button>
            </Tooltip>
            <Tooltip title="Back to the order the genes were chosen in">
              <Button size="small" color="inherit" onClick={() => saveOrder([])} sx={{ minWidth: 0, px: 0.75, color: "text.secondary" }}>
                Reset
              </Button>
            </Tooltip>
          </Stack>
          <GeneOrderList genes={shownGenes} refs={new Set(refGenes)}
            onChange={(next) => saveOrder(applyShownOrder(savedOrder, next))} />
          {stale && (
            <Typography variant="caption" color="warning.main" component="div" sx={{ mt: 0.25 }}>
              The figure follows the new order after you re-run the analysis.
            </Typography>
          )}
        </>
      )}
      {plotSamples.length > 1 && (
        <>
          <Stack direction="row" alignItems="center" sx={{ mt: 2, mb: 0.25 }}>
            <Typography variant="overline" color="text.secondary" sx={{ fontSize: 10.5, letterSpacing: 0.8, lineHeight: 1.6, flexGrow: 1 }}>
              Sample order
            </Typography>
            <Tooltip title="Sort alphabetically">
              <Button size="small" onClick={() => saveSampleOrder(applyShownOrder(savedSamples, [...plotSamples].sort((a, b) => a.localeCompare(b))))}
                sx={{ minWidth: 0, px: 0.75 }}>A–Z</Button>
            </Tooltip>
            <Tooltip title="Back to the order the samples were chosen in (control first)">
              <Button size="small" color="inherit" onClick={() => saveSampleOrder([])} sx={{ minWidth: 0, px: 0.75, color: "text.secondary" }}>
                Reset
              </Button>
            </Tooltip>
          </Stack>
          <GeneOrderList genes={plotSamples} label="Sample order" helpId="qpcr-sample-order-help"
            tagOf={(s) => (s === plotControl ? "(control)" : undefined)}
            display={(s) => displayName(sampleNames, s)}
            onChange={(next) => saveSampleOrder(applyShownOrder(savedSamples, next))} />
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.25 }}>
            Sets the order on both figures (fold change and {vl} values). The control stays the control wherever it sits.
          </Typography>
        </>
      )}
      <Box sx={{ mt: 1 }}>
        <Grid2>
          <TextField select size="small" label="Theme" value={theme} onChange={(e) => setTheme(e.target.value as typeof theme)}>
            <MenuItem value="prism">Prism</MenuItem>
            <MenuItem value="classic">Classic</MenuItem>
            <MenuItem value="minimal">Minimal</MenuItem>
          </TextField>
          <TextField select size="small" label="Error bars" value={errorType} onChange={(e) => setErrorType(e.target.value as "SD" | "SEM")}>
            <MenuItem value="SD">SD</MenuItem>
            <MenuItem value="SEM">SEM</MenuItem>
          </TextField>
        </Grid2>
      </Box>

      <RailHeading>Data points</RailHeading>
      <FormControlLabel sx={{ ml: -0.5 }}
        control={<Switch size="small" checked={showPoints || plotType === "dot"} disabled={plotType === "dot"}
          onChange={(e) => setShowPoints(e.target.checked)} />}
        label={<Typography variant="body2">Show individual replicates</Typography>} />
      {(showPoints || plotType === "dot") && (
        <LabeledSlider label="Point size" value={pointSize} onChange={setPointSize} min={0.5} max={5} step={0.1} />
      )}
      {(plotType === "bar" || layout === "grouped") && (
        <LabeledSlider label={plotType === "bar" ? "Bar width" : "Group width"} value={barWidth}
          onChange={setBarWidth} min={0.2} max={1} step={0.05} format={(v) => v.toFixed(2)} />
      )}

      <RailHeading>Significance</RailHeading>
      <Grid2>
        <TextField select size="small" label="Threshold (α)" value={sigLevel} onChange={(e) => setSigLevel(Number(e.target.value))}>
          {/* Stars use fixed Prism cut-offs, so α only hides weaker results; above 0.05 it would change nothing. */}
          {[0.05, 0.01, 0.001].map((v) => <MenuItem key={v} value={v}>{v}</MenuItem>)}
        </TextField>
        <FormControlLabel sx={{ ml: 0 }}
          control={<Switch size="small" checked={hideNs} onChange={(e) => setHideNs(e.target.checked)} />}
          label={<Typography variant="body2">Hide ns</Typography>} />
      </Grid2>
      {!!analysis?.anova_tukey_results.length && (
        <>
          <ToggleButtonGroup fullWidth exclusive size="small" value={bracketsMode} sx={{ mt: 1 }}
            onChange={(_, v) => { if (v) setBracketsChoice(v); }}>
            <ToggleButton value="all">All pairs</ToggleButton>
            <ToggleButton value="control">Vs control only</ToggleButton>
          </ToggleButtonGroup>
          {bracketsChoice === null && manyPairs && (
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
              With more than 4 samples, each panel shows only the comparisons with the control. All pairs are in the Results tab.
            </Typography>
          )}
        </>
      )}

      <RailHeading>Text</RailHeading>
      <Stack spacing={1}>
        <TextField size="small" label="Title" value={title} onChange={(e) => setTitle(e.target.value)} fullWidth />
        <Grid2>
          <TextField size="small" label="X axis" value={xlabel} onChange={(e) => setXlabel(e.target.value)} />
          <TextField size="small" label="Y axis" value={ylabel} onChange={(e) => setYlabel(e.target.value)} />
        </Grid2>
      </Stack>
      <LabeledSlider label="Font size" value={fontSize} onChange={setFontSize} min={8} max={28} step={1} format={(v) => `${v} pt`} />

      <RailHeading>Colours &amp; names</RailHeading>
      <Stack direction="row" alignItems="center" sx={{ mb: 0.5 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
          Palette (applied in sample order{activeExp ? `, for ${activeExp.name}` : ""})
        </Typography>
        <FormControlLabel sx={{ mr: 0 }} control={<Switch size="small" checked={paletteReverse} onChange={(e) => setPaletteReverse(e.target.checked)} />}
          label={<Typography variant="caption">Reverse</Typography>} />
      </Stack>
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0.5, mb: 1.25 }}>
        {QPCR_PALETTES.map((pal) => (
          <Tooltip key={pal.name} title={pal.kind === "sequential" ? `${pal.name}: light to dark (suits a dose or time series)` : pal.name} placement="top" enterDelay={400}>
            <Box component="button" type="button" onClick={() => applyPalette(pal.name)} aria-label={`Apply the ${pal.name} palette`}
              sx={{
                display: "flex", flexDirection: "column", gap: 0.4, p: 0.6, borderRadius: 1, border: 1, borderColor: "divider",
                bgcolor: "transparent", color: "text.primary", cursor: "pointer", textAlign: "left", font: "inherit",
                "&:hover": { borderColor: "text.secondary", bgcolor: "action.hover" },
              }}>
              <Box sx={{ display: "flex", height: 10, borderRadius: 0.5, overflow: "hidden" }}>
                {paletteColors(pal, Math.min(8, pal.colors.length), paletteReverse).map((c, i) => <Box key={i} sx={{ flex: 1, bgcolor: c }} />)}
              </Box>
              <Typography variant="caption" sx={{ lineHeight: 1.2 }} noWrap>{pal.name}</Typography>
            </Box>
          </Tooltip>
        ))}
      </Box>
      <Stack spacing={0.75}>
        {plotSamples.map((s) => (
          <Stack key={s} direction="row" spacing={1} alignItems="center">
            <input type="color" value={colors[s] ?? "#888888"} aria-label={`Colour for ${s}`}
              onChange={(e) => setColors((c) => ({ ...c, [s]: e.target.value }))}
              style={{ width: 30, height: 30, padding: 0, border: "1px solid #48484a", borderRadius: 4, background: "none", cursor: "pointer", flexShrink: 0 }} />
            <TextField size="small" fullWidth value={sampleNames[s] ?? ""} placeholder={s}
              onChange={(e) => { const v = e.target.value; setSampleNames((n) => withName(n, s, v)); }}
              helperText={isRenamed(sampleNames, s) ? s : undefined}
              slotProps={{ htmlInput: { "aria-label": `Name on the figures for ${s}`, spellCheck: false },
                formHelperText: { sx: { mx: 0.5, mt: 0.25, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } } }} />
          </Stack>
        ))}
      </Stack>
      <Stack direction="row" alignItems="flex-start" spacing={1} sx={{ mt: 0.75 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
          Type a name for the figures (legend and sample names). Display only: the data are still matched, and combined across runs, by the original names. Empty = the original name.
        </Typography>
        {plotSamples.some((s) => isRenamed(sampleNames, s)) && (
          <Tooltip title="Back to the original names for these samples">
            <Button size="small" color="inherit" onClick={() => setSampleNames((n) => withoutNames(n, plotSamples))}
              sx={{ minWidth: 0, px: 0.75, color: "text.secondary", flexShrink: 0 }}>Reset</Button>
          </Tooltip>
        )}
      </Stack>
      {dupNames.length > 0 && (
        <Typography variant="caption" color="warning.main" component="div" sx={{ mt: 0.5 }}>
          Same name on more than one sample: {dupNames.join(", ")}. They are told apart only by colour.
        </Typography>
      )}

      <RailHeading>Export</RailHeading>
      <Stack spacing={1}>
        <Grid2>
          <NumberField size="small" label="Width (px)" value={plotWidth} onCommit={setPlotWidth} min={300} max={8000} step={100} />
          <NumberField size="small" label={layout === "faceted" && autoHeight ? "Min height (px)" : "Height (px)"} value={plotHeight}
            onCommit={setPlotHeight} min={300} max={8000} step={100} />
        </Grid2>
        {layout === "faceted" && (
          <Tooltip placement="right" title="The figure grows taller (never shorter) so each panel has room for its bars, significance brackets and sample names. Text keeps its size.">
            <FormControlLabel sx={{ ml: -0.5 }}
              control={<Switch size="small" checked={autoHeight} onChange={(e) => setAutoHeight(e.target.checked)} />}
              label={<Typography variant="body2">
                Taller when the panels need it
                {autoHeight && figH && figH !== plotHeight ? <Typography component="span" variant="caption" color="text.secondary"> · now {figH} px</Typography> : null}
              </Typography>} />
          </Tooltip>
        )}
        <Grid2>
          <TextField select size="small" label="DPI" value={dpi} onChange={(e) => setDpi(Number(e.target.value))}>
            {[100, 150, 300, 600].map((d) => <MenuItem key={d} value={d}>{d}</MenuItem>)}
          </TextField>
          <ToggleButtonGroup fullWidth exclusive size="small" value={exportFormat}
            onChange={(_, v) => { if (v) setExportFormat(v); }}>
            <ToggleButton value="png">PNG</ToggleButton>
            <ToggleButton value="tiff">TIFF</ToggleButton>
          </ToggleButtonGroup>
        </Grid2>
        <FormControlLabel sx={{ ml: -0.5 }}
          control={<Switch size="small" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} />}
          label={<Typography variant="body2">Transparent background</Typography>} />
      </Stack>
    </RailSection>
  );

  const railFooter = analysis ? (
    <Stack spacing={1}>
      {stepError("figure")}
      <Stack direction="row" alignItems="center" spacing={1}>
        <Tooltip title="Re-render automatically when a figure setting changes">
          <FormControlLabel sx={{ ml: -0.5, mr: 0 }}
            control={<Switch size="small" checked={liveUpdate} onChange={(e) => setLiveUpdate(e.target.checked)} />}
            label={<Typography variant="body2">Live</Typography>} />
        </Tooltip>
        <Box sx={{ flexGrow: 1 }} />
        <Tooltip title={`${MOD_KEY} + Enter`}>
          <span>
            <Button variant="contained" onClick={render} disabled={plotting || stale}
              startIcon={plotting ? <CircularProgress size={14} color="inherit" /> : <RefreshIcon />}>
              {plot ? "Re-render" : "Render figure"}
            </Button>
          </span>
        </Tooltip>
      </Stack>
    </Stack>
  ) : undefined;

  // ── canvas ────────────────────────────────────────────────────────────────

  const noData = !ds.runs.length;
  const lowShown = cpGenes.filter((g) => lowCp.has(g));

  // Panel per gene: "Send to Figures" asks for the whole figure or each gene on its own.
  const nPanels = analyzedSel ? plottedGenes(analyzedSel.genes, analyzedSel.refs).length : 0;
  const sendChoices: SendChoice[] | undefined = layout === "faceted" && nPanels > 1 ? [
    { label: "The whole figure", hint: `All ${nPanels} panels as one image`,
      onClick: (b64) => useFiguresStore.getState().add(b64, "qpcr_plot", "qpcr_plot") },
    { label: `Each gene separately (${nPanels} figures)`, hint: "Every panel drawn as a figure of its own, with the same style, names and brackets",
      onClick: () => { void sendPanelsToFigures(); } },
  ] : undefined;
  const figureBody = !analysis ? (
    <CanvasEmpty active={noData ? 0 : 1} />
  ) : !plot ? (
    plotting ? <Rendering what="figure" /> : (
      <CanvasEmpty active={2} action={
        <Button variant="contained" onClick={render} disabled={stale} startIcon={<RefreshIcon />}>Render figure</Button>
      } />
    )
  ) : (
    <Stack spacing={1.5} sx={{ minHeight: 0 }}>
      {stale && (
        <Alert severity="info" action={canAnalyze ? <Button color="inherit" size="small" onClick={() => void runAnalysis()}>Re-run</Button> : undefined}>
          Runs or selections changed since this figure was made — re-run the analysis to update it.
        </Alert>
      )}
      {!!(plot as PlotResult).notes?.length && (
        <Alert severity="warning">{(plot as PlotResult).notes!.map((n) => <div key={n}>{n}</div>)}</Alert>
      )}
      {sendingPanels && (
        <Alert severity="info" icon={<CircularProgress size={16} />}>Drawing each gene for Figures… {sendingPanels}</Alert>
      )}
      <FigureView result={plot} busy={plotting} baseName="qpcr_plot" sendChoices={sendChoices}
        fitHeight={`calc(100vh - ${140 + (stale ? 60 : 0) + ((plot as PlotResult).notes?.length ? 70 : 0)}px)`} />
    </Stack>
  );

  const cpBody = (
    <Stack spacing={1.5} sx={{ flexGrow: 1, minHeight: 0 }}>
      <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" useFlexGap>
        <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1, minWidth: 260 }}>
          {targetGenes.length ? "Reference and target genes" : "All genes"}, {experimental.length ? "selected samples" : "all samples"},{" "}
          {ds.runs.length} run{ds.runs.length > 1 ? "s" : ""}. Each dot is a well and each bar the mean; the dotted line is the {vl} limit ({cpLimit}).
          {leftOut.length ? ` Hollow grey dots are the ${leftOut.length} wells best of three left out (not in the mean).` : ""}
        </Typography>
        <FormControlLabel sx={{ mr: 0 }}
          control={<Switch size="small" checked={excludeHigh} onChange={(e) => setExcludeHigh(e.target.checked)} />}
          label={<Typography variant="body2">Exclude wells ≥ {vl} {cpLimit} from the analysis</Typography>} />
        <Tooltip title="Leave single wells out of the analysis (they stay visible, greyed)">
          <Button size="small" onClick={() => setOmitOpen(true)}>Omit wells…</Button>
        </Tooltip>
        <Button size="small" startIcon={<RefreshIcon />} disabled={cpPlotting} onClick={() => void renderCp(cpParams, cpKey)}>
          Re-render
        </Button>
      </Stack>
      {lowShown.length > 0 && (
        <Alert severity="warning" sx={{ alignItems: "center" }}>
          <Typography variant="body2" sx={{ mb: 0.75 }}>
            Not detected (at or above {vl} {cpLimit} in half or more of the wells) — remove a target with its ×:
          </Typography>
          <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
            {lowShown.map((g) => (
              <Chip key={g} size="small" variant="outlined" color="warning"
                label={`${g} · ${lowCp.get(g)!.join(", ")}`}
                onDelete={targetGenes.includes(g) ? () => setTargetGenes((t) => t.filter((x) => x !== g)) : undefined} />
            ))}
          </Stack>
        </Alert>
      )}
      {cpPlot ? <FigureView result={cpPlot} busy={cpPlotting} baseName="qpcr_cp" fitHeight="calc(100vh - 230px)" />
        : <Rendering what={`${vl} graph`} />}
    </Stack>
  );

  const resultsBody = analysis ? (
    <Stack spacing={3}>
      <RecordTable rows={analysis.summary} title="Fold change (mean per gene × sample)" downloadName="qpcr_summary.csv" />
      {analysis.ttest_results.length > 0 && (
        <RecordTable rows={analysis.ttest_results} title="Welch t-test vs control" downloadName="qpcr_ttest.csv" />
      )}
      {analysis.anova_tukey_results.length > 0 && (
        <RecordTable rows={analysis.anova_tukey_results} title="ANOVA + Tukey HSD" downloadName="qpcr_anova_tukey.csv" />
      )}
      <RecordTable rows={analysis.analysis_data}
        title={analysis.best_of_three_note ? "Per-replicate ΔΔCt (wells kept by best of three)" : "Per-replicate ΔΔCt"}
        downloadName="qpcr_replicates.csv" />
      {!!analysis.excluded_wells?.length && (
        <RecordTable rows={analysis.excluded_wells as unknown as Record<string, unknown>[]}
          title="Left out by best of three" downloadName="qpcr_best_of_three_left_out.csv" />
      )}
    </Stack>
  ) : null;

  const experimentsBody = (
    <QpcrExperiments experiments={experiments} runs={runs} activeId={activeExp?.id ?? null}
      onOpen={openExperiment} onCreate={(e) => void createExperiment(e)} onUpdate={(e) => void updateExperiment(e)}
      onDelete={(id) => void removeExperiment(id)} onEditRun={(r) => setEditRunId(r.id)} />
  );
  const body = canvasTab === "experiments" ? experimentsBody
    : canvasTab === "figure" ? figureBody
    : noData ? <CanvasEmpty active={0} />
      : canvasTab === "overview" ? <QpcrOverview ds={ds} refGenes={refGenes} targetGenes={targetGenes} cpLimit={cpLimit} valueWord={vl} />
        : canvasTab === "cp" ? cpBody
          : canvasTab === "qc" ? <QpcrQcView runs={ds.runs} onLibrary={adoptChangedRun} settingsRequest={settingsReq} />
            : resultsBody;

  const tabSx = { minHeight: 44 };
  // Narrow windows (under 1200 px): tabs without icons and no size caption, so
  // all five tabs fit; scroll arrows appear if they still don't.
  const tabIconSx = { fontSize: 18, display: { xs: "none", lg: "inline-block" } };
  return (
    <>
      <Workspace rail={<>{dataSection}{analysisSection}{figureSection}</>} railFooter={railFooter} onKeyDown={onKeyDown}>
        <Box ref={canvasTopRef} sx={{ display: "flex", alignItems: "center", px: 2, borderBottom: 1, borderColor: "divider", flexShrink: 0, minHeight: 44 }}>
          <Tabs value={canvasTab} onChange={(_, v) => setCanvasTab(v)} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile
            sx={{ ...tabSx, minWidth: 0, flexShrink: 1, "& .MuiTabs-scrollButtons.Mui-disabled": { opacity: 0.3 } }}>
            <Tab value="experiments" label="Experiments" icon={<WorkspacesOutlinedIcon sx={tabIconSx} />} iconPosition="start" sx={tabSx} />
            <Tab value="overview" label="Overview" disabled={noData} icon={<GridViewIcon sx={tabIconSx} />} iconPosition="start" sx={tabSx} />
            <Tab value="cp" label={`${vl} values`} disabled={noData} icon={<ScatterPlotIcon sx={tabIconSx} />} iconPosition="start" sx={tabSx} />
            <Tab value="qc" label="QC curves" disabled={!anyCurves} icon={<ShowChartIcon sx={tabIconSx} />} iconPosition="start" sx={tabSx} />
            <Tab value="figure" label="Fold change" icon={<InsertChartOutlinedIcon sx={tabIconSx} />} iconPosition="start" sx={tabSx} />
            <Tab value="results" label="Results" disabled={!analysis} icon={<TableChartIcon sx={tabIconSx} />} iconPosition="start" sx={tabSx} />
          </Tabs>
          <Box sx={{ flexGrow: 1 }} />
          {(canvasTab === "figure" ? plotting : canvasTab === "cp" && cpPlotting) ? (
            <Stack direction="row" spacing={1} alignItems="center">
              <CircularProgress size={12} />
              <Typography variant="caption" color="text.secondary">Rendering…</Typography>
            </Stack>
          ) : (canvasTab === "figure" ? plot?.success : canvasTab === "cp" && cpPlot?.success) ? (
            <Typography variant="caption" color="text.secondary" noWrap sx={{ display: { xs: "none", lg: "block" }, flexShrink: 0, pl: 1 }}>
              {plotWidth} × {canvasTab === "figure" ? figH ?? plotHeight : plotHeight} px · {dpi} dpi · {exportFormat.toUpperCase()}
            </Typography>
          ) : null}
        </Box>
        <Box sx={{ p: 2, flexGrow: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <CanvasBoundary resetKey={canvasTab} what={`qPCR ${canvasTab}`}>{body}</CanvasBoundary>
        </Box>
      </Workspace>

      <QpcrRunEditor runId={editRunId} open={editRunId !== null && !!editRun}
        usedBy={editRun ? experimentsOf(experiments, editRun.name).map((e) => e.name) : []}
        onClose={() => setEditRunId(null)}
        onSaved={(res) => { adoptChangedRun(res, editRun && includedAll.has(editRun.id) ? [editRun.name] : []); setEditRunId(res.run_id); }} />

      <Dialog open={omitOpen} onClose={() => setOmitOpen(false)} fullWidth maxWidth="lg">
        <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 2, pr: 1 }}>
          Omit wells
          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
            Omitted wells are left out of the analysis and best of three, and stay on the plate greyed. Re-run the analysis afterwards.
          </Typography>
          <IconButton aria-label="Close" onClick={() => setOmitOpen(false)}><CloseIcon /></IconButton>
        </DialogTitle>
        <DialogContent dividers>
          {omitOpen && <QpcrQcView runs={ds.runs} mode="wells" onLibrary={adoptChangedRun} />}
        </DialogContent>
      </Dialog>

      <Dialog open={manualOpen} onClose={() => setManualOpen(false)} fullWidth maxWidth="xl">
        <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 2, pr: 1 }}>
          Plate editor
          <TextField size="small" label="Run name" value={manualName} onChange={(e) => setManualName(e.target.value)}
            sx={{ width: 280 }}
            helperText={
              savedManualRun && manualName.trim() && manualName.trim() !== savedManualRun.name
                ? `Saving renames “${savedManualRun.name}”${runs.some((r) => r.name === manualName.trim()) ? " and replaces the run with this name" : ""}`
                : runs.some((r) => r.name === manualName.trim()) ? "Saving will replace the run with this name" : " "
            } />
          <Box sx={{ flexGrow: 1 }} />
          <IconButton aria-label="Close" onClick={() => setManualOpen(false)}><CloseIcon /></IconButton>
        </DialogTitle>
        <DialogContent dividers>
          {manualErr && <Alert severity="error" sx={{ mb: 1.5 }} onClose={() => setManualErr(null)}>{manualErr}</Alert>}
          <QpcrManualEntry onLoad={saveManual} busy={savingManual} />
        </DialogContent>
      </Dialog>
    </>
  );
}
