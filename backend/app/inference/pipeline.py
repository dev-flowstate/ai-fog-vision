"""Unified processing pipeline shared by image, video, live and Vision Lab paths.

Order: visibility assessment (on the original) -> fog removal -> lane detection (on the
enhanced frame) -> object detection (enhanced or original, configurable) -> optional remote
smog detection. Stateless for single images; a StreamSession carries temporal state.
"""

import hashlib
import json
import threading
import time
import uuid
from pathlib import Path
from typing import Literal

import cv2
import numpy as np
from pydantic import BaseModel, Field

from .. import __version__
from ..config import Settings
from ..hardware import describe_device, detect_hardware, select_providers
from . import visibility
from .dehaze import Dehazer, DehazeParams
from .detector import ObjectDetector
from .lanes import LaneCalibration, LaneDetector
from .smog_roboflow import RoboflowSmog

SMOG_INTERVAL_S = 1.0
LANES_NIGHT_LUMA = 0.3  # mean frame luminance below which "auto" lane detection uses the original frame


class PipelineOptions(BaseModel):
    dehaze: bool = True
    dehaze_strength: float = Field(0.95, ge=0.3, le=1.0)
    auto_strength: bool = True
    contrast_boost: bool = True  # local-contrast "visibility boost" after dehazing
    lanes: bool = True
    objects: bool = True
    detect_on: Literal["enhanced", "original"] = "enhanced"
    # auto: dehazed frame in daylight, original frame in low light (dehazing night video amplifies
    # compression noise into false lane edges; measured on real night-fog footage).
    lanes_on: Literal["auto", "enhanced", "original"] = "auto"
    detection_confidence: float = Field(0.35, ge=0.05, le=0.95)
    smog: bool = True
    overlays: bool = True  # burn overlays into video output / annotated image
    calibration: dict | None = None


class StreamSession:
    """Per-stream temporal state (live connection, video job or remote session)."""

    def __init__(self, calibration: dict | None = None, session_id: str | None = None, live: bool = False):
        self.id = session_id or uuid.uuid4().hex
        self.live = live  # live camera sessions may use the faster detector
        self.dehazer = Dehazer()
        self.calibration = calibration or {}
        self.lanes = LaneDetector(LaneCalibration.from_dict(self.calibration))
        self.frames = 0
        self.last_used = time.time()
        self.smog_future = None
        self.smog_last: dict | None = None
        self.smog_last_ts = 0.0
        self.smog_submitted_ts = 0.0
        self.lock = threading.Lock()

    def set_calibration(self, calibration: dict | None) -> None:
        calibration = calibration or {}
        if calibration != self.calibration:
            self.calibration = calibration
            self.lanes = LaneDetector(LaneCalibration.from_dict(calibration))


