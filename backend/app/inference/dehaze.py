"""Single-image haze removal with the Dark Channel Prior.

K. He, J. Sun, X. Tang, "Single Image Haze Removal Using Dark Channel Prior", CVPR 2009,
with the transmission map refined by the guided filter (He et al., ECCV 2010).

Haze model:  I(x) = J(x) t(x) + A (1 - t(x))
  I = observed image, J = scene radiance, A = atmospheric light, t = transmission.

This is a classical, physics-based method, not a learned model. Known limits: bright sky and
large white objects violate the prior (over-dehazed, colour shifts), and the output can look
darker than the input. It never "reveals" information that is not present in the pixels.
"""

import time
from dataclasses import dataclass

import cv2
import numpy as np

WORK_SIDE = 640  # transmission is estimated at this resolution, then upsampled
LOW_LIGHT_STRENGTH = 0.4  # strength multiplier for dim (night) scenes
DIM_LUMA = [0.2, 0.4]  # mean luminance range over which strength ramps from LOW_LIGHT_STRENGTH to 1


def _s3(v: float) -> tuple[float, float, float, float]:
    return (v, v, v, 0.0)


def _odd(n: float) -> int:
    n = max(3, int(round(n)))
    return n if n % 2 else n + 1


def dark_channel(img: np.ndarray, patch: int) -> np.ndarray:
    b, g, r = cv2.split(img)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (patch, patch))
    return cv2.erode(cv2.min(cv2.min(b, g), r), kernel)


