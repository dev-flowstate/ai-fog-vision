"use client";

import { Panel, RangeField, SelectField, Toggle } from "@/components/ui";
import { updateSettings, useSettings } from "@/lib/settings";
import type { PipelineOptions } from "@/lib/types";

/** Processing options, persisted in settings and shared by every input method. */
export function OptionsPanel({ showOverlays = false, title = "pipeline.cfg" }: { showOverlays?: boolean; title?: string }) {
  const s = useSettings();
  const p = s.processing;
  const set = (patch: Partial<PipelineOptions>) => updateSettings((cur) => ({ ...cur, processing: { ...cur.processing, ...patch } }));
  return (
    <Panel title={title} tone="plain">
      <div className="divide-y divide-hair">
        <Toggle label="Fog removal" description="Dark Channel Prior dehazing" checked={p.dehaze} onChange={(v) => set({ dehaze: v })} />
        <RangeField label="Strength" value={p.dehaze_strength} min={0.3} max={1} step={0.05} disabled={!p.dehaze} onChange={(v) => set({ dehaze_strength: v })} />
        <Toggle label="Auto strength" description="Scale by measured haze so clear scenes stay untouched" checked={p.auto_strength} disabled={!p.dehaze} onChange={(v) => set({ auto_strength: v })} />
        <Toggle label="Lane detection" checked={p.lanes} onChange={(v) => set({ lanes: v })} />
        <SelectField
          label="Detect lanes on"
          value={p.lanes_on}
          disabled={!p.lanes}
          onChange={(v) => set({ lanes_on: v })}
          options={[
            { value: "auto", label: "Auto (original frame at night)" },
            { value: "enhanced", label: "Enhanced frame" },
            { value: "original", label: "Original frame" },
          ]}
        />
        <Toggle label="Object detection" description="YOLO11n, road classes" checked={p.objects} onChange={(v) => set({ objects: v })} />
        <SelectField
          label="Detect objects on"
          value={p.detect_on}
          disabled={!p.objects}
          onChange={(v) => set({ detect_on: v })}
          options={[
            { value: "enhanced", label: "Enhanced frame" },
            { value: "original", label: "Original frame" },
          ]}
        />
        <RangeField label="Detection confidence" value={p.detection_confidence} min={0.1} max={0.9} step={0.05} disabled={!p.objects} onChange={(v) => set({ detection_confidence: v })} />
        <Toggle label="Smog model (Roboflow)" description="Needs ROBOFLOW_API_KEY on the server" checked={p.smog} onChange={(v) => set({ smog: v })} />
        {showOverlays && <Toggle label="Burn overlays into video" checked={p.overlays} onChange={(v) => set({ overlays: v })} />}
      </div>
    </Panel>
  );
}
