import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setCircosApi, type CircosApi } from "../../../api/circos";
import { _resetLiveForTests, _restoreDraftForTests, newProject, useCircosStore } from "../../../store/circosStore";
import { PROJECT_KEY, addScore, addSectors, emptyProject, exampleProject, hasContent, setCell, syncDerived } from "../circosModel";
import type { CircosProject } from "../contract";
import { fakeEngine, geneTable, type FakeEngine } from "./fakeEngine";

/** The empty project with the synthetic Genes table (MSigDB mode, no pathways). */
const withGenes = (): CircosProject => syncDerived({ ...emptyProject(), tables: emptyProject().tables.map((t) => (t.id === "t-genes" ? geneTable() : t)) });

let fake: FakeEngine;
let prev: CircosApi;
const st = () => useCircosStore.getState();

function drawableProject(): CircosProject {
  let p = withGenes();
  p = addSectors(p, [{ pathway: "REACTOME_A", label: "A" }]).project;
  return { ...p, memberships: [{ gene: "GENEA", sector_id: p.sectors[0].id, matched_as: null }] };
}

beforeEach(() => {
  vi.useFakeTimers();
  fake = fakeEngine();
  prev = setCircosApi(fake);
  _resetLiveForTests();
  useCircosStore.setState({
    project: emptyProject(), undoStack: [], redoStack: [], live: false, resolve: null, resolving: false,
    preview: { b64: null, busy: false, error: null, warnings: [] }, releases: null, releasesError: null, prepare: null, fetching: false,
    draftTooLarge: false, msigdbrPkgs: { state: "unknown", missing: [], progress: 0, error: null }, notice: null, fill: null, scoreDialog: null,
    newOpen: false,
  });
});

