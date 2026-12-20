"""Upload validation, rate limiting and access control."""

import hmac
import io
import threading
import time

import cv2
import numpy as np
from fastapi import HTTPException, Request, WebSocket
from PIL import Image, ImageOps, UnidentifiedImageError

from .config import Settings

IMAGE_TYPES = {"jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}


def sniff_image(data: bytes) -> str | None:
    """Identify the image type from magic bytes; the filename/extension is never trusted."""
    if data[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def decode_image(data: bytes, settings: Settings) -> np.ndarray:
    if not data:
        raise HTTPException(422, "Empty file")
    if len(data) > settings.max_image_size * 1024 * 1024:
        raise HTTPException(413, f"Image exceeds the {settings.max_image_size} MB limit")
    kind = sniff_image(data)
    if kind is None:
        raise HTTPException(415, "Unsupported image type. Upload JPG, PNG or WEBP.")
    try:
        with Image.open(io.BytesIO(data)) as im:
            if im.width * im.height > settings.max_image_pixels:
                raise HTTPException(413, "Image resolution is too large")
            if (im.format or "").lower() not in ("jpeg", "png", "webp", "mpo"):
                raise HTTPException(415, "Unsupported image type. Upload JPG, PNG or WEBP.")
            im = ImageOps.exif_transpose(im)
            rgb = np.asarray(im.convert("RGB"))
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "The image is corrupted or truncated") from exc
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)


def limit_side(bgr: np.ndarray, max_side: int) -> np.ndarray:
    h, w = bgr.shape[:2]
    scale = max_side / max(h, w)
    if scale >= 1:
        return bgr
    return cv2.resize(bgr, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)


class RateLimiter:
    """Token bucket per client IP. In-memory: use a shared store if you run several workers."""

    def __init__(self, per_minute: int):
        self.rate = per_minute / 60.0
        self.capacity = max(10, per_minute // 4)
        self._buckets: dict[str, tuple[float, float]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str, cost: float = 1.0) -> bool:
        now = time.monotonic()
        with self._lock:
            tokens, last = self._buckets.get(key, (self.capacity, now))
            tokens = min(self.capacity, tokens + (now - last) * self.rate)
            if tokens < cost:
                self._buckets[key] = (tokens, now)
                return False
            self._buckets[key] = (tokens - cost, now)
            if len(self._buckets) > 10_000:  # drop idle clients
                cutoff = now - 600
                self._buckets = {k: v for k, v in self._buckets.items() if v[1] > cutoff}
            return True


def require_admin(request: Request) -> None:
    """Vision Lab access. Open only in development when ADMIN_TOKEN is unset."""
    from .state import get_state

    settings = get_state().settings
    if not settings.admin_token:
        if settings.is_production:
            raise HTTPException(503, "Vision Lab is disabled: ADMIN_TOKEN is not configured")
        return
    supplied = request.headers.get("x-admin-token", "")
    if not hmac.compare_digest(supplied.encode(), settings.admin_token.encode()):
        raise HTTPException(401, "Valid X-Admin-Token required for Vision Lab")


def require_inference_secret(request: Request) -> None:
    from .state import get_state

    settings = get_state().settings
    if not settings.inference_shared_secret:
        if settings.is_production:
            raise HTTPException(503, "INFERENCE_SHARED_SECRET must be set in production")
        return
    supplied = request.headers.get("x-inference-secret", "")
    if not hmac.compare_digest(supplied.encode(), settings.inference_shared_secret.encode()):
        raise HTTPException(401, "Invalid inference secret")


def ws_origin_allowed(ws: WebSocket, settings: Settings) -> bool:
    """Browsers always send Origin on WebSocket upgrades; reject cross-site pages."""
    origin = ws.headers.get("origin")
    return origin is None or origin.rstrip("/") in settings.allowed_origins
