"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type CameraState = "idle" | "requesting" | "active" | "error" | "ended";

function describe(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Camera permission was denied. Allow camera access for this site in your browser settings, then try again.";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return "No camera was found. Connect a camera (or pick another one) and try again.";
    case "NotReadableError":
    case "TrackStartError":
      return "The camera is in use by another application or could not be started.";
    case "SecurityError":
      return "Camera access is blocked: this page must be served over HTTPS (or from localhost).";
    case "AbortError":
      return "Starting the camera was interrupted. Try again.";
    default:
      return `Could not start the camera${err instanceof Error && err.message ? `: ${err.message}` : "."}`;
  }
}

/** Browser camera via getUserMedia. Permission is only requested from an explicit start() call. */
export function useCamera() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [state, setState] = useState<CameraState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [resolution, setResolution] = useState<{ width: number; height: number } | null>(null);

  const release = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setStream(null);
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const stop = useCallback(() => {
    release();
    setState("idle");
    setError(null);
  }, [release]);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const all = await navigator.mediaDevices.enumerateDevices();
    setDevices(all.filter((d) => d.kind === "videoinput"));
  }, []);

  const start = useCallback(
    async (opts: { deviceId?: string; facing?: "environment" | "user" } = {}) => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setState("error");
        setError("Camera access needs a secure page (HTTPS or localhost) and a browser with camera support.");
        return;
      }
      release();
      setState("requesting");
      setError(null);
      const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
      const video: MediaTrackConstraints = opts.deviceId
        ? { deviceId: { exact: opts.deviceId }, ...size }
        : { facingMode: { ideal: opts.facing ?? facing }, ...size };
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video, audio: false });
        streamRef.current = s;
        setStream(s);
        const track = s.getVideoTracks()[0];
        track.addEventListener("ended", () => {
          if (streamRef.current === s) {
            setState("ended");
            setError("The camera was disconnected or stopped by the system.");
          }
        });
        const settings = track.getSettings();
        setDeviceId(settings.deviceId ?? null);
        setResolution(settings.width && settings.height ? { width: settings.width, height: settings.height } : null);
        if (opts.facing) setFacing(opts.facing);
        const el = videoRef.current;
        if (el) {
          el.srcObject = s;
          await el.play().catch(() => undefined);
        }
        setState("active");
        await refreshDevices();
      } catch (e) {
        release();
        setState("error");
        setError(describe(e));
      }
    },
    [facing, refreshDevices, release],
  );

  /** Cycle through cameras; on phones without labelled devices, flip front/back. */
  const switchCamera = useCallback(() => {
    if (devices.length > 1) {
      const i = devices.findIndex((d) => d.deviceId === deviceId);
      start({ deviceId: devices[(i + 1) % devices.length].deviceId });
    } else {
      start({ facing: facing === "environment" ? "user" : "environment" });
    }
  }, [devices, deviceId, facing, start]);

  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    md.addEventListener("devicechange", refreshDevices);
    return () => md.removeEventListener("devicechange", refreshDevices);
  }, [refreshDevices]);

  useEffect(() => () => streamRef.current?.getTracks().forEach((t) => t.stop()), []);

  return { videoRef, stream, state, error, devices, deviceId, facing, resolution, start, stop, switchCamera };
}
