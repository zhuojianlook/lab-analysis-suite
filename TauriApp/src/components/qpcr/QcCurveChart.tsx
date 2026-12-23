/* Plain-SVG line chart for qPCR QC curves (amplification / melt): one line
   per well, dashed threshold lines, Ct / Tm markers, hover and click to
   select. No chart library; the maths is in qcCurves.ts. */

import { memo, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Box } from "@mui/material";
import { extent, linScale, logTicks, nearestSeries, niceTicks, pathData } from "./qcCurves";

export interface ChartSeries {
  id: string;
  x: number[];
  y: number[];
  color: string;
  /** Omitted wells: dashed and faint. */
  dashed?: boolean;
}
export interface ChartMarker { id: string; x: number; y: number; color: string; shape: "circle" | "diamond" }
export interface ChartHLine { y: number; color: string; label: string }

const M = { l: 58, r: 14, t: 12, b: 42 };
const AXIS = "#8e8e93";
const GRID = "rgba(142,142,147,0.16)";

const fmtTick = (v: number) => {
  const a = Math.abs(v);
  if (a === 0) return "0";
  if (a >= 1000 || a < 0.01) return v.toExponential(0);
  return String(Number(v.toPrecision(3)));
};
const logLabel = (e: number) => (e >= -2 && e <= 3 ? fmtTick(10 ** e) : `1e${e}`);

