/* Which dropped files make a qPCR run, and what to tell the user about the
   ones that don't. Pure (no React), so the rules are unit-tested.

   A run is a pair with the same stem:
     <stem>_qpcr.txt  (LightCycler export)        + <stem>_platemap.txt
     <stem>_qpcr.eds  or <stem>.eds (QuantStudio) + <stem>_platemap.txt
   Names are matched case-insensitively. The engine does the real pairing; these
   helpers decide what the drop zone accepts and word the import summary. */

import type { QpcrImportResult } from "../../api/client";

/** Extensions the qPCR drop zone accepts. */
export const QPCR_ACCEPT = ".txt,.eds";

export const QPCR_DROP_HINT = "Drop *_qpcr.txt (LightCycler) or *_qpcr.eds (QuantStudio) with *_platemap.txt — or click to browse";

export const NO_PAIRS_MESSAGE =
  "No runs found — use <name>_qpcr.txt (LightCycler) or <name>_qpcr.eds (QuantStudio) with <name>_platemap.txt";

export type QpcrFileKind = "lc-qpcr" | "qs-eds" | "platemap" | null;

/** What a file is, and the stem it pairs on (lower-case suffix removed; the
 *  stem keeps the file's own case). */
export function classifyQpcrFile(name: string): { kind: QpcrFileKind; stem: string } {
  const base = name.split(/[\\/]/).pop() ?? name;
  const low = base.toLowerCase();
  const cut = (suffix: string) => base.slice(0, base.length - suffix.length);
  if (low.endsWith("_platemap.txt")) return { kind: "platemap", stem: cut("_platemap.txt") };
  if (low.endsWith("_qpcr.txt")) return { kind: "lc-qpcr", stem: cut("_qpcr.txt") };
  if (low.endsWith("_qpcr.eds")) return { kind: "qs-eds", stem: cut("_qpcr.eds") };
  if (low.endsWith(".eds")) return { kind: "qs-eds", stem: cut(".eds") };
  return { kind: null, stem: base.replace(/\.[^.]*$/, "") };
}

/** Why a file the engine couldn't pair was left out. */
export function unpairedMessage(name: string): string {
  const { kind, stem } = classifyQpcrFile(name);
  switch (kind) {
    case "platemap": return `${name} has no matching _qpcr.txt or _qpcr.eds`;
    case "qs-eds": return `${name} needs ${stem}_platemap.txt (the .eds has no gene/sample names)`;
    case "lc-qpcr": return `${name} needs ${stem}_platemap.txt`;
    default: return `${name} isn't a qPCR file — names must end in _qpcr.txt, _qpcr.eds or _platemap.txt`;
  }
}

/** Problems that can be seen before uploading: the same stem dropped as both a
 *  LightCycler .txt and a QuantStudio .eds (the engine refuses that pair too). */
export function dropProblems(names: string[]): string[] {
  const kinds = new Map<string, Set<QpcrFileKind>>();
  for (const n of names) {
    const { kind, stem } = classifyQpcrFile(n);
    if (kind !== "lc-qpcr" && kind !== "qs-eds") continue;
    const k = stem.toLowerCase();
    if (!kinds.has(k)) kinds.set(k, new Set());
    kinds.get(k)!.add(kind);
  }
  return [...kinds.entries()]
    .filter(([, s]) => s.size > 1)
    .map(([stem]) => {
      const shown = names.map((n) => classifyQpcrFile(n)).find((c) => c.stem.toLowerCase() === stem)?.stem ?? stem;
      return `${shown} has both a LightCycler _qpcr.txt and a QuantStudio .eds — add one of them`;
    });
}

/** The one-line summary shown after an import, and whether it is a warning. */
export function importSummary(res: Pick<QpcrImportResult, "added" | "replaced" | "unpaired" | "errors" | "notes">): {
  tone: "success" | "warning"; text: string;
} {
  const done = [
    res.added.length ? `Added ${res.added.join(", ")}` : "",
    res.replaced.length ? `Updated ${res.replaced.join(", ")}` : "",
  ].filter(Boolean);
  const problems = [...res.unpaired.map(unpairedMessage), ...res.errors];
  if (!done.length && !problems.length) problems.push(NO_PAIRS_MESSAGE);
  if (res.replaced.length) problems.push("A run with the same name was already in the library; its wells were replaced");
  const notes = (res.notes ?? []).filter(Boolean);
  const strip = (s: string) => s.replace(/[.\s]+$/, "");
  const text = [...done, ...notes, ...problems].map(strip).join(". ") + ".";
  return { tone: problems.length ? "warning" : "success", text };
}