afterEach(() => {
  st().setLive(false);
  _resetLiveForTests();
  setCircosApi(prev);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("undo", () => {
  it("each change is one step; typing in one cell is one step; new changes clear redo", () => {
    st().setProject((p) => ({ ...p, name: "a" }));
    st().setProject((p) => ({ ...p, name: "ab" }), { coalesce: "name" });
    st().setProject((p) => ({ ...p, name: "abc" }), { coalesce: "name" });
    expect(st().undoStack).toHaveLength(2);
    expect(st().undo()).toBe(true);
    expect(st().project.name).toBe("a");
    expect(st().redo()).toBe(true);
    expect(st().project.name).toBe("abc");
    st().undo();
    st().setProject((p) => ({ ...p, name: "z" }));
    expect(st().redoStack).toHaveLength(0);
    expect(st().redo()).toBe(false);
  });

  it("no-op changes and engine facts add no undo step; at most 50 steps", () => {
    st().setProject((p) => p);
    st().setProject((p) => ({ ...p, name: "v" }), { undoable: false });
    expect(st().undoStack).toHaveLength(0);
    for (let i = 0; i < 60; i++) st().setProject((p) => ({ ...p, name: `n${i}` }));
    expect(st().undoStack).toHaveLength(50);
  });
});

describe("live resolve and preview", () => {
  it("resolves 250 ms and renders 600 ms after a change, only while the tool is open", async () => {
    st().setProject(() => drawableProject());
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.calls.filter((c) => c.route === "resolve")).toHaveLength(0);

    st().setLive(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(fake.calls.filter((c) => c.route === "resolve")).toHaveLength(1);
    expect(st().preview.b64).toBe("UE5H");

    fake.calls.length = 0;
    st().setProject((p) => ({ ...p, name: "x" }));
    await vi.advanceTimersByTimeAsync(260);
    expect(fake.calls.map((c) => c.route)).toEqual(["resolve"]);
    await vi.advanceTimersByTimeAsync(400);
    expect(fake.calls.map((c) => c.route)).toEqual(["resolve", "render"]);
    const req = fake.calls[1].body as { purpose: string; format: string; preview_px: number };
    expect(req).toMatchObject({ purpose: "preview", format: "png", preview_px: 1400 });
  });

  it("does not render without genes on the ring, nor twice for the same project", async () => {
    st().setLive(true);
    st().setProject(() => withGenes());
    await vi.advanceTimersByTimeAsync(700);
    expect(fake.calls.filter((c) => c.route === "render")).toHaveLength(0);
    st().setProject(() => drawableProject());
    await vi.advanceTimersByTimeAsync(700);
    const p = st().project;
    st().setProject(() => ({ ...p, sectors: [...p.sectors] })); // same content
    await vi.advanceTimersByTimeAsync(700);
    expect(fake.calls.filter((c) => c.route === "render")).toHaveLength(1);
  });

  it("drops a slow answer when a newer one has been asked for", async () => {
    fake.resolveDelay = (n) => (n === 1 ? 2000 : 0);
    st().setLive(true);
    st().setProject(() => withGenes());
    await vi.advanceTimersByTimeAsync(300); // #1 asked (slow)
    st().setProject((p) => ({ ...p, name: "newer" }));
    await vi.advanceTimersByTimeAsync(300); // #2 answered
    expect(st().resolve?.centre).toBe("resolve #2");
    await vi.advanceTimersByTimeAsync(2500); // #1 arrives late: ignored
    expect(st().resolve?.centre).toBe("resolve #2");
  });

  it("an R failure keeps the last image and shows the error", async () => {
    st().setLive(true);
    st().setProject(() => drawableProject());
    await vi.advanceTimersByTimeAsync(700);
    expect(st().preview.b64).toBe("UE5H");
    fake.renderAnswer = () => ({
      ok: false, format: "png", mime: "", b64: "", file_name: "", summary: {} as never, warnings: [], error: "R stopped: bad font.", code: "r_failed", r_log: "Error: font",
    });
    st().setProject((p) => ({ ...p, name: "again" }));
    await vi.advanceTimersByTimeAsync(700);
    expect(st().preview).toMatchObject({ b64: "UE5H", error: "R stopped: bad font.", code: "r_failed", r_log: "Error: font", busy: false });
  });
});

describe("gene-set releases", () => {
  it("first use of an archived release: prepare → progress → ready, and the MSigDB version is saved", async () => {
    await st().loadReleases();
    st().setProject((p) => ({ ...p, pathway_source: { kind: "msigdbr", release: "7.4.1", text: "" } }));
    fake.statusQueue = [
      { status: "running", stage: "downloading", progress: 0.3, message: "Downloading gene sets (first time only)…" },
      { status: "done", stage: "done", progress: 1, message: "Ready", info: { ...fake.releaseList[1], ready: true } },
    ];
    const done = st().ensureRelease("7.4.1");
    await vi.advanceTimersByTimeAsync(0);
    expect(st().prepare).toMatchObject({ release: "7.4.1", job_id: "job-7.4.1" });
    expect(st().prepare?.status?.message).toBe("Downloading gene sets (first time only)…");
    await vi.advanceTimersByTimeAsync(1000);
    await expect(done).resolves.toBe(true);
    expect(st().prepare).toBeNull();
    expect(st().releases?.find((r) => r.id === "7.4.1")?.ready).toBe(true);
    expect(st().project.pathway_source.msigdb_version).toBe("7.4");
    expect(st().undoStack).toHaveLength(1); // the version is a fact, not an undo step
    // Ready now: no second download.
    fake.calls.length = 0;
    await expect(st().ensureRelease("7.4.1")).resolves.toBe(true);
    expect(fake.calls.filter((c) => c.route === "prepare")).toHaveLength(0);
  });

  it("offline: the error is kept for Try again", async () => {
    fake.statusQueue = [{ status: "error", stage: "downloading", progress: 0, message: "", error: "Couldn't download the gene sets. Check the internet connection and try again.", code: "offline" }];
    await expect(st().ensureRelease("7.4.1")).resolves.toBe(false);
    expect(st().prepare).toMatchObject({ release: "7.4.1", code: "offline", error: expect.stringContaining("Couldn't download") });
  });

  it("two callers share one download", async () => {
    const a = st().ensureRelease("7.4.1");
    const b = st().ensureRelease("7.4.1");
    await vi.advanceTimersByTimeAsync(10);
    await Promise.all([a, b]);
    expect(fake.calls.filter((c) => c.route === "prepare")).toHaveLength(1);
  });
});

describe("fetching pathway genes", () => {
  it("prepares the release when it is not ready, merges the rows by sector, reports missing pathways", async () => {
    let p = withGenes();
    p = addSectors(p, [{ pathway: "REACTOME_A", label: "A" }, { pathway: "REACTOME_GONE", label: "Gone" }]).project;
    p = { ...p, pathway_source: { kind: "msigdbr", release: "7.4.1", text: "" } };
    const sid = p.sectors[0].id;
    p = { ...p, memberships: [{ gene: "GENEB", sector_id: sid, matched_as: null, removed: true }] };
    st().setProject(() => p);
    fake.genesAnswer = (n) => n === 1
      ? { ok: false, memberships: [], sizes: {}, missing: [], error: "These gene sets are not on this computer yet.", code: "not_ready" }
      : {
        ok: true, sizes: {}, missing: ["REACTOME_GONE"], names: { REACTOME_A: "Pathway A" },
        memberships: [{ gene: "GENEA", pathway: "REACTOME_A", matched_as: "OLDA" }, { gene: "GENEB", pathway: "REACTOME_A", matched_as: null }],
      };
    const msg = st().fetchMemberships();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(msg).resolves.toBe("Not in these gene sets: Gone.");
    expect(fake.calls.filter((c) => c.route === "prepare")).toHaveLength(1);
    const req = fake.calls.filter((c) => c.route === "genes")[1].body as { source: unknown; pathways: string[]; genes_table: { id: string } };
    expect(req).toMatchObject({ source: { kind: "msigdbr", release: "7.4.1" }, pathways: ["REACTOME_A", "REACTOME_GONE"], genes_table: { id: "t-genes" } });
    expect(st().project.memberships).toEqual([
      { gene: "GENEA", sector_id: sid, matched_as: "OLDA" },
      { gene: "GENEB", sector_id: sid, matched_as: null, removed: true },
    ]);
    expect(st().project.sectors[0].full_name).toBe("Pathway A"); // for the legend and "Copy into the Pathways table"
  });

  it("without genes it says so; in table mode there is nothing to fetch", async () => {
    await expect(st().fetchMemberships()).resolves.toMatch(/Genes table/);
    st().setProject(() => exampleProject());
    await expect(st().fetchMemberships()).resolves.toBeNull();
    expect(fake.calls.filter((c) => c.route === "genes")).toHaveLength(0);
  });
});

describe("local draft", () => {
  it("is saved a second after a change; New clears it", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
    });
    st().setProject((p) => ({ ...p, name: "Draft me" }));
    await vi.advanceTimersByTimeAsync(500);
    expect(store.has(PROJECT_KEY)).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(JSON.parse(store.get(PROJECT_KEY)!).name).toBe("Draft me");
    const epoch = st().projectEpoch;
    newProject();
    expect(store.has(PROJECT_KEY)).toBe(false);
    expect(st().project).toEqual(emptyProject());
    expect(st().undoStack).toHaveLength(0);
    expect(st().projectEpoch).toBe(epoch + 1);
    newProject("example");
    expect(st().project).toEqual(exampleProject());
  });

  it("a draft over 4 MB is not kept, with a one-time notice", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
    });
    const big = "x".repeat(4.2 * 1024 * 1024);
    st().setProject((p) => ({ ...p, tables: p.tables.map((t) => (t.id === "t-genes" ? { ...t, rows: [[big, "", "", ""]] } : t)) }));
    await vi.advanceTimersByTimeAsync(1100);
    expect(store.has(PROJECT_KEY)).toBe(false);
    expect(st().draftTooLarge).toBe(true);
  });
});

