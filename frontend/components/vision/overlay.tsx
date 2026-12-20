"use client";

import { LANE_LEVEL_COLOR } from "@/lib/format";
import type { AnalysisResult, Point } from "@/lib/types";

export interface OverlayToggles {
  lanes: boolean;
  objects: boolean;
  smog: boolean;
}

export const ALL_OVERLAYS: OverlayToggles = { lanes: true, objects: true, smog: true };
const BOX = "#2340ff";
const SMOG = "#e2580c";
const CENTER = "#d8ff3c";

const path = (pts: Point[], w: number, h: number) => pts.map(([x, y], i) => `${i ? "L" : "M"}${(x * w).toFixed(1)} ${(y * h).toFixed(1)}`).join(" ");

/** Scalable SVG overlay in the result's pixel space; place it over an element of the same aspect ratio. */
export function OverlaySvg({ result, show = ALL_OVERLAYS }: { result: AnalysisResult; show?: OverlayToggles }) {
  const { width: w, height: h, lanes } = result;
  const stroke = Math.max(2, w / 300);
  const font = Math.max(11, w / 70);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="pointer-events-none absolute inset-0 size-full" aria-hidden>
      {show.lanes && lanes && (
        <g>
          {lanes.corridor && <path d={path(lanes.corridor.points, w, h) + "Z"} fill="#16a34a" fillOpacity={0.22} />}
          {(["left", "right"] as const).map((side) => {
            const s = lanes[side];
            if (!s) return null;
            return (
              <path
                key={side}
                d={path(s.points, w, h)}
                fill="none"
                stroke={LANE_LEVEL_COLOR[s.level]}
                strokeWidth={stroke * 1.6}
                strokeLinecap="round"
                strokeDasharray={s.level === "unreliable" ? `${stroke * 4} ${stroke * 4}` : undefined}
              />
            );
          })}
          {lanes.center && (
            <path d={path(lanes.center.points, w, h)} fill="none" stroke={CENTER} strokeWidth={stroke} strokeDasharray={`${stroke * 5} ${stroke * 4}`} />
          )}
        </g>
      )}
      {[
        { on: show.objects, dets: result.objects, color: BOX },
        { on: show.smog, dets: result.smog?.detections ?? [], color: SMOG },
      ].map(({ on, dets, color }) =>
        on
          ? dets.map((d, i) => {
              const [x1, y1, x2, y2] = d.box;
              const label = `${d.label} ${Math.round(d.confidence * 100)}%`;
              return (
                <g key={`${color}-${i}`}>
                  <rect x={x1 * w} y={y1 * h} width={(x2 - x1) * w} height={(y2 - y1) * h} fill="none" stroke={color} strokeWidth={stroke} />
                  <rect x={x1 * w} y={Math.max(0, y1 * h - font * 1.4)} width={label.length * font * 0.62 + 8} height={font * 1.4} fill={color} />
                  <text x={x1 * w + 4} y={Math.max(font, y1 * h - font * 0.35)} fill="#fff" fontSize={font} fontFamily="var(--font-mono)">
                    {label}
                  </text>
                </g>
              );
            })
          : null,
      )}
    </svg>
  );
}

/** Canvas version for the live view (drawn every frame). */
export function drawOverlays(ctx: CanvasRenderingContext2D, result: AnalysisResult, w: number, h: number, show: OverlayToggles) {
  const lw = Math.max(2, w / 300);
  const line = (pts: Point[]) => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h)));
  };
  const lanes = result.lanes;
  if (show.lanes && lanes) {
    if (lanes.corridor) {
      line(lanes.corridor.points);
      ctx.closePath();
      ctx.fillStyle = "rgba(22,163,74,0.22)";
      ctx.fill();
    }
    for (const side of ["left", "right"] as const) {
      const s = lanes[side];
      if (!s) continue;
      line(s.points);
      ctx.strokeStyle = LANE_LEVEL_COLOR[s.level];
      ctx.lineWidth = lw * 1.6;
      ctx.lineCap = "round";
      ctx.setLineDash(s.level === "unreliable" ? [lw * 4, lw * 4] : []);
      ctx.stroke();
    }
    if (lanes.center) {
      line(lanes.center.points);
      ctx.strokeStyle = CENTER;
      ctx.lineWidth = lw;
      ctx.setLineDash([lw * 5, lw * 4]);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  const font = Math.max(11, w / 60);
  ctx.font = `${font}px ui-monospace, monospace`;
  for (const [on, dets, color] of [
    [show.objects, result.objects, BOX],
    [show.smog, result.smog?.detections ?? [], SMOG],
  ] as const) {
    if (!on) continue;
    for (const d of dets) {
      const [x1, y1, x2, y2] = d.box;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.strokeRect(x1 * w, y1 * h, (x2 - x1) * w, (y2 - y1) * h);
      const label = `${d.label} ${Math.round(d.confidence * 100)}%`;
      const tw = ctx.measureText(label).width + 8;
      ctx.fillStyle = color;
      ctx.fillRect(x1 * w, Math.max(0, y1 * h - font * 1.4), tw, font * 1.4);
      ctx.fillStyle = "#fff";
      ctx.fillText(label, x1 * w + 4, Math.max(font, y1 * h - font * 0.35));
    }
  }
}

/** Trapezoid region used by the lane detector, for the calibration preview. */
export function RoiSvg({ horizon, bottom, topWidth, bottomWidth, centerX }: { horizon: number; bottom: number; topWidth: number; bottomWidth: number; centerX: number }) {
  const pts = [
    [centerX - topWidth / 2, horizon],
    [centerX + topWidth / 2, horizon],
    [centerX + bottomWidth / 2, bottom],
    [centerX - bottomWidth / 2, bottom],
  ];
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full" aria-hidden>
      <polygon points={pts.map(([x, y]) => `${x * 100},${y * 100}`).join(" ")} fill="rgba(216,255,60,0.12)" stroke="#d8ff3c" strokeWidth={0.5} vectorEffect="non-scaling-stroke" strokeDasharray="2 1.5" />
      <line x1={0} x2={100} y1={horizon * 100} y2={horizon * 100} stroke="#d8ff3c" strokeWidth={0.3} strokeDasharray="1 1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
