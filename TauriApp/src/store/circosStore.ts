/* State of the Circos plot tool (zustand): the project (immutable, with a
   50-step undo stack; every change goes through circosModel.syncDerived so the
   fixed tables, rings, links and pathway source never disagree), the canvas
   tab, the live resolve / preview (debounced, stale answers dropped by sequence
   number), the gene-set releases and the first-time download job, the
   on-demand msigdbr packages, and the local draft (first open: the bundled
   made-up example). All engine calls go through circosApi() so tests can use a
   fake engine. */

import { create } from "zustand";
import { circosApi } from "../api/circos";
import type {
  CircosProject, CircosTable, ErrorCode, GeneSetRelease, PrepareStatus, ReleaseInfo, ResolveResponse,
} from "../components/circos/contract";
import {
  MAX_DRAFT_CHARS, PROJECT_KEY, UNDO_LIMIT, emptyProject, exampleProject, genesTable, markEdited, mergeMemberships,
  migrateProject, pushBounded, syncDerived,
} from "../components/circos/circosModel";

export type CanvasTab = "figure" | "data" | "membership";

export interface PreviewState {
  b64: string | null;
  busy: boolean;
  error: string | null;
  code?: ErrorCode;
  warnings: string[];
  r_log?: string;
}

export interface PrepareState {
  release: GeneSetRelease;
  job_id: string | null;
  status: PrepareStatus | null;
  error: string | null;
  code?: ErrorCode;
}

/** msigdbr + msigdbrdata (only needed for MSigDB's current release, spec §6.2). */
export interface MsigdbrPkgs {
  state: "unknown" | "checking" | "missing" | "installing" | "ok" | "error";
  missing: string[];
  /** 0..1 while installing. */
  progress: number;
  error: string | null;
}

/** A message for the tool's toast (Open, the draft, …). */
export interface Notice { tone: "error" | "success" | "info"; text: string }

/** The score dialog: add a score, rename one, or confirm removing one. */
export type ScoreDialog = { mode: "add" } | { mode: "rename"; name: string } | { mode: "remove"; name: string } | null;

export interface SetOptions {
  /** Consecutive changes with the same key within 2 s are one undo step (typing in a cell). */
  coalesce?: string;
  /** false: change without an undo step (facts the engine reports, e.g. the MSigDB version). */
  undoable?: boolean;
}

interface CircosState {
  project: CircosProject;
  undoStack: CircosProject[];
  redoStack: CircosProject[];
  setProject: (fn: (p: CircosProject) => CircosProject, opts?: SetOptions) => void;
  /** Open / New: replaces the project and clears undo. */
  replaceProject: (p: CircosProject) => void;
  /** Counts Open / New (replaceProject): notes about the old project are dropped when it changes. */
  projectEpoch: number;
  undo: () => boolean;
  redo: () => boolean;

  canvasTab: CanvasTab;
  setCanvasTab: (t: CanvasTab) => void;
  selectedTableId: string | null;
  selectTable: (id: string | null) => void;

  /** The view is open: live resolve / preview run only then. */
  live: boolean;
  setLive: (on: boolean) => void;
  resolve: ResolveResponse | null;
  resolving: boolean;
  preview: PreviewState;
  previewPx: number;
  setPreviewPx: (px: number) => void;
  /** Run resolve + preview now (e.g. "Try again"). */
  refreshNow: () => void;

  releases: ReleaseInfo[] | null;
  releasesError: string | null;
  loadReleases: () => Promise<void>;
  prepare: PrepareState | null;
  /** Make a release's gene sets available (first-time download); true when ready. */
  ensureRelease: (release: GeneSetRelease) => Promise<boolean>;
  /** Choose a release; re-match the pathways and fetch their genes again. */
  switchRelease: (release: GeneSetRelease) => Promise<string | null>;
  /** Fetch the genes of these sectors (all when omitted) and merge them in. Returns an error / note, or null. */
  fetchMemberships: (sectorIds?: string[]) => Promise<string | null>;
  fetching: boolean;

  msigdbrPkgs: MsigdbrPkgs;
  /** Are msigdbr + msigdbrdata installed? Cached for the session once they are. */
  checkMsigdbrPackages: () => Promise<boolean>;
  /** Install them (one job), then prepare MSigDB current and fetch the genes again. */
  installMsigdbrPackages: () => Promise<boolean>;