describe("first open and every change", () => {
  const stub = (store: Map<string, string>) => vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  });

  it("no draft: the made-up example; a draft that can't be read: the example and a notice; a draft: itself", () => {
    const store = new Map<string, string>();
    stub(store);
    expect(_restoreDraftForTests()).toEqual({ project: exampleProject(), notice: null });
    store.set(PROJECT_KEY, "{broken");
    expect(_restoreDraftForTests()).toEqual({ project: exampleProject(), notice: { tone: "info", text: "The saved draft couldn't be read; the example is shown." } });
    const mine = { ...withGenes(), name: "Mine" };
    store.set(PROJECT_KEY, JSON.stringify(mine));
    expect(_restoreDraftForTests()).toEqual({ project: mine, notice: null });
  });

  it("every change goes through syncDerived: score columns typed into the Genes table become a sub-ring", () => {
    st().setProject(() => withGenes());
    st().setProject((p) => ({
      ...p, tables: p.tables.map((t) => (t.id === "t-genes" ? { ...t, columns: [...t.columns, "Gamma r", "Gamma p"], rows: t.rows.map((r) => [...r, "", ""]) } : t)),
    }));
    expect(st().project.tracks.find((k) => k.id === "k-scores")!.columns.map((c) => c.label)).toEqual(["Alpha", "Beta", "Gamma"]);
    st().replaceProject({ ...withGenes(), tracks: [] });
    expect(st().project.tracks.map((k) => k.id)).toEqual(["k-log2fc", "k-scores"]);
  });
});

