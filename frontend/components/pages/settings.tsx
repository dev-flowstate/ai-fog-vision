"use client";

import { useStatus } from "@/components/shell/status-context";
import { Button, KeyValue, Notice, PageHeader, Panel, RangeField, SelectField, Toggle } from "@/components/ui";
import { OptionsPanel } from "@/components/vision/options-panel";
import { BACKEND_URL, WS_URL } from "@/lib/api";
import { duration } from "@/lib/format";
import { resetSettings, updateSettings, useSettings } from "@/lib/settings";

export function SettingsPage() {
  const s = useSettings();
  const { system, models, online, error } = useStatus();
  const setLive = (patch: Partial<typeof s.live>) => updateSettings((cur) => ({ ...cur, live: { ...cur.live, ...patch } }));

  return (
    <div className="space-y-6">
      <PageHeader index="09" title="Settings" actions={<Button variant="danger" size="sm" onClick={() => confirm("Reset all settings to defaults?") && resetSettings()}>Reset to defaults</Button>}>
        Saved in this browser only. Processing options apply to images, videos, the live camera and Vision Lab runs.
      </PageHeader>

      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        <OptionsPanel showOverlays title="processing.cfg" />

        <div className="space-y-4">
          <Panel title="live_stream.cfg" tone="plain">
            <SelectField
              label="Frame width sent to server"
              value={s.live.width}
              onChange={(v) => setLive({ width: v })}
              options={[
                { value: 320, label: "320 px (fastest)" },
                { value: 480, label: "480 px" },
                { value: 640, label: "640 px (default)" },
                { value: 960, label: "960 px" },
                { value: 1280, label: "1280 px (slowest)" },
              ]}
            />
            <RangeField label="Max frame rate" value={s.live.maxFps} min={1} max={30} step={1} format={(v) => `${v} fps`} onChange={(v) => setLive({ maxFps: v })} />
            <RangeField label="JPEG quality" value={s.live.jpegQuality} min={0.4} max={0.95} step={0.05} onChange={(v) => setLive({ jpegQuality: v })} />
            <RangeField label="Stale threshold" value={s.live.staleMs} min={300} max={5000} step={100} format={(v) => `${v} ms`} onChange={(v) => setLive({ staleMs: v })} />
            <p className="text-xs text-muted">The enhanced view is marked “not live” when a result is older than the stale threshold.</p>
          </Panel>
          <Panel title="privacy.cfg" tone="plain">
            <Toggle
              label="Save analyses to history"
              description="Stores metadata only (category, lane status, counts, timing) — never images or frames."
              checked={s.saveHistory}
              onChange={(v) => updateSettings((cur) => ({ ...cur, saveHistory: v }))}
            />
            <p className="mt-2 text-xs text-muted">
              Uploaded files and results are deleted from the server automatically after {system?.limits.storage_ttl_minutes ?? "—"} minutes. Camera captures and
              recordings stay in this browser until you delete them or send them for analysis.
            </p>
          </Panel>
          <Panel title="vision_lab.key" tone="plain">
            <label className="block">
              <span className="label">Admin token</span>
              <input
                type="password"
                autoComplete="off"
                value={s.adminToken}
                onChange={(e) => updateSettings((cur) => ({ ...cur, adminToken: e.target.value }))}
                className="mt-1.5 h-9 w-full border border-ink bg-panel px-2 font-mono text-sm"
              />
            </label>
            <p className="mt-2 text-xs text-muted">Only needed when the server sets ADMIN_TOKEN. Stored in this browser&apos;s local storage.</p>
          </Panel>
        </div>

        <div className="space-y-4">
          <Panel title="connection" meta={online ? "online" : "offline"}>
            {!online && <Notice tone="danger">{error ?? "Backend unreachable"}</Notice>}
            <KeyValue
              rows={[
                ["API", BACKEND_URL],
                ["WebSocket", WS_URL],
                ["Role", system?.role ?? "—"],
                ["Environment", system?.environment ?? "—"],
                ["Engine", system?.inference.kind ?? "—"],
                ["Device", system?.inference.device ?? "—"],
                ["Requested", system?.inference.requested_device ?? "—"],
                ["ORT providers", system?.hardware?.onnxruntime_providers.join(", ") ?? "—"],
                ["CUDA", system?.hardware ? (system.hardware.cuda_available ? "available" : "not available") : "—"],
                ["Uptime", duration(system?.runtime.uptime_s)],
              ]}
            />
            {system?.inference.provider_warning && <p className="mt-2 text-xs text-danger">{system.inference.provider_warning}</p>}
          </Panel>
          <Panel title="limits" tone="plain">
            <KeyValue
              rows={[
                ["Max image", `${system?.limits.max_image_mb ?? "—"} MB`],
                ["Max video", `${system?.limits.max_video_mb ?? "—"} MB · ${system?.limits.max_video_seconds ?? "—"} s`],
                ["Video processing size", `${system?.limits.video_max_side ?? "—"} px long side`],
                ["Pipeline version", models?.pipeline_version.hash ?? "—"],
              ]}
            />
          </Panel>
        </div>
      </div>
    </div>
  );
}
