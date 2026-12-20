// Mirrors the backend result contract (backend/app/inference/pipeline.py).

export type FogCategory = "clear" | "light" | "moderate" | "dense" | "very_dense";
export type LaneLevel = "high" | "uncertain" | "unreliable";
export type LaneStatus = "TRACKING" | "PARTIAL" | "UNRELIABLE" | "NOT_DETECTED";
export type Point = [number, number];

export interface Visibility {
  category: FogCategory;
  label: string;
  haze_index: number;
  confidence: number;
  clarity: number;
  low_light: boolean;
  warnings: string[];
  features: { haze_density: number; contrast: number; saturation: number; sharpness: number; luminance: number };
  method: string;
  ms: number;
}

export interface LaneBoundary {
  confidence: number;
  level: LaneLevel;
  points: Point[];
  pixels: number;
  fit_rmse_px: number;
}

export interface LaneCalibration {
  horizon: number;
  bottom: number;
  top_width: number;
  bottom_width: number;
  center_x: number;
  camera_centered: boolean;
  lane_width_m: number;
  bev_depth_m: number | null;
}

export interface Lanes {
  left: LaneBoundary | null;
  right: LaneBoundary | null;
  center: { points: Point[] } | null;
  corridor: { points: Point[] } | null;
  status: LaneStatus;
  sanity: { ok: boolean; checked: boolean; reason: string; lane_width_bev_px?: number };
  curvature: { direction: "left" | "right" | "straight" | null; radius_px: number | null; radius_m: number | null; calibrated: boolean };
  position: { lane_center_offset: number | null; departure: string | null; departure_available: boolean; note: string | null };
  calibration: LaneCalibration;
  source?: "original" | "enhanced";
  ms: number;
}

export interface Detection {
  label: string;
  confidence: number;
  box: [number, number, number, number];
}

export interface SmogResult {
  enabled: boolean;
  detections: Detection[];
  reason?: string;
  error?: string;
  pending?: boolean;
  age_ms?: number;
  ms?: number;
}

export interface AnalysisResult {
  width: number;
  height: number;
  visibility: Visibility;
  dehaze: { atmospheric_light: number[]; mean_transmission: number; strength: number; ms: number } | null;
  lanes: Lanes | null;
  objects: Detection[];
  object_counts: Record<string, number>;
  objects_error: string | null;
  detector_input: number | null;
  smog: SmogResult | null;
  timings_ms: Record<string, number>;
  device: string;
}

export interface PipelineOptions {
  dehaze: boolean;
  dehaze_strength: number;
  auto_strength: boolean;
  lanes: boolean;
  objects: boolean;
  detect_on: "enhanced" | "original";
  lanes_on: "auto" | "enhanced" | "original";
  detection_confidence: number;
  smog: boolean;
  overlays: boolean;
  calibration: Partial<LaneCalibration> | null;
}

export interface ImageAnalysis {
  id: string;
  result: AnalysisResult;
  files: { original: string; enhanced: string; enhanced_png: string; annotated: string; result: string };
  expires_at: string;
  history_id: string | null;
}

export interface JobSnapshot {
  id: string;
  kind: string;
  status: "queued" | "processing" | "completed" | "failed" | "cancelled" | "not_found";
  stage: string;
  total_frames: number | null;
  processed_frames: number;
  progress: number | null;
  fps: number | null;
  elapsed_s: number;
  eta_s: number | null;
  error: string | null;
  params: Record<string, unknown>;
}

export interface VideoInfo {
  format: string;
  codec: string;
  width: number;
  height: number;
  fps: number;
  duration_s: number | null;
  nb_frames: number | null;
  has_audio: boolean;
}

export interface VideoSummary {
  input: VideoInfo;
  output: { width: number; height: number; fps: number; frames: number; has_audio: boolean; duration_s: number | null };
  audio_preserved: boolean | null;
  processing_s: number;
  avg_fps: number | null;
  realtime_factor: number | null;
  stage_ms_avg: Record<string, number>;
  fog_distribution: Record<string, number>;
  dominant_fog: FogCategory | null;
  lane_status_distribution: Record<string, number>;
  max_objects_in_frame: Record<string, number>;
  low_light_frames?: number;
}

export interface FrameRecord {
  i: number;
  t: number;
  fog: FogCategory;
  haze: number;
  clarity: number;
  lane: LaneStatus | null;
  lane_l: number | null;
  lane_r: number | null;
  objects: Record<string, number>;
  ms: number;
}

export interface SystemStatus {
  version: string;
  role: string;
  environment: string;
  inference: { kind: string; device: string; providers: string[]; provider_warning: string | null; requested_device: string };
  hardware: {
    os: string;
    arch: string;
    cpu: string;
    cpu_physical_cores: number;
    cpu_logical_cores: number;
    ram_total_gb: number;
    nvidia_gpus: { name: string; memory_mb: number; driver: string }[];
    cuda_available: boolean;
    onnxruntime_version: string;
    onnxruntime_providers: string[];
  } | null;
  runtime: {
    uptime_s: number;
    cpu_percent: number;
    process_cpu_percent: number;
    ram_used_gb: number;
    ram_total_gb: number;
    ram_percent: number;
    process_rss_mb: number;
    gpu: { utilization_pct: number; memory_used_mb: number; memory_total_mb: number }[] | null;
    requests_total: number;
    requests_failed: number;
    live_sessions: number;
    live_frames: number;
    live_dropped: number;
    latency: Record<string, { n: number; avg_ms?: number; p95_ms?: number }>;
  };
  jobs: Record<string, number>;
  limits: { max_image_mb: number; max_video_mb: number; max_video_seconds: number; video_max_side: number; storage_ttl_minutes: number };
  vision_lab_protected: boolean;
}

export interface ModelComponent {
  name: string;
  type: string;
  loaded: boolean;
  enabled?: boolean;
  reason?: string | null;
  runs_on?: string;
  providers?: string[];
  license?: string;
  error?: string | null;
  [key: string]: unknown;
}

export interface ModelStatus {
  components: Record<string, ModelComponent>;
  pipeline_version: { hash: string; detector: string; [k: string]: unknown };
}

export interface HistoryItem {
  id: string;
  created_at: number;
  source: string;
  filename: string;
  fog_category: FogCategory | null;
  haze_index: number | null;
  clarity: number | null;
  lane_status: LaneStatus | null;
  lane_left: number | null;
  lane_right: number | null;
  objects: Record<string, number>;
  processing_ms: number | null;
  device: string | null;
  job_id: string | null;
  extra: Record<string, unknown>;
}
