"use client";

import { FOG_META, FOG_ORDER } from "@/lib/format";

export interface Series {
  label: string;
  color: string;
  values: (number | null)[];
  max?: number;
  dashed?: boolean;
}

/**
 * Minimal SVG line chart. x = sample index; each series is scaled to its own max (default 100).
 * Optional fog bands draw the haze-index categories behind the lines.
 */
export function TrendChart({
  series,
  height = 160,
  fogBands = false,
  playhead,
  onSeek,
  ariaLabel,
}: {
  series: Series[];
  height?: number;
  fogBands?: boolean;
  playhead?: number | null;
  onSeek?: (fraction: number) => void;
  ariaLabel: string;
}) {
  const W = 600;
  const H = height;
  const n = Math.max(2, ...series.map((s) => s.values.length));
  const x = (i: number) => (i / (n - 1)) * W;
  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="block h-auto w-full border border-ink bg-panel"
        style={{ height }}
        role="img"
        aria-label={ariaLabel}
        onClick={(e) => {
          if (!onSeek) return;
          const r = e.currentTarget.getBoundingClientRect();
          onSeek((e.clientX - r.left) / r.width);
        }}
      >
        {fogBands &&
          FOG_ORDER.map((c, i) => (
            <rect key={c} x={0} width={W} y={H - ((i + 1) * H) / 5} height={H / 5} fill={FOG_META[c].color} opacity={0.1} />
          ))}
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1={0} x2={W} y1={H * g} y2={H * g} stroke="#0b0b0b" strokeOpacity={0.08} />
        ))}
        {series.map((s) => {
          const max = s.max ?? 100;
          let d = "";
          let pen = false;
          s.values.forEach((v, i) => {
            if (v == null) {
              pen = false;
              return;
            }
            const y = H - (Math.max(0, Math.min(max, v)) / max) * (H - 4) - 2;
            d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y.toFixed(1)} `;
            pen = true;
          });
          return (
            <path key={s.label} d={d} fill="none" stroke={s.color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeDasharray={s.dashed ? "6 4" : undefined} />
          );
        })}
        {playhead != null && <line x1={playhead * W} x2={playhead * W} y1={0} y2={H} stroke="#2340ff" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="mt-2 flex flex-wrap gap-4">
        {series.map((s) => (
          <span key={s.label} className="label flex items-center gap-1.5 text-ink-2">
            <span className="inline-block h-0.5 w-5" style={{ background: s.color }} aria-hidden /> {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
