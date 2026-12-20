import type { FogCategory, LaneLevel, LaneStatus } from "./types";

export const FOG_META: Record<FogCategory, { label: string; color: string; text: string }> = {
  clear: { label: "Clear", color: "var(--ok)", text: "#fff" },
  light: { label: "Light fog", color: "var(--cyan)", text: "#fff" },
  moderate: { label: "Moderate fog", color: "var(--warn)", text: "var(--ink)" },
  dense: { label: "Dense fog", color: "var(--orange)", text: "#fff" },
  very_dense: { label: "Very dense fog", color: "var(--danger)", text: "#fff" },
};
export const FOG_ORDER: FogCategory[] = ["clear", "light", "moderate", "dense", "very_dense"];

export const LANE_LEVEL_COLOR: Record<LaneLevel, string> = {
  high: "#16a34a",
  uncertain: "#eab308",
  unreliable: "#dc2626",
};

export const LANE_STATUS_META: Record<LaneStatus, { label: string; color: string }> = {
  TRACKING: { label: "Tracking", color: "var(--ok)" },
  PARTIAL: { label: "Partial", color: "var(--warn)" },
  UNRELIABLE: { label: "Unreliable", color: "var(--danger)" },
  NOT_DETECTED: { label: "Not detected", color: "var(--muted)" },
};

export const ms = (v: number | null | undefined, digits = 0) => (v == null ? "—" : `${v.toFixed(digits)} ms`);
export const pct = (v: number | null | undefined, digits = 0) => (v == null ? "—" : `${(v * 100).toFixed(digits)}%`);
export const num = (v: number | null | undefined, digits = 1) => (v == null ? "—" : v.toFixed(digits));

export function duration(s: number | null | undefined): string {
  if (s == null || !isFinite(s)) return "—";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return m ? `${m}m ${sec.toString().padStart(2, "0")}s` : `${(s % 60).toFixed(s < 10 ? 1 : 0)}s`;
}

export function clock(s: number): string {
  if (!isFinite(s)) return "0:00.0";
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toFixed(1).padStart(4, "0")}`;
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

export function timeOfDay(iso: string | number): string {
  const d = typeof iso === "number" ? new Date(iso * 1000) : new Date(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function objectSummary(counts: Record<string, number> | null | undefined): string {
  const entries = Object.entries(counts || {});
  if (!entries.length) return "none";
  return entries.sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join(", ");
}

export const SAFETY_NOTICE =
  "AI-enhanced visuals may contain artifacts or omit hazards. Lane and object detection may fail in poor visibility. Never rely on this system as your sole source of driving information. Always maintain a safe speed and following distance and obey road conditions and traffic laws.";
