"""Synthetic road scenes and physically-modelled fog for testing with ground truth.

Fog follows the atmospheric scattering model  I = J t + A (1 - t),  t = exp(-beta d),
with beta derived from a meteorological visibility V by Koschmieder's law  beta = 3.912 / V.
Each synthetic sample therefore has: a clear reference image (PSNR/SSIM), a lane mask
(lane precision/recall/IoU) and a fog category label (classification accuracy).
"""

import cv2
import numpy as np

# Visibility distance (m) used to synthesise each category. None = no fog.
FOG_VISIBILITY_M = {"clear": None, "light": 800.0, "moderate": 250.0, "dense": 90.0, "very_dense": 35.0}
SKY_DEPTH_M = 400.0


def koschmieder_beta(visibility_m: float | None) -> float:
    return 0.0 if not visibility_m else 3.912 / visibility_m


def ground_plane_depth(h: int, w: int, horizon: float = 0.45, near_m: float = 4.0) -> np.ndarray:
    """Depth (m) for a flat road seen by a forward camera; rows above the horizon are sky."""
    hy = h * horizon
    rows = np.arange(h, dtype=np.float32)
    s = np.clip((rows - hy) / (h - hy), 1e-3, 1.0)
    depth = np.where(rows > hy + 1, near_m / s, SKY_DEPTH_M)
    return np.repeat(np.minimum(depth, SKY_DEPTH_M)[:, None], w, axis=1).astype(np.float32)


def add_fog(bgr: np.ndarray, depth_m: np.ndarray, visibility_m: float | None,
            airlight: float = 0.85, rng: np.random.Generator | None = None) -> np.ndarray:
    beta = koschmieder_beta(visibility_m)
    if beta == 0:
        return bgr.copy()
    rng = rng or np.random.default_rng(0)
    a = np.clip(airlight + rng.uniform(-0.04, 0.04, 3), 0.6, 0.97).astype(np.float32)
    t = np.exp(-beta * depth_m)[..., None]
    img = bgr.astype(np.float32) / 255.0
    out = img * t + a * (1 - t)
    return np.clip(out * 255, 0, 255).astype(np.uint8)


def road_scene(w: int = 960, h: int = 540, seed: int = 0, curve: float = 0.0,
               horizon: float = 0.45) -> tuple[np.ndarray, np.ndarray]:
    """Procedural forward-facing road. Returns (bgr, lane_mask).

    Like TuSimple/CULane, the mask marks each lane boundary as a continuous line (dashed
    markings included), so lane-level metrics count one lane per boundary.
    """
    rng = np.random.default_rng(seed)
    img = np.zeros((h, w, 3), np.float32)
    mask = np.zeros((h, w), np.uint8)
    hy = int(h * horizon)

    sky_top, sky_low = np.array([200, 150, 95]), np.array([235, 215, 190])  # BGR
    for y in range(hy + 1):
        img[y] = sky_top + (sky_low - sky_top) * (y / max(hy, 1))
    grass = np.array([60, 110, 75]) + rng.normal(0, 12, (h - hy, w, 3))
    img[hy:] = grass

    cx = w / 2
    road_l, road_r = 0.02 * w, 0.98 * w
    line_l, line_r = 0.20 * w, 0.80 * w
    dash_phase = rng.uniform(0, 1)
    asphalt = 72 + rng.integers(-8, 8)
    for y in range(hy + 1, h):
        s = (y - hy) / (h - hy)
        vp = cx + curve * w * 0.35 * (1 - s) ** 2
        x_at = lambda xb: vp + (xb - cx) * s  # noqa: E731
        xl, xr = int(x_at(road_l)), int(x_at(road_r))
        img[y, max(xl, 0):max(min(xr, w), 0)] = asphalt + rng.normal(0, 6, (max(min(xr, w), 0) - max(xl, 0), 3))
        thick = max(1, int(round(11 * s)))
        depth = 1.0 / s
        for xb, dashed in ((line_l, False), (line_r, True)):
            xc = int(x_at(xb))
            x0, x1 = max(xc - thick // 2, 0), min(xc + thick // 2 + 1, w)
            if x1 <= x0:
                continue
            mask[y, x0:x1] = 255
            if not (dashed and ((depth * 0.9 + dash_phase) % 1.0) > 0.55):
                img[y, x0:x1] = 228 + rng.normal(0, 5, (x1 - x0, 3))
    img = cv2.GaussianBlur(np.clip(img, 0, 255).astype(np.uint8), (3, 3), 0)
    return img, mask


def synthetic_set(n_scenes: int = 6, w: int = 960, h: int = 540, seed: int = 7):
    """Yield dicts with foggy image, clear reference, lane mask and category for every fog level."""
    rng = np.random.default_rng(seed)
    depth = ground_plane_depth(h, w)
    for i in range(n_scenes):
        curve = float(rng.uniform(-0.6, 0.6))
        clear, mask = road_scene(w, h, seed=seed * 100 + i, curve=curve)
        for cat, vis in FOG_VISIBILITY_M.items():
            yield {
                "name": f"road{i:02d}_{cat}",
                "category": cat,
                "visibility_m": vis,
                "image": add_fog(clear, depth, vis, rng=rng),
                "reference": clear,
                "lane_mask": mask,
                "curve": curve,
            }
