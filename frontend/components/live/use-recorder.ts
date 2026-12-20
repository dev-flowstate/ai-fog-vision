"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { newId, type Recording } from "@/lib/media-store";

const CANDIDATES = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
  "video/mp4;codecs=avc1",
  "video/mp4",
];

export function pickMimeType(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  return CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
}

/** MediaRecorder wrapper; picks the best container the browser supports (WebM on Chromium/Firefox, MP4 on Safari). */
export function useRecorder() {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const start = useCallback((stream: MediaStream) => {
    const mime = pickMimeType();
    if (mime === null) {
      setError("Recording is not supported in this browser (no MediaRecorder).");
      return;
    }
    try {
      const r = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 4_000_000 } : undefined);
      chunks.current = [];
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.start(1000);
      rec.current = r;
      startedAt.current = Date.now();
      setElapsed(0);
      setRecording(true);
      setError(null);
      timer.current = setInterval(() => setElapsed((Date.now() - startedAt.current) / 1000), 250);
    } catch (e) {
      setError(`Could not start recording: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);

  const stop = useCallback(
    (source: Recording["source"]): Promise<Recording | null> =>
      new Promise((resolve) => {
        const r = rec.current;
        if (!r || r.state === "inactive") return resolve(null);
        if (timer.current) clearInterval(timer.current);
        r.onstop = () => {
          const type = r.mimeType || chunks.current[0]?.type || "video/webm";
          resolve({
            id: newId(),
            createdAt: Date.now(),
            blob: new Blob(chunks.current, { type }),
            mimeType: type,
            durationS: (Date.now() - startedAt.current) / 1000,
            source,
          });
          rec.current = null;
          setRecording(false);
        };
        r.stop();
      }),
    [],
  );

  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
    if (rec.current?.state === "recording") rec.current.stop();
  }, []);

  return { recording, elapsed, error, start, stop };
}