  /** "Fill from files…" (null = closed; files = dropped on the Data step). */
  fill: { files: File[] } | null;
  setFill: (f: { files: File[] } | null) => void;
  scoreDialog: ScoreDialog;
  setScoreDialog: (d: ScoreDialog) => void;
  notice: Notice | null;
  setNotice: (n: Notice | null) => void;
  /** The "New…" question (Empty tables / Example data). */
  newOpen: boolean;
  setNewOpen: (open: boolean) => void;
  /** The draft was too large for local storage (shown once). */
  draftTooLarge: boolean;
}

const read = (k: string): string | null => { try { return globalThis.localStorage?.getItem(k) ?? null; } catch { return null; } };
const write = (k: string, v: string): boolean => { try { globalThis.localStorage?.setItem(k, v); return true; } catch { return false; } };
const drop = (k: string) => { try { globalThis.localStorage?.removeItem(k); } catch { /* ignore */ } };

/** First open (no draft): the bundled made-up example. A draft that can't be read: the example + a notice. */
function restoreDraft(): { project: CircosProject; notice: Notice | null } {
  const text = read(PROJECT_KEY);
  if (!text) return { project: exampleProject(), notice: null };
  const r = migrateProject(text);
  if (!r.ok) return { project: exampleProject(), notice: { tone: "info", text: "The saved draft couldn't be read; the example is shown." } };
  return { project: r.project, notice: r.note ? { tone: "info", text: r.note } : null };
}

const RESOLVE_MS = 250;
const PREVIEW_MS = 600;
const DRAFT_MS = 1000;
const POLL_MS = 800;
const INSTALL_POLL_MS = 1500;
export const MSIGDBR_TAB = "circos-msigdbr";

let resolveTimer: ReturnType<typeof setTimeout> | undefined;
let previewTimer: ReturnType<typeof setTimeout> | undefined;
let draftTimer: ReturnType<typeof setTimeout> | undefined;
let resolveSeq = 0;
let renderSeq = 0;
let lastRendered = "";
let lastCoalesce: { key: string; at: number } | null = null;
let draftWarned = false;
const preparing = new Map<GeneSetRelease, Promise<boolean>>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const hasGenes = (p: CircosProject) => !!genesTable(p)?.rows.some((r) => (r[0] ?? "").trim());

/** Is there anything for R to draw? (skips renders that can only fail) */
function drawable(p: CircosProject): boolean {
  if (!hasGenes(p)) return false;
  const shown = new Set(p.sectors.filter((s) => s.show).map((s) => s.id));
  return p.memberships.some((m) => !m.removed && shown.has(m.sector_id));
}

const initial = restoreDraft();

