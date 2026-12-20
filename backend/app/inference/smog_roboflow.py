"""Optional remote smog/fire detection with the Roboflow model `smog-detection/4`.

Disabled unless ROBOFLOW_API_KEY is set. The key is only ever sent to Roboflow and is never
included in responses or error messages.
"""

import base64
import time
from concurrent.futures import Future, ThreadPoolExecutor

import cv2
import httpx
import numpy as np


class RoboflowSmog:
    def __init__(self, api_key: str, model_id: str, api_url: str):
        self.api_key = api_key.strip()
        self.model_id = model_id
        self.api_url = api_url.rstrip("/")
        self.enabled = bool(self.api_key)
        self._client = httpx.Client(timeout=10.0) if self.enabled else None
        self._pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="roboflow") if self.enabled else None

    def status(self) -> dict:
        return {
            "name": f"Roboflow {self.model_id}",
            "type": "remote neural network (Roboflow 3.0 object detection)",
            "classes": ["Smog", "fire"],
            "enabled": self.enabled,
            "loaded": self.enabled,
            "reason": None if self.enabled else "ROBOFLOW_API_KEY is not set",
            "license": "CC BY 4.0 (dataset); inference via Roboflow API",
        }

    def detect(self, bgr: np.ndarray) -> dict:
        if not self.enabled:
            return {"enabled": False, "detections": [], "reason": "ROBOFLOW_API_KEY is not set"}
        t0 = time.perf_counter()
        h, w = bgr.shape[:2]
        scale = min(1.0, 640 / max(h, w))
        img = cv2.resize(bgr, (round(w * scale), round(h * scale))) if scale < 1 else bgr
        ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 85])
        if not ok:
            return {"enabled": True, "detections": [], "error": "jpeg encode failed"}
        try:
            resp = self._client.post(
                f"{self.api_url}/{self.model_id}",
                params={"api_key": self.api_key, "confidence": 40, "overlap": 30},
                content=base64.b64encode(buf.tobytes()),
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
            resp.raise_for_status()
            preds = resp.json().get("predictions", [])
        except httpx.HTTPStatusError as exc:  # never echo the URL: it contains the key
            return {"enabled": True, "detections": [], "error": f"Roboflow HTTP {exc.response.status_code}"}
        except (httpx.HTTPError, ValueError) as exc:
            return {"enabled": True, "detections": [], "error": f"Roboflow request failed ({type(exc).__name__})"}
        ih, iw = img.shape[:2]
        dets = []
        for p in preds:
            x, y, bw, bh = (float(p[k]) for k in ("x", "y", "width", "height"))
            dets.append({
                "label": str(p.get("class", "smog")),
                "confidence": round(float(p.get("confidence", 0)), 3),
                "box": [round(max(0, (x - bw / 2) / iw), 4), round(max(0, (y - bh / 2) / ih), 4),
                        round(min(1, (x + bw / 2) / iw), 4), round(min(1, (y + bh / 2) / ih), 4)],
            })
        return {"enabled": True, "detections": dets, "ms": round((time.perf_counter() - t0) * 1000, 1)}

    def submit(self, bgr: np.ndarray) -> Future:
        return self._pool.submit(self.detect, bgr.copy())
