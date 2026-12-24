/* ──────────────────────────────────────────────────────────
   API client for the Lab Analysis Suite FastAPI sidecar.
   Uses the Tauri IPC proxy (invoke → Rust proxy_request) to
   bypass WebView restrictions on localhost requests; falls back
   to browser fetch in a plain `vite dev` preview.
   ────────────────────────────────────────────────────────── */

import type {
  CheckRResponse,
  RunRResponse,
} from "./types";
import { judgeHealthBody, type EngineHealth } from "./engineHealth";

// Browser-preview fallback only; inside Tauri every call goes through the Rust proxy.
const DEFAULT_BASE = import.meta.env.VITE_API_BASE ?? "http://127.0.0.1:8765";

let _invoke: ((cmd: string, args: Record<string, unknown>) => Promise<unknown>) | null = null;
let _invokeReady = false;

async function getInvoke() {
  if (_invokeReady) return _invoke;
  const inTauri =
    typeof window !== "undefined" &&
    (("__TAURI_INTERNALS__" in window) || ("__TAURI__" in window) || ("__TAURI_IPC__" in window));
  if (!inTauri) {
    _invoke = null;
    _invokeReady = true;
    return _invoke;
  }
  try {
    const mod = await import("@tauri-apps/api/core");
    _invoke = mod.invoke;
  } catch {
    _invoke = null;
  }
  _invokeReady = true;
  return _invoke;
}

/** True when running inside the real Tauri runtime (vs. a browser dev preview). */
export async function isTauri(): Promise<boolean> {
  return (await getInvoke()) !== null;
}

