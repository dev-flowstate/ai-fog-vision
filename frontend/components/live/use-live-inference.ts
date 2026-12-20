"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { WS_URL, packFrame, unpackFrame } from "@/lib/api";
import { useThrottledState } from "@/lib/hooks";
import type { AnalysisResult, PipelineOptions } from "@/lib/types";
import { drawOverlays, type OverlayToggles } from "@/components/vision/overlay";

export type ConnState = "idle" | "connecting" | "live" | "reconnecting" | "error";

export interface LiveMetrics {
  fps: number;
  latencyMs: number | null;
  serverMs: number | null;
  networkMs: number | null;
  queueMs: number | null;
  sent: number;
  received: number;
  serverDropped: number;
  timeouts: number;
  frameWidth: number;
}

export interface TrendPoint {
  t: number;
  haze: number;
  clarity: number;
  confidence: number;
  laneL: number | null;
  laneR: number | null;
}

interface ResultHeader {
  type: "result";
  id: number;
  ts: number;
  queue_ms: number;
  server_ms: number;
  stats: { received: number; processed: number; dropped: number };
  result: AnalysisResult;
}

const IN_FLIGHT_TIMEOUT_MS = 3000;
const TREND_LENGTH = 180;

const EMPTY_METRICS: LiveMetrics = {
  fps: 0, latencyMs: null, serverMs: null, networkMs: null, queueMs: null,
  sent: 0, received: 0, serverDropped: 0, timeouts: 0, frameWidth: 0,
};

/**
 * Streams camera frames to /ws/live and paints enhanced results onto a canvas.
 * At most one frame is in flight, so the send rate adapts to real processing speed;
 * the server additionally drops stale frames. Results older than `staleMs` are flagged.
 */
