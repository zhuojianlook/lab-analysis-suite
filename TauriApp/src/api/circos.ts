/* Client for the Circos plot routes (/api/circos/*, python-sidecar/circos.py).
   One function per route. Each returns the engine's envelope and never throws:
   a transport failure (engine not answering, not JSON) comes back as
   { ok: false, error, code: "internal" } so the UI has one path for errors. */

import {
  apiJson, checkPackages as checkPackagesHttp, installPackages as installPackagesHttp, installStatus as installStatusHttp,
  uploadFiles, type InstallStatus, type PackageStatus,
} from "./client";
import type {
  CircosSoftware, ConvertRequest, ConvertResponse, ErrorCode, FillRequest, FillResponse, GuessRequest, GuessResponse,
  ImportFileResponse, MatchRequest, MatchResponse, MembershipRequest, MembershipResponse, PrepareResponse, PrepareStatus,
  ReleasesResponse, RenderRequest, RenderResponse, ResolveResponse, SearchRequest, SearchResponse, CircosProject, GeneSetRelease,
} from "../components/circos/contract";

/** The R packages of one manifest tab (e.g. "circos-msigdbr", spec §6). */
export interface PackagesCheck { ok: boolean; r_available: boolean; packages: PackageStatus[]; all_installed: boolean; error?: string }

export type Envelope<T> = T & { ok: boolean; error?: string; code?: ErrorCode };

const failText = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  return `The engine didn't answer (${m.slice(0, 200)}).`;
};

async function call<T>(path: string, body: unknown | undefined, fallback: Record<string, unknown>): Promise<Envelope<T>> {
  try {
    const res = await apiJson<Envelope<T>>(path, body === undefined ? "GET" : "POST", body === undefined ? undefined : JSON.stringify(body));
    if (res && typeof res === "object") return res;
    return { ...fallback, ok: false, error: "The engine sent an empty answer.", code: "internal" } as Envelope<T>;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const code: ErrorCode = msg.startsWith("API error") ? "bad_request" : "internal";
    return { ...fallback, ok: false, error: code === "bad_request" ? `The engine refused the request (${msg.slice(11, 200)}).` : failText(e), code } as Envelope<T>;
  }
}

/** The calls the Circos tool makes. The store uses `circosApi()`, which tests replace with a fake. */
export interface CircosApi {
  importFile(file: File): Promise<ImportFileResponse>;
  guess(req: GuessRequest): Promise<GuessResponse>;
  convert(req: ConvertRequest): Promise<ConvertResponse>;
  releases(): Promise<Envelope<ReleasesResponse>>;
  prepare(release: GeneSetRelease): Promise<PrepareResponse>;
  prepareStatus(jobId: string): Promise<PrepareStatus>;
  search(req: SearchRequest): Promise<SearchResponse>;
  match(req: MatchRequest): Promise<MatchResponse>;
  genes(req: MembershipRequest): Promise<MembershipResponse>;
  resolve(project: CircosProject): Promise<ResolveResponse>;
  render(req: RenderRequest): Promise<RenderResponse>;
  /** Fill a fixed table from a file sheet (spec §3.3). */
  fill(req: FillRequest): Promise<FillResponse>;
  /** R / circlize / msigdbr versions for the methods text (nulls when unknown; never fails). */
  software(): Promise<CircosSoftware>;
  /** The on-demand msigdbr packages (spec §6.2): check, install (a job), install progress. */
  checkPackages(tab: string): Promise<PackagesCheck>;
  installPackages(tab: string): Promise<{ job_id: string | null; error?: string }>;
  installStatus(jobId: string): Promise<InstallStatus>;
}

const NO_SOFTWARE: CircosSoftware = { app: null, r: null, circlize: null, msigdbr: null, msigdbrdata: null };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

const EMPTY_RESOLVE = {
  genes_total: 0, genes_kept: 0, genes_on_ring: 0, positions: 0, sectors: [], tracks: [], links: [], warnings: [], footer: "", centre: "",
};

export const httpCircosApi: CircosApi = {
  async importFile(file) {
    try {
      const text = await uploadFiles("/api/circos/import", [file], "file");
      const res = JSON.parse(text) as ImportFileResponse & { detail?: unknown };
      if (res && typeof res === "object" && "ok" in res) return res;
      return { ok: false, file: file.name, sheets: [], error: "The file couldn't be read.", code: "bad_file" };
    } catch (e) {
      return { ok: false, file: file.name, sheets: [], error: failText(e), code: "internal" };
    }
  },
  guess: (req) => call<GuessResponse>("/api/circos/import/guess", req, {}),
  convert: (req) => call<ConvertResponse>("/api/circos/import/convert", req, { summary: "", warnings: [] }),
  releases: () => call<ReleasesResponse>("/api/circos/genesets/releases", undefined, { releases: [] }),
  prepare: (release) => call<PrepareResponse>("/api/circos/genesets/prepare", { release }, {}),
  async prepareStatus(jobId) {
    const r = await call<PrepareStatus>(`/api/circos/genesets/status/${encodeURIComponent(jobId)}`, undefined,
      { status: "error", stage: "queued", progress: 0, message: "" });
    if (r.ok === false && r.status === undefined) return { ...r, status: "error", stage: "queued", progress: 0, message: "" };
    return r;
  },
  search: (req) => call<SearchResponse>("/api/circos/pathways/search", req, { items: [], total: 0 }),
  match: (req) => call<MatchResponse>("/api/circos/pathways/match", req, { matches: [] }),
  genes: (req) => call<MembershipResponse>("/api/circos/pathways/genes", req, { memberships: [], sizes: {}, missing: [] }),
  resolve: (project) => call<ResolveResponse>("/api/circos/resolve", { project }, EMPTY_RESOLVE),
  render: (req) => call<RenderResponse>("/api/circos/render", req, {
    format: req.format, mime: "", b64: "", file_name: "", summary: { ok: false, ...EMPTY_RESOLVE }, warnings: [],
  }),
  fill: (req) => call<FillResponse>("/api/circos/fill", req, { summary: "", warnings: [] }),
  async software() {
    try {
      const r = await apiJson<Partial<CircosSoftware>>("/api/circos/software");
      const s = (v: unknown) => (typeof v === "string" && v ? v : null);
      return r && typeof r === "object"
        ? { app: s(r.app), r: s(r.r), circlize: s(r.circlize), msigdbr: s(r.msigdbr), msigdbrdata: s(r.msigdbrdata) }
        : { ...NO_SOFTWARE };
    } catch {
      return { ...NO_SOFTWARE };
    }
  },
  async checkPackages(tab) {
    try {
      const r = await checkPackagesHttp(tab);
      return { ok: true, r_available: r.r_available, packages: r.packages ?? [], all_installed: r.all_installed };
    } catch (e) {
      return { ok: false, r_available: false, packages: [], all_installed: false, error: `The R packages couldn't be checked (${errText(e)}).` };
    }
  },
  async installPackages(tab) {
    try {
      return await installPackagesHttp(tab);
    } catch (e) {
      return { job_id: null, error: `The install couldn't start (${errText(e)}).` };
    }
  },
  async installStatus(jobId) {
    try {
      return await installStatusHttp(jobId);
    } catch (e) {
      return { status: "error", stage: "", progress: 0, tail_log: "", error: `The install stopped answering (${errText(e)}).` };
    }
  },
};

let current: CircosApi = httpCircosApi;
export const circosApi = (): CircosApi => current;
/** Tests: swap in a fake engine. Returns the previous one. */
export function setCircosApi(api: CircosApi): CircosApi {
  const prev = current;
  current = api;
  return prev;
}
