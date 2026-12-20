"""Classical lane-boundary detection with explicit, inspectable confidence.

Pipeline: CLAHE on lightness -> morphological top-hat (thin bright markings) + yellow mask ->
trapezoid ROI -> bird's-eye warp -> sliding-window search -> 2nd-order polynomial fit.

Rules this module follows:
  * A boundary is only drawn over the vertical span where marking pixels were found.
    Nothing is extrapolated or carried over from previous frames when a side is missing.
  * Metric curvature is only reported when the user supplies a calibration.
  * Lane-departure awareness is only reported when the user confirms the camera is mounted
    at the vehicle centre line. It never issues steering or braking commands.
"""

import time
from collections import deque
from dataclasses import asdict, dataclass

import cv2
import numpy as np

WORK_W = 640
BEV_W, BEV_H = 400, 480
N_WINDOWS = 12
HIGH_CONF, LOW_CONF = 0.7, 0.4
CORRIDOR_CONF = 0.6
# Geometric plausibility (bird's-eye pixels). Tuned on synthetic curved roads and real night-fog footage.
MIN_SPAN = 0.15         # >= 15% of the region's depth: a single dash of a dashed line spans ~0.18-0.21
MAX_SLOPE = 1.0         # at most 45 degrees from the direction of travel
MIN_RADIUS_BEV = 0.8 * BEV_H
CONFIRM_M, CONFIRM_N = 3, 5  # video/live: a boundary must be seen in 3 of the last 5 frames


@dataclass
class LaneCalibration:
    horizon: float = 0.60  # top of the road trapezoid, fraction of image height
    bottom: float = 0.96
    top_width: float = 0.16  # trapezoid width at the horizon, fraction of image width
    bottom_width: float = 0.96
    center_x: float = 0.5
    camera_centered: bool = False  # user confirms camera is on the vehicle centre line
    lane_width_m: float = 3.5
    bev_depth_m: float | None = None  # road length covered by the trapezoid (metres), for metric curvature

    @classmethod
    def from_dict(cls, data: dict | None) -> "LaneCalibration":
        if not data:
            return cls()
        known = {k: v for k, v in data.items() if k in cls.__dataclass_fields__}
        return cls(**known)


def confidence_level(conf: float) -> str:
    if conf >= HIGH_CONF:
        return "high"
    if conf >= LOW_CONF:
        return "uncertain"
    return "unreliable"


