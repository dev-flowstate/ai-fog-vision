"use client";

import { useState } from "react";
import { LiveView } from "@/components/live/live-view";
import { Button, Notice, PageHeader, Panel, RangeField, Segmented, Toggle } from "@/components/ui";
import { OverlaySvg, RoiSvg } from "@/components/vision/overlay";
import { LanesPanel } from "@/components/vision/panels";
import { TrendChart } from "@/components/vision/trend-chart";
import { LANE_LEVEL_COLOR } from "@/lib/format";
import { DEFAULT_CALIBRATION, updateSettings, useSettings } from "@/lib/settings";
import type { LaneCalibration } from "@/lib/types";
import { SingleImageSource } from "./single-image";

function CalibrationPanel() {
  const { calibration: c } = useSettings();
  const set = (patch: Partial<LaneCalibration>) => updateSettings((s) => ({ ...s, calibration: { ...s.calibration, ...patch } }));
  return (
    <Panel title="calibration.cfg" tone="plain">
      <p className="mb-2 text-xs text-muted">
        Fit the dashed trapezoid (shown on the original feed) to the road ahead. Lanes are only searched inside it.
      </p>
      <RangeField label="Horizon" value={c.horizon} min={0.3} max={0.8} step={0.01} onChange={(v) => set({ horizon: v })} />
      <RangeField label="Top width" value={c.top_width} min={0.04} max={0.6} step={0.01} onChange={(v) => set({ top_width: v })} />
      <RangeField label="Bottom width" value={c.bottom_width} min={0.4} max={1.2} step={0.01} onChange={(v) => set({ bottom_width: v })} />
      <RangeField label="Bottom edge" value={c.bottom} min={0.7} max={1} step={0.01} onChange={(v) => set({ bottom: v })} />
      <RangeField label="Centre" value={c.center_x} min={0.3} max={0.7} step={0.01} onChange={(v) => set({ center_x: v })} />
      <Toggle
        label="Camera centred & calibrated"
        description="Enables lane-departure awareness. Only turn on if the camera sits on the vehicle's centre line, facing straight ahead."
        checked={c.camera_centered}
        onChange={(v) => set({ camera_centered: v })}
      />
      <label className="block py-2">
        <span className="label">Road length in region (m)</span>
        <span className="mt-0.5 block text-xs text-muted">Measured distance from bottom edge to horizon line; enables metric curvature.</span>
        <input
          type="number"
          min={5}
          max={200}
          step={1}
          value={c.bev_depth_m ?? ""}
          placeholder="not calibrated"
          onChange={(e) => set({ bev_depth_m: e.target.value ? Number(e.target.value) : null })}
          className="mt-1.5 h-9 w-full border border-ink bg-panel px-2 font-mono text-sm"
        />
      </label>
      <Button size="sm" onClick={() => set(DEFAULT_CALIBRATION)}>
        Reset calibration
      </Button>
    </Panel>
  );
}

function Legend() {
  return (
    <Panel title="legend" tone="ink">
      <ul className="space-y-2 text-sm">
        {[
          ["high", "High confidence (≥ 70%)"],
          ["uncertain", "Uncertain (40–70%)"],
          ["unreliable", "Unreliable (< 40%), dashed"],
        ].map(([lvl, text]) => (
          <li key={lvl} className="flex items-center gap-3">
            <span className="h-1 w-8" style={{ background: LANE_LEVEL_COLOR[lvl as keyof typeof LANE_LEVEL_COLOR] }} aria-hidden />
            {text}
          </li>
        ))}
        <li className="flex items-center gap-3">
          <span className="h-3 w-8 bg-[#16a34a]/30" aria-hidden /> Driving corridor (both sides ≥ 60%)
        </li>
      </ul>
      <p className="mt-3 text-xs text-white/70">
        Boundaries are drawn only where markings were detected — missing markings are never filled in. No steering or braking commands are issued.
      </p>
    </Panel>
  );
}

export function LanesPage() {
  const [source, setSource] = useState<"live" | "image">("live");
  const { calibration } = useSettings();
  return (
    <div className="space-y-6">
      <PageHeader
        index="05"
        title="Lane assistance"
        actions={
          <Segmented
            label="Source"
            value={source}
            onChange={setSource}
            options={[
              { value: "live", label: "Live camera" },
              { value: "image", label: "Image" },
            ]}
          />
        }
      >
        Left and right boundaries, lane centre and curvature, coloured by detection confidence. Object detection is off on this page to keep latency low.
      </PageHeader>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          {source === "live" ? (
            <LiveView
              optionOverrides={{ objects: false }}
              defaultMode="split"
              showRoi
              renderPanels={({ result, trend, metrics }) => (
                <div className="grid gap-4 lg:grid-cols-2">
                  <LanesPanel lanes={result?.lanes} latency={metrics.latencyMs} />
                  <Panel title="confidence_trend" tone="plain">
                    <TrendChart
                      ariaLabel="Lane confidence over time"
                      height={140}
                      series={[
                        { label: "Left", color: "#2340ff", values: trend.map((p) => (p.laneL == null ? null : p.laneL * 100)) },
                        { label: "Right", color: "#e2580c", values: trend.map((p) => (p.laneR == null ? null : p.laneR * 100)), dashed: true },
                      ]}
                    />
                  </Panel>
                </div>
              )}
            />
          ) : (
            <SingleImageSource
              overrides={{ objects: false }}
              overlay={(a) => (
                <>
                  <RoiSvg horizon={calibration.horizon} bottom={calibration.bottom} topWidth={calibration.top_width} bottomWidth={calibration.bottom_width} centerX={calibration.center_x} />
                  <OverlaySvg result={a.result} />
                </>
              )}
              render={(a) => <LanesPanel lanes={a?.result.lanes} />}
            />
          )}
        </div>
        <div className="space-y-4">
          <Legend />
          <CalibrationPanel />
          {!calibration.camera_centered && (
            <Notice title="Departure awareness off">Requires a centred, calibrated camera. The lane-centre offset is still shown.</Notice>
          )}
        </div>
      </div>
    </div>
  );
}