export const useCircosStore = create<CircosState>((set, get) => ({
  project: initial.project,
  projectEpoch: 0,
  undoStack: [],
  redoStack: [],
  setProject: (fn, opts) => {
    const prev = get().project;
    // Editing the example's tables makes the project the user's (markEdited).
    const next = markEdited(prev, syncDerived(fn(prev)));
    if (next === prev) return;
    if (opts?.undoable === false) { set({ project: next }); return; }
    const now = Date.now();
    const merge = !!opts?.coalesce && lastCoalesce?.key === opts.coalesce && now - lastCoalesce.at < 2000;
    lastCoalesce = opts?.coalesce ? { key: opts.coalesce, at: now } : null;
    set((s) => ({
      project: next,
      undoStack: merge ? s.undoStack : pushBounded(s.undoStack, prev, UNDO_LIMIT),
      redoStack: [],
    }));
  },
  replaceProject: (p) => {
    lastCoalesce = null;
    const q = syncDerived(p);
    set((s) => ({ project: q, undoStack: [], redoStack: [], resolve: null, selectedTableId: q.tables[0]?.id ?? null,
      projectEpoch: s.projectEpoch + 1 }));
  },
  undo: () => {
    const { undoStack, project } = get();
    if (!undoStack.length) return false;
    lastCoalesce = null;
    set((s) => ({ project: undoStack[undoStack.length - 1], undoStack: undoStack.slice(0, -1), redoStack: pushBounded(s.redoStack, project) }));
    return true;
  },
  redo: () => {
    const { redoStack, project } = get();
    if (!redoStack.length) return false;
    lastCoalesce = null;
    set((s) => ({ project: redoStack[redoStack.length - 1], redoStack: redoStack.slice(0, -1), undoStack: pushBounded(s.undoStack, project) }));
    return true;
  },

  canvasTab: "figure",
  setCanvasTab: (t) => set({ canvasTab: t }),
  selectedTableId: null,
  selectTable: (id) => set({ selectedTableId: id }),

  live: false,
  setLive: (on) => {
    set({ live: on });
    if (on) schedule(0);
  },
  resolve: null,
  resolving: false,
  preview: { b64: null, busy: false, error: null, warnings: [] },
  previewPx: 1400,
  setPreviewPx: (px) => {
    const v = Math.max(400, Math.min(2400, Math.round(px / 100) * 100));
    if (v !== get().previewPx) { set({ previewPx: v }); schedule(); }
  },
  refreshNow: () => { lastRendered = ""; schedule(0); },

  releases: null,
  releasesError: null,
  loadReleases: async () => {
    const r = await circosApi().releases();
    if (r.ok === false) { set({ releasesError: r.error ?? "The gene-set releases couldn't be read." }); return; }
    set({ releases: r.releases ?? [], releasesError: null });
    // A saved "current" project keeps its MSigDB version; fill it in only when unknown.
    const p = get().project;
    const info = r.releases?.find((x) => x.id === p.pathway_source.release);
    if (p.pathway_source.kind === "msigdbr" && info?.msigdb_version && !p.pathway_source.msigdb_version) {
      get().setProject((q) => ({ ...q, pathway_source: { ...q.pathway_source, msigdb_version: info.msigdb_version! } }), { undoable: false });
    }
  },
  prepare: null,
  ensureRelease: (release) => {
    const running = preparing.get(release);
    if (running) return running;
    const job = (async (): Promise<boolean> => {
      const known = get().releases?.find((r) => r.id === release);
      if (known?.ready) return true;
      // MSigDB's current release needs msigdbr + msigdbrdata (installed on demand, spec §6.2).
      if (release === "current" && !(await get().checkMsigdbrPackages())) {
        set({ prepare: null });
        return false;
      }
      set({ prepare: { release, job_id: null, status: null, error: null } });
      const res = await circosApi().prepare(release);
      if (!res.ok && res.code === "missing_package" && release === "current") {
        set((s) => ({ prepare: null, msigdbrPkgs: { ...s.msigdbrPkgs, state: "missing", missing: s.msigdbrPkgs.missing.length ? s.msigdbrPkgs.missing : ["msigdbr", "msigdbrdata"] } }));
        return false;
      }
      if (!res.ok) {
        set({ prepare: { release, job_id: null, status: null, error: res.error ?? "The gene sets couldn't be prepared.", code: res.code } });
        return false;
      }
      if (res.ready || !res.job_id) {
        set({ prepare: null });
        await get().loadReleases();
        return true;
      }
      const jobId = res.job_id;
      set({ prepare: { release, job_id: jobId, status: null, error: null } });
      for (;;) {
        const st = await circosApi().prepareStatus(jobId);
        if (st.status === "done") {
          set({ prepare: null });
          await get().loadReleases();
          const v = st.info?.msigdb_version;
          if (v && get().project.pathway_source.release === release) {
            get().setProject((q) => ({ ...q, pathway_source: { ...q.pathway_source, msigdb_version: v } }), { undoable: false });
          }
          return true;
        }
        if (st.status === "error" && st.code === "missing_package" && release === "current") {
          set((s) => ({ prepare: null, msigdbrPkgs: { ...s.msigdbrPkgs, state: "missing", missing: ["msigdbr", "msigdbrdata"] } }));
          return false;
        }
        if (st.status === "error") {
          set({ prepare: { release, job_id: jobId, status: st, error: st.error || "The gene sets couldn't be prepared.", code: st.code } });
          return false;
        }
        set({ prepare: { release, job_id: jobId, status: st, error: null } });
        await sleep(POLL_MS);
      }
    })().finally(() => preparing.delete(release));
    preparing.set(release, job);
    return job;
  },
  switchRelease: async (release) => {
    const info = get().releases?.find((r) => r.id === release);
    get().setProject((p) => ({
      ...p,
      pathway_source: {
        kind: "msigdbr", release, text: p.pathway_source.text,
        ...(info?.msigdb_version ? { msigdb_version: info.msigdb_version } : {}),
      },
    }));
    const ok = await get().ensureRelease(release);
    if (!ok) return get().msigdbrPkgs.state === "missing" && release === "current" ? null : get().prepare?.error ?? "The gene sets couldn't be prepared.";
    const p = get().project;
    if (!p.sectors.length || p.pathway_source.release !== release) return null;
    // The same pathway can have another gs_name in another release: match the names again.
    const m = await circosApi().match({ release, names: p.sectors.map((s) => s.pathway) });
    if (m.ok) {
      const byName = new Map(m.matches.map((x) => [x.name, x.pathway]));
      get().setProject((q) => ({
        ...q,
        sectors: q.sectors.map((s) => {
          const hit = byName.get(s.pathway);
          return hit && hit !== s.pathway ? { ...s, pathway: hit } : s;
        }),
      }), { undoable: false });
    }
    return get().fetchMemberships();
  },
  fetching: false,
  fetchMemberships: async (sectorIds) => {
    const p = get().project;
    const g = genesTable(p);
    if (!g || !hasGenes(p)) return "Fill the Genes table first (step 1).";
    const sectors = p.sectors.filter((s) => !sectorIds || sectorIds.includes(s.id));
    if (!sectors.length) return null;
    const src = p.pathway_source;
    // Table mode: the Pathways table is the gene ↔ pathway list (syncDerived); nothing to fetch.
    if (src.kind === "table") return null;
    const source: { kind: "msigdbr"; release: GeneSetRelease } | { kind: "table"; table: CircosTable } = { kind: "msigdbr", release: src.release ?? "current" };
    const bgRef = p.background;
    const bgTable = bgRef ? p.tables.find((x) => x.id === bgRef.table_id) : undefined;
    const req = {
      source, pathways: sectors.map((s) => s.pathway), genes_table: g,
      ...(bgRef && bgTable ? { background: { ...bgRef, table: bgTable } } : {}),
    };
    set({ fetching: true });
    try {
      let res = await circosApi().genes(req);
      if (!res.ok && (res.code === "not_ready" || res.code === "missing_package") && source.kind === "msigdbr") {
        if (!(await get().ensureRelease(source.release))) {
          return get().msigdbrPkgs.state === "missing" ? null : get().prepare?.error ?? res.error ?? "The gene sets aren't ready.";
        }
        res = await circosApi().genes(req);
      }
      if (!res.ok) return res.error ?? "The pathway genes couldn't be fetched.";
      const names = res.names ?? {};
      // The project may have changed meanwhile: merge into the current one, by sector id.
      get().setProject((q) => {
        if (q.pathway_source.kind !== "msigdbr") return q;
        let ms = q.memberships;
        for (const s of sectors) {
          const live = q.sectors.find((x) => x.id === s.id);
          if (!live || live.pathway !== s.pathway) continue;
          ms = mergeMemberships(ms, s.id, res.memberships.filter((m) => m.pathway === s.pathway));
        }
        // The readable full names (for the legend and "Copy into the Pathways table").
        const secs = q.sectors.map((s) => (names[s.pathway] && s.full_name !== names[s.pathway] ? { ...s, full_name: names[s.pathway] } : s));
        const sameSecs = secs.every((s, i) => s === q.sectors[i]);
        // Nothing new (a re-fetch that changed nothing) is not an undo step.
        if ((ms === q.memberships || JSON.stringify(ms) === JSON.stringify(q.memberships)) && sameSecs) return q;
        return { ...q, memberships: ms, sectors: sameSecs ? q.sectors : secs };
      }, { coalesce: "fetch" });
      if (res.missing?.length) {
        const names = res.missing.map((x) => sectors.find((s) => s.pathway === x)?.label ?? x);
        return `Not in these gene sets: ${names.join(", ")}.`;
      }
      return null;
    } finally {
      set({ fetching: false });
    }
  },

  msigdbrPkgs: { state: "unknown", missing: [], progress: 0, error: null },
  checkMsigdbrPackages: async () => {
    if (get().msigdbrPkgs.state === "ok") return true;
    set((s) => ({ msigdbrPkgs: { ...s.msigdbrPkgs, state: "checking", error: null } }));
    const r = await circosApi().checkPackages(MSIGDBR_TAB);
    if (!r.ok) {
      set((s) => ({ msigdbrPkgs: { ...s.msigdbrPkgs, state: "error", error: r.error ?? "The R packages couldn't be checked." } }));
      return false;
    }
    const missing = r.packages.filter((x) => !x.installed).map((x) => x.name);
    const ok = r.r_available && r.all_installed && missing.length === 0;
    set({ msigdbrPkgs: { state: ok ? "ok" : "missing", missing: ok ? [] : missing.length ? missing : ["msigdbr", "msigdbrdata"], progress: 0, error: null } });
    return ok;
  },
  installMsigdbrPackages: async () => {
    set((s) => ({ msigdbrPkgs: { ...s.msigdbrPkgs, state: "installing", progress: 0, error: null } }));
    const fail = (error: string) => { set((s) => ({ msigdbrPkgs: { ...s.msigdbrPkgs, state: "error", error } })); return false; };
    const start = await circosApi().installPackages(MSIGDBR_TAB);
    if (!start.job_id) return fail(start.error || "The install couldn't start.");
    for (;;) {
      const st = await circosApi().installStatus(start.job_id);
      if (st.status === "done") break;
      if (st.status === "error") return fail(st.error || "The install failed.");
      set((s) => ({ msigdbrPkgs: { ...s.msigdbrPkgs, progress: st.progress ?? 0 } }));
      await sleep(INSTALL_POLL_MS);
    }
    set((s) => ({ msigdbrPkgs: { ...s.msigdbrPkgs, state: "unknown" } }));
    if (!(await get().checkMsigdbrPackages())) return false;
    const p = get().project;
    if (p.pathway_source.kind !== "msigdbr" || (p.pathway_source.release ?? "current") !== "current") return true;
    if (!(await get().ensureRelease("current"))) return false;
    await get().loadReleases();
    if (get().project.sectors.length) await get().fetchMemberships();
    return true;
  },

  fill: null,
  setFill: (f) => set({ fill: f }),
  scoreDialog: null,
  setScoreDialog: (d) => set({ scoreDialog: d }),
  notice: initial.notice,
  setNotice: (n) => set({ notice: n }),
  newOpen: false,
  setNewOpen: (open) => set({ newOpen: open }),
  draftTooLarge: false,
}));

