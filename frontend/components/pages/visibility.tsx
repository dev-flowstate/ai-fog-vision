"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { LiveView } from "@/components/live/live-view";
import { Empty, KeyValue, Notice, PageHeader, Panel, Segmented, Stat } from "@/components/ui";
import { FogGauge } from "@/components/vision/panels";
import { TrendChart } from "@/components/vision/trend-chart";
import { FOG_META, ms, num } from "@/lib/format";
import type { Visibility } from "@/lib/types";
import type { TrendPoint } from "@/components/live/use-live-inference";
import { SingleImageSource } from "./single-image";

function MonitorDisplay({ v, latency }: { v: Visibility | null | undefined; latency?: number | null }) {
  if (!v) return <Empty>Waiting for a reading</Empty>;
  const meta = FOG_META[v.category];
  const degraded = ["moderate", "dense", "very_dense"].includes(v.category);
  return (
    <div className="space-y-4">
      <div className="grid gap-px border border-ink bg-ink md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="p-6" style={{ background: meta.color, color: meta.text }} role="status" aria-live="polite">
          <div className="label opacity-80">Current condition</div>
          <div className="mt-2 font-mono text-4xl font-bold uppercase leading-none sm:text-5xl">{meta.label}</div>
          <div className="label mt-4 opacity-90">Confidence {Math.round(v.confidence * 100)}%{v.low_light ? " · low light" : ""}</div>
        </div>
        <div className="grid grid-cols-2 gap-4 bg-panel p-5">
          <Stat label="Haze index" value={num(v.haze_index, 0)} hint="0–100" />
          <Stat label="Image clarity" value={num(v.clarity, 0)} hint="not a distance" />
          <Stat label="Processing" value={ms(v.ms, 1)} hint="visibility module" />
          <Stat label="Round trip" value={latency != null ? ms(latency) : "—"} hint="frame → result" />
        </div>
      </div>
      <FogGauge index={v.haze_index} category={v.category} />
      {degraded && (
        <div role="alert" className="flex items-start gap-3 border border-ink bg-lime p-4">
          <AlertTriangle className="size-5 shrink-0" aria-hidden />
          <p className="text-sm font-medium">Visibility appears degraded. Reduce speed, increase following distance and use low-beam lights.</p>
        </div>
      )}
      {v.low_light && <Notice tone="warn" title="Low light">The fog estimate is unreliable at night or in very dark scenes.</Notice>}
    </div>
  );
}

function SignalDetails({ v }: { v: Visibility | null | undefined }) {
  return (
    <Panel title="signals.raw" tone="plain">
      {!v ? (
        <Empty>—</Empty>
      ) : (
        <KeyValue
          rows={[
            ["Haze density (DCP)", v.features.haze_density.toFixed(3)],
            ["RMS contrast", v.features.contrast.toFixed(3)],
            ["Saturation", v.features.saturation.toFixed(3)],
            ["Sharpness (Laplacian var.)", v.features.sharpness.toFixed(0)],
            ["Mean luminance", v.features.luminance.toFixed(3)],
            ["Method", v.method],
          ]}
        />
      )}
    </Panel>
  );
}

function Trend({ trend }: { trend: TrendPoint[] }) {
  return (
    <Panel title="visibility_trend" meta={`${trend.length} readings`} tone="plain">
      <TrendChart
        ariaLabel="Haze index and clarity over time"
        fogBands
        height={180}
        series={[
          { label: "Haze index", color: "#0b0b0b", values: trend.map((p) => p.haze) },
          { label: "Clarity", color: "#2340ff", values: trend.map((p) => p.clarity), dashed: true },
        ]}
      />
    </Panel>
  );
}

export function VisibilityPage() {
  const [source, setSource] = useState<"live" | "image">("live");
  return (
    <div className="space-y-6">
      <PageHeader
        index="06"
        title="Visibility monitor"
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
        Fog severity from image statistics: dark-channel haze density, contrast loss and colour loss. It classifies the scene; it does not
        measure visibility distance in metres.
      </PageHeader>

      {source === "live" ? (
        <LiveView
          optionOverrides={{ lanes: false, objects: false }}
          defaultMode="enhanced"
          renderPanels={({ result, trend, metrics }) => (
            <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <div className="space-y-4">
                <MonitorDisplay v={result?.visibility} latency={metrics.latencyMs} />
                <Trend trend={trend} />
              </div>
              <SignalDetails v={result?.visibility} />
            </div>
          )}
        />
      ) : (
        <SingleImageSource
          overrides={{ lanes: false, objects: false }}
          render={(a) => (
            <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <MonitorDisplay v={a?.result.visibility} />
              <SignalDetails v={a?.result.visibility} />
            </div>
          )}
        />
      )}

      <Notice title="How to read this">
        The haze index was fitted on physically simulated fog (Koschmieder model) and reached 82–86% category accuracy on held-out synthetic
        scenes. Accuracy on real footage is unknown until it is tested with labelled data in Vision Lab.
      </Notice>
    </div>
  );
}
