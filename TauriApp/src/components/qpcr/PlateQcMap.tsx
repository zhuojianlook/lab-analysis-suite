/* A mini plate (8×12 or 16×24) of one run: each well coloured by its value
   (early = bright, late = dark) or by its worst QC flag. Click to select
   (Shift / ⌘ / Ctrl adds), drag across to select a block. Omitted wells are
   grey and struck through; wells of other genes are dimmed. */

import { memo, useMemo, useRef } from "react";
import { Box, Stack, Typography } from "@mui/material";
import type { QpcrQcWell } from "../../api/client";
import { flagInfo } from "./qpcrLabels";
import { FLAG_COLORS, OMITTED_COLOR, ROW_LETTERS, ctColor, flagColor, fmt, parseWell, wellFlags } from "./qcCurves";

export type PlateColour = "value" | "flag";

export const PlateQcMap = memo(function PlateQcMap({
  rows, cols, wells, colourBy, focusGene, selected, hovered, onHover, onPick, valueWord,
}: {
  rows: number;
  cols: number;
  wells: QpcrQcWell[];
  colourBy: PlateColour;
  /** Wells of other genes are dimmed (null = all genes). */
  focusGene: string | null;
  selected: ReadonlySet<string>;
  hovered: string | null;
  onHover: (well: string | null) => void;
  /** `wells`: the wells clicked or dragged over; `additive`: add to the selection. */
  onPick: (wells: string[], additive: boolean) => void;
  valueWord: string;
}) {
  const cell = cols > 12 ? 15 : 25;
  const gap = cols > 12 ? 1.5 : 2.5;
  const left = 18;
  const top = 14;
  const W = left + cols * (cell + gap);
  const H = top + rows * (cell + gap);
  const letters = ROW_LETTERS(rows);
  const drag = useRef<{ r: number; c: number; additive: boolean } | null>(null);

  const byPos = useMemo(() => {
    const m = new Map<string, QpcrQcWell>();
    for (const w of wells) { const p = parseWell(w.well); if (p) m.set(`${p.row},${p.col}`, w); }
    return m;
  }, [wells]);

  const [lo, hi] = useMemo(() => {
    const v = wells.filter((w) => !w.omitted && w.ct != null && (!focusGene || w.gene === focusGene)).map((w) => w.ct as number);
    return v.length ? [Math.min(...v), Math.max(...v)] : [0, 1];
  }, [wells, focusGene]);

  const fillOf = (w: QpcrQcWell) => {
    if (w.omitted) return OMITTED_COLOR;
    if (colourBy === "flag") return flagColor(w);
    return w.ct == null ? "#2c2c2e" : ctColor(w.ct, lo, hi);
  };

  const wellsIn = (a: { r: number; c: number }, b: { r: number; c: number }) => {
    const out: string[] = [];
    for (let r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r++) {
      for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) {
        const w = byPos.get(`${r},${c}`);
        if (w && (!focusGene || w.gene === focusGene)) out.push(w.well);
      }
    }
    return out;
  };

  const title = (w: QpcrQcWell) => {
    const f = wellFlags(w).map((c) => flagInfo(c).short);
    return [`${w.well} · ${w.gene} · ${w.sample}`, `${valueWord} ${w.ct == null ? "undetermined" : fmt(w.ct)}`,
      w.omitted ? "omitted" : "", f.length ? f.join(", ") : ""].filter(Boolean).join("\n");
  };

  return (
    <Box>
      <svg width={W} height={H} style={{ display: "block", maxWidth: "100%" }} role="grid" aria-label="Plate map"
        onMouseLeave={() => { onHover(null); drag.current = null; }}>
        {Array.from({ length: cols }, (_, c) => (
          (cols <= 12 || c % 2 === 0 || c === cols - 1) && (
            <text key={`c${c}`} x={left + c * (cell + gap) + cell / 2} y={10} fontSize={9} fill="#8e8e93" textAnchor="middle">{c + 1}</text>
          )
        ))}
        {letters.map((l, r) => (
          <text key={`r${r}`} x={left - 5} y={top + r * (cell + gap) + cell / 2 + 3} fontSize={9} fill="#8e8e93" textAnchor="end">{l}</text>
        ))}
        {Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => {
          const x = left + c * (cell + gap);
          const y = top + r * (cell + gap);
          const w = byPos.get(`${r},${c}`);
          if (!w) return <rect key={`${r},${c}`} x={x} y={y} width={cell} height={cell} rx={2} fill="none" stroke="#3a3a3c" strokeWidth={0.6} />;
          const dim = !!focusGene && w.gene !== focusGene;
          const sel = selected.has(w.well);
          const hot = hovered === w.well;
          return (
            <g key={w.well} opacity={dim ? 0.25 : 1} style={{ cursor: dim ? "default" : "pointer" }}
              onMouseDown={(e) => { if (!dim) drag.current = { r, c, additive: e.shiftKey || e.metaKey || e.ctrlKey }; }}
              onMouseUp={() => {
                const d = drag.current;
                drag.current = null;
                if (!d) return;
                const picked = wellsIn(d, { r, c });
                if (picked.length) onPick(picked, d.additive);
              }}
              onMouseEnter={() => onHover(dim ? null : w.well)}>
              <title>{title(w)}</title>
              <rect x={x} y={y} width={cell} height={cell} rx={2} fill={fillOf(w)}
                stroke={sel ? "#ffffff" : hot ? "#c7c7cc" : "none"} strokeWidth={sel ? 2 : 1.2} />
              {w.omitted && <line x1={x + 2} y1={y + cell - 2} x2={x + cell - 2} y2={y + 2} stroke="#d1d1d6" strokeWidth={1.2} />}
              {!w.omitted && w.ct == null && colourBy === "value" && (
                <text x={x + cell / 2} y={y + cell / 2 + 3.5} fontSize={cell > 20 ? 11 : 8} fill="#8e8e93" textAnchor="middle">×</text>
              )}
              {!w.omitted && colourBy === "value" && wellFlags(w).length > 0 && (
                <circle cx={x + cell - 3} cy={y + 3} r={cell > 20 ? 2.6 : 1.8} fill={flagColor(w)} stroke="#1c1c1e" strokeWidth={0.6} />
              )}
            </g>
          );
        }))}
      </svg>
      <Stack direction="row" spacing={1.25} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mt: 0.75 }}>
        {colourBy === "value" ? (
          <>
            <Typography variant="caption" color="text.secondary">{valueWord} {fmt(lo, 1)}</Typography>
            <Box sx={{ width: 90, height: 8, borderRadius: 1, background: `linear-gradient(90deg, ${ctColor(lo, lo, hi)}, ${ctColor((lo + hi) / 2, lo, hi)}, ${ctColor(hi, lo, hi)})` }} />
            <Typography variant="caption" color="text.secondary">{fmt(hi, 1)}</Typography>
            <Typography variant="caption" color="text.secondary">· × undetermined · dot = flagged</Typography>
          </>
        ) : (
          ([["ok", "OK"], ["info", "Note"], ["warn", "Check"], ["error", "Problem"]] as const).map(([k, label]) => (
            <Stack key={k} direction="row" spacing={0.5} alignItems="center">
              <Box sx={{ width: 9, height: 9, borderRadius: 0.5, bgcolor: FLAG_COLORS[k] }} />
              <Typography variant="caption" color="text.secondary">{label}</Typography>
            </Stack>
          ))
        )}
        <Stack direction="row" spacing={0.5} alignItems="center">
          <Box sx={{ width: 9, height: 9, borderRadius: 0.5, bgcolor: OMITTED_COLOR }} />
          <Typography variant="caption" color="text.secondary">Omitted</Typography>
        </Stack>
      </Stack>
    </Box>
  );
});