/** Raw request — Rust proxy if available, else browser fetch. Returns text. */
export async function apiRequest(path: string, method = "GET", body?: string): Promise<string> {
  const invoke = await getInvoke();
  if (invoke) {
    return invoke("proxy_request", { method, path, body: body ?? null }) as Promise<string>;
  }
  const res = await fetch(`${DEFAULT_BASE}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body,
  });
  return res.text();
}

/** Request + JSON parse, throwing on FastAPI `detail` error envelopes. */
export async function apiJson<T>(path: string, method = "GET", body?: string): Promise<T> {
  return parseApi<T>(await apiRequest(path, method, body));
}

/** Parse a sidecar response body, throwing on non-JSON bodies and on FastAPI
 *  `detail` error envelopes. */
function parseApi<T>(text: string): T {
  let parsed: { detail?: unknown; error?: unknown } & Record<string, unknown>;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The sidecar returned a non-JSON body — typically Starlette's plain-text
    // "Internal Server Error" on an unhandled exception. Surface it verbatim
    // instead of a cryptic "Unexpected identifier" JSON parse error.
    const snippet = (text || "").trim().slice(0, 400);
    throw new Error(snippet ? `Server error: ${snippet}` : "Server returned an empty response.");
  }
  if (parsed && parsed.detail) {
    throw new Error(`API error: ${typeof parsed.detail === "string" ? parsed.detail : JSON.stringify(parsed.detail)}`);
  }
  return parsed as T;
}

/** Multipart upload of base64 file payloads through the Rust proxy. */
export async function uploadFiles(
  path: string,
  files: File[],
  fieldName = "files",
): Promise<string> {
  const invoke = await getInvoke();
  if (invoke) {
    const filesData: { name: string; data: string }[] = [];
    for (const f of files) {
      const buf = await f.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const CHUNK = 8192;
      const chunks: string[] = [];
      for (let i = 0; i < bytes.length; i += CHUNK) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
      }
      filesData.push({ name: f.name, data: btoa(chunks.join("")) });
    }
    return invoke("proxy_upload", { path, files: filesData, fieldName }) as Promise<string>;
  }
  const form = new FormData();
  for (const f of files) form.append(fieldName, f);
  const res = await fetch(`${DEFAULT_BASE}${path}`, { method: "POST", body: form });
  return res.text();
}

/** Save base64 bytes to a user-chosen path (Rust side; verifies the write). */
export async function saveBase64ToPath(path: string, dataB64: string): Promise<void> {
  const invoke = await getInvoke();
  if (!invoke) throw new Error("Saving files requires the desktop app.");
  await invoke("save_base64_to_path", { path, dataB64 });
}

export let lastHealthError = "";

/** Is the engine up, and is it this app's engine? Inside the app this asks
 *  Rust (`engine_health`), which checks the per-launch token; in a browser
 *  preview it checks the app name in /api/health. Never throws. */
export async function probeEngine(): Promise<EngineHealth> {
  const invoke = await getInvoke();
  try {
    if (invoke) return (await invoke("engine_health", {})) as EngineHealth;
    const res = await fetch(`${DEFAULT_BASE}/api/health`, { signal: AbortSignal.timeout(5000) });
    return judgeHealthBody(await res.text());
  } catch (e) {
    return { state: "down", detail: e instanceof Error ? e.message : String(e) };
  }
}

/** After the app gave up restarting the engine: start it again. False when
 *  there was nothing to restart (not down, or a browser preview). */
export async function restartEngine(): Promise<boolean> {
  const invoke = await getInvoke();
  if (!invoke) return false;
  try {
    return Boolean(await invoke("restart_engine", {}));
  } catch {
    return false;
  }
}

/** Is this app's engine reachable? */
export async function checkHealth(): Promise<boolean> {
  const h = await probeEngine();
  lastHealthError = h.state === "ok" ? "" : (h.detail ?? h.state);
  return h.state === "ok";
}

/** The sidecar's captured startup stderr / exit info (for diagnostics when the
 *  engine is down). Empty string in a browser dev preview. */
export async function getSidecarError(): Promise<string> {
  const invoke = await getInvoke();
  if (!invoke) return "";
  try {
    return ((await invoke("get_sidecar_error", {})) as string | null) ?? "";
  } catch {
    return "";
  }
}

/** Is R (bundled or host) available to the sidecar? */
export async function checkR(): Promise<CheckRResponse> {
  return apiJson<CheckRResponse>("/api/analysis/check-r");
}

/** Run an R/ggplot script against a data CSV via the shared bridge. */
export async function runR(code: string, dataCsv: string): Promise<RunRResponse> {
  return apiJson<RunRResponse>(
    "/api/analysis/run-r",
    "POST",
    JSON.stringify({ code, data_csv: dataCsv }),
  );
}

/** Run a raw R command (e.g. install.packages) via the bridge console. */
export async function runRConsole(command: string): Promise<{ success: boolean; stdout: string; stderr: string }> {
  return apiJson("/api/analysis/run-console", "POST", JSON.stringify({ command }));
}

// ── R settings + package management ─────────────────────

export async function getRSettings(): Promise<{ rscript_path: string; app_data_dir: string }> {
  return apiJson("/api/analysis/get-settings");
}

/** Persist a custom Rscript path (empty clears it); returns a fresh probe. */
export async function setRscriptPath(rscriptPath: string): Promise<CheckRResponse> {
  return apiJson("/api/analysis/set-rscript", "POST", JSON.stringify({ rscript_path: rscriptPath }));
}

export interface PackageStatus {
  name: string;
  installed: boolean;
  version: string;
}

export async function checkPackages(
  tab: string,
): Promise<{ r_available: boolean; packages: PackageStatus[]; all_installed: boolean }> {
  return apiJson(`/api/analysis/check-packages?tab=${encodeURIComponent(tab)}`);
}

export async function installPackages(
  tab: string,
): Promise<{ job_id: string | null; n_packages?: number; error?: string }> {
  return apiJson("/api/analysis/install-packages", "POST", JSON.stringify({ tab }));
}

export interface InstallStatus {
  status: "queued" | "running" | "done" | "error";
  stage: string;
  progress: number;
  tail_log: string;
  error: string | null;
}

export async function installStatus(jobId: string): Promise<InstallStatus> {
  return apiJson(`/api/analysis/install-status/${encodeURIComponent(jobId)}`);
}

/** Open a URL in the OS default browser (Rust command), or a new tab in dev. */
export async function openExternal(url: string): Promise<void> {
  const invoke = await getInvoke();
  if (invoke) {
    await invoke("open_url", { url });
    return;
  }
  window.open(url, "_blank");
}

/** Native file picker → returns a chosen path (or null), app-only. */
export async function pickFile(title: string): Promise<string | null> {
  if (!(await isTauri())) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const res = await open({ multiple: false, directory: false, title });
  return typeof res === "string" ? res : null;
}

/** Native folder picker → returns a chosen directory path (or null), app-only. */
export async function pickFolder(title: string): Promise<string | null> {
  if (!(await isTauri())) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const res = await open({ multiple: false, directory: true, title });
  return typeof res === "string" ? res : null;
}

// ── Path-registered omics jobs (scRNA / Spatial / 16S) ──
// These read large inputs in place from a local path the user picks natively.

export async function registerPath(tab: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  return apiJson(`/api/${tab}/register`, "POST", JSON.stringify(body));
}
export async function runJob(tab: string, body: Record<string, unknown>): Promise<{ job_id?: string | null; error?: string }> {
  return apiJson(`/api/${tab}/run`, "POST", JSON.stringify(body));
}
export async function jobStatus(tab: string, jobId: string): Promise<RJobStatus> {
  return apiJson<RJobStatus>(`/api/${tab}/status/${encodeURIComponent(jobId)}`);
}

// ── qPCR ────────────────────────────────────────────────

/** Measured Cp values (+ undetermined count) for one gene x sample in a run. */
export interface QpcrLibraryCell { gene: string; sample: string; cps: number[]; n_nd: number }

export type QpcrInstrument = "LightCycler" | "QuantStudio" | "Manual entry";
/** What the run's values are called: LightCycler and manual runs report Cp,
 *  QuantStudio runs Ct (a mixed selection is shown as "Cq"; see qpcrLabels.ts).
 *  Internal keys and CSV columns stay Cp / dCp / ddCp. */
export type QpcrValueLabel = "Cp" | "Ct";

export interface QpcrSettingsSummary {
  threshold_mode: "auto" | "fixed";
  baseline_mode: "auto" | "fixed";
  /** Genes with their own threshold or baseline. */
  custom_genes: number;
}

export interface QpcrLibraryRun {
  id: number;
  name: string;
  source: "lightcycler" | "manual" | "quantstudio";
  added_at: string;
  n_wells: number;
  n_undetermined: number;
  genes: string[];
  samples: string[];
  /** Omitted wells are left out of these cells. */
  cells: QpcrLibraryCell[];
  // Optional so an older engine still works (then: LightCycler/manual, no curves).
  instrument?: QpcrInstrument;
  value_label?: QpcrValueLabel;
  /** True for QuantStudio runs: amplification/melt curves are stored. */
  has_curves?: boolean;
  n_cycles?: number | null;
  /** Wells with at least one QC flag. */
  n_flagged?: number;
  /** Wells the user omitted (excluded from analysis, still shown greyed). */
  n_omitted?: number;
  /** Wells with a hand edit (name or value corrected; see getQpcrTable). */
  n_edited?: number;
  settings_summary?: QpcrSettingsSummary | null;
  /** QuantStudio runs: "vendor" = Ct from the QuantStudio software's results saved
   *  in the file; "computed" = calculated by the app. null / absent otherwise. */
  ct_source?: "computed" | "vendor" | null;
}

/** The persistent run library (SQLite in the app-data dir). */
export interface QpcrLibrary { runs: QpcrLibraryRun[]; path: string }

export interface QpcrImportResult extends QpcrLibrary {
  added: string[];
  replaced: string[];
  unpaired: string[];
  errors: string[];
  /** Plain-language notes, e.g. "Ct calculated by the app …; 3 wells flagged". */
  notes?: string[];
}

// ── qPCR QC (QuantStudio curves, per-well omit) ─────────

export type CtMode = "auto" | "fixed";

/** Per-gene overrides of the run's baseline / threshold (only the keys set apply). */
export interface CtGeneSettings {
  baseline_mode?: CtMode;
  baseline_start?: number;
  baseline_end?: number;
  threshold_mode?: CtMode;
  threshold?: number;
}

/** The analysis settings of a QuantStudio run (the engine may send more keys;
 *  they are sent back unchanged). */
export interface CtSettings {
  baseline_mode: CtMode;
  baseline_start: number;
  baseline_end: number;
  threshold_mode: CtMode;
  /** ΔRn; used when threshold_mode is "fixed". */
  threshold: number;
  smoothing: boolean;
  /** Use the Ct of wells that crossed the threshold but failed the checks. */
  keep_inconclusive: boolean;
  /** Flag wells with Ct at or above this (LATE_CT). */
  late_ct: number;
  genes: Record<string, CtGeneSettings>;
}

/** The analysis settings read from the .eds (display only; never applied as such). */
export interface QpcrFileSettings {
  auto_threshold?: boolean;
  threshold?: number;
  auto_baseline?: boolean;
  baseline?: [number, number];
  smoothing?: boolean;
  [k: string]: unknown;
}

export interface QpcrQcRun {
  id: number;
  name: string;
  instrument: QpcrInstrument;
  value_label: QpcrValueLabel;
  n_cycles: number | null;
  plate_rows: number | null;
  plate_cols: number | null;
  has_melt: boolean;
  /** "computed" (by the app) | "vendor" (QuantStudio software's own result in the file). */
  ct_source: string | null;
  algo_version: string | null;
}

export interface QpcrQcGene {
  gene: string;
  threshold: number | null;
  threshold_mode: string;
  exp_lo: number | null;
  exp_hi: number | null;
  n_amp: number;
  tm_ref: number | null;
  flags: string[];
  baseline_mode: string;
  /** What the automatic threshold would be (shown next to a manual one); optional. */
  threshold_auto?: number | null;
}

export interface QpcrQcWell {
  well: string;
  gene: string;
  sample: string;
  /** The value used for analysis (null = undetermined). */
  ct: number | null;
  /** Where the curve crossed the threshold, even if it failed the checks. */
  ct_raw: number | null;
  /** 1 amplified, 0 inconclusive (crossed but failed checks), -1 no amplification; null without curves. */
  amp_status: number | null;
  /** Baseline cycles [start, end] (inclusive). */
  baseline: [number, number] | null;
  /** Melt peaks [[Tm °C, height relative to the main peak], ...]. */
  tm: [number, number][];
  flags: string[];
  omitted: boolean;
  /** Replicate spread too large in this well's gene × sample group. */
  highsd: boolean;
  /** A hand edit changed this well's name or value (shown as the analysis uses it). */
  edited?: boolean;
}

export interface QpcrQcResponse {
  run: QpcrQcRun;
  file_settings: QpcrFileSettings;
  settings: CtSettings;
  genes: QpcrQcGene[];
  wells: QpcrQcWell[];
}

export interface QpcrCurvesRequest {
  run_id: number;
  genes?: string[];
  wells?: string[];
  kind: "amp" | "melt" | "both";
}

export interface QpcrCurvesResponse {
  cycles: number[];
  amp: { well: string; rn: number[]; drn: number[] }[];
  thresholds: Record<string, number>;
  /** -dF/dT in `d`, on the `t` grid. */
  melt: { well: string; t: number[]; f: number[]; d: number[] }[];
}

/** After omit / reanalyse the run is saved under the same name with a NEW id. */
export interface QpcrRunUpdateResult extends QpcrLibrary { run_id: number }
export interface QpcrReanalyseResult extends QpcrRunUpdateResult { replaced: string[] }

export interface QpcrAnalyzeResult {
  analysis_data: Record<string, unknown>[];
  /** sd/sem are null for a single replicate; p_val/T_Statistic in the test rows can be null (untestable). */
  summary: { Gene: string; Sample: string; mean: number | null; sd: number | null; sem: number | null; n: number }[];
  ttest_results: Record<string, unknown>[];
  anova_tukey_results: Record<string, unknown>[];
  /** e.g. samples left out because a reference gene wasn't measured for them. */
  warnings?: string[];
  error?: string;
  /** Best of three only: the wells it left out, and a one-line note. */
  excluded_wells?: QpcrExcludedWell[];
  best_of_three_note?: string;
}

/** A well best of three left out. Step "reference": a reference gene, trimmed
 *  within its run before normalising; "replicates": a target gene, trimmed on
 *  ΔCp across all runs. */
export interface QpcrExcludedWell {
  Gene: string; Sample: string; Run: string; Well: string | null;
  Cp: number | null; dCp: number | null; Step: "reference" | "replicates";
}

export async function getQpcrLibrary(): Promise<QpcrLibrary> {
  return apiJson<QpcrLibrary>("/api/qpcr/library");
}

/** Parse LightCycler *_qpcr.txt or QuantStudio *_qpcr.eds / *.eds files with
 *  their *_platemap.txt into the library (same name replaces). */
export async function importQpcrRuns(files: File[]): Promise<QpcrImportResult> {
  return parseApi<QpcrImportResult>(await uploadFiles("/api/qpcr/library/import", files, "files"));
}

/** Save a manual plate. `replaces` = the manual run it was saved as before, so
 *  saving under a new name renames it instead of leaving a second copy. */
export async function saveQpcrManualRun(
  name: string,
  records: { Well?: string; Sample: string; Gene: string; Cp: number }[],
  replaces?: string | null,
): Promise<QpcrLibrary & { replaced?: boolean; renamed_from?: string | null; error?: string; notes?: string[] }> {
  return apiJson("/api/qpcr/library/manual", "POST", JSON.stringify({ name, records, replaces: replaces ?? null }));
}

export async function deleteQpcrRun(runId: number): Promise<QpcrLibrary> {
  return apiJson<QpcrLibrary>("/api/qpcr/library/delete", "POST", JSON.stringify({ run_id: runId }));
}

/** One run's wells with their QC details (curves come separately). Works for
 *  every run; LightCycler / manual runs have values only. */
export async function getQpcrQc(runId: number): Promise<QpcrQcResponse> {
  return apiJson<QpcrQcResponse>("/api/qpcr/library/qc", "POST", JSON.stringify({ run_id: runId }));
}

export async function getQpcrCurves(req: QpcrCurvesRequest): Promise<QpcrCurvesResponse> {
  return apiJson<QpcrCurvesResponse>("/api/qpcr/library/curves", "POST", JSON.stringify(req));
}

/** Re-analyse a QuantStudio run with new settings. `dryRun` returns the QC
 *  view of the result without saving; otherwise the run is saved (new id). */
export async function reanalyseQpcrRun(runId: number, settings: CtSettings, dryRun: true): Promise<QpcrQcResponse>;
export async function reanalyseQpcrRun(runId: number, settings: CtSettings, dryRun: false): Promise<QpcrReanalyseResult>;
export async function reanalyseQpcrRun(runId: number, settings: CtSettings, dryRun: boolean): Promise<QpcrQcResponse | QpcrReanalyseResult> {
  return apiJson("/api/qpcr/library/reanalyse", "POST", JSON.stringify({ run_id: runId, settings, dry_run: dryRun }));
}

/** Omit (or include again) wells of any run; the run gets a new id. */
export async function omitQpcrWells(runId: number, wells: string[], omitted: boolean): Promise<QpcrRunUpdateResult> {
  return apiJson<QpcrRunUpdateResult>("/api/qpcr/library/omit", "POST", JSON.stringify({ run_id: runId, wells, omitted }));
}

/** One well of a run as the editor shows it: the values used (hand edits
 *  applied), what the file said, and which fields were edited. */
export interface QpcrTableRow {
  key: string; well: string | null; sample: string; gene: string; cp: number | null; omitted: boolean;
  orig: { sample: string; gene: string; cp: number | null };
  edited: ("sample" | "gene" | "cp")[];
}
export interface QpcrTable {
  run: { id: number; name: string; source: string; instrument: string; value_label: string };
  rows: QpcrTableRow[];
}
/** The values a well should have (a field left out keeps its value; cp null = undetermined). */
export interface QpcrWellChange { key: string; sample?: string; gene?: string; cp?: number | null }

export async function getQpcrTable(runId: number): Promise<QpcrTable> {
  return apiJson<QpcrTable>("/api/qpcr/library/table", "POST", JSON.stringify({ run_id: runId }));
}

/** Correct names / values of single wells; the run gets a new id. */
export async function editQpcrWells(runId: number, changes: QpcrWellChange[]): Promise<QpcrRunUpdateResult> {
  return apiJson<QpcrRunUpdateResult>("/api/qpcr/library/edit", "POST", JSON.stringify({ run_id: runId, changes }));
}

/** Put wells (all when `keys` is null) back to the file's values; new run id. */
export async function revertQpcrWells(runId: number, keys: string[] | null): Promise<QpcrRunUpdateResult> {
  return apiJson<QpcrRunUpdateResult>("/api/qpcr/library/revert", "POST", JSON.stringify({ run_id: runId, keys }));
}

/** A group of runs analysed together. `runs` are run NAMES (a re-imported run
 *  keeps its experiments); `prefs` = the UI's per-experiment choices. */
export interface QpcrExperiment {
  id: number; name: string; x: number; y: number; created_at: string; runs: string[];
  prefs: Record<string, unknown>;
}
export interface QpcrExperiments { experiments: QpcrExperiment[] }

export async function getQpcrExperiments(): Promise<QpcrExperiments> {
  return apiJson<QpcrExperiments>("/api/qpcr/experiments");
}

export async function createQpcrExperiment(e: { name: string; x?: number; y?: number; runs?: string[]; prefs?: Record<string, unknown> }):
  Promise<QpcrExperiments & { id: number }> {
  return apiJson("/api/qpcr/experiments/create", "POST", JSON.stringify(e));
}

export async function updateQpcrExperiment(e: { id: number; name?: string; x?: number; y?: number; runs?: string[]; prefs?: Record<string, unknown> }):
  Promise<QpcrExperiments> {
  return apiJson<QpcrExperiments>("/api/qpcr/experiments/update", "POST", JSON.stringify(e));
}

export async function deleteQpcrExperiment(id: number): Promise<QpcrExperiments> {
  return apiJson<QpcrExperiments>("/api/qpcr/experiments/delete", "POST", JSON.stringify({ id }));
}

export async function plotQpcrCp(body: Record<string, unknown>): Promise<RunRResponse> {
  return apiJson<RunRResponse>("/api/qpcr/plot-cp", "POST", JSON.stringify(body));
}

export async function analyzeQpcr(body: Record<string, unknown>): Promise<QpcrAnalyzeResult> {
  return apiJson<QpcrAnalyzeResult>("/api/qpcr/analyze", "POST", JSON.stringify(body));
}

export async function plotQpcr(body: Record<string, unknown>): Promise<RunRResponse> {
  return apiJson<RunRResponse>("/api/qpcr/plot", "POST", JSON.stringify(body));
}

// ── xCELLigence ─────────────────────────────────────────

export interface XcellUploadResult {
  token: string | null;
  files: { name: string; samples: string[]; wells: string[]; n_timepoints: number }[];
  errors: string[];
}

export interface XcellProcessResult {
  samples: string[];
  times_h: number[];
  summary: { Time_h: number; Sample: string; mean: number | null; sd: number }[];
  n_wells: number;
  error?: string;
}

export interface XcellBarStats {
  time_h: number;
  replicates: { Sample: string; Well: string; Value: number }[];
  summary: { Sample: string; mean: number; sd: number; n: number }[];
  comparisons: { group1: string; group2: string; p: number; star: string; reject: boolean }[];
  error?: string;
}

export async function uploadXcelligence(files: File[]): Promise<XcellUploadResult> {
  return JSON.parse(await uploadFiles("/api/xcelligence/upload", files, "files")) as XcellUploadResult;
}
export async function processXcelligence(body: Record<string, unknown>): Promise<XcellProcessResult> {
  return apiJson<XcellProcessResult>("/api/xcelligence/process", "POST", JSON.stringify(body));
}
export async function barStatsXcelligence(body: Record<string, unknown>): Promise<XcellBarStats> {
  return apiJson<XcellBarStats>("/api/xcelligence/bar-stats", "POST", JSON.stringify(body));
}
export async function plotLineXcelligence(body: Record<string, unknown>): Promise<RunRResponse> {
  return apiJson<RunRResponse>("/api/xcelligence/plot-line", "POST", JSON.stringify(body));
}
export async function plotBarXcelligence(body: Record<string, unknown>): Promise<RunRResponse> {
  return apiJson<RunRResponse>("/api/xcelligence/plot-bar", "POST", JSON.stringify(body));
}

// ── Async R job (shared by DESeq2 / scRNA / Spatial / 16S) ──

export interface RJobStatus {
  status: "queued" | "running" | "done" | "error";
  stage: string;
  progress: number;
  tail: string;
  error: string | null;
  plots: string[];
  tables: { name: string; csv: string }[];
}

/** Poll an async R-job endpoint until done/error, reporting progress. */
export async function pollRJob(
  statusUrl: (jobId: string) => string,
  jobId: string,
  onProgress?: (s: RJobStatus) => void,
  intervalMs = 2000,
): Promise<RJobStatus> {
  for (;;) {
    const s = await apiJson<RJobStatus>(statusUrl(jobId));
    onProgress?.(s);
    if (s.status === "done" || s.status === "error") return s;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** Parse a simple CSV (DESeq2/job table output) into typed records. */
export function parseCsv(csv: string): Record<string, string | number>[] {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = lines[0].split(",");
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    const o: Record<string, string | number> = {};
    header.forEach((h, i) => {
      const v = cells[i] ?? "";
      if (v === "" || v === "NA") o[h] = NaN;
      else {
        const n = Number(v);
        o[h] = isNaN(n) ? v : n;
      }
    });
    return o;
  });
}

// ── Bulk RNA-seq (DESeq2) ───────────────────────────────

export interface RnaseqUploadResult {
  token?: string;
  n_genes?: number;
  samples?: string[];
  n_samples_matched?: number;
  factors?: Record<string, string[]>;
  error?: string;
}

export async function uploadRnaseq(countsCsv: string, coldataCsv: string): Promise<RnaseqUploadResult> {
  return apiJson<RnaseqUploadResult>("/api/rnaseq/upload", "POST", JSON.stringify({ counts_csv: countsCsv, coldata_csv: coldataCsv }));
}
export async function runRnaseq(body: Record<string, unknown>): Promise<{ job_id?: string | null; error?: string }> {
  return apiJson("/api/rnaseq/run", "POST", JSON.stringify(body));
}
export async function rnaseqStatus(jobId: string): Promise<RJobStatus> {
  return apiJson<RJobStatus>(`/api/rnaseq/status/${encodeURIComponent(jobId)}`);
}

/** Re-render only the volcano from an existing results table at new padj /
 *  |log2FC| thresholds (no DESeq2 re-run). */
export async function replotVolcano(body: {
  results_csv: string; padj: number; lfc: number; top_n?: number; title?: string;
}): Promise<RunRResponse> {
  return apiJson<RunRResponse>("/api/rnaseq/volcano", "POST", JSON.stringify(body));
}

/** Check for + download + install an app update (Rust-driven). */
export async function downloadAndInstallUpdate(manifestUrl: string): Promise<string> {
  const invoke = await getInvoke();
  if (!invoke) throw new Error("Updates require the desktop app.");
  return invoke("download_and_install_update", { manifestUrl }) as Promise<string>;
}

// ── Plate Mapper ────────────────────────────────────────
export interface PlatemapExport {
  n_rows: number;
  header: string[];
  rows: string[][];
  tsv: string | null;
  xlsx_b64: string | null;
}

export async function exportPlatemap(
  plate: string,
  valueLabels: string[],
  grids: Record<string, string>[],
  fmt: "xlsx" | "tsv" | "both",
): Promise<PlatemapExport> {
  return apiJson<PlatemapExport>(
    "/api/platemap/export",
    "POST",
    JSON.stringify({ plate, value_labels: valueLabels, grids, fmt }),
  );
}

// ── File save helpers ───────────────────────────────────

/** Encode a UTF-8 string to base64 (btoa alone is latin1-only). */
export function utf8ToB64(s: string): string {
  return btoa(unescape(encodeURIComponent(s)));
}

/** Save base64 bytes to a user-chosen path (native dialog in the app), or
 *  fall back to a normal browser download in a `vite dev` preview. */
export async function saveDownload(suggestedName: string, dataB64: string, mime: string): Promise<boolean> {
  if (await isTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ defaultPath: suggestedName });
    if (!path) return false;
    await saveBase64ToPath(path, dataB64);
    return true;
  }
  const bin = atob(dataB64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const blob = new Blob([arr], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}