class VisionPipeline:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.hardware = detect_hardware()
        providers, self.provider_warning = select_providers(settings.inference_device)
        self.detector: ObjectDetector | None = None
        self.detector_error: str | None = None
        if Path(settings.model_path).exists():
            try:
                self.detector = ObjectDetector(settings.model_path, providers, settings.inference_threads)
            except Exception as exc:  # surfaced in /api/model/status
                self.detector_error = f"{type(exc).__name__}: {exc}"
        else:
            self.detector_error = f"Model file not found: {settings.model_path}"
        self.live_detector: ObjectDetector | None = None
        if settings.live_model_path and Path(settings.live_model_path).exists():
            self.live_detector = ObjectDetector(settings.live_model_path, providers, settings.inference_threads)
        self.smog = RoboflowSmog(settings.roboflow_api_key, settings.roboflow_model_id, settings.roboflow_api_url)
        self.device = describe_device(self.detector.active_providers if self.detector else [], self.hardware)
        self._model_hash = self._hash_model()

    # ---------- status ----------
    def _hash_model(self) -> str | None:
        p = Path(self.settings.model_path)
        if not p.exists():
            return None
        h = hashlib.sha256()
        with p.open("rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        return h.hexdigest()[:12]

    def version(self, options: PipelineOptions | None = None) -> dict:
        """Identifies the exact pipeline configuration, used by Vision Lab regression runs."""
        cfg = {
            "app": __version__,
            "dehaze": "dcp-guided-v1",
            "lanes": "classical-tophat-sliding-v1",
            "visibility": "haze-index-v1",
            "detector": f"yolo11n-onnx-{self._model_hash}",
            "options": (options or PipelineOptions()).model_dump(),
        }
        cfg["hash"] = hashlib.sha256(json.dumps(cfg, sort_keys=True).encode()).hexdigest()[:10]
        return cfg

    def model_status(self) -> dict:
        det = self.detector
        p = Path(self.settings.model_path)
        return {
            "fog_removal": {
                "name": "Dark Channel Prior + guided filter", "type": "classical (physics-based)",
                "reference": "He, Sun, Tang - CVPR 2009; guided filter ECCV 2010",
                "runs_on": "CPU (OpenCV)", "loaded": True,
                "input": "BGR image, any size (transmission estimated at <=640 px)",
                "output": "dehazed BGR image, same size",
            },
            "lane_detection": {
                "name": "Classical lane detection", "type": "classical computer vision",
                "method": "CLAHE + top-hat + bird's-eye sliding window + polynomial fit",
                "runs_on": "CPU (OpenCV)", "loaded": True,
                "output": "left/right boundaries with confidence, centre line, corridor, curvature",
            },
            "object_detection": {
                "name": "YOLO11n (COCO-80)", "type": "neural network (ONNX)",
                "file": p.name, "size_mb": round(p.stat().st_size / 1e6, 1) if p.exists() else None,
                "sha256": self._model_hash, "input": f"1x3x{det.size}x{det.size} RGB float32" if det else None,
                "output": "1x84x8400 (box + 80 class scores)",
                "providers": det.active_providers if det else [], "loaded": det is not None,
                "error": self.detector_error, "license": "AGPL-3.0 (Ultralytics)",
                "live_input": f"{self.live_detector.size}x{self.live_detector.size} ({self.live_detector.model_path.name})"
                if self.live_detector else "same as above",
            },
            "visibility": {
                "name": "Haze index", "type": "heuristic (dark channel + contrast + saturation)",
                "calibration": "fitted on synthetic Koschmieder fog; not a metric visibility distance",
                "runs_on": "CPU (OpenCV)", "loaded": True,
            },
            "smog_detection": self.smog.status(),
        }

    # ---------- processing ----------
    def new_session(self, calibration: dict | None = None, session_id: str | None = None,
                    live: bool = False) -> StreamSession:
        return StreamSession(calibration, session_id, live)

    def process(self, bgr: np.ndarray, options: PipelineOptions,
                session: StreamSession | None = None) -> tuple[np.ndarray, dict]:
        t0 = time.perf_counter()
        temporal = session is not None
        timings: dict[str, float] = {}

        vis = visibility.assess(bgr)
        timings["visibility"] = vis["ms"]

        dehaze_info = None
        if options.dehaze:
            dehazer = session.dehazer if session else Dehazer()
            dehazer.params = DehazeParams(strength=options.dehaze_strength, auto_strength=options.auto_strength,
                                          contrast_boost=options.contrast_boost)
            enhanced, dehaze_info = dehazer(bgr, temporal=temporal, haze_index=vis["haze_index"])
            timings["dehaze"] = dehaze_info["ms"]
        else:
            enhanced = bgr

        lanes = None
        if options.lanes:
            if session:
                session.set_calibration(options.calibration)
                detector = session.lanes
            else:
                detector = LaneDetector(LaneCalibration.from_dict(options.calibration))
            night = vis["features"]["luminance"] < LANES_NIGHT_LUMA
            use_original = options.lanes_on == "original" or (options.lanes_on == "auto" and night)
            lanes = detector.detect(bgr if use_original else enhanced, temporal=temporal)
            lanes["source"] = "original" if use_original else "enhanced"
            timings["lanes"] = lanes["ms"]

        objects: list[dict] = []
        objects_error = None
        detector = self.live_detector if (session is not None and session.live and self.live_detector) else self.detector
        if options.objects:
            if detector:
                src = enhanced if options.detect_on == "enhanced" else bgr
                objects, timings["objects"] = detector.detect(src, conf=options.detection_confidence)
            else:
                objects_error = self.detector_error

        smog = self._smog(bgr, options, session)
        if smog and smog.get("ms") is not None and session is None:
            timings["smog"] = smog["ms"]

        counts: dict[str, int] = {}
        for d in objects:
            counts[d["label"]] = counts.get(d["label"], 0) + 1
        timings["total"] = round((time.perf_counter() - t0) * 1000, 2)
        if session:
            session.frames += 1
            session.last_used = time.time()

        h, w = bgr.shape[:2]
        return enhanced, {
            "width": w, "height": h,
            "visibility": vis,
            "dehaze": dehaze_info,
            "lanes": lanes,
            "objects": objects,
            "object_counts": counts,
            "objects_error": objects_error,
            "detector_input": detector.size if (detector and options.objects) else None,
            "smog": smog,
            "timings_ms": timings,
            "device": self.device,
        }

    def _smog(self, bgr: np.ndarray, options: PipelineOptions, session: StreamSession | None) -> dict | None:
        if not options.smog:
            return None
        if not self.smog.enabled:
            return {"enabled": False, "detections": [], "reason": "ROBOFLOW_API_KEY is not set"}
        if session is None:
            return self.smog.detect(bgr)
        # Streams: never block a frame on the network; sample at most once per second.
        now = time.time()
        with session.lock:
            if session.smog_future is not None and session.smog_future.done():
                session.smog_last, session.smog_last_ts = session.smog_future.result(), now
                session.smog_future = None
            if session.smog_future is None and now - session.smog_submitted_ts >= SMOG_INTERVAL_S:
                session.smog_future = self.smog.submit(bgr)
                session.smog_submitted_ts = now
            if session.smog_last is None:
                return {"enabled": True, "detections": [], "pending": True}
            return {**session.smog_last, "age_ms": round((now - session.smog_last_ts) * 1000)}


# ---------- overlay rendering (annotated downloads and burned-in video) ----------
LEVEL_BGR = {"high": (74, 163, 22), "uncertain": (8, 179, 234), "unreliable": (38, 38, 220)}
BOX_BGR = (255, 59, 31)  # electric blue
SMOG_BGR = (12, 88, 234)  # orange
CENTER_BGR = (60, 245, 212)  # lime


def _pts(points: list[list[float]], w: int, h: int) -> np.ndarray:
    return np.array([[x * w, y * h] for x, y in points], np.int32)


def render_overlays(bgr: np.ndarray, result: dict) -> np.ndarray:
    out = bgr.copy()
    h, w = out.shape[:2]
    lw = max(2, round(w / 320))
    lanes = result.get("lanes")
    if lanes:
        if lanes.get("corridor"):
            layer = out.copy()
            cv2.fillPoly(layer, [_pts(lanes["corridor"]["points"], w, h)], (74, 163, 22))
            out = cv2.addWeighted(layer, 0.25, out, 0.75, 0)
        for side in ("left", "right"):
            s = lanes.get(side)
            if not s:
                continue
            pts = _pts(s["points"], w, h)
            color = LEVEL_BGR[s["level"]]
            if s["level"] == "unreliable":  # dashed: shown, but visibly not trustworthy
                for i in range(0, len(pts) - 1, 2):
                    cv2.line(out, tuple(pts[i]), tuple(pts[i + 1]), color, lw, cv2.LINE_AA)
            else:
                cv2.polylines(out, [pts], False, color, lw + 1, cv2.LINE_AA)
        if lanes.get("center"):
            pts = _pts(lanes["center"]["points"], w, h)
            for i in range(0, len(pts) - 1, 2):
                cv2.line(out, tuple(pts[i]), tuple(pts[i + 1]), CENTER_BGR, max(1, lw - 1), cv2.LINE_AA)

    font, fs = cv2.FONT_HERSHEY_SIMPLEX, max(0.4, w / 1600)
    for dets, color in ((result.get("objects") or [], BOX_BGR),
                        ((result.get("smog") or {}).get("detections") or [], SMOG_BGR)):
        for d in dets:
            x1, y1, x2, y2 = (int(v * s) for v, s in zip(d["box"], (w, h, w, h)))
            cv2.rectangle(out, (x1, y1), (x2, y2), color, lw)
            label = f"{d['label']} {d['confidence']:.2f}"
            (tw, th), _ = cv2.getTextSize(label, font, fs, 1)
            cv2.rectangle(out, (x1, max(0, y1 - th - 6)), (x1 + tw + 6, y1), color, -1)
            cv2.putText(out, label, (x1 + 3, y1 - 4), font, fs, (255, 255, 255), 1, cv2.LINE_AA)

    vis = result.get("visibility")
    if vis:
        hud = f"{vis['label']}  HAZE {vis['haze_index']:.0f}"
        if lanes:
            hud += f"  LANES {lanes['status']}"
        (tw, th), _ = cv2.getTextSize(hud, font, fs * 1.1, 1)
        y0 = h - th - 20  # bottom-left, so it never sits under UI labels drawn at the top
        cv2.rectangle(out, (8, y0), (8 + tw + 12, y0 + th + 12), (10, 10, 10), -1)
        cv2.putText(out, hud, (14, y0 + th + 5), font, fs * 1.1, (255, 255, 255), 1, cv2.LINE_AA)
    return out
