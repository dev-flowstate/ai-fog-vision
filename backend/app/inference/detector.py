"""YOLO11n (Ultralytics, COCO-80, AGPL-3.0) object detection through ONNX Runtime."""

import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
import psutil

COCO_NAMES = [
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat",
    "traffic light", "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat", "dog",
    "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella",
    "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard", "sports ball", "kite",
    "baseball bat", "baseball glove", "skateboard", "surfboard", "tennis racket", "bottle",
    "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
    "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch", "potted plant",
    "bed", "dining table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard", "cell phone",
    "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase", "scissors",
    "teddy bear", "hair drier", "toothbrush",
]

# Road-relevant COCO classes reported by default.
ROAD_CLASSES = {
    "person", "bicycle", "car", "motorcycle", "bus", "train", "truck", "traffic light",
    "stop sign", "dog", "horse", "cow",
}


class ObjectDetector:
    def __init__(self, model_path: Path, providers: list[str], threads: int = 0):
        opts = ort.SessionOptions()
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        opts.intra_op_num_threads = threads or (psutil.cpu_count(logical=False) or 1)
        self.session = ort.InferenceSession(str(model_path), opts, providers=providers)
        inp = self.session.get_inputs()[0]
        self.input_name = inp.name
        self.size = int(inp.shape[2])
        self.model_path = Path(model_path)
        self.active_providers = self.session.get_providers()

    def _letterbox(self, bgr: np.ndarray) -> tuple[np.ndarray, float, int, int]:
        h, w = bgr.shape[:2]
        r = min(self.size / h, self.size / w)
        nh, nw = round(h * r), round(w * r)
        resized = cv2.resize(bgr, (nw, nh), interpolation=cv2.INTER_LINEAR)
        top, left = (self.size - nh) // 2, (self.size - nw) // 2
        canvas = np.full((self.size, self.size, 3), 114, np.uint8)
        canvas[top:top + nh, left:left + nw] = resized
        return canvas, r, left, top

    def detect(self, bgr: np.ndarray, conf: float = 0.35, iou: float = 0.45,
               classes: set[str] | None = ROAD_CLASSES) -> tuple[list[dict], float]:
        t0 = time.perf_counter()
        h, w = bgr.shape[:2]
        canvas, r, left, top = self._letterbox(bgr)
        blob = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).transpose(2, 0, 1)[None].astype(np.float32) / 255.0
        out = self.session.run(None, {self.input_name: blob})[0][0].T  # (8400, 4 + 80)

        scores = out[:, 4:]
        cls_ids = scores.argmax(axis=1)
        confs = scores[np.arange(len(scores)), cls_ids]
        keep = confs >= conf
        if classes is not None:
            allowed = np.array([COCO_NAMES[i] in classes for i in range(len(COCO_NAMES))])
            keep &= allowed[cls_ids]
        boxes, confs, cls_ids = out[keep, :4], confs[keep], cls_ids[keep]

        detections: list[dict] = []
        if len(boxes):
            xywh = np.stack([boxes[:, 0] - boxes[:, 2] / 2, boxes[:, 1] - boxes[:, 3] / 2,
                             boxes[:, 2], boxes[:, 3]], axis=1)
            idx = cv2.dnn.NMSBoxesBatched(xywh.tolist(), confs.tolist(), cls_ids.tolist(), conf, iou)
            for i in np.array(idx).flatten():
                x, y, bw, bh = xywh[i]
                x1 = float(np.clip((x - left) / r, 0, w))
                y1 = float(np.clip((y - top) / r, 0, h))
                x2 = float(np.clip((x + bw - left) / r, 0, w))
                y2 = float(np.clip((y + bh - top) / r, 0, h))
                detections.append({
                    "label": COCO_NAMES[int(cls_ids[i])],
                    "confidence": round(float(confs[i]), 3),
                    "box": [round(x1 / w, 4), round(y1 / h, 4), round(x2 / w, 4), round(y2 / h, 4)],
                })
        detections.sort(key=lambda d: -d["confidence"])
        return detections, round((time.perf_counter() - t0) * 1000, 2)
