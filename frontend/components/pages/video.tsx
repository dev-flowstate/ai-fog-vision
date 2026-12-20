"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { Button, Empty, FogBadge, KeyValue, Meter, Notice, PageHeader, Panel, Stat } from "@/components/ui";
import { Dropzone } from "@/components/vision/dropzone";
import { OptionsPanel } from "@/components/vision/options-panel";
import { TrendChart } from "@/components/vision/trend-chart";
import { SyncPlayer } from "@/components/video/sync-player";
import { ApiError, WS_URL, absolute, api, uploadWithProgress } from "@/lib/api";
import { FOG_META, FOG_ORDER, LANE_STATUS_META, bytes, duration, num, objectSummary, timeOfDay } from "@/lib/format";
import { getRecording } from "@/lib/media-store";
import { pipelineOptions, useSettings } from "@/lib/settings";
import type { FrameRecord, JobSnapshot, LaneStatus, VideoInfo, VideoSummary } from "@/lib/types";

const EXT = [".mp4", ".mov", ".webm", ".avi", ".m4v", ".mkv"];
const TERMINAL = ["completed", "failed", "cancelled", "not_found"];

interface VideoResult {
  job: JobSnapshot;
  summary: VideoSummary;
  files: { enhanced: string; original: string; frames: string; summary: string };
  expires_at: string;
}

