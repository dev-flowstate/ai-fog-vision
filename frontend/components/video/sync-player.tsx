"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { Crosshairs, Segmented, cx } from "@/components/ui";
import { clock } from "@/lib/format";

type Mode = "side" | "original" | "enhanced";
const RATES = [0.25, 0.5, 1, 1.5, 2];

/**
 * Two videos with one set of controls. The enhanced video is the clock master (it carries the
 * audio); the original is continuously re-aligned to it, so seeking, speed and timestamps stay in sync.
 */
export function SyncPlayer({
  originalSrc,
  enhancedSrc,
  fps,
  aspect,
  onTime,
  seekRequest,
}: {
  originalSrc: string;
  enhancedSrc: string;
  fps: number;
  aspect: string;
  onTime?: (t: number, duration: number) => void;
  seekRequest?: { t: number; nonce: number } | null;
}) {
  const orig = useRef<HTMLVideoElement>(null);
  const enh = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  const [rate, setRate] = useState(1);
  const [mode, setMode] = useState<Mode>("side");
  const [muted, setMuted] = useState(false);
  const [drift, setDrift] = useState(0);

  const align = useCallback(() => {
    const a = orig.current, b = enh.current;
    if (!a || !b) return;
    const d = Math.abs(a.currentTime - b.currentTime);
    if (d > 0.5 / fps) a.currentTime = b.currentTime;
    setDrift(d);
  }, [fps]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const b = enh.current;
      if (b) {
        align();
        setT(b.currentTime);
        onTime?.(b.currentTime, b.duration || 0);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, align, onTime]);

  const seek = useCallback(
    (time: number) => {
      const b = enh.current, a = orig.current;
      if (!a || !b) return;
      const clamped = Math.max(0, Math.min(b.duration || 0, time));
      a.currentTime = clamped;
      b.currentTime = clamped;
      setT(clamped);
      onTime?.(clamped, b.duration || 0);
    },
    [onTime],
  );

  useEffect(() => {
    if (seekRequest) seek(seekRequest.t);
  }, [seekRequest, seek]);

  const toggle = async () => {
    const a = orig.current, b = enh.current;
    if (!a || !b) return;
    if (playing) {
      a.pause();
      b.pause();
      align();
      setPlaying(false);
    } else {
      a.currentTime = b.currentTime;
      await Promise.all([a.play(), b.play()]).catch(() => undefined);
      setPlaying(true);
    }
  };

  const step = (frames: number) => {
    orig.current?.pause();
    enh.current?.pause();
    setPlaying(false);
    seek((enh.current?.currentTime ?? 0) + frames / fps);
  };

  const setSpeed = (r: number) => {
    setRate(r);
    if (orig.current) orig.current.playbackRate = r;
    if (enh.current) enh.current.playbackRate = r;
  };

  const box = (kind: "original" | "enhanced") => {
    const hidden = (mode === "original" && kind === "enhanced") || (mode === "enhanced" && kind === "original");
    return (
      <div className={cx("relative bg-viewport", hidden && "hidden")} style={{ aspectRatio: aspect }}>
        <video
          ref={kind === "original" ? orig : enh}
          src={kind === "original" ? originalSrc : enhancedSrc}
          muted={kind === "original" || muted}
          playsInline
          preload="auto"
          className="size-full object-contain"
          onLoadedMetadata={(e) => kind === "enhanced" && setDur(e.currentTarget.duration)}
          onEnded={() => kind === "enhanced" && setPlaying(false)}
          aria-label={kind === "original" ? "Original video" : "Enhanced video"}
        />
        <Crosshairs />
        <span className="label absolute left-2 top-2 bg-ink/85 px-2 py-1 text-white">{kind === "original" ? "Original" : "AI enhanced"}</span>
      </div>
    );
  };

  return (
    <div className="border border-ink bg-panel">
      <div className={cx("grid gap-px bg-ink", mode === "side" && "md:grid-cols-2")}>
        {box("original")}
        {box("enhanced")}
      </div>
      <div className="space-y-2 border-t border-ink p-3">
        <input
          type="range"
          aria-label="Seek"
          min={0}
          max={dur || 0}
          step={1 / fps}
          value={t}
          onChange={(e) => seek(Number(e.target.value))}
          className="w-full"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => step(-1)} className="grid size-9 place-items-center border border-ink hover:bg-lime" aria-label="Previous frame">
            <ChevronLeft className="size-4" />
          </button>
          <button type="button" onClick={toggle} className="grid size-9 place-items-center border border-ink bg-blue text-white" aria-label={playing ? "Pause" : "Play"}>
            {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          </button>
          <button type="button" onClick={() => step(1)} className="grid size-9 place-items-center border border-ink hover:bg-lime" aria-label="Next frame">
            <ChevronRight className="size-4" />
          </button>
          <span className="label tabular px-2">
            {clock(t)} / {clock(dur)} · frame {Math.round(t * fps)}
          </span>
          <button type="button" onClick={() => setMuted((m) => !m)} className="grid size-9 place-items-center border border-ink hover:bg-lime" aria-label={muted ? "Unmute" : "Mute"}>
            {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
          </button>
          <label className="label flex items-center gap-2">
            Speed
            <select value={rate} onChange={(e) => setSpeed(Number(e.target.value))} className="h-9 border border-ink bg-panel px-2 font-mono text-xs">
              {RATES.map((r) => (
                <option key={r} value={r}>
                  {r}×
                </option>
              ))}
            </select>
          </label>
          <span className="label text-muted" title="Absolute time difference between the two videos">
            sync Δ {(drift * 1000).toFixed(0)} ms
          </span>
          <div className="ml-auto">
            <Segmented
              label="Playback layout"
              value={mode}
              onChange={setMode}
              options={[
                { value: "side", label: "Side by side" },
                { value: "original", label: "Original" },
                { value: "enhanced", label: "Enhanced" },
              ]}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
