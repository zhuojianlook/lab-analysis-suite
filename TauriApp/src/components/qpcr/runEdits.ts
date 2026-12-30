/** Hand edits of a run's wells, as the editor drafts them before saving.
 *
 *  The editor shows each well's sample, gene and value. A draft holds only
 *  the cells the user typed in (as text). A cell is "edited" when what it
 *  shows differs from the file, and "unsaved" when it differs from what is
 *  stored. Saving sends the unsaved cells; giving a cell the file's value back
 *  removes that edit in the library. */

import type { QpcrTableRow, QpcrWellChange } from "../../api/client";

export type EditField = "sample" | "gene" | "cp";
export const EDIT_FIELDS: EditField[] = ["sample", "gene", "cp"];

/** key -> field -> text typed */
export type Draft = Record<string, Partial<Record<EditField, string>>>;

/** Words that mean "no value" in a value cell. */
const UNDET = /^(|-|—|n\/?a|nd|undet(ermined)?\.?|no ct|no cp)$/i;

/** A value cell's text: a number from 0 to 100, null (undetermined), or
 *  undefined when it isn't a value at all. A decimal comma is accepted. */
export function parseValue(text: string): number | null | undefined {
  const t = text.trim();
  if (UNDET.test(t)) return null;
  const n = Number(t.replace(/^(-?\d+),(\d+)$/, "$1.$2"));
  if (!Number.isFinite(n) || n < 0 || n > 100) return undefined;
  return Math.round(n * 1e4) / 1e4;
}

export function formatValue(v: number | null): string {
  return v === null ? "" : String(Math.round(v * 1000) / 1000);
}

/** The stored text of a cell (hand edits applied). */
export function storedText(row: QpcrTableRow, f: EditField): string {
  return f === "cp" ? formatValue(row.cp) : row[f];
}

/** The file's text of a cell. */
export function fileText(row: QpcrTableRow, f: EditField): string {
  return f === "cp" ? formatValue(row.orig.cp) : row.orig[f];
}

/** What the cell shows now. */
export function shownText(draft: Draft, row: QpcrTableRow, f: EditField): string {
  return draft[row.key]?.[f] ?? storedText(row, f);
}

/** Whether two cell texts mean the same (names trimmed; values as numbers). */
export function sameText(f: EditField, a: string, b: string): boolean {
  if (f !== "cp") return a.trim() === b.trim();
  const x = parseValue(a), y = parseValue(b);
  if (x === undefined || y === undefined) return a.trim() === b.trim();
  if (x === null || y === null) return x === y;
  return Math.abs(x - y) < 5e-4;
}

/** The cell shows something other than the file. */
export function differsFromFile(draft: Draft, row: QpcrTableRow, f: EditField): boolean {
  return !sameText(f, shownText(draft, row, f), fileText(row, f));
}

/** The cell was typed in and not saved yet. */
export function isUnsaved(draft: Draft, row: QpcrTableRow, f: EditField): boolean {
  const d = draft[row.key]?.[f];
  return d !== undefined && !sameText(f, d, storedText(row, f));
}

/** The cell's text can't be saved (empty name, or not a value). */
export function isInvalid(draft: Draft, row: QpcrTableRow, f: EditField): boolean {
  const d = draft[row.key]?.[f];
  if (d === undefined) return false;
  return f === "cp" ? parseValue(d) === undefined : !d.trim();
}

/** The changes to send: every unsaved cell, grouped per well. */
export function draftChanges(draft: Draft, rows: readonly QpcrTableRow[]): QpcrWellChange[] {
  const out: QpcrWellChange[] = [];
  for (const row of rows) {
    const ch: QpcrWellChange = { key: row.key };
    let any = false;
    for (const f of EDIT_FIELDS) {
      if (!isUnsaved(draft, row, f) || isInvalid(draft, row, f)) continue;
      const t = draft[row.key]![f]!;
      if (f === "cp") ch.cp = parseValue(t) ?? null;
      else ch[f] = t.trim();
      any = true;
    }
    if (any) out.push(ch);
  }
  return out;
}

export function countUnsaved(draft: Draft, rows: readonly QpcrTableRow[]): number {
  return rows.reduce((n, r) => n + EDIT_FIELDS.filter((f) => isUnsaved(draft, r, f)).length, 0);
}

export function countInvalid(draft: Draft, rows: readonly QpcrTableRow[]): number {
  return rows.reduce((n, r) => n + EDIT_FIELDS.filter((f) => isInvalid(draft, r, f)).length, 0);
}

/** `draft` with one cell set (a cell typed back to its stored text is dropped). */
export function withCell(draft: Draft, row: QpcrTableRow, f: EditField, text: string): Draft {
  const cur = { ...(draft[row.key] ?? {}) };
  if (text === storedText(row, f)) delete cur[f];
  else cur[f] = text;
  const next = { ...draft };
  if (Object.keys(cur).length) next[row.key] = cur; else delete next[row.key];
  return next;
}

/** `draft` with the given wells shown as the file has them. */
export function withFileValues(draft: Draft, rows: readonly QpcrTableRow[]): Draft {
  let next = draft;
  for (const row of rows) for (const f of EDIT_FIELDS) next = withCell(next, row, f, fileText(row, f));
  return next;
}

/** `draft` with every well whose `field` reads `from` (as shown) set to `to`. */
export function withReplaced(draft: Draft, rows: readonly QpcrTableRow[], field: "sample" | "gene", from: string, to: string): Draft {
  let next = draft;
  for (const row of rows) if (shownText(next, row, field).trim() === from.trim()) next = withCell(next, row, field, to);
  return next;
}

/** Paste a block of cells (tab / newline separated, as from a spreadsheet)
 *  into `rows` from (row index, column) on, columns in EDIT_FIELDS order.
 *  Cells past the last row or column are ignored. Returns the draft and how
 *  many cells were filled. */
export function withPasted(draft: Draft, rows: readonly QpcrTableRow[], start: number, col: number, text: string):
  { draft: Draft; cells: number } {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  let next = draft, cells = 0;
  lines.forEach((line, i) => {
    const row = rows[start + i];
    if (!row) return;
    line.split("\t").forEach((cell, j) => {
      const f = EDIT_FIELDS[col + j];
      if (!f) return;
      next = withCell(next, row, f, cell.trim());
      cells++;
    });
  });
  return { draft: next, cells };
}

/** A block of more than one cell (a single value pastes into the cell as usual). */
export function isBlock(text: string): boolean {
  return /[\t\n]/.test(text.replace(/\r?\n$/, ""));
}

/** How the editor lists the wells. */
export type RowOrder = "sample" | "well";

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Natural order ("Dose2" before "Dose10"); case-only differences broken
 *  case-sensitively so the order is stable. */
function natCompare(a: string, b: string): number {
  return natural.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** The wells in the editor's order: by sample, then gene, then plate position
 *  ("sample"), or as stored on the plate ("well"). Sorted on the SAVED values,
 *  so a row doesn't jump while its name is being typed; it moves on save. */
export function sortRows(rows: readonly QpcrTableRow[], order: RowOrder): QpcrTableRow[] {
  if (order === "well") return [...rows];
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) =>
      natCompare(a.r.sample.trim(), b.r.sample.trim())
      || natCompare(a.r.gene.trim(), b.r.gene.trim())
      || natCompare(a.r.well ?? a.r.key, b.r.well ?? b.r.key)
      || a.i - b.i)
    .map((x) => x.r);
}
