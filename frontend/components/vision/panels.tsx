"use client";

import { AlertTriangle } from "lucide-react";
import { ConfidenceRow, Empty, FogBadge, KeyValue, Meter, Panel, Stat, cx } from "@/components/ui";
import { FOG_META, FOG_ORDER, LANE_STATUS_META, ms, num, objectSummary } from "@/lib/format";
import type { AnalysisResult, FogCategory, Lanes, Visibility } from "@/lib/types";

/** Horizontal haze-index gauge with the five category bands. */
export function FogGauge({ index, category }: { index: number | null; category: FogCategory | null }) {
  return (
    <div>
      <div className="relative">
        <div className="flex h-5 border border-ink">
          {FOG_ORDER.map((c) => (
            <div key={c} className={cx("flex-1 border-r border-ink last:border-r-0", category === c ? "" : "opacity-35")} style={{ background: FOG_META[c].color }} />
          ))}
        </div>
        {index != null && (
          <div className="absolute -top-1.5 h-8 w-1 -translate-x-1/2 bg-ink" style={{ left: `${Math.max(0, Math.min(100, index))}%` }} aria-hidden>
            <div className="absolute -top-1 left-1/2 size-2.5 -translate-x-1/2 rotate-45 bg-ink" />
          </div>
        )}
      </div>
      <div className="mt-1.5 grid grid-cols-5 text-center">
        {FOG_ORDER.map((c) => (
          <span key={c} className={cx("label text-[9px] leading-tight", category === c ? "text-ink" : "text-muted")}>
            {FOG_META[c].label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function VisibilityPanel({ v, compact = false }: { v: Visibility | null | undefined; compact?: boolean }) {
  return (
    <Panel title="visibility.json" meta={v ? ms(v.ms, 1) : undefined}>
      {!v ? (
        <Empty>No reading yet</Empty>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FogBadge category={v.category} className="text-sm" />
            <span className="label tabular text-muted">Confidence {Math.round(v.confidence * 100)}%</span>
          </div>
          <FogGauge index={v.haze_index} category={v.category} />
          <div className="grid grid-cols-2 gap-4">
            <Stat label="Haze index" value={num(v.haze_index, 0)} hint="0 clear · 100 very dense" />
            <Stat label="Image clarity" value={num(v.clarity, 0)} hint="contrast + sharpness" />
          </div>
          {v.warnings.map((w) => (
            <p key={w} className="flex gap-2 border border-ink bg-lime/40 p-2 text-xs">
              <AlertTriangle className="size-4 shrink-0" aria-hidden /> {w}
            </p>
          ))}
          {!compact && (
            <p className="text-xs text-muted">
              Image-based estimate, not a distance in metres. Confidence reflects how far the reading is from a category boundary.
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}

export function LanesPanel({ lanes, latency }: { lanes: Lanes | null | undefined; latency?: number | null }) {
  const status = lanes ? LANE_STATUS_META[lanes.status] : null;
  return (
    <Panel title="lanes.log" meta={lanes ? ms(latency ?? lanes.ms, 1) : undefined}>
      {!lanes ? (
        <Empty>Lane detection off or no frame yet</Empty>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="label">Status</span>
            <span className="label border border-ink px-2 py-0.5 text-white" style={{ background: status!.color }}>
              {status!.label}
            </span>
          </div>
          <ConfidenceRow label="Left boundary" value={lanes.left?.confidence} level={lanes.left?.level} />
          <ConfidenceRow label="Right boundary" value={lanes.right?.confidence} level={lanes.right?.level} />
          <KeyValue
            rows={[
              ["Lane centre", lanes.position.lane_center_offset == null ? "—" : `${(lanes.position.lane_center_offset * 100).toFixed(0)}% of lane width ${lanes.position.lane_center_offset >= 0 ? "right" : "left"}`],
              ["Curvature", lanes.curvature.direction ? `${lanes.curvature.direction}${lanes.curvature.radius_m ? ` · R≈${lanes.curvature.radius_m.toFixed(0)} m (est.)` : ""}` : "—"],
              ["Corridor", lanes.corridor ? "shown (both boundaries reliable)" : "hidden"],
              ["Detected on", lanes.source ? `${lanes.source} frame` : "—"],
              ["Departure", lanes.position.departure_available ? (lanes.position.departure ?? "—") : "needs calibration"],
              ["Sanity", lanes.sanity.checked ? (lanes.sanity.ok ? "ok" : lanes.sanity.reason) : "single boundary"],
            ]}
          />
        </div>
      )}
    </Panel>
  );
}

export function ObjectsPanel({ result }: { result: AnalysisResult | null | undefined }) {
  const dets = result?.objects ?? [];
  const smog = result?.smog;
  return (
    <Panel title="objects.yolo" meta={result?.timings_ms.objects != null ? ms(result.timings_ms.objects, 1) : undefined}>
      {result?.objects_error && <p className="mb-2 text-xs text-danger">{result.objects_error}</p>}
      {dets.length === 0 ? (
        <Empty>No road objects detected</Empty>
      ) : (
        <ul className="divide-y divide-hair">
          {dets.slice(0, 12).map((d, i) => (
            <li key={i} className="flex items-center justify-between gap-3 py-1.5">
              <span className="font-mono text-sm">{d.label}</span>
              <div className="w-28">
                <Meter value={d.confidence} segments={10} label={`${d.label} confidence`} />
              </div>
              <span className="label tabular w-10 text-right">{Math.round(d.confidence * 100)}%</span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-muted">Summary: {objectSummary(result?.object_counts)}</p>
      {smog && (
        <p className="mt-1 text-xs text-muted">
          Smog model (Roboflow):{" "}
          {!smog.enabled ? "off — ROBOFLOW_API_KEY not set" : smog.error ? smog.error : smog.pending ? "waiting for first result" : `${smog.detections.length} region(s)`}
        </p>
      )}
    </Panel>
  );
}

export function TimingsPanel({ result, extra }: { result: AnalysisResult | null | undefined; extra?: [string, string][] }) {
  const t = result?.timings_ms ?? {};
  const stages = ["visibility", "dehaze", "lanes", "objects", "smog"].filter((k) => t[k] != null);
  const total = t.total || 1;
  return (
    <Panel title="timings.ms" tone="ink" meta={result ? ms(t.total, 1) : undefined}>
      {!result ? (
        <Empty>No timings yet</Empty>
      ) : (
        <div className="space-y-2">
          {stages.map((k) => (
            <div key={k}>
              <div className="flex justify-between">
                <span className="label">{k}</span>
                <span className="label tabular">{ms(t[k], 1)}</span>
              </div>
              <div className="mt-1 h-2 border border-ink/30">
                <div className="h-full bg-blue" style={{ width: `${Math.min(100, (t[k] / total) * 100)}%` }} />
              </div>
            </div>
          ))}
          <KeyValue
            rows={[
              ["Device", result.device],
              ["Detector input", result.detector_input ? `${result.detector_input}×${result.detector_input}` : "—"],
              ...(extra ?? []),
            ]}
          />
        </div>
      )}
    </Panel>
  );
}
