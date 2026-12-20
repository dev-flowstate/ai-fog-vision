"""Inference abstraction: the API talks to an engine, never to models directly.

LocalEngine runs the pipeline in-process (laptop, Oracle CPU VM, or a GPU box).
RemoteEngine forwards frames to INFERENCE_SERVER_URL, a second copy of this backend started
with ROLE=inference (typically on a GPU server). Switching is configuration only.
"""

import base64
import json
import uuid

import cv2
import httpx
import numpy as np

from .pipeline import PipelineOptions, StreamSession, VisionPipeline


class LocalEngine:
    kind = "local"

    def __init__(self, pipeline: VisionPipeline):
        self.pipeline = pipeline

    def new_session(self, calibration: dict | None = None, live: bool = False) -> StreamSession:
        return self.pipeline.new_session(calibration, live=live)

    def close_session(self, session: StreamSession) -> None:
        pass

    def process(self, bgr: np.ndarray, options: PipelineOptions, session: StreamSession | None = None):
        return self.pipeline.process(bgr, options, session)

    def status(self) -> dict:
        return {"kind": self.kind, "device": self.pipeline.device}


class RemoteSession:
    def __init__(self, calibration: dict | None = None, live: bool = False):
        self.id = uuid.uuid4().hex
        self.calibration = calibration or {}
        self.live = live
        self.frames = 0


class RemoteEngine:
    kind = "remote"

    def __init__(self, url: str, secret: str):
        self.url = url.rstrip("/")
        self._client = httpx.Client(base_url=self.url, timeout=60.0)
        self._headers = {"X-Inference-Secret": secret} if secret else {}

    def new_session(self, calibration: dict | None = None, live: bool = False) -> RemoteSession:
        return RemoteSession(calibration, live)

    def close_session(self, session: RemoteSession) -> None:
        try:
            self._client.post("/internal/session/close", data={"session_id": session.id}, headers=self._headers)
        except httpx.HTTPError:
            pass

    def process(self, bgr: np.ndarray, options: PipelineOptions, session: RemoteSession | None = None):
        ok, buf = cv2.imencode(".jpg", bgr, [cv2.IMWRITE_JPEG_QUALITY, 92])
        if not ok:
            raise RuntimeError("Failed to encode frame for remote inference")
        resp = self._client.post(
            "/internal/infer",
            files={"image": ("frame.jpg", buf.tobytes(), "image/jpeg")},
            data={"options": options.model_dump_json(), "session_id": session.id if session else "",
                  "live": "1" if session is not None and session.live else "0"},
            headers=self._headers,
        )
        resp.raise_for_status()
        data = resp.json()
        enhanced = cv2.imdecode(np.frombuffer(base64.b64decode(data["enhanced_jpeg"]), np.uint8), cv2.IMREAD_COLOR)
        if session:
            session.frames += 1
        return enhanced, data["result"]

    def status(self) -> dict:
        try:
            remote = self._client.get("/api/system/status", timeout=5.0).json()
            device = remote.get("inference", {}).get("device")
        except (httpx.HTTPError, json.JSONDecodeError):
            device = None
        return {"kind": self.kind, "url": self.url, "device": device or "unreachable"}