// ── live resolve / preview / draft ──────────────────────────────────────────

function schedule(delay?: number) {
  clearTimeout(resolveTimer);
  clearTimeout(previewTimer);
  if (!useCircosStore.getState().live) return;
  resolveTimer = setTimeout(runResolve, delay ?? RESOLVE_MS);
  previewTimer = setTimeout(runPreview, delay ?? PREVIEW_MS);
}

async function runResolve() {
  const st = useCircosStore.getState();
  const project = st.project;
  if (!hasGenes(project)) { ++resolveSeq; useCircosStore.setState({ resolve: null, resolving: false }); return; }
  const my = ++resolveSeq;
  useCircosStore.setState({ resolving: true });
  const res = await circosApi().resolve(project);
  if (my !== resolveSeq) return; // a newer change is on its way
  useCircosStore.setState({ resolve: res, resolving: false });
}

async function runPreview() {
  const st = useCircosStore.getState();
  const project = st.project;
  if (!drawable(project)) {
    lastRendered = "";
    ++renderSeq;
    useCircosStore.setState({ preview: { b64: null, busy: false, error: null, warnings: [] } });
    return;
  }
  const key = `${st.previewPx}|${JSON.stringify(project)}`;
  if (key === lastRendered && !st.preview.error) return;
  lastRendered = key;
  const my = ++renderSeq;
  useCircosStore.setState((s) => ({ preview: { ...s.preview, busy: true } }));
  const res = await circosApi().render({ project, format: "png", purpose: "preview", preview_px: st.previewPx });
  if (my !== renderSeq) return;
  if (res.ok) {
    useCircosStore.setState({ preview: { b64: res.b64, busy: false, error: null, warnings: res.warnings ?? [] } });
  } else {
    lastRendered = "";
    useCircosStore.setState((s) => ({
      // Keep the last image (the error is shown above it).
      preview: { b64: s.preview.b64, busy: false, error: res.error ?? "The figure couldn't be drawn.", code: res.code, warnings: [], r_log: res.r_log },
    }));
  }
}

