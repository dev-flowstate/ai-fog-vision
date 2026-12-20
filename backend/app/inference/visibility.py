"""Fog severity estimation from image statistics (no learned model).

Haze index (0-100) combines three cues that the atmospheric scattering model predicts fog changes:
  * haze density = 1 - median DCP transmission over the road region (He et al. 2009),
  * loss of RMS contrast,
  * loss of colour saturation.
Category thresholds were fitted on synthetic fog (Koschmieder model, see app/lab/synthetic.py).
They are a heuristic, NOT a calibrated visibility-distance measurement, and real-world accuracy
must be checked in Vision Lab against labelled footage. "Clarity" is an image-quality score
(contrast + sharpness) and is reported separately from fog severity.
"""

import time

import cv2
import numpy as np

from .dehaze import dark_channel, estimate_atmosphere

# (key, label, lower bound of haze index)
CATEGORIES = [
    ("clear", "CLEAR", 0.0),
    ("light", "LIGHT FOG", 20.0),
    ("moderate", "MODERATE FOG", 40.0),
    ("dense", "DENSE FOG", 60.0),
    ("very_dense", "VERY DENSE FOG", 80.0),
]
CATEGORY_KEYS = [c[0] for c in CATEGORIES]
LOW_LIGHT_LUMA = 0.16

# Normalisation constants for the fog cues (fitted on synthetic fog; held-out accuracy in docs/BENCHMARKS.md §4).
DCP_LO, DCP_HI = 0.20, 0.80
CONTRAST_REF = 0.20
SAT_REF = 0.30
WEIGHTS = (0.6, 0.25, 0.15)
# Raw cue score -> haze index. Breakpoints are the midpoints between synthetic fog levels
# (clear | light | moderate | dense | very dense), so category bounds land on 20/40/60/80.
RAW_BREAKS = [0.0, 14.0, 20.8, 32.0, 53.0, 100.0]
INDEX_BREAKS = [0.0, 20.0, 40.0, 60.0, 80.0, 100.0]


def features(bgr: np.ndarray) -> dict:
    h, w = bgr.shape[:2]
    scale = 320 / w
    small = cv2.resize(bgr, (320, max(1, round(h * scale))), interpolation=cv2.INTER_AREA)
    img = small.astype(np.float32) / 255.0
    region = slice(int(img.shape[0] * 0.35), None)  # lower 65%: road and near scene, less sky

    dark = dark_channel(img, 7)
    a = estimate_atmosphere(img, dark)
    t = 1.0 - 0.95 * dark_channel(img / a, 7)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    sat = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)[..., 1].astype(np.float32) / 255.0
    lap = cv2.Laplacian(gray * 255.0, cv2.CV_32F)
    return {
        "haze_density": float(1.0 - np.median(t[region])),
        "contrast": float(gray[region].std()),
        "saturation": float(sat[region].mean()),
        "sharpness": float(lap[region].var()),
        "luminance": float(gray.mean()),
    }


def haze_index(f: dict) -> float:
    e_dcp = np.clip((f["haze_density"] - DCP_LO) / (DCP_HI - DCP_LO), 0, 1)
    e_con = np.clip(1 - f["contrast"] / CONTRAST_REF, 0, 1)
    e_sat = np.clip(1 - f["saturation"] / SAT_REF, 0, 1)
    wd, wc, ws = WEIGHTS
    raw = 100 * (wd * e_dcp + wc * e_con + ws * e_sat)
    return float(np.interp(raw, RAW_BREAKS, INDEX_BREAKS))


def categorize(index: float) -> tuple[str, str, float]:
    """Return (key, label, margin to nearest category boundary)."""
    for i in range(len(CATEGORIES) - 1, -1, -1):
        key, label, lo = CATEGORIES[i]
        if index >= lo:
            hi = CATEGORIES[i + 1][2] if i + 1 < len(CATEGORIES) else None
            margins = [index - lo] if i > 0 else []
            if hi is not None:
                margins.append(hi - index)
            return key, label, min(margins) if margins else 10.0
    return CATEGORIES[0][0], CATEGORIES[0][1], 10.0


def assess(bgr: np.ndarray) -> dict:
    t0 = time.perf_counter()
    f = features(bgr)
    index = haze_index(f)
    key, label, margin = categorize(index)
    confidence = 0.5 + 0.5 * min(1.0, margin / 10.0)
    clarity = 100 * (0.5 * min(1.0, f["contrast"] / CONTRAST_REF)
                     + 0.5 * min(1.0, np.log1p(f["sharpness"]) / np.log1p(600)))

    low_light = f["luminance"] < LOW_LIGHT_LUMA
    warnings = []
    if low_light:
        confidence *= 0.5
        warnings.append("Low light: fog estimate is unreliable at night or in very dark scenes.")
    if key in ("moderate", "dense", "very_dense"):
        warnings.append("Visibility appears degraded. Reduce speed and increase following distance.")

    return {
        "category": key,
        "label": label,
        "haze_index": round(index, 1),
        "confidence": round(float(confidence), 3),
        "clarity": round(float(clarity), 1),
        "low_light": low_light,
        "warnings": warnings,
        "features": {k: round(v, 4) for k, v in f.items()},
        "method": "heuristic haze index (dark channel + contrast + saturation)",
        "ms": round((time.perf_counter() - t0) * 1000, 2),
    }
