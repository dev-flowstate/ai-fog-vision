"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { Crosshairs, Segmented, cx } from "@/components/ui";

interface View {
  scale: number;
  x: number;
  y: number;
}
const MIN = 1;
const MAX = 6;

function clampView(v: View): View {
  const scale = Math.min(MAX, Math.max(MIN, v.scale));
  const limit = (scale - 1) / 2;
  return { scale, x: Math.max(-limit, Math.min(limit, v.x)), y: Math.max(-limit, Math.min(limit, v.y)) };
}

/**
 * Before/after comparison. Both images share one transform, so zoom and pan are always
 * synchronised and the two layers keep identical dimensions. Overlay is rendered on top.
 */
export function CompareSlider({
  before,
  after,
  width,
  height,
  overlay,
  beforeLabel = "Original",
  afterLabel = "AI enhanced",
}: {
  before: string;
  after: string;
  width: number;
  height: number;
  overlay?: ReactNode;
  beforeLabel?: string;
  afterLabel?: string;
}) {
  const [mode, setMode] = useState<"slider" | "side">("slider");
  const [split, setSplit] = useState(0.5);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: "split" | "pan"; startX: number; startY: number; view: View } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; scale: number } | null>(null);

  const zoomBy = useCallback((factor: number) => setView((v) => clampView({ ...v, scale: v.scale * factor })), []);

  // Ctrl/Cmd + wheel (and trackpad pinch) zooms; plain scrolling keeps scrolling the page.
  // Native non-passive listener: React's onWheel is passive and cannot preventDefault.
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: globalThis.WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomBy, mode]);

  const rel = (clientX: number) => {
    const r = frame.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>, kind: "split" | "pan") => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale: view.scale };
      drag.current = null;
      return;
    }
    drag.current = { kind, startX: e.clientX, startY: e.clientY, view };
    if (kind === "split") setSplit(rel(e.clientX));
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      setView((v) => clampView({ ...v, scale: pinch.current!.scale * (dist / pinch.current!.dist) }));
      return;
    }
    const d = drag.current;
    if (!d) return;
    if (d.kind === "split") {
      setSplit(rel(e.clientX));
    } else {
      const r = frame.current!.getBoundingClientRect();
      setView(clampView({ ...d.view, x: d.view.x + (e.clientX - d.startX) / r.width, y: d.view.y + (e.clientY - d.startY) / r.height }));
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    drag.current = null;
  };

  const transform = `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.scale})`;
  const layer = (src: string, alt: string) => (
    // eslint-disable-next-line @next/next/no-img-element -- dynamic backend results, not static assets
    <img src={src} alt={alt} draggable={false} className="absolute inset-0 size-full select-none object-fill" style={{ transform, transformOrigin: "center" }} />
  );
  const aspect = `${width} / ${height}`;

  const controls = (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink bg-panel px-3 py-2">
      <Segmented
        label="Comparison mode"
        value={mode}
        onChange={setMode}
        options={[
          { value: "slider", label: "Slider" },
          { value: "side", label: "Side by side" },
        ]}
      />
      <div className="flex items-center gap-1">
        <span className="label mr-2 hidden tabular text-muted md:inline">Ctrl+scroll or pinch · drag to pan</span>
        <span className="label mr-2 tabular text-muted">{view.scale.toFixed(1)}×</span>
        <button type="button" className="grid size-8 place-items-center border border-ink bg-panel hover:bg-lime" onClick={() => zoomBy(1 / 1.25)} aria-label="Zoom out">
          <Minus className="size-4" />
        </button>
        <button type="button" className="grid size-8 place-items-center border border-ink bg-panel hover:bg-lime" onClick={() => zoomBy(1.25)} aria-label="Zoom in">
          <Plus className="size-4" />
        </button>
        <button type="button" className="grid size-8 place-items-center border border-ink bg-panel hover:bg-lime" onClick={() => setView({ scale: 1, x: 0, y: 0 })} aria-label="Reset zoom">
          <RotateCcw className="size-4" />
        </button>
      </div>
    </div>
  );

  const tag = (text: string, side: "left" | "right") => (
    <span className={cx("label absolute top-2 z-10 bg-ink/85 px-2 py-1 text-white", side === "left" ? "left-2" : "right-2")}>{text}</span>
  );

  if (mode === "side") {
    return (
      <div ref={wrap} className="border border-ink">
        {controls}
        <div className="grid gap-px bg-ink sm:grid-cols-2">
          {[
            [before, beforeLabel],
            [after, afterLabel],
          ].map(([src, label], i) => (
            <div
              key={label}
              className="relative overflow-hidden bg-viewport touch-none cursor-grab"
              style={{ aspectRatio: aspect }}
              onPointerDown={(e) => onPointerDown(e, "pan")}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              ref={i === 0 ? frame : undefined}
            >
              {layer(src, label)}
              {i === 1 && overlay && <div className="absolute inset-0" style={{ transform, transformOrigin: "center" }}>{overlay}</div>}
              {tag(label, "left")}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div ref={wrap} className="border border-ink">
      {controls}
      <div
        ref={frame}
        className="relative overflow-hidden bg-viewport touch-none cursor-grab active:cursor-grabbing"
        style={{ aspectRatio: aspect }}
        onPointerDown={(e) => onPointerDown(e, "pan")}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {layer(after, afterLabel)}
        <div className="absolute inset-0" style={{ clipPath: `inset(0 ${(1 - split) * 100}% 0 0)` }}>
          {layer(before, beforeLabel)}
        </div>
        {overlay && <div className="absolute inset-0" style={{ transform, transformOrigin: "center" }}>{overlay}</div>}
        <Crosshairs />
        {tag(beforeLabel, "left")}
        {tag(afterLabel, "right")}
        <div
          role="slider"
          tabIndex={0}
          aria-label="Comparison divider"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(split * 100)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") setSplit((s) => Math.max(0, s - 0.05));
            if (e.key === "ArrowRight") setSplit((s) => Math.min(1, s + 0.05));
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
            onPointerDown(e, "split");
          }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          className="absolute inset-y-0 z-20 -ml-4 w-8 cursor-ew-resize touch-none"
          style={{ left: `${split * 100}%` }}
        >
          <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-lime" />
          <div className="label absolute left-1/2 top-1/2 grid h-8 w-8 -translate-x-1/2 -translate-y-1/2 place-items-center border border-ink bg-lime text-ink">
            ⟷
          </div>
        </div>
      </div>
    </div>
  );
}
