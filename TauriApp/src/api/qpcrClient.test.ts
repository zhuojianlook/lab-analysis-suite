/* The qPCR QC calls send exactly the bodies of the engine contract
   (browser-preview path: plain fetch, stubbed here). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CT_SETTINGS } from "../components/qpcr/qpcrSettings";
import { getQpcrCurves, getQpcrQc, omitQpcrWells, reanalyseQpcrRun } from "./client";

function stubFetch(answer: unknown) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
    return { text: async () => JSON.stringify(answer) };
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("qPCR QC client", () => {
  it("qc", async () => {
    const calls = stubFetch({ run: { id: 3 }, wells: [] });
    expect((await getQpcrQc(3)).run.id).toBe(3);
    expect(calls[0].url).toMatch(/\/api\/qpcr\/library\/qc$/);
    expect(calls[0]).toMatchObject({ method: "POST", body: { run_id: 3 } });
  });
  it("curves", async () => {
    const calls = stubFetch({ cycles: [], amp: [], thresholds: {}, melt: [] });
    await getQpcrCurves({ run_id: 3, genes: ["REF"], kind: "both" });
    expect(calls[0].url).toMatch(/\/api\/qpcr\/library\/curves$/);
    expect(calls[0].body).toEqual({ run_id: 3, genes: ["REF"], kind: "both" });
  });
  it("reanalyse (dry run and save)", async () => {
    const calls = stubFetch({ run_id: 9, replaced: ["r"], runs: [], path: "" });
    const s = { ...DEFAULT_CT_SETTINGS, genes: { GENE_A: { threshold_mode: "fixed" as const, threshold: 0.3 } } };
    await reanalyseQpcrRun(3, s, true);
    const res = await reanalyseQpcrRun(3, s, false);
    expect(res.run_id).toBe(9);
    expect(calls[0].url).toMatch(/\/api\/qpcr\/library\/reanalyse$/);
    expect(calls[0].body).toEqual({ run_id: 3, settings: s, dry_run: true });
    expect(calls[1].body).toEqual({ run_id: 3, settings: s, dry_run: false });
  });
  it("omit", async () => {
    const calls = stubFetch({ run_id: 10, runs: [], path: "" });
    expect((await omitQpcrWells(3, ["A1", "B2"], true)).run_id).toBe(10);
    expect(calls[0].url).toMatch(/\/api\/qpcr\/library\/omit$/);
    expect(calls[0].body).toEqual({ run_id: 3, wells: ["A1", "B2"], omitted: true });
  });
  it("engine errors become messages", async () => {
    stubFetch({ detail: "Run 3 has no curves" });
    await expect(getQpcrCurves({ run_id: 3, kind: "amp" })).rejects.toThrow("API error: Run 3 has no curves");
  });
});