export function useLiveInference({
  videoRef,
  canvasRef,
  active,
  paused,
  options,
  width,
  maxFps,
  jpegQuality,
  staleMs,
  overlays,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  active: boolean;
  paused: boolean;
  options: PipelineOptions;
  width: number;
  maxFps: number;
  jpegQuality: number;
  staleMs: number;
  overlays: OverlayToggles;
}) {
  const [conn, setConn] = useState<ConnState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [result, setResult] = useThrottledState<AnalysisResult | null>(null, 250);
  const [metrics, setMetrics] = useThrottledState<LiveMetrics>(EMPTY_METRICS, 250);
  const [trend, setTrend] = useThrottledState<TrendPoint[]>([], 500);

  // Mutable values read inside the frame loop without re-creating the socket.
  const cfg = useRef({ paused, width, maxFps, jpegQuality, staleMs, overlays, options });
  useEffect(() => {
    cfg.current = { paused, width, maxFps, jpegQuality, staleMs, overlays, options };
  });
  const wsRef = useRef<WebSocket | null>(null);
  const lastEnhanced = useRef<{ blob: Blob; at: number } | null>(null);
  const lastResultRef = useRef<AnalysisResult | null>(null);
  const optionsKey = JSON.stringify(options);

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let raf = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const capture = document.createElement("canvas");
    const cctx = capture.getContext("2d", { alpha: false })!;
    const m = { ...EMPTY_METRICS };
    const resultTimes: number[] = [];
    const trendBuf: TrendPoint[] = [];
    let inFlight = false;
    let inFlightSince = 0;
    let lastSent = 0;
    let lastResultAt = 0;
    let encoding = false;
    let frameId = 0;
    let isStale = false;

    const markStale = (v: boolean) => {
      if (v !== isStale) {
        isStale = v;
        setStale(v);
      }
    };

    const connect = () => {
      setConn(attempts ? "reconnecting" : "connecting");
      const ws = new WebSocket(`${WS_URL}/ws/live`);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onopen = () => {
        attempts = 0;
        setConn("live");
        setError(null);
        inFlight = false;
        ws.send(JSON.stringify({ type: "config", options: cfg.current.options }));
      };

      ws.onmessage = async (ev) => {
        if (typeof ev.data === "string") {
          const msg = JSON.parse(ev.data);
          if (msg.type === "error") {
            setError(msg.message);
            inFlight = false;
          }
          return;
        }
        const { header, payload } = unpackFrame<ResultHeader>(ev.data as ArrayBuffer);
        const now = performance.now();
        inFlight = false;
        lastResultAt = now;
        const latency = now - header.ts;
        const blob = new Blob([payload.slice()], { type: "image/jpeg" });
        lastEnhanced.current = { blob, at: now };
        lastResultRef.current = header.result;

        const canvas = canvasRef.current;
        if (canvas) {
          const bmp = await createImageBitmap(blob);
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          const ctx = canvas.getContext("2d")!;
          ctx.drawImage(bmp, 0, 0);
          drawOverlays(ctx, header.result, bmp.width, bmp.height, cfg.current.overlays);
          bmp.close();
        }

        resultTimes.push(now);
        while (resultTimes.length && now - resultTimes[0] > 2000) resultTimes.shift();
        m.fps = resultTimes.length > 1 ? ((resultTimes.length - 1) * 1000) / (now - resultTimes[0]) : 0;
        m.received += 1;
        m.latencyMs = latency;
        m.serverMs = header.server_ms;
        m.queueMs = header.queue_ms;
        m.networkMs = Math.max(0, latency - header.server_ms);
        m.serverDropped = header.stats.dropped;
        markStale(latency > cfg.current.staleMs);
        setMetrics({ ...m });
        setResult(header.result);

        const v = header.result.visibility;
        trendBuf.push({
          t: Date.now(), haze: v.haze_index, clarity: v.clarity, confidence: v.confidence,
          laneL: header.result.lanes?.left?.confidence ?? null, laneR: header.result.lanes?.right?.confidence ?? null,
        });
        if (trendBuf.length > TREND_LENGTH) trendBuf.shift();
        setTrend([...trendBuf]);
      };

      ws.onclose = (ev) => {
        if (disposed) return;
        wsRef.current = null;
        if (ev.code === 1013) {
          setConn("error");
          setError("Server busy: too many live sessions. Try again shortly.");
          return;
        }
        if (ev.code === 1008) {
          setConn("error");
          setError("The backend rejected this page's origin. Check FRONTEND_URL on the server.");
          return;
        }
        attempts += 1;
        setConn("reconnecting");
        setError("Connection to the inference server lost. Reconnecting…");
        retry = setTimeout(connect, Math.min(8000, 500 * 2 ** attempts));
      };
      ws.onerror = () => setError(`Cannot reach ${WS_URL}/ws/live`);
    };

    const loop = () => {
      raf = requestAnimationFrame(loop);
      const now = performance.now();
      const c = cfg.current;
      if (lastResultAt && now - lastResultAt > c.staleMs && !c.paused) markStale(true);
      const ws = wsRef.current;
      const video = videoRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || c.paused || encoding) return;
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      if (inFlight) {
        if (now - inFlightSince < IN_FLIGHT_TIMEOUT_MS) return;
        m.timeouts += 1; // no reply in time: allow a fresh frame rather than waiting forever
      }
      if (now - lastSent < 1000 / c.maxFps) return;

      const w = Math.min(c.width, video.videoWidth);
      const h = Math.round((w * video.videoHeight) / video.videoWidth / 2) * 2;
      if (capture.width !== w || capture.height !== h) {
        capture.width = w;
        capture.height = h;
      }
      cctx.drawImage(video, 0, 0, w, h);
      const ts = performance.now();
      encoding = true;
      inFlight = true;
      inFlightSince = now;
      lastSent = now;
      capture.toBlob(
        async (blob) => {
          encoding = false;
          if (!blob || ws.readyState !== WebSocket.OPEN) {
            inFlight = false;
            return;
          }
          frameId += 1;
          ws.send(packFrame({ id: frameId, ts }, await blob.arrayBuffer()));
          m.sent += 1;
          m.frameWidth = w;
        },
        "image/jpeg",
        c.jpegQuality,
      );
    };

    connect();
    raf = requestAnimationFrame(loop);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      if (retry) clearTimeout(retry);
      wsRef.current?.close();
      wsRef.current = null;
      setConn("idle");
      setStale(false);
    };
  }, [active, canvasRef, videoRef, setMetrics, setResult, setTrend]);

  // Push option changes to the server without reconnecting.
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "config", options: JSON.parse(optionsKey) }));
  }, [optionsKey]);

  return {
    conn,
    error,
    stale,
    result,
    metrics,
    trend,
    /** Latest enhanced frame if it is fresh enough to be called "current". */
    freshEnhanced: (maxAgeMs: number) => {
      const e = lastEnhanced.current;
      return e && performance.now() - e.at <= maxAgeMs ? e.blob : null;
    },
    latestResult: () => lastResultRef.current,
  };
}