class LaneDetector:
    """Create one per stream; holds light temporal smoothing state for video/live."""

    def __init__(self, calibration: LaneCalibration | None = None):
        self.cal = calibration or LaneCalibration()
        self._prev: dict[str, np.ndarray] = {}
        self._seen: dict[str, deque] = {"left": deque(maxlen=CONFIRM_N), "right": deque(maxlen=CONFIRM_N)}
        self._clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8))

    # ---------- geometry ----------
    def _src_points(self, w: int, h: int) -> np.ndarray:
        c = self.cal
        cx, hy, by = c.center_x * w, c.horizon * h, c.bottom * h
        tw, bw = c.top_width * w / 2, c.bottom_width * w / 2
        return np.float32([[cx - tw, hy], [cx + tw, hy], [cx + bw, by], [cx - bw, by]])

    @staticmethod
    def _dst_points() -> np.ndarray:
        return np.float32([[BEV_W * 0.2, 0], [BEV_W * 0.8, 0], [BEV_W * 0.8, BEV_H], [BEV_W * 0.2, BEV_H]])

    # ---------- marking mask ----------
    def _mask(self, bgr: np.ndarray, src: np.ndarray) -> tuple[np.ndarray, float]:
        h, w = bgr.shape[:2]
        hls = cv2.cvtColor(bgr, cv2.COLOR_BGR2HLS)
        hue, light, sat = hls[..., 0], hls[..., 1], hls[..., 2]
        light_eq = self._clahe.apply(light)
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (max(9, w // 28), 3))
        tophat = cv2.morphologyEx(light_eq, cv2.MORPH_TOPHAT, kernel)

        roi = np.zeros((h, w), np.uint8)
        widen = np.float32([[-w * 0.04, 0], [w * 0.04, 0], [w * 0.04, 0], [-w * 0.04, 0]])
        cv2.fillConvexPoly(roi, (src + widen).astype(np.int32), 1)
        roi_vals = tophat[roi > 0]
        thr = float(max(22.0, np.percentile(roi_vals, 97))) if roi_vals.size else 255.0

        # White paint is unsaturated; vegetation and coloured clutter are not. Yellow paint has its own path.
        white = (tophat > thr) & (sat < 70)
        yellow = (hue >= 15) & (hue <= 35) & (sat > 90) & (light > 70)
        mask = ((white | yellow) & (roi > 0)).astype(np.uint8)
        # Drop isolated specks (texture noise amplified by CLAHE) and compact, filled bright blobs
        # (street lamps, headlight glare). Painted markings are thin and elongated.
        n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        if n > 1:
            area = stats[:, cv2.CC_STAT_AREA].astype(np.float32)
            bw = np.maximum(stats[:, cv2.CC_STAT_WIDTH], 1).astype(np.float32)
            bh = np.maximum(stats[:, cv2.CC_STAT_HEIGHT], 1).astype(np.float32)
            fill = area / (bw * bh)
            aspect = np.maximum(bw, bh) / np.minimum(bw, bh)
            blob = (area >= max(60, (w * h) // 3000)) & (fill > 0.55) & (aspect < 2.5)
            keep = (area >= max(10, (w * h) // 25000)) & ~blob
            keep[0] = False
            mask = keep[labels].astype(np.uint8)
        return mask, thr

    # ---------- per-side search ----------
    @staticmethod
    def _search(nz_y: np.ndarray, nz_x: np.ndarray, base: int) -> tuple[np.ndarray, int]:
        win_h = BEV_H // N_WINDOWS
        margin, minpix = int(BEV_W * 0.07), 15
        x_cur, hits, chosen = base, 0, []
        for i in range(N_WINDOWS):
            y_lo, y_hi = BEV_H - (i + 1) * win_h, BEV_H - i * win_h
            good = np.nonzero((nz_y >= y_lo) & (nz_y < y_hi) & (nz_x >= x_cur - margin) & (nz_x < x_cur + margin))[0]
            if len(good) >= minpix:
                hits += 1
                x_cur = int(nz_x[good].mean())
            chosen.append(good)
        return np.concatenate(chosen) if chosen else np.array([], int), hits

    def _fit_side(self, ys: np.ndarray, xs: np.ndarray, hits: int) -> dict | None:
        if len(ys) < 45 or hits < 3:
            return None
        coeffs = np.polyfit(ys, xs, 2)
        rmse = float(np.sqrt(np.mean((np.polyval(coeffs, ys) - xs) ** 2)))
        span = float((ys.max() - ys.min()) / BEV_H)
        if not self._plausible(coeffs, float(ys.min()), float(ys.max()), span):
            return None
        margin = BEV_W * 0.07
        conf = (0.35 * min(1.0, span)
                + 0.20 * hits / N_WINDOWS
                + 0.20 * min(1.0, len(ys) / 450)
                + 0.25 * (1 - min(1.0, rmse / (margin * 0.5))))
        return {"coeffs": coeffs, "conf": conf, "y_min": float(ys.min()), "y_max": float(ys.max()),
                "pixels": int(len(ys)), "rmse_px": round(rmse, 2)}

    # ---------- main ----------
    def detect(self, bgr: np.ndarray, temporal: bool = False) -> dict:
        t0 = time.perf_counter()
        oh, ow = bgr.shape[:2]
        scale = WORK_W / ow
        work = cv2.resize(bgr, (WORK_W, round(oh * scale)), interpolation=cv2.INTER_AREA)
        h, w = work.shape[:2]

        src, dst = self._src_points(w, h), self._dst_points()
        m, m_inv = cv2.getPerspectiveTransform(src, dst), cv2.getPerspectiveTransform(dst, src)
        mask, thr = self._mask(work, src)
        bev = cv2.warpPerspective(mask, m, (BEV_W, BEV_H), flags=cv2.INTER_NEAREST)

        nz_y, nz_x = np.nonzero(bev)
        hist = np.convolve(bev[BEV_H // 2:].sum(axis=0).astype(np.float32), np.ones(15) / 15, mode="same")
        mid = BEV_W // 2
        sides: dict[str, dict | None] = {}
        for name, lo, hi in (("left", 0, mid), ("right", mid, BEV_W)):
            seg = hist[lo:hi]
            if seg.size == 0 or seg.max() < 2:
                sides[name] = None
                continue
            idx, hits = self._search(nz_y, nz_x, lo + int(seg.argmax()))
            sides[name] = self._fit_side(nz_y[idx], nz_x[idx], hits)

        self._confirm(sides, temporal)
        sanity = self._sanity(sides)
        self._temporal(sides, temporal)

        result = {"left": None, "right": None, "center": None, "corridor": None}
        for name in ("left", "right"):
            s = sides[name]
            if s is None:
                continue
            ys = np.linspace(s["y_min"], s["y_max"], 24)
            result[name] = {
                "confidence": round(s["conf"], 3),
                "level": confidence_level(s["conf"]),
                "points": self._to_image(np.polyval(s["coeffs"], ys), ys, m_inv, w, h),
                "pixels": s["pixels"],
                "fit_rmse_px": s["rmse_px"],
            }

        left, right = sides["left"], sides["right"]
        both_ok = left is not None and right is not None and sanity["ok"]
        if both_ok and min(left["conf"], right["conf"]) >= LOW_CONF:
            y0, y1 = max(left["y_min"], right["y_min"]), min(left["y_max"], right["y_max"])
            if y1 > y0:
                ys = np.linspace(y0, y1, 24)
                xl, xr = np.polyval(left["coeffs"], ys), np.polyval(right["coeffs"], ys)
                result["center"] = {"points": self._to_image((xl + xr) / 2, ys, m_inv, w, h)}
                if min(left["conf"], right["conf"]) >= CORRIDOR_CONF:
                    poly = self._to_image(xl, ys, m_inv, w, h) + self._to_image(xr[::-1], ys[::-1], m_inv, w, h)
                    result["corridor"] = {"points": poly}

        result.update({
            "status": self._status(sides, sanity),
            "sanity": sanity,
            "curvature": self._curvature(sides, sanity),
            "position": self._position(sides, sanity),
            "mask_threshold": round(thr, 1),
            "calibration": asdict(self.cal),
            "ms": round((time.perf_counter() - t0) * 1000, 2),
        })
        return result

    # ---------- helpers ----------
    @staticmethod
    def _plausible(coeffs: np.ndarray, y_min: float, y_max: float, span: float) -> bool:
        """Geometric gate: a lane boundary covers a good part of the road region, runs roughly along
        the direction of travel and does not bend tighter than a road (rejects lamp/glare streaks)."""
        if span < MIN_SPAN:
            return False
        a, b, _ = coeffs
        slopes = 2 * a * np.linspace(y_min, y_max, 5) + b
        if np.abs(slopes).max() > MAX_SLOPE:
            return False
        radius = (1 + slopes[-1] ** 2) ** 1.5 / max(abs(2 * a), 1e-9)
        return radius >= MIN_RADIUS_BEV

    @staticmethod
    def _to_image(xs: np.ndarray, ys: np.ndarray, m_inv: np.ndarray, w: int, h: int) -> list[list[float]]:
        pts = np.stack([xs, ys], axis=1).astype(np.float32)[None]
        img = cv2.perspectiveTransform(pts, m_inv)[0]
        return [[round(float(x) / w, 4), round(float(y) / h, 4)] for x, y in img]

    @staticmethod
    def _sanity(sides: dict) -> dict:
        left, right = sides["left"], sides["right"]
        if left is None or right is None:
            return {"ok": left is not None or right is not None, "checked": False, "reason": "single boundary"}
        y0, y1 = max(left["y_min"], right["y_min"]), min(left["y_max"], right["y_max"])
        if y1 - y0 < BEV_H * 0.15:
            ys = np.array([BEV_H * 0.9])
        else:
            ys = np.linspace(y0, y1, 6)
        widths = np.polyval(right["coeffs"], ys) - np.polyval(left["coeffs"], ys)
        mean_w = float(widths.mean())
        if widths.min() <= 0:
            reason, ok = "boundaries cross", False
        elif not (BEV_W * 0.25 <= mean_w <= BEV_W * 0.95):
            reason, ok = "implausible lane width", False
        elif widths.std() / mean_w > 0.22:
            reason, ok = "boundaries not parallel", False
        else:
            reason, ok = "", True
        if not ok:
            left["conf"] *= 0.6
            right["conf"] *= 0.6
        return {"ok": ok, "checked": True, "reason": reason, "lane_width_bev_px": round(mean_w, 1)}

    def _confirm(self, sides: dict, temporal: bool) -> None:
        """Video/live only: draw a boundary once it was observed in CONFIRM_M of the last CONFIRM_N
        frames. Suppresses flickering glare/edge streaks; never adds a boundary that was not seen."""
        if not temporal:
            for d in self._seen.values():
                d.clear()
            return
        for name in ("left", "right"):
            self._seen[name].append(sides[name] is not None)
            if sum(self._seen[name]) < CONFIRM_M:
                sides[name] = None

    def _temporal(self, sides: dict, temporal: bool) -> None:
        if not temporal:
            self._prev.clear()
            return
        for name in ("left", "right"):
            s = sides[name]
            if s is None or s["conf"] < LOW_CONF:
                self._prev.pop(name, None)  # never carry a boundary into a frame where it was not seen
                continue
            prev = self._prev.get(name)
            if prev is not None:
                jump = abs(np.polyval(prev, BEV_H) - np.polyval(s["coeffs"], BEV_H))
                if jump > BEV_W * 0.15:
                    s["conf"] *= 0.85
                else:
                    s["coeffs"] = 0.6 * s["coeffs"] + 0.4 * prev
            self._prev[name] = s["coeffs"].copy()

    @staticmethod
    def _status(sides: dict, sanity: dict) -> str:
        confs = [s["conf"] for s in (sides["left"], sides["right"]) if s is not None]
        if not confs:
            return "NOT_DETECTED"
        if len(confs) == 2 and min(confs) >= HIGH_CONF and sanity["ok"]:
            return "TRACKING"
        if max(confs) >= LOW_CONF:
            return "PARTIAL"
        return "UNRELIABLE"

    def _curvature(self, sides: dict, sanity: dict) -> dict:
        usable = [s for s in (sides["left"], sides["right"]) if s is not None and s["conf"] >= LOW_CONF]
        if not usable:
            return {"direction": None, "radius_px": None, "radius_m": None, "calibrated": False}
        a, b, _ = np.mean([s["coeffs"] for s in usable], axis=0)
        y = BEV_H
        radius_px = float((1 + (2 * a * y + b) ** 2) ** 1.5 / max(abs(2 * a), 1e-9))
        direction = "straight" if radius_px > 6 * BEV_H else ("right" if a > 0 else "left")
        radius_m = None
        lane_px = sanity.get("lane_width_bev_px")
        if self.cal.bev_depth_m and lane_px and sanity.get("ok"):
            xm, ym = self.cal.lane_width_m / lane_px, self.cal.bev_depth_m / BEV_H
            am, bm = a * xm / ym**2, b * xm / ym
            radius_m = float((1 + (2 * am * y * ym + bm) ** 2) ** 1.5 / max(abs(2 * am), 1e-9))
        return {
            "direction": direction,
            "radius_px": round(min(radius_px, 1e6), 1),
            "radius_m": round(min(radius_m, 1e5), 1) if radius_m else None,
            "calibrated": radius_m is not None,
        }

    def _position(self, sides: dict, sanity: dict) -> dict:
        left, right = sides["left"], sides["right"]
        out = {"lane_center_offset": None, "departure": None,
               "departure_available": self.cal.camera_centered,
               "note": None if self.cal.camera_centered else "Departure awareness needs a centred, calibrated camera."}
        if not (left and right and sanity["ok"] and min(left["conf"], right["conf"]) >= LOW_CONF):
            return out
        xl, xr = np.polyval(left["coeffs"], BEV_H), np.polyval(right["coeffs"], BEV_H)
        offset = float((BEV_W / 2 - (xl + xr) / 2) / (xr - xl))  # +: camera right of lane centre
        out["lane_center_offset"] = round(offset, 3)
        if self.cal.camera_centered:
            out["departure"] = "drifting_right" if offset > 0.25 else "drifting_left" if offset < -0.25 else "centered"
        return out
