"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { Camera, CameraOff, Circle, Download, Maximize2, Pause, Play, RefreshCw, Square, X } from "lucide-react";
import { Badge, Button, Crosshairs, Notice, Segmented, Toggle, cx } from "@/components/ui";
import { ALL_OVERLAYS, RoiSvg, type OverlayToggles } from "@/components/vision/overlay";
import { FOG_META, LANE_STATUS_META, SAFETY_NOTICE, bytes, ms, num } from "@/lib/format";
import { newId, saveCapture, saveRecording, type Recording } from "@/lib/media-store";
import { pipelineOptions, useSettings } from "@/lib/settings";
import type { PipelineOptions } from "@/lib/types";
import { useCamera } from "./use-camera";
import { useLiveInference, type ConnState, type LiveMetrics, type TrendPoint } from "./use-live-inference";
import { useRecorder } from "./use-recorder";
import type { AnalysisResult } from "@/lib/types";

type ViewMode = "split" | "enhanced" | "original";

export interface LiveRenderProps {
  result: AnalysisResult | null;
  metrics: LiveMetrics;
  trend: TrendPoint[];
  conn: ConnState;
  stale: boolean;
}

const CONN_LABEL: Record<ConnState, string> = {
  idle: "Offline",
  connecting: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
  error: "Error",
};

/**
 * Live camera core shared by the Live, Lane and Visibility pages.
 * `renderPanels` draws the page-specific side panels from the latest live result.
 */