describe("the example becomes the user's once its tables are edited", () => {
  it("typing over the example clears the flag, so Open / New ask before replacing; other changes keep it; undo brings it back", () => {
    st().replaceProject(exampleProject());
    expect(hasContent(st().project)).toBe(false);
    st().setProject((p) => ({ ...p, style: { ...p.style, font_family: "Helvetica" } }));
    expect(st().project.example).toBe(true);                      // a style change is not the user's data
    st().setProject((p) => ({ ...p, tables: p.tables.map((t) => (t.id === "t-genes" ? setCell(t, 0, 0, "MYGENE1") : t)) }));
    expect(st().project.example).toBeUndefined();
    expect(hasContent(st().project)).toBe(true);
    st().undo();
    expect(st().project.example).toBe(true);
    const r = addScore(st().project, "Mine");
    if ("error" in r) throw new Error(r.error);
    st().setProject(() => r.project);
    expect(st().project.example).toBeUndefined();
  });
});

describe("msigdbr packages on demand (§6.2)", () => {
  it("MSigDB current without msigdbr: the store checks first, says what is missing and does not prepare", async () => {
    await st().loadReleases();
    await expect(st().ensureRelease("current")).resolves.toBe(false);
    expect(st().msigdbrPkgs).toMatchObject({ state: "missing", missing: ["msigdbr", "msigdbrdata"] });
    expect(fake.calls.filter((c) => c.route === "check-packages").map((c) => c.body)).toEqual(["circos-msigdbr"]);
    expect(fake.calls.filter((c) => c.route === "prepare")).toHaveLength(0);
  });

  it("Install: one job for the circos-msigdbr tab, progress, then the release is prepared and the genes fetched", async () => {
    let p = withGenes();
    p = addSectors(p, [{ pathway: "REACTOME_A", label: "A" }]).project;
    st().setProject(() => p);
    await st().loadReleases();
    await st().ensureRelease("current");
    fake.installQueue = [{ status: "running", stage: "installing", progress: 0.4, tail_log: "", error: null }];
    fake.genesAnswer = { ok: true, sizes: {}, missing: [], memberships: [{ gene: "GENEA", pathway: "REACTOME_A", matched_as: null }] };
    const done = st().installMsigdbrPackages();
    await vi.advanceTimersByTimeAsync(0);
    expect(st().msigdbrPkgs).toMatchObject({ state: "installing", progress: 0.4 });
    await vi.advanceTimersByTimeAsync(5000);
    await expect(done).resolves.toBe(true);
    expect(st().msigdbrPkgs.state).toBe("ok");
    expect(fake.calls.filter((c) => c.route === "install-packages").map((c) => c.body)).toEqual(["circos-msigdbr"]);
    expect(fake.calls.filter((c) => c.route === "prepare").map((c) => c.body)).toEqual(["current"]);
    expect(st().project.memberships.map((m) => m.gene)).toEqual(["GENEA"]);
  });

  it("an archived release and a ready current release need no package check", async () => {
    await expect(st().ensureRelease("7.4.1")).resolves.toBe(true);
    fake.releaseList = fake.releaseList.map((r) => ({ ...r, ready: true }));
    await st().loadReleases();
    await expect(st().ensureRelease("current")).resolves.toBe(true);
    expect(fake.calls.filter((c) => c.route === "check-packages")).toHaveLength(0);
  });

  it("an install that fails shows its error", async () => {
    fake.installQueue = [{ status: "error", stage: "", progress: 0, tail_log: "", error: "No internet." }];
    await expect(st().installMsigdbrPackages()).resolves.toBe(false);
    expect(st().msigdbrPkgs).toMatchObject({ state: "error", error: "No internet." });
  });
});