export const QcCurveChart = memo(function QcCurveChart({
  series, markers = [], hlines = [], xLabel, yLabel, logY = false, height = 380, selected, hovered, onHover, onPick, tooltip,
  yFloor, updating = false,
}: {
  series: ChartSeries[];
  markers?: ChartMarker[];
  hlines?: ChartHLine[];
  xLabel: string;
  yLabel: string;
  /** y values are log10 already; ticks are labelled as powers of ten. */
  logY?: boolean;
  height?: number;
  selected: ReadonlySet<string>;
  hovered: string | null;
  onHover: (id: string | null) => void;
  /** A click on a line (additive with Shift / ⌘ / Ctrl); null = click on empty space. */
  onPick: (id: string | null, additive: boolean) => void;
  tooltip?: (id: string) => ReactNode;
  /** Lowest y shown (e.g. the log floor), so clamped values don't stretch the axis. */
  yFloor?: number;
  /** Newer data is loading: the lines shown are dimmed slightly. */
  updating?: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null);
  const raf = useRef(0);
  const clipId = `qc-clip-${useId().replace(/:/g, "")}`;

  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    const [x0, x1] = extent(series.map((s) => s.x));
    let [y0, y1] = extent([...series.map((s) => s.y), hlines.map((h) => h.y), markers.map((m) => m.y)]);
    if (yFloor !== undefined) y0 = Math.max(y0, yFloor);
    if (y1 <= y0) y1 = y0 + 1;
    const pad = (y1 - y0) * 0.04;
    y0 -= logY ? 0 : pad;
    y1 += pad;
    const sx = linScale(x0, x1, M.l, width - M.r);
    const sy = linScale(y0, y1, height - M.b, M.t);
    const clampY = (v: number) => Math.max(M.t - 2, Math.min(height - M.b + 2, sy(v)));
    const proj = series.map((s) => ({ id: s.id, px: s.x.map(sx), py: s.y.map((v) => clampY(v)) }));
    // Path strings are built here, once per data / size change, not on every hover.
    const paths = new Map(proj.map((p) => [p.id, pathData(p.px, p.py)]));
    const xt = niceTicks(x0, x1, Math.max(3, Math.round((width - M.l - M.r) / 90)));
    const yt = logY ? logTicks(y0, y1) : niceTicks(y0, y1, 6);
    return { sx, sy, proj, paths, xt, yt, x0, x1, y0, y1 };
  }, [series, hlines, markers, width, height, logY, yFloor]);

  const pos = (e: MouseEvent) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onMove = (e: MouseEvent) => {
    const p = pos(e);
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const id = nearestSeries(geo.proj, p.x, p.y);
      setTip(id ? p : null);
      if (id !== hovered) onHover(id);
    });
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const anySel = selected.size > 0;
  // Draw order: plain lines, then selected ones, then the hovered one on top.
  const rank = (id: string) => (id === hovered ? 2 : selected.has(id) ? 1 : 0);
  const order = [...series].sort((a, b) => rank(a.id) - rank(b.id));

  return (
    <Box ref={boxRef} sx={{ position: "relative", width: "100%", minWidth: 0, overflow: "hidden", userSelect: "none" }}>
      <svg width={width} height={height} role="img" aria-label={`${yLabel} by ${xLabel}`}
        onMouseMove={onMove}
        onMouseLeave={() => { cancelAnimationFrame(raf.current); setTip(null); onHover(null); }}
        onClick={(e) => onPick(hovered, e.shiftKey || e.metaKey || e.ctrlKey)}
        style={{ display: "block", cursor: hovered ? "pointer" : "default" }}>
        {/* grid + axes */}
        {geo.yt.map((t) => (
          <g key={`y${t}`}>
            <line x1={M.l} x2={width - M.r} y1={geo.sy(t)} y2={geo.sy(t)} stroke={GRID} />
            <text x={M.l - 6} y={geo.sy(t) + 3.5} fontSize={10.5} fill={AXIS} textAnchor="end">{logY ? logLabel(t) : fmtTick(t)}</text>
          </g>
        ))}
        {geo.xt.map((t) => (
          <g key={`x${t}`}>
            <line x1={geo.sx(t)} x2={geo.sx(t)} y1={M.t} y2={height - M.b} stroke={GRID} />
            <text x={geo.sx(t)} y={height - M.b + 15} fontSize={10.5} fill={AXIS} textAnchor="middle">{fmtTick(t)}</text>
          </g>
        ))}
        <line x1={M.l} x2={M.l} y1={M.t} y2={height - M.b} stroke={AXIS} />
        <line x1={M.l} x2={width - M.r} y1={height - M.b} y2={height - M.b} stroke={AXIS} />
        <text x={(M.l + width - M.r) / 2} y={height - 6} fontSize={11.5} fill={AXIS} textAnchor="middle">{xLabel}</text>
        <text transform={`translate(14 ${(M.t + height - M.b) / 2}) rotate(-90)`} fontSize={11.5} fill={AXIS} textAnchor="middle">{yLabel}</text>

        <clipPath id={clipId}><rect x={M.l} y={M.t - 2} width={width - M.l - M.r} height={height - M.t - M.b + 4} /></clipPath>
        <g clipPath={`url(#${clipId})`} opacity={updating ? 0.6 : 1}>
          {order.map((s) => {
            const hot = s.id === hovered;
            const sel = selected.has(s.id);
            return (
              <path key={s.id} d={geo.paths.get(s.id)} fill="none" stroke={s.color}
                strokeWidth={hot ? 2.6 : sel ? 2.1 : 1.1}
                strokeDasharray={s.dashed ? "4 3" : undefined}
                strokeOpacity={s.dashed ? 0.45 : anySel && !sel && !hot ? 0.28 : hot || sel ? 1 : 0.8} />
            );
          })}
          {hlines.map((h, i) => (
            <g key={`h${i}`}>
              <line x1={M.l} x2={width - M.r} y1={geo.sy(h.y)} y2={geo.sy(h.y)} stroke={h.color} strokeDasharray="6 4" strokeWidth={1.3} />
              <text x={width - M.r - 4} y={geo.sy(h.y) - 4} fontSize={10.5} fill={h.color} textAnchor="end">{h.label}</text>
            </g>
          ))}
          {markers.map((m, i) => {
            const x = geo.sx(m.x);
            const y = geo.sy(m.y);
            const big = m.id === hovered || selected.has(m.id);
            const r = big ? 4.2 : 2.8;
            const faded = anySel && !big;
            return m.shape === "circle"
              ? <circle key={`m${i}`} cx={x} cy={y} r={r} fill={m.color} stroke="#1c1c1e" strokeWidth={0.8} opacity={faded ? 0.35 : 1} />
              : <path key={`m${i}`} d={`M${x} ${y - r - 1}L${x + r + 1} ${y}L${x} ${y + r + 1}L${x - r - 1} ${y}Z`} fill={m.color}
                  stroke="#1c1c1e" strokeWidth={0.8} opacity={faded ? 0.35 : 1} />;
          })}
        </g>
      </svg>
      {tip && hovered && tooltip && (
        <Box sx={{
          position: "absolute", pointerEvents: "none", zIndex: 2,
          left: Math.min(tip.x + 14, width - 230), top: Math.max(0, tip.y - 10),
          bgcolor: "background.paper", border: 1, borderColor: "divider", borderRadius: 1, px: 1, py: 0.5,
          boxShadow: 3, maxWidth: 240, fontSize: 12,
        }}>
          {tooltip(hovered)}
        </Box>
      )}
    </Box>
  );
});