def estimate_atmosphere(img: np.ndarray, dark: np.ndarray) -> np.ndarray:
    """Mean colour of the brightest 0.1% of pixels in the dark channel."""
    flat_dark = dark.ravel()
    n = max(10, flat_dark.size // 1000)
    idx = np.argpartition(flat_dark, -n)[-n:]
    a = img.reshape(-1, 3)[idx].mean(axis=0)
    # Only a near-zero floor: a higher floor sits above every pixel of a night scene and turns the
    # output black. Noise amplification in dim scenes is limited by the low-light strength instead.
    return np.clip(a, 0.05, 0.98).astype(np.float32)


def guided_filter(guide: np.ndarray, src: np.ndarray, radius: int, eps: float) -> np.ndarray:
    k = (2 * radius + 1, 2 * radius + 1)
    mean = lambda x: cv2.boxFilter(x, cv2.CV_32F, k, borderType=cv2.BORDER_REFLECT)  # noqa: E731
    mean_i, mean_p = mean(guide), mean(src)
    cov_ip = mean(guide * src) - mean_i * mean_p
    var_i = mean(guide * guide) - mean_i * mean_i
    a = cov_ip / (var_i + eps)
    b = mean_p - a * mean_i
    return mean(a) * guide + mean(b)


@dataclass
class DehazeParams:
    strength: float = 0.95  # omega in the paper: fraction of haze removed
    t0: float = 0.12  # lower bound on transmission; avoids noise blow-up in dense haze
    temporal_smoothing: float = 0.85  # EMA on A for video/live to prevent flicker
    # Scale strength by the measured haze index so clear scenes are left mostly untouched
    # (DCP over-processes haze-free images, especially sky).
    auto_strength: bool = True
    # Local-contrast stage after dehazing (CLAHE on lightness + shadow lift in dim scenes). Off by
    # default here so pure-DCP metrics stay comparable; the pipeline enables it (PipelineOptions).
    contrast_boost: bool = False


def visibility_boost(bgr: np.ndarray, haze_index: float | None, mean_luma: float) -> tuple[np.ndarray, dict]:
    """Adaptive local contrast (CLAHE, Zuiderveld 1994) on L of CIELAB; colours are kept.
    Clip limit grows with measured haze; dim scenes get a gamma lift so detail in shadows shows.
    This is contrast enhancement, not haze physics: it can also amplify noise and compression blocks."""
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    light = lab[..., 0]
    clip = float(np.interp(haze_index if haze_index is not None else 30.0, [10, 60], [1.6, 2.6]))
    gamma = float(np.interp(mean_luma, [0.12, 0.35], [0.7, 1.0]))
    if gamma < 0.99:
        lut = (np.linspace(0, 1, 256) ** gamma * 255).astype(np.uint8)
        light = cv2.LUT(light, lut)
    tiles = max(4, min(12, round(max(bgr.shape[:2]) / 120)))
    lab[..., 0] = cv2.createCLAHE(clipLimit=clip, tileGridSize=(tiles, tiles)).apply(light)
    return cv2.cvtColor(lab, cv2.COLOR_LAB2BGR), {"clahe_clip": round(clip, 2), "gamma": round(gamma, 2)}


def auto_strength_factor(haze_index: float | None) -> float:
    if haze_index is None:
        return 1.0
    return float(np.clip((haze_index - 10.0) / 30.0, 0.2, 1.0))


class Dehazer:
    """Stateful only for video/live (smoothed atmospheric light); create one per stream."""

    def __init__(self, params: DehazeParams | None = None):
        self.params = params or DehazeParams()
        self._a: np.ndarray | None = None

    def __call__(self, bgr: np.ndarray, temporal: bool = False,
                 haze_index: float | None = None) -> tuple[np.ndarray, dict]:
        t_start = time.perf_counter()
        p = self.params
        omega = p.strength * (auto_strength_factor(haze_index) if p.auto_strength else 1.0)
        # NB: on 3-channel arrays OpenCV treats a bare float as (v, 0, 0, 0); always pass 4-tuples.
        img = cv2.multiply(bgr, _s3(1.0 / 255.0), dtype=cv2.CV_32F)
        mean_in = float(np.mean(cv2.mean(img)[:3]))
        # Dim scenes (night): the brightest "fog" is lamp/headlight glow, transmission is underestimated
        # and 1/t amplifies sensor and compression noise into banding (seen on real night footage).
        # Night fog measured 0.15-0.26 mean luminance; daytime fog 0.6-0.75.
        omega *= float(np.interp(mean_in, DIM_LUMA, [LOW_LIGHT_STRENGTH, 1.0]))
        h, w = img.shape[:2]
        scale = min(1.0, WORK_SIDE / max(h, w))
        small = cv2.resize(img, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA) if scale < 1 else img
        side = max(small.shape[:2])
        patch = _odd(15 * side / 600)

        dark = dark_channel(small, patch)
        a = estimate_atmosphere(small, dark)
        if temporal and self._a is not None:
            a = p.temporal_smoothing * self._a + (1 - p.temporal_smoothing) * a
        self._a = a

        a_scalar = (float(a[0]), float(a[1]), float(a[2]), 0.0)
        t = 1.0 - omega * dark_channel(cv2.divide(small, a_scalar), patch)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        t = guided_filter(gray, t.astype(np.float32), radius=max(8, side // 16), eps=1e-3)
        mean_t = float(np.clip(t, 0, 1).mean())
        if scale < 1:
            t = cv2.resize(t, (w, h), interpolation=cv2.INTER_LINEAR)
        inv_t = cv2.divide(1.0, cv2.max(cv2.min(t, 1.0), p.t0))

        # J = (I - A) / t + A, using OpenCV's vectorised arithmetic
        out = cv2.add(cv2.multiply(cv2.subtract(img, a_scalar), cv2.merge([inv_t, inv_t, inv_t])), a_scalar)
        out = cv2.max(cv2.min(out, _s3(1.0)), _s3(0.0))

        # At night the "atmospheric light" is glow from street lamps and headlights, and removing it
        # makes an already dark scene darker (measured -48% to -84% on real night-fog footage).
        # Limit brightness loss for dim scenes; bright daytime fog keeps the physical darkening.
        gain = 1.0
        mean_out = float(np.mean(cv2.mean(out)[:3]))
        floor = mean_in * float(np.interp(mean_in, [0.25, 0.6], [1.0, 0.6]))
        if mean_out > 1e-4 and mean_out < floor:
            gain = min(4.0, floor / mean_out)
            out = cv2.min(cv2.multiply(out, _s3(gain)), _s3(1.0))
        out = cv2.multiply(out, _s3(255.0)).astype(np.uint8)
        boost = None
        if p.contrast_boost:
            out, boost = visibility_boost(out, haze_index, mean_in)
        return out, {
            "visibility_boost": boost,
            "atmospheric_light": [round(float(v), 4) for v in a[::-1]],  # RGB
            "mean_transmission": round(mean_t, 4),
            "strength": round(omega, 3),
            "exposure_gain": round(gain, 3),
            "ms": round((time.perf_counter() - t_start) * 1000, 2),
        }
