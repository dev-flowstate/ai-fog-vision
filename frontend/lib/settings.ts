"use client";

// Persistent user settings in localStorage, read with useSyncExternalStore so server
// rendering uses defaults and the browser hydrates without mismatches.
import { useSyncExternalStore } from "react";
import type { LaneCalibration, PipelineOptions } from "./types";

export interface Settings {
  processing: PipelineOptions;
  live: { width: number; maxFps: number; jpegQuality: number; staleMs: number };
  calibration: LaneCalibration;
  saveHistory: boolean;
  adminToken: string;
}

export const DEFAULT_CALIBRATION: LaneCalibration = {
  horizon: 0.6,
  bottom: 0.96,
  top_width: 0.16,
  bottom_width: 0.96,
  center_x: 0.5,
  camera_centered: false,
  lane_width_m: 3.5,
  bev_depth_m: null,
};

export const DEFAULT_SETTINGS: Settings = {
  processing: {
    dehaze: true,
    dehaze_strength: 0.95,
    auto_strength: true,
    lanes: true,
    objects: true,
    detect_on: "enhanced",
    lanes_on: "auto",
    detection_confidence: 0.35,
    smog: true,
    overlays: true,
    calibration: null,
  },
  live: { width: 640, maxFps: 15, jpegQuality: 0.7, staleMs: 1500 },
  calibration: DEFAULT_CALIBRATION,
  saveHistory: true,
  adminToken: "",
};

const KEY = "fogvision.settings.v1";
const listeners = new Set<() => void>();
let cache: Settings | null = null;

function read(): Settings {
  if (cache) return cache;
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<Settings>) : {};
    cache = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      processing: { ...DEFAULT_SETTINGS.processing, ...parsed.processing },
      live: { ...DEFAULT_SETTINGS.live, ...parsed.live },
      calibration: { ...DEFAULT_CALIBRATION, ...parsed.calibration },
    };
  } catch {
    cache = DEFAULT_SETTINGS;
  }
  return cache;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      cache = null;
      cb();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function updateSettings(patch: (s: Settings) => Settings) {
  cache = patch(read());
  window.localStorage.setItem(KEY, JSON.stringify(cache));
  listeners.forEach((l) => l());
}

export function resetSettings() {
  cache = DEFAULT_SETTINGS;
  window.localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_SETTINGS);
}

/** Processing options with the saved lane calibration attached. */
export function pipelineOptions(s: Settings, overrides: Partial<PipelineOptions> = {}): PipelineOptions {
  return { ...s.processing, calibration: s.calibration, ...overrides };
}
