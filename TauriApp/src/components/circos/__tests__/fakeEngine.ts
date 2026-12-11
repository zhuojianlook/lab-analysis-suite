/* A small fake of the Circos engine routes for the UI tests (synthetic data
   only). Records the calls; answers can be overridden per test. */

import type { CircosApi, PackagesCheck } from "../../../api/circos";
import type { InstallStatus } from "../../../api/client";
import type {
  CircosProject, CircosSoftware, CircosTable, FillResponse, MembershipResponse, PrepareStatus, ReleaseInfo, RenderResponse,
  ResolveResponse,
} from "../contract";
import { GENES_FIXED, emptyFixedTable } from "../circosModel";

/** A synthetic Genes table (fixed headers + two scores "Alpha" and "Beta"). */
export function genesRows(): string[][] {
  return [
    ["GENEA", "OLDA", "2.17", "0.001", "0.61", "<0.001", "", ""],
    ["GENEB", "", "-1.58", "0.0001", "-0.52", "0.01", "0.4", "0.03"],
    ["GENEC", "", "0.58", "0.001", "", "", "", ""], // fold change too small
    ["GENED", "", "-2", "0.005", "", "", "0.7", "0.2"],
    ["GENEE", "", "1.32", "0.2", "", "", "", ""], // p too large
    ["GENEF", "", "", "<0.001", "", "", "", ""], // missing fold change
  ];
}

export function geneTable(): CircosTable {
  return { ...emptyFixedTable("t-genes"), columns: [...GENES_FIXED, "Alpha r", "Alpha p", "Beta r", "Beta p"], rows: genesRows() };
}

export const RELEASES: ReleaseInfo[] = [
  { id: "current", label: "Reactome · MSigDB 2026.2 (installed)", msigdb_version: "2026.2", year: 2026, ready: false, download_mb: 50, recommended: false, note: "" },
  { id: "7.4.1", label: "Reactome · MSigDB 7.4 (2021)", msigdb_version: "7.4", year: 2021, ready: false, download_mb: 6, recommended: true, note: "" },
];

export function resolveFor(p: CircosProject): ResolveResponse {
  return {
    ok: true, genes_total: 6, genes_kept: 3, genes_on_ring: 2, positions: p.memberships.filter((m) => !m.removed).length,
    sectors: p.sectors.map((s) => ({ id: s.id, label: s.label, n_genes: 1, genes: ["GENEA"], set_size: 10, in_background: null, check: null })),
    tracks: p.tracks.map((k, i) => ({ id: k.id, ring: k.columns.length ? i + 3 : null, scale: null, columns: [] })),
    links: p.links.map((l) => ({ id: l.id, n: 1, n_dropped: 0, legend: [], text: "" })),
    group: "", pathway_text: "", warnings: [], footer: "Ring 1 pathway", centre: "",
  };
}

export interface FakeEngine extends CircosApi {
  calls: { route: string; body: unknown }[];
  statusQueue: PrepareStatus[];
  genesAnswer: MembershipResponse | ((n: number) => MembershipResponse);
  renderAnswer: (p: CircosProject) => RenderResponse;
  resolveDelay: (n: number) => number;
  releaseList: ReleaseInfo[];
  /** msigdbr / msigdbrdata installed? */
  msigdbrInstalled: boolean;
  installQueue: InstallStatus[];
  fillAnswer: FillResponse;
  softwareAnswer: CircosSoftware;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function fakeEngine(): FakeEngine {
  let nResolve = 0;
  let nGenes = 0;
  const f: FakeEngine = {
    calls: [],
    statusQueue: [],
    releaseList: RELEASES.map((r) => ({ ...r })),
    genesAnswer: { ok: true, memberships: [], sizes: {}, missing: [] },
    renderAnswer: (p) => ({ ok: true, format: "png", mime: "image/png", b64: "UE5H", file_name: "x.png", summary: resolveFor(p), warnings: [] }),
    resolveDelay: () => 0,
    msigdbrInstalled: false,
    installQueue: [],
    fillAnswer: { ok: true, summary: "ok", warnings: [] },
    softwareAnswer: { app: "0.0.1", r: "4.5.0", circlize: "0.4.16", msigdbr: null, msigdbrdata: null },
    async importFile(file) { f.calls.push({ route: "import", body: file.name }); return { ok: true, file: file.name, sheets: [] }; },
    async guess(req) {
      f.calls.push({ route: "guess", body: req });
      return { ok: true, guess: { kind: "plain", options: { header_row: 0 }, confidence: "low", note: "A table." } };
    },
    async convert(req) { f.calls.push({ route: "convert", body: req }); return { ok: true, summary: "ok", warnings: [] }; },
    async releases() { f.calls.push({ route: "releases", body: null }); return { ok: true, releases: f.releaseList.map((r) => ({ ...r })) }; },
    async prepare(release) {
      f.calls.push({ route: "prepare", body: release });
      if (release === "current" && !f.msigdbrInstalled) {
        return { ok: false, error: "MSigDB's current release needs the R packages msigdbr and msigdbrdata.", code: "missing_package" };
      }
      const r = f.releaseList.find((x) => x.id === release);
      if (r?.ready) return { ok: true, ready: true, info: r };
      return { ok: true, ready: false, job_id: `job-${release}` };
    },
    async prepareStatus(jobId) {
      f.calls.push({ route: "status", body: jobId });
      const s = f.statusQueue.shift() ?? { status: "done", stage: "done", progress: 1, message: "Done", info: f.releaseList[1] };
      if (s.status === "done") {
        const id = jobId.replace(/^job-/, "");
        f.releaseList = f.releaseList.map((r) => (r.id === id ? { ...r, ready: true } : r));
      }
      return s;
    },
    async search(req) { f.calls.push({ route: "search", body: req }); return { ok: true, items: [], total: 0 }; },
    async match(req) {
      f.calls.push({ route: "match", body: req });
      return { ok: true, matches: req.names.map((n) => ({ name: n, pathway: n, how: "exact" as const, candidates: [] })) };
    },
    async genes(req) {
      f.calls.push({ route: "genes", body: req });
      const a = f.genesAnswer;
      return typeof a === "function" ? a(++nGenes) : a;
    },
    async resolve(project) {
      const n = ++nResolve;
      f.calls.push({ route: "resolve", body: project });
      const d = f.resolveDelay(n);
      if (d) await wait(d);
      return { ...resolveFor(project), centre: `resolve #${n}` };
    },
    async render(req) { f.calls.push({ route: "render", body: req }); return f.renderAnswer(req.project); },
    async fill(req) { f.calls.push({ route: "fill", body: req }); return f.fillAnswer; },
    async software() { f.calls.push({ route: "software", body: null }); return { ...f.softwareAnswer }; },
    async checkPackages(tab): Promise<PackagesCheck> {
      f.calls.push({ route: "check-packages", body: tab });
      const pk = [{ name: "msigdbr", installed: f.msigdbrInstalled, version: "" }, { name: "msigdbrdata", installed: f.msigdbrInstalled, version: "" }];
      return { ok: true, r_available: true, packages: pk, all_installed: f.msigdbrInstalled };
    },
    async installPackages(tab) { f.calls.push({ route: "install-packages", body: tab }); return { job_id: "inst-1" }; },
    async installStatus(jobId) {
      f.calls.push({ route: "install-status", body: jobId });
      const s = f.installQueue.shift() ?? { status: "done", stage: "done", progress: 1, tail_log: "", error: null };
      if (s.status === "done") f.msigdbrInstalled = true;
      return s;
    },
  };
  return f;
}
