"""Evaluation metrics. Every function needs real ground truth; nothing is estimated without it."""

import cv2
import numpy as np


# ---------- fog removal (needs a clear reference image) ----------
def psnr(ref: np.ndarray, img: np.ndarray) -> float:
    mse = np.mean((ref.astype(np.float64) - img.astype(np.float64)) ** 2)
    return float("inf") if mse == 0 else float(10 * np.log10(255.0**2 / mse))


def ssim(ref: np.ndarray, img: np.ndarray) -> float:
    """Gaussian-window SSIM (Wang et al. 2004) on luminance, sigma=1.5, K1=0.01, K2=0.03."""
    a = cv2.cvtColor(ref, cv2.COLOR_BGR2GRAY).astype(np.float64) if ref.ndim == 3 else ref.astype(np.float64)
    b = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float64) if img.ndim == 3 else img.astype(np.float64)
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    blur = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5)  # noqa: E731
    mu_a, mu_b = blur(a), blur(b)
    var_a = blur(a * a) - mu_a**2
    var_b = blur(b * b) - mu_b**2
    cov = blur(a * b) - mu_a * mu_b
    s = ((2 * mu_a * mu_b + c1) * (2 * cov + c2)) / ((mu_a**2 + mu_b**2 + c1) * (var_a + var_b + c2))
    pad = 5  # ignore the border where the window is truncated
    return float(s[pad:-pad, pad:-pad].mean())


# ---------- lanes (needs a lane-marking mask) ----------
def rasterize_lanes(lanes: dict | None, w: int, h: int, thickness: int) -> tuple[np.ndarray, list[np.ndarray]]:
    mask = np.zeros((h, w), np.uint8)
    polylines = []
    for side in ("left", "right"):
        s = (lanes or {}).get(side)
        if not s:
            continue
        pts = np.array([[x * w, y * h] for x, y in s["points"]], np.int32)
        polylines.append(pts)
        cv2.polylines(mask, [pts], False, 255, thickness)
    return mask, polylines


def lane_metrics(lanes: dict | None, gt_mask: np.ndarray) -> dict:
    h, w = gt_mask.shape[:2]
    tol = max(3, w // 120)
    gt = (gt_mask > 127).astype(np.uint8) * 255
    gt_thick = cv2.dilate(gt, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * tol + 1, 2 * tol + 1)))
    pred, polylines = rasterize_lanes(lanes, w, h, 2 * tol)

    tp_px = int(np.count_nonzero(pred & gt_thick))
    pred_px, gt_px = int(np.count_nonzero(pred)), int(np.count_nonzero(gt_thick))
    precision = tp_px / pred_px if pred_px else None
    recall = int(np.count_nonzero(gt_thick & pred)) / gt_px if gt_px else None
    union = int(np.count_nonzero(pred | gt_thick))
    iou = tp_px / union if union else None
    f1 = (2 * precision * recall / (precision + recall)) if precision and recall else 0.0 if pred_px and gt_px else None

    # Lane-level matching: close gaps between dashes so each marking line is one component,
    # widen by the tolerance, then a prediction matches the lane most of its points fall on.
    closing = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(3, w // 40), max(3, h // 6)))
    merged = cv2.dilate(cv2.morphologyEx(gt, cv2.MORPH_CLOSE, closing),
                        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * tol + 1, 2 * tol + 1)))
    # Lane lines converge at the vanishing point; count lanes in the lower 60% where they are separate.
    merged[: int(h * 0.4)] = 0
    n, labels, stats, _ = cv2.connectedComponentsWithStats(merged)
    gt_lanes = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] >= 0.0008 * w * h]
    hit, tp, fp = set(), 0, 0
    for pts in polylines:
        inside = [(x, y) for x, y in _densify(pts) if 0 <= x < w and 0 <= y < h]
        on_lane = [int(labels[y, x]) for x, y in inside if labels[y, x] in gt_lanes]
        if inside and len(on_lane) >= 0.5 * len(inside):
            hit.add(max(set(on_lane), key=on_lane.count))
            tp += 1
        else:
            fp += 1
    fn = len([c for c in gt_lanes if c not in hit])
    return {"precision": precision, "recall": recall, "f1": f1, "iou": iou,
            "lane_tp": tp, "lane_fp": fp, "lane_fn": fn, "gt_lanes": len(gt_lanes)}


def _densify(pts: np.ndarray) -> list[tuple[int, int]]:
    out = []
    for (x0, y0), (x1, y1) in zip(pts[:-1], pts[1:]):
        n = max(abs(x1 - x0), abs(y1 - y0), 1)
        for t in np.linspace(0, 1, n, endpoint=False):
            out.append((int(round(x0 + (x1 - x0) * t)), int(round(y0 + (y1 - y0) * t))))
    return out


# ---------- object detection (needs YOLO-format labels with COCO class ids) ----------
def parse_yolo_labels(text: str) -> list[dict]:
    from ..inference.detector import COCO_NAMES

    boxes = []
    for line in text.strip().splitlines():
        parts = line.split()
        if len(parts) != 5:
            raise ValueError(f"Bad label line: {line[:60]!r} (expected: class cx cy w h)")
        cls, cx, cy, bw, bh = int(parts[0]), *map(float, parts[1:])
        if not (0 <= cls < len(COCO_NAMES)):
            raise ValueError(f"Class id {cls} is not a COCO-80 id")
        boxes.append({"label": COCO_NAMES[cls], "box": [cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2]})
    return boxes


def box_iou(a: list[float], b: list[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def match_detections(preds: list[dict], gts: list[dict], iou_thr: float = 0.5) -> dict:
    """Greedy per-class matching. Returns per-prediction TP flags (for AP) and counts."""
    used = set()
    scored = []
    for p in sorted(preds, key=lambda d: -d["confidence"]):
        best, best_j = 0.0, None
        for j, g in enumerate(gts):
            if j in used or g["label"] != p["label"]:
                continue
            iou = box_iou(p["box"], g["box"])
            if iou > best:
                best, best_j = iou, j
        is_tp = best_j is not None and best >= iou_thr
        if is_tp:
            used.add(best_j)
        scored.append({"label": p["label"], "confidence": p["confidence"], "tp": is_tp})
    gt_counts: dict[str, int] = {}
    for g in gts:
        gt_counts[g["label"]] = gt_counts.get(g["label"], 0) + 1
    tp = sum(s["tp"] for s in scored)
    return {"scored": scored, "gt_counts": gt_counts, "tp": tp, "fp": len(scored) - tp, "fn": len(gts) - tp}


def average_precision(scored: list[dict], n_gt: int) -> float | None:
    """VOC all-point interpolated AP over detections above the run's confidence threshold."""
    if n_gt == 0:
        return None
    scored = sorted(scored, key=lambda s: -s["confidence"])
    tps = np.cumsum([s["tp"] for s in scored])
    fps = np.cumsum([not s["tp"] for s in scored])
    if len(scored) == 0:
        return 0.0
    recall = tps / n_gt
    precision = tps / np.maximum(tps + fps, 1e-9)
    mrec = np.concatenate([[0.0], recall, [1.0]])
    mpre = np.concatenate([[0.0], precision, [0.0]])
    for i in range(len(mpre) - 2, -1, -1):
        mpre[i] = max(mpre[i], mpre[i + 1])
    idx = np.where(mrec[1:] != mrec[:-1])[0]
    return float(np.sum((mrec[idx + 1] - mrec[idx]) * mpre[idx + 1]))
