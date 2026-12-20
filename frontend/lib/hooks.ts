"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";

/**
 * Poll a backend GET endpoint. Keeps the last good value; reports the latest error.
 * `stopWhen` ends polling once the data reaches a final state (e.g. a finished job).
 */
export function usePoll<T>(path: string | null, intervalMs: number, adminToken?: string, stopWhen?: (data: T) => boolean) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const stop = useRef(stopWhen);
  useEffect(() => {
    stop.current = stopWhen;
  });

  useEffect(() => {
    if (!path) return;
    let alive = true;
    let id: ReturnType<typeof setInterval> | undefined;
    const run = async () => {
      try {
        const value = await api<T>(path, { adminToken, cache: "no-store" });
        if (!alive) return;
        setData(value);
        setError(null);
        if (stop.current?.(value) && id) clearInterval(id);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    };
    run();
    if (intervalMs > 0) id = setInterval(run, intervalMs);
    return () => {
      alive = false;
      if (id) clearInterval(id);
    };
  }, [path, intervalMs, adminToken, tick]);

  return { data, error, refresh };
}

/** Object URL for a Blob that is revoked automatically. */
export function useObjectUrl(blob: Blob | null | undefined): string | null {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  return url;
}

/** Throttled state for values updated many times per second (e.g. live metrics). */
export function useThrottledState<T>(initial: T, ms: number): [T, (v: T) => void] {
  const [value, setValue] = useState(initial);
  const last = useRef(0);
  const pending = useRef<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const set = useCallback(
    (v: T) => {
      const now = performance.now();
      if (now - last.current >= ms) {
        last.current = now;
        setValue(v);
      } else {
        pending.current = v;
        if (!timer.current) {
          timer.current = setTimeout(() => {
            timer.current = null;
            last.current = performance.now();
            if (pending.current !== null) setValue(pending.current);
          }, ms - (now - last.current));
        }
      }
    },
    [ms],
  );
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return [value, set];
}