export function LiveView({
  optionOverrides,
  defaultMode = "split",
  showRoi = false,
  renderPanels,
}: {
  optionOverrides?: Partial<PipelineOptions>;
  defaultMode?: ViewMode;
  showRoi?: boolean;
  renderPanels: (p: LiveRenderProps) => ReactNode;
}) {
  const settings = useSettings();
  const cam = useCamera();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(false);
  const [mode, setMode] = useState<ViewMode>(defaultMode);
  const [overlays, setOverlays] = useState<OverlayToggles>(ALL_OVERLAYS);
  const [drive, setDrive] = useState(false);
  const [recordSource, setRecordSource] = useState<Recording["source"]>("camera");
  const [toast, setToast] = useState<ReactNode>(null);
  const [lastRecording, setLastRecording] = useState<Recording | null>(null);
  const recorder = useRecorder();
  const active = cam.state === "active";

  const options = pipelineOptions(settings, { smog: false, ...optionOverrides });
  const live = useLiveInference({
    videoRef: cam.videoRef,
    canvasRef,
    active,
    paused,
    options,
    width: settings.live.width,
    maxFps: settings.live.maxFps,
    jpegQuality: settings.live.jpegQuality,
    staleMs: settings.live.staleMs,
    overlays,
  });

  const flash = (node: ReactNode) => {
    setToast(node);
    setTimeout(() => setToast(null), 5000);
  };

  const capture = async () => {
    const video = cam.videoRef.current;
    if (!video || !video.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext("2d")!.drawImage(video, 0, 0);
    const original = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
    if (!original) return;
    // Only keep the enhanced frame if it is genuinely current (never a stale one).
    const enhanced = paused ? null : live.freshEnhanced(settings.live.staleMs);
    await saveCapture({ id: newId(), createdAt: Date.now(), original, enhanced, width: c.width, height: c.height });
    flash(
      <>
        Frame captured{enhanced ? " (original + enhanced)" : " (original only — enhanced frame was not current)"}.{" "}
        <Link className="underline" href="/image">
          Open in Image Analysis
        </Link>
      </>,
    );
  };

  const toggleRecording = async () => {
    if (recorder.recording) {
      const rec = await recorder.stop(recordSource);
      if (rec) {
        await saveRecording(rec);
        setLastRecording(rec);
      }
      return;
    }
    const stream = recordSource === "camera" ? cam.stream : canvasRef.current?.captureStream(settings.live.maxFps) ?? null;
    if (stream) recorder.start(stream);
  };

  const downloadRecording = (rec: Recording) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(rec.blob);
    a.download = `fogvision-recording-${new Date(rec.createdAt).toISOString().replace(/[:.]/g, "-")}.${rec.mimeType.includes("mp4") ? "mp4" : "webm"}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  const r = live.result;
  const m = live.metrics;
  const notLive = !active || paused || live.stale || live.conn !== "live";
  const enhancedState = !active ? null : paused ? "PAUSED — NOT LIVE" : live.conn !== "live" ? CONN_LABEL[live.conn].toUpperCase() : live.stale ? "STALE — NOT LIVE" : null;

  const viewport = (kind: "original" | "enhanced") => {
    const isEnh = kind === "enhanced";
    const hidden = (mode === "enhanced" && !isEnh) || (mode === "original" && isEnh);
    return (
      <div
        className={cx(
          "relative overflow-hidden bg-viewport",
          hidden && "hidden",
          isEnh && drive && "fixed inset-0 z-50 grid place-items-center",
        )}
        style={drive && isEnh ? undefined : { aspectRatio: cam.resolution ? `${cam.resolution.width} / ${cam.resolution.height}` : "16 / 9" }}
      >
        {isEnh ? (
          <canvas
            ref={canvasRef}
            aria-label="Enhanced camera feed"
            className={cx("size-full object-contain transition-opacity", notLive && active && "opacity-40")}
          />
        ) : (
          <video ref={cam.videoRef} muted playsInline aria-label="Original camera feed" className="size-full object-contain" />
        )}
        {!isEnh && showRoi && active && (
          <RoiSvg
            horizon={settings.calibration.horizon}
            bottom={settings.calibration.bottom}
            topWidth={settings.calibration.top_width}
            bottomWidth={settings.calibration.bottom_width}
            centerX={settings.calibration.center_x}
          />
        )}
        <Crosshairs />
        <span className="label absolute left-2 top-2 bg-ink/85 px-2 py-1 text-white">
          {isEnh ? "AI enhanced" : "Original"} {isEnh && m.latencyMs != null && active ? `· delay ${Math.round(m.latencyMs)} ms` : isEnh ? "" : "· live"}
        </span>
        {isEnh && enhancedState && (
          <span className="label absolute inset-x-0 top-1/2 mx-auto w-fit -translate-y-1/2 border border-ink bg-lime px-3 py-2 text-ink" role="status">
            {enhancedState}
          </span>
        )}
        {!active && (
          <div className="absolute inset-0 grid place-items-center p-6 text-center">
            <p className="label max-w-xs text-white/70">{isEnh ? "Enhanced feed appears here" : "Camera is off"}</p>
          </div>
        )}
        {isEnh && drive && (
          <>
            <div className="absolute left-4 top-4 flex flex-wrap gap-2">
              {r && (
                <Badge color={FOG_META[r.visibility.category].color} text={FOG_META[r.visibility.category].text} className="text-base">
                  {r.visibility.label}
                </Badge>
              )}
              {r?.lanes && <Badge color={LANE_STATUS_META[r.lanes.status].color}>{LANE_STATUS_META[r.lanes.status].label}</Badge>}
            </div>
            <button type="button" onClick={() => setDrive(false)} className="label absolute right-4 top-4 flex items-center gap-2 border border-white bg-ink px-3 py-2 text-white">
              <X className="size-4" /> Exit drive view
            </button>
            <p className="absolute inset-x-4 bottom-4 text-center text-xs text-white/80">
              Set up before driving. Do not interact with the screen while moving. {SAFETY_NOTICE}
            </p>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="flex flex-wrap items-center gap-2 border border-ink bg-panel p-2">
        {!active ? (
          <Button variant="primary" icon={<Camera className="size-4" />} loading={cam.state === "requesting"} onClick={() => cam.start()}>
            Activate camera
          </Button>
        ) : (
          <Button variant="danger" icon={<CameraOff className="size-4" />} onClick={() => { if (recorder.recording) toggleRecording(); cam.stop(); setPaused(false); }}>
            Stop camera
          </Button>
        )}
        <Button icon={paused ? <Play className="size-4" /> : <Pause className="size-4" />} disabled={!active} onClick={() => setPaused((p) => !p)}>
          {paused ? "Resume" : "Pause"} processing
        </Button>
        <Button icon={<RefreshCw className="size-4" />} disabled={!active} onClick={cam.switchCamera} title="Switch camera">
          Switch
        </Button>
        {cam.devices.length > 1 && (
          <select
            aria-label="Camera device"
            className="h-10 max-w-48 border border-ink bg-panel px-2 font-mono text-xs"
            value={cam.deviceId ?? ""}
            onChange={(e) => cam.start({ deviceId: e.target.value })}
          >
            {cam.devices.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Camera ${i + 1}`}
              </option>
            ))}
          </select>
        )}
        <Button icon={<Circle className="size-4 fill-current" />} disabled={!active} onClick={capture}>
          Capture
        </Button>
        <Button
          variant={recorder.recording ? "danger" : "secondary"}
          icon={recorder.recording ? <Square className="size-4 fill-current" /> : <Circle className="size-4 text-danger fill-current" />}
          disabled={!active}
          onClick={toggleRecording}
        >
          {recorder.recording ? `Stop ${recorder.elapsed.toFixed(1)}s` : "Record"}
        </Button>
        <select
          aria-label="Recording source"
          className="h-10 border border-ink bg-panel px-2 font-mono text-xs"
          value={recordSource}
          disabled={recorder.recording}
          onChange={(e) => setRecordSource(e.target.value as Recording["source"])}
        >
          <option value="camera">Record: camera</option>
          <option value="enhanced">Record: enhanced view</option>
        </select>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Segmented
            label="View mode"
            value={mode}
            onChange={setMode}
            options={[
              { value: "split", label: "Split" },
              { value: "enhanced", label: "Enhanced" },
              { value: "original", label: "Original" },
            ]}
          />
          <Button size="sm" icon={<Maximize2 className="size-4" />} disabled={!active} onClick={() => { setMode((v) => (v === "original" ? "split" : v)); setDrive(true); }}>
            Drive view
          </Button>
        </div>
      </div>

      {cam.error && <Notice tone="danger" title={cam.state === "ended" ? "Camera disconnected" : "Camera unavailable"}>{cam.error}</Notice>}
      {live.error && active && <Notice tone="warn" title="Inference connection">{live.error}</Notice>}
      {recorder.error && <Notice tone="warn">{recorder.error}</Notice>}
      {toast && <Notice tone="ok">{toast}</Notice>}

      {/* Viewports */}
      <div className={cx("grid gap-px border border-ink bg-ink", mode === "split" && "lg:grid-cols-2")}>
        {viewport("original")}
        {viewport("enhanced")}
      </div>

      {/* Telemetry strip */}
      <div className="grid grid-cols-2 border border-ink bg-panel sm:grid-cols-4 xl:grid-cols-8">
        {[
          ["Link", <span key="l" className="flex items-center gap-1.5"><span className={cx("size-2", live.conn === "live" ? "bg-ok" : live.conn === "idle" ? "bg-muted" : "bg-warn")} />{CONN_LABEL[live.conn]}</span>],
          ["Proc FPS", active ? num(m.fps, 1) : "—"],
          ["End-to-end", active ? ms(m.latencyMs) : "—"],
          ["Server", active ? ms(m.serverMs) : "—"],
          ["Network", active ? ms(m.networkMs) : "—"],
          ["Dropped", active ? `${m.serverDropped} srv · ${m.timeouts} t/o` : "—"],
          ["Frame", active && m.frameWidth ? `${m.frameWidth}px` : "—"],
          ["Sent / recv", active ? `${m.sent} / ${m.received}` : "—"],
        ].map(([k, v]) => (
          <div key={k as string} className="border-b border-r border-ink/15 px-3 py-2">
            <div className="label text-muted">{k}</div>
            <div className="font-mono text-sm tabular" data-testid={`tele-${String(k).toLowerCase().replace(/[^a-z]+/g, "-")}`}>{v}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-6 border border-ink bg-panel px-3">
        <Toggle label="Lane overlay" checked={overlays.lanes} onChange={(v) => setOverlays((o) => ({ ...o, lanes: v }))} />
        <Toggle label="Object boxes" checked={overlays.objects} onChange={(v) => setOverlays((o) => ({ ...o, objects: v }))} />
        <span className="label text-muted">Adaptive rate: one frame in flight, stale frames dropped server-side</span>
      </div>

      {renderPanels({ result: r, metrics: m, trend: live.trend, conn: live.conn, stale: live.stale })}

      {lastRecording && (
        <div className="flex flex-wrap items-center gap-3 border border-ink bg-panel p-3">
          <span className="label">Recording saved in this browser</span>
          <span className="font-mono text-xs text-muted">
            {lastRecording.durationS.toFixed(1)}s · {bytes(lastRecording.blob.size)} · {lastRecording.mimeType.split(";")[0]} · {lastRecording.source}
          </span>
          <div className="ml-auto flex gap-2">
            <Button size="sm" icon={<Download className="size-4" />} onClick={() => downloadRecording(lastRecording)}>
              Download
            </Button>
            <Link href={`/video?recording=${lastRecording.id}`} className="label inline-flex h-8 items-center border border-ink bg-blue px-3 text-white brut-shadow brut-press">
              Process in Video Analysis
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