function saveDraft() {
  const { project } = useCircosStore.getState();
  const text = JSON.stringify(project);
  if (text.length > MAX_DRAFT_CHARS) {
    drop(PROJECT_KEY);
    if (!draftWarned) { draftWarned = true; useCircosStore.setState({ draftTooLarge: true }); }
    return;
  }
  write(PROJECT_KEY, text);
}

useCircosStore.subscribe((s, prev) => {
  if (s.project === prev.project) return;
  schedule();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, DRAFT_MS);
});

/** New: "empty" tables or the "example" data; the draft starts over. */
export function newProject(kind: "empty" | "example" = "empty") {
  drop(PROJECT_KEY);
  lastRendered = "";
  useCircosStore.getState().replaceProject(kind === "example" ? exampleProject() : emptyProject());
  useCircosStore.setState({ preview: { b64: null, busy: false, error: null, warnings: [] } });
}

/** Tests: reset the module-level timers / sequence state. */
export function _resetLiveForTests() {
  clearTimeout(resolveTimer);
  clearTimeout(previewTimer);
  clearTimeout(draftTimer);
  resolveSeq = 0;
  renderSeq = 0;
  lastRendered = "";
  lastCoalesce = null;
  draftWarned = false;
  preparing.clear();
}

/** Tests: what the store starts with for the current local storage (first open / draft). */
export const _restoreDraftForTests = restoreDraft;