export function VideoPage() {
  const settings = useSettings();
  const params = useSearchParams();
  const [file, setFile] = useState<File | null>(null);
  const [upload, setUpload] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState<VideoInfo | null>(null);
  const [job, setJob] = useState<JobSnapshot | null>(null);
  const [result, setResult] = useState<VideoResult | null>(null);
  const [frames, setFrames] = useState<FrameRecord[]>([]);
  const [playhead, setPlayhead] = useState<{ t: number; d: number }>({ t: 0, d: 0 });
  const [seekReq, setSeekReq] = useState<{ t: number; nonce: number } | null>(null);
  const abort = useRef<AbortController | null>(null);

  // Prefill from a live-camera recording (kept in IndexedDB until now).
  const recordingId = params.get("recording");
  useEffect(() => {
    if (!recordingId) return;
    getRecording(recordingId).then((rec) => {
      if (rec) setFile(new File([rec.blob], `recording-${rec.id}.${rec.mimeType.includes("mp4") ? "mp4" : "webm"}`, { type: rec.mimeType }));
    });
  }, [recordingId]);

  const loadResult = useCallback(async (id: string) => {
    const res = await api<VideoResult>(`/api/jobs/${id}/result`);
    setResult(res);
    setFrames(await api<FrameRecord[]>(res.files.frames));
  }, []);

  // Job progress over WebSocket, with polling as a fallback.
  const jobId = job?.id;
  useEffect(() => {
    if (!jobId) return;
    let done = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    const onSnap = (snap: JobSnapshot) => {
      setJob(snap);
      if (TERMINAL.includes(snap.status) && !done) {
        done = true;
        if (poll) clearInterval(poll);
        if (snap.status === "completed") loadResult(snap.id).catch((e) => setError(String(e)));
        if (snap.status === "failed") setError(snap.error ?? "Processing failed");
      }
    };
    const startPolling = () => {
      if (poll || done) return;
      poll = setInterval(() => api<JobSnapshot>(`/api/jobs/${jobId}`).then(onSnap).catch(() => undefined), 800);
    };
    const ws = new WebSocket(`${WS_URL}/ws/jobs/${jobId}`);
    ws.onmessage = (e) => onSnap(JSON.parse(e.data));
    ws.onerror = startPolling;
    ws.onclose = () => !done && startPolling();
    return () => {
      done = true;
      ws.close();
      if (poll) clearInterval(poll);
    };
  }, [jobId, loadResult]);

  const reset = () => {
    setFile(null);
    setJob(null);
    setResult(null);
    setFrames([]);
    setInput(null);
    setError(null);
    setUpload(null);
  };

  const start = async () => {
    if (!file) return;
    setError(null);
    setResult(null);
    setFrames([]);
    abort.current = new AbortController();
    const form = new FormData();
    form.append("file", file);
    form.append("options", JSON.stringify(pipelineOptions(settings)));
    form.append("save_history", String(settings.saveHistory));
    try {
      setUpload(0);
      const res = await uploadWithProgress<{ job_id: string; status: JobSnapshot["status"]; input: VideoInfo }>(
        "/api/analyze/video",
        form,
        setUpload,
        abort.current.signal,
      );
      setInput(res.input);
      setJob({ id: res.job_id, kind: "video", status: res.status, stage: "queued", total_frames: null, processed_frames: 0, progress: null, fps: null, elapsed_s: 0, eta_s: null, error: null, params: {} });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setUpload(null);
    }
  };

  const cancel = async () => {
    if (upload != null) abort.current?.abort();
    if (job && !TERMINAL.includes(job.status)) {
      await api(`/api/jobs/${job.id}`, { method: "DELETE" }).catch(() => undefined);
      setJob({ ...job, status: "cancelled", stage: "cancelled" });
    }
  };

  const onTime = useCallback((t: number, d: number) => setPlayhead({ t, d }), []);
  const processing = upload != null || (job != null && !TERMINAL.includes(job.status));
  const s = result?.summary;
  const dl = (path: string) => `${absolute(path)}?download=1`;

  return (
    <div className="space-y-6">
      <PageHeader index="04" title="Video analysis">
        Frames are decoded with FFmpeg, processed one by one, and re-encoded with the original audio. Progress, speed and remaining time
        are measured live.
      </PageHeader>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          <Panel title="input.video" meta={file ? bytes(file.size) : "empty"}>
            {!file ? (
              <Dropzone accept="video/mp4,video/quicktime,video/webm,video/x-msvideo,.avi,.mkv,.m4v" extensions={EXT} maxMb={200} onFiles={([f]) => { reset(); setFile(f); }}>
                Drop an MP4, MOV, WEBM or AVI video
              </Dropzone>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1 truncate font-mono text-sm">{file.name}</span>
                {!processing && !result && (
                  <Button variant="primary" onClick={start}>
                    Process video
                  </Button>
                )}
                {processing && (
                  <Button variant="danger" icon={<X className="size-4" />} onClick={cancel}>
                    Cancel
                  </Button>
                )}
                {!processing && (
                  <Button icon={<X className="size-4" />} onClick={reset}>
                    Remove
                  </Button>
                )}
              </div>
            )}
            {input && (
              <p className="mt-3 font-mono text-xs text-muted">
                {input.format} · {input.codec} · {input.width}×{input.height} · {input.fps} fps · {duration(input.duration_s)} · audio {input.has_audio ? "yes" : "no"}
              </p>
            )}
          </Panel>

          {error && <Notice tone="danger" title="Video processing">{error}</Notice>}

          {upload != null && (
            <Panel title="upload" meta={`${Math.round(upload * 100)}%`} tone="ink">
              <Meter value={upload} segments={40} label="Upload progress" />
            </Panel>
          )}

          {job && (
            <Panel title={`job_${job.id.slice(0, 8)}`} meta={job.status.toUpperCase()} tone={job.status === "failed" ? "ink" : "blue"}>
              <Meter value={job.progress ?? (job.status === "completed" ? 1 : 0)} segments={40} label="Processing progress" />
              <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
                <Stat label="Status" value={job.stage} />
                <Stat label="Frames" value={`${job.processed_frames}/${job.total_frames ?? "?"}`} />
                <Stat label="Speed" value={job.fps ? `${job.fps.toFixed(1)} fps` : "—"} />
                <Stat label="Elapsed" value={duration(job.elapsed_s)} />
                <Stat label="Remaining" value={job.status === "processing" ? duration(job.eta_s) : "—"} />
                <Stat label="Progress" value={job.progress != null ? `${Math.round(job.progress * 100)}%` : "—"} />
              </div>
            </Panel>
          )}

          {result && s ? (
            <>
              <SyncPlayer
                originalSrc={absolute(result.files.original)}
                enhancedSrc={absolute(result.files.enhanced)}
                fps={s.output.fps}
                aspect={`${s.output.width} / ${s.output.height}`}
                onTime={onTime}
                seekRequest={seekReq}
              />
              <Panel title="frames.json" meta={`${frames.length} frames · click to seek`} tone="plain">
                <TrendChart
                  ariaLabel="Haze index and lane confidence per frame"
                  fogBands
                  playhead={playhead.d ? playhead.t / playhead.d : null}
                  onSeek={(f) => setSeekReq({ t: f * (playhead.d || s.output.duration_s || 0), nonce: Date.now() })}
                  series={[
                    { label: "Haze index", color: "#0b0b0b", values: frames.map((f) => f.haze) },
                    { label: "Left lane conf.", color: "#2340ff", values: frames.map((f) => (f.lane_l == null ? null : f.lane_l * 100)) },
                    { label: "Right lane conf.", color: "#e2580c", values: frames.map((f) => (f.lane_r == null ? null : f.lane_r * 100)), dashed: true },
                  ]}
                />
              </Panel>
              <div className="grid gap-4 md:grid-cols-2">
                <Panel title="summary.json" meta={`expires ${timeOfDay(result.expires_at)}`}>
                  <div className="grid grid-cols-2 gap-4">
                    <Stat label="Frames" value={s.output.frames} hint={`${s.output.width}×${s.output.height} @ ${s.output.fps} fps`} />
                    <Stat label="Processing time" value={duration(s.processing_s)} />
                    <Stat label="Average speed" value={`${num(s.avg_fps)} fps`} hint={s.realtime_factor ? `${s.realtime_factor.toFixed(2)}× real time` : undefined} />
                    <Stat label="Audio" value={s.audio_preserved == null ? "no track" : s.audio_preserved ? "preserved" : "lost"} />
                  </div>
                  <div className="mt-4">
                    <KeyValue
                      rows={[
                        ["Dominant fog", <FogBadge key="f" category={s.dominant_fog} />],
                        ["Low-light frames", s.low_light_frames == null ? "—" : `${s.low_light_frames}/${s.output.frames} (fog estimate less reliable)`],
                        ["Max objects/frame", objectSummary(s.max_objects_in_frame)],
                        ...Object.entries(s.stage_ms_avg).map(([k, v]) => [`${k} avg`, `${v.toFixed(1)} ms`] as [string, string]),
                      ]}
                    />
                  </div>
                </Panel>
                <Panel title="distribution" tone="plain">
                  <div className="label mb-2 text-muted">Fog category by frame</div>
                  <div className="flex h-6 border border-ink">
                    {FOG_ORDER.map((c) => {
                      const n = s.fog_distribution[c] ?? 0;
                      return n ? <div key={c} title={`${FOG_META[c].label}: ${n}`} style={{ width: `${(n / s.output.frames) * 100}%`, background: FOG_META[c].color }} /> : null;
                    })}
                  </div>
                  <div className="label mb-2 mt-5 text-muted">Lane status by frame</div>
                  <ul className="space-y-1.5">
                    {Object.entries(s.lane_status_distribution).map(([k, n]) => (
                      <li key={k} className="flex items-center gap-3">
                        <span className="label w-28">{LANE_STATUS_META[k as LaneStatus]?.label ?? k}</span>
                        <div className="h-3 flex-1 border border-ink/30">
                          <div className="h-full" style={{ width: `${(n / s.output.frames) * 100}%`, background: LANE_STATUS_META[k as LaneStatus]?.color }} />
                        </div>
                        <span className="label tabular w-10 text-right">{n}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-5 flex flex-wrap gap-2">
                    {[
                      ["Enhanced MP4", result.files.enhanced],
                      ["Original (scaled) MP4", result.files.original],
                      ["Frames JSON", result.files.frames],
                    ].map(([label, path]) => (
                      <a key={label} href={dl(path)} className="label inline-flex h-9 items-center gap-2 border border-ink bg-panel px-3 brut-shadow brut-press">
                        <Download className="size-4" /> {label}
                      </a>
                    ))}
                  </div>
                </Panel>
              </div>
            </>
          ) : (
            !job && <Empty>Processed videos appear here</Empty>
          )}
        </div>
        <div className="space-y-4">
          <OptionsPanel showOverlays />
          <Notice title="Processing speed">
            Speed depends on the server hardware. On a CPU-only server expect slower than real time; the measured FPS is shown while
            processing.
          </Notice>
        </div>
      </div>
    </div>
  );
}
