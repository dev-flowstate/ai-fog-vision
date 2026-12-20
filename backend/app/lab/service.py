"""Vision Lab: datasets, automated test runs, reports and regression comparison.

Only measured values are reported. Metrics that need ground truth (PSNR/SSIM, lane P/R/F1/IoU,
detection P/R/mAP, fog accuracy) are computed only for items that carry that ground truth.
"""

import csv
import io
import json
import re
import shutil
import sqlite3
import threading
import time
import uuid
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
import psutil
from fastapi import HTTPException

from ..inference import visibility
from ..inference.pipeline import PipelineOptions, render_overlays
from ..security import decode_image, limit_side
from ..services.jobs import Job
from ..services.video import VIDEO_EXTENSIONS, VideoError, probe
from . import metrics
from .synthetic import FOG_VISIBILITY_M, ground_plane_depth, add_fog, road_scene

CATEGORIES = [
    "clear", "light", "moderate", "dense", "very_dense", "smog", "highway", "urban", "night",
    "headlight_glare", "wet_road", "curved_road", "faded_markings", "missing_markings",
    "vehicles", "pedestrians", "motorcycles",
]
FOG_KEYS = set(visibility.CATEGORY_KEYS)
GT_KINDS = {"reference", "lane_mask", "labels"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp"}
VIDEO_SAMPLE_FRAMES = 90
LAB_MAX_SIDE = 1280

SCHEMA = """
CREATE TABLE IF NOT EXISTS datasets (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL, filename TEXT, kind TEXT NOT NULL, categories TEXT,
    path TEXT NOT NULL, reference TEXT, lane_mask TEXT, labels TEXT, created_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL, label TEXT, created_at REAL NOT NULL, finished_at REAL,
    status TEXT NOT NULL, version TEXT, options TEXT, summary TEXT, error TEXT);
CREATE TABLE IF NOT EXISTS results (
    run_id TEXT NOT NULL, item_id TEXT NOT NULL, status TEXT NOT NULL, error TEXT, data TEXT,
    PRIMARY KEY (run_id, item_id));
"""


def _mean(vals: list) -> float | None:
    vals = [v for v in vals if v is not None and np.isfinite(v)]
    return round(float(np.mean(vals)), 4) if vals else None


class Lab:
    def __init__(self, state):
        self.state = state
        self.root = Path(state.storage.lab_dir)
        (self.root / "datasets").mkdir(parents=True, exist_ok=True)
        (self.root / "runs").mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(str(self.root / "lab.db"), check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        with self._lock:
            self._db.executescript(SCHEMA)

    # ---------- db helpers ----------
    def _q(self, sql: str, args: tuple = (), one: bool = False):
        with self._lock:
            cur = self._db.execute(sql, args)
            rows = cur.fetchall()
            self._db.commit()
        rows = [dict(r) for r in rows]
        return (rows[0] if rows else None) if one else rows

    def _item_dir(self, dataset_id: str) -> Path:
        d = self.root / "datasets" / dataset_id
        d.mkdir(parents=True, exist_ok=True)
        return d

    # ---------- datasets ----------
    def create_dataset(self, name: str) -> dict:
        name = name.strip()[:120]
        if not name:
            raise HTTPException(422, "Dataset name is required")
        ds_id = uuid.uuid4().hex
        self._q("INSERT INTO datasets VALUES (?,?,?)", (ds_id, name, time.time()))
        return self.get_dataset(ds_id)

    def list_datasets(self) -> list[dict]:
        rows = self._q("SELECT d.*, (SELECT COUNT(*) FROM items i WHERE i.dataset_id = d.id) AS item_count, "
                       "(SELECT COUNT(*) FROM runs r WHERE r.dataset_id = d.id) AS run_count "
                       "FROM datasets d ORDER BY created_at DESC")
        return rows

    def get_dataset(self, ds_id: str) -> dict:
        ds = self._q("SELECT * FROM datasets WHERE id = ?", (ds_id,), one=True)
        if ds is None:
            raise HTTPException(404, "Dataset not found")
        items = self._q("SELECT * FROM items WHERE dataset_id = ? ORDER BY created_at", (ds_id,))
        for it in items:
            it["categories"] = json.loads(it["categories"] or "[]")
            it["ground_truth"] = {k: bool(it.pop(k)) for k in ("reference", "lane_mask", "labels")}
            it.pop("path", None)
        ds["items"] = items
        ds["runs"] = self.list_runs(ds_id)
        return ds

    def delete_dataset(self, ds_id: str) -> None:
        self.get_dataset(ds_id)
        for run in self._q("SELECT id FROM runs WHERE dataset_id = ?", (ds_id,)):
            shutil.rmtree(self.root / "runs" / run["id"], ignore_errors=True)
            self._q("DELETE FROM results WHERE run_id = ?", (run["id"],))
        self._q("DELETE FROM runs WHERE dataset_id = ?", (ds_id,))
        self._q("DELETE FROM items WHERE dataset_id = ?", (ds_id,))
        self._q("DELETE FROM datasets WHERE id = ?", (ds_id,))
        shutil.rmtree(self.root / "datasets" / ds_id, ignore_errors=True)

    @staticmethod
    def _clean_categories(cats: list[str]) -> list[str]:
        bad = [c for c in cats if c not in CATEGORIES]
        if bad:
            raise HTTPException(422, f"Unknown categories: {', '.join(bad)}")
        return sorted(set(cats))

    def add_item(self, ds_id: str, filename: str, data: bytes, categories: list[str]) -> dict:
        self.get_dataset(ds_id)
        cats = self._clean_categories(categories)
        ext = Path(filename or "").suffix.lower()
        item_id = uuid.uuid4().hex
        d = self._item_dir(ds_id)
        if ext in IMAGE_EXT:
            bgr = limit_side(decode_image(data, self.state.settings), LAB_MAX_SIDE)
            path = d / f"{item_id}.png"
            cv2.imwrite(str(path), bgr)
            kind = "image"
        elif ext in VIDEO_EXTENSIONS:
            if len(data) > self.state.settings.max_upload_size * 1024 * 1024:
                raise HTTPException(413, "Video too large")
            path = d / f"{item_id}{ext}"
            path.write_bytes(data)
            try:
                probe(path)
            except VideoError as exc:
                path.unlink(missing_ok=True)
                raise HTTPException(422, f"{filename}: {exc}") from exc
            kind = "video"
        else:
            raise HTTPException(415, f"{filename}: unsupported file type")
        self._q("INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?)",
                (item_id, ds_id, (filename or "")[:200], kind, json.dumps(cats), str(path), None, None, None, time.time()))
        return {"id": item_id, "filename": filename, "kind": kind, "categories": cats}

    def _item(self, item_id: str) -> dict:
        it = self._q("SELECT * FROM items WHERE id = ?", (item_id,), one=True)
        if it is None:
            raise HTTPException(404, "Item not found")
        return it

    def set_categories(self, item_id: str, categories: list[str]) -> dict:
        self._item(item_id)
        cats = self._clean_categories(categories)
        self._q("UPDATE items SET categories = ? WHERE id = ?", (json.dumps(cats), item_id))
        return {"id": item_id, "categories": cats}

    def delete_item(self, item_id: str) -> None:
        it = self._item(item_id)
        for key in ("path", "reference", "lane_mask", "labels"):
            if it[key]:
                Path(it[key]).unlink(missing_ok=True)
        self._q("DELETE FROM items WHERE id = ?", (item_id,))

    def attach_ground_truth(self, item_id: str, kind: str, data: bytes) -> dict:
        if kind not in GT_KINDS:
            raise HTTPException(422, f"kind must be one of {sorted(GT_KINDS)}")
        it = self._item(item_id)
        if it["kind"] != "image":
            raise HTTPException(422, "Ground truth is supported for image items only")
        d = Path(it["path"]).parent
        if kind == "labels":
            try:
                metrics.parse_yolo_labels(data.decode("utf-8"))
            except (UnicodeDecodeError, ValueError) as exc:
                raise HTTPException(422, f"Invalid YOLO labels: {exc}") from exc
            path = d / f"{item_id}_labels.txt"
            path.write_bytes(data)
        else:
            img = decode_image(data, self.state.settings)
            path = d / f"{item_id}_{kind}.png"
            cv2.imwrite(str(path), cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if kind == "lane_mask" else img)
        self._q(f"UPDATE items SET {kind} = ? WHERE id = ?", (str(path), item_id))  # kind is whitelisted
        return {"id": item_id, "ground_truth": kind}

    def generate_synthetic(self, ds_id: str, n_scenes: int, seed: int) -> dict:
        """Procedural roads x 5 Koschmieder fog levels, each with reference, lane mask and fog label."""
        self.get_dataset(ds_id)
        n_scenes = int(np.clip(n_scenes, 1, 20))
        rng = np.random.default_rng(seed)
        d = self._item_dir(ds_id)
        depth = ground_plane_depth(540, 960)
        created = 0
        for i in range(n_scenes):
            curve = float(rng.uniform(-0.6, 0.6))
            clear, mask = road_scene(960, 540, seed=seed * 1000 + i, curve=curve)
            for cat, vis in FOG_VISIBILITY_M.items():
                item_id = uuid.uuid4().hex
                img = add_fog(clear, depth, vis, rng=rng)
                paths = {k: d / f"{item_id}{suffix}.png" for k, suffix in
                         (("path", ""), ("reference", "_reference"), ("lane_mask", "_lane_mask"))}
                cv2.imwrite(str(paths["path"]), img)
                cv2.imwrite(str(paths["reference"]), clear)
                cv2.imwrite(str(paths["lane_mask"]), mask)
                cats = [cat, "highway"] + (["curved_road"] if abs(curve) > 0.3 else [])
                name = f"synthetic_s{seed}_{i:02d}_{cat}" + (f"_V{int(vis)}m" if vis else "")
                self._q("INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (item_id, ds_id, name, "image", json.dumps(sorted(cats)), str(paths["path"]),
                         str(paths["reference"]), str(paths["lane_mask"]), None, time.time()))
                created += 1
        return {"created": created}

    # ---------- runs ----------
    def list_runs(self, ds_id: str | None = None) -> list[dict]:
        sql = "SELECT id, dataset_id, label, created_at, finished_at, status, version, summary, error FROM runs"
        rows = self._q(sql + (" WHERE dataset_id = ?" if ds_id else "") + " ORDER BY created_at DESC",
                       (ds_id,) if ds_id else ())
        for r in rows:
            r["version"] = json.loads(r["version"] or "{}")
            s = json.loads(r.pop("summary") or "null")
            r["headline"] = None if not s else {
                "total": s["total"], "succeeded": s["succeeded"], "failed": s["failed"],
                "mean_ms": (s["latency_ms"].get("total") or {}).get("mean"),
            }
        return rows

    def start_run(self, ds_id: str, label: str, options: PipelineOptions) -> dict:
        ds = self.get_dataset(ds_id)
        if not ds["items"]:
            raise HTTPException(422, "Dataset has no items")
        run_id = uuid.uuid4().hex
        p = self.state.pipeline
        version = p.version(options) if p else {"engine": "remote", "hash": "remote"}
        self._q("INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?)",
                (run_id, ds_id, (label or "")[:80], time.time(), None, "queued", json.dumps(version),
                 options.model_dump_json(), None, None))
        out_dir = self.root / "runs" / run_id
        out_dir.mkdir(parents=True)
        job = Job(id=run_id, kind="lab_run", dir=out_dir, params={"dataset_id": ds_id, "label": label})
        self.state.jobs.submit(job, lambda j: self._run(j, ds_id, options))
        return {"run_id": run_id, "version": version}

    def _run(self, job: Job, ds_id: str, options: PipelineOptions) -> dict:
        items = self._q("SELECT * FROM items WHERE dataset_id = ? ORDER BY created_at", (ds_id,))
        self._q("UPDATE runs SET status = 'processing' WHERE id = ?", (job.id,))
        job.update(0, len(items), "testing")
        proc = psutil.Process()
        psutil.cpu_percent(interval=None)
        cpu_samples, rss_samples = [], []
        t_start = time.time()
        try:
            for n, it in enumerate(items, start=1):
                job.check_cancel()
                try:
                    data = self._evaluate_item(it, options, job.dir)
                    status, error = "ok", None
                except Exception as exc:  # recorded per item; the run continues
                    data, status, error = {}, "failed", f"{type(exc).__name__}: {exc}"[:500]
                data["categories"] = json.loads(it["categories"] or "[]")
                data["filename"] = it["filename"]
                data["kind"] = it["kind"]
                cpu_samples.append(psutil.cpu_percent(interval=None))
                rss_samples.append(proc.memory_info().rss / 1024**2)
                self._q("INSERT OR REPLACE INTO results VALUES (?,?,?,?,?)",
                        (job.id, it["id"], status, error, json.dumps(data)))
                job.update(n)
        except Exception as exc:
            status = "cancelled" if type(exc).__name__ == "JobCancelled" else "failed"
            self._q("UPDATE runs SET status = ?, finished_at = ?, error = ? WHERE id = ?",
                    (status, time.time(), None if status == "cancelled" else str(exc)[:500], job.id))
            raise
        elapsed = time.time() - t_start
        summary = self._summarize(job.id, elapsed, cpu_samples, rss_samples)
        self._q("UPDATE runs SET status = 'completed', finished_at = ?, summary = ? WHERE id = ?",
                (time.time(), json.dumps(summary), job.id))
        return summary

    def _evaluate_item(self, it: dict, options: PipelineOptions, out_dir: Path) -> dict:
        engine = self.state.engine
        if it["kind"] == "video":
            return self._evaluate_video(it, options)
        bgr = cv2.imread(it["path"], cv2.IMREAD_COLOR)
        if bgr is None:
            raise ValueError("Stored image could not be read")
        enhanced, result = engine.process(bgr, options)
        h, w = bgr.shape[:2]
        thumb = limit_side(render_overlays(enhanced, result), 640)
        cv2.imwrite(str(out_dir / f"{it['id']}_annotated.jpg"), thumb, [cv2.IMWRITE_JPEG_QUALITY, 85])

        vis, lanes = result["visibility"], result.get("lanes")
        data: dict = {
            "timings_ms": result["timings_ms"],
            "fog_predicted": vis["category"], "haze_index": vis["haze_index"], "clarity": vis["clarity"],
            "lane_status": lanes["status"] if lanes else None,
            "lane_left": (lanes.get("left") or {}).get("confidence") if lanes else None,
            "lane_right": (lanes.get("right") or {}).get("confidence") if lanes else None,
            "object_counts": result["object_counts"],
        }
        cats = set(json.loads(it["categories"] or "[]"))
        fog_labels = cats & FOG_KEYS
        if len(fog_labels) == 1:
            data["fog_label"] = fog_labels.pop()
        if it["reference"]:
            ref = cv2.imread(it["reference"], cv2.IMREAD_COLOR)
            if ref.shape[:2] != (h, w):
                ref = cv2.resize(ref, (w, h), interpolation=cv2.INTER_AREA)
            finite = lambda v: v if np.isfinite(v) else None  # noqa: E731  (identical to reference -> N/A)
            data["dehaze"] = {
                "psnr_in": finite(metrics.psnr(ref, bgr)), "psnr_out": finite(metrics.psnr(ref, enhanced)),
                "ssim_in": metrics.ssim(ref, bgr), "ssim_out": metrics.ssim(ref, enhanced),
            }
        if it["lane_mask"] and lanes is not None:
            mask = cv2.imread(it["lane_mask"], cv2.IMREAD_GRAYSCALE)
            if mask.shape[:2] != (h, w):
                mask = cv2.resize(mask, (w, h), interpolation=cv2.INTER_NEAREST)
            data["lane_metrics"] = metrics.lane_metrics(lanes, mask)
        if it["labels"] and options.objects:
            gts = metrics.parse_yolo_labels(Path(it["labels"]).read_text())
            data["detection"] = metrics.match_detections(result["objects"], gts)
        return data

    def _evaluate_video(self, it: dict, options: PipelineOptions) -> dict:
        cap = cv2.VideoCapture(it["path"])
        n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 0
        step = max(1, n // VIDEO_SAMPLE_FRAMES) if n else 1
        session = self.state.engine.new_session(options.calibration)
        totals, fogs, idx = [], defaultdict(int), 0
        t0 = time.time()
        try:
            while len(totals) < VIDEO_SAMPLE_FRAMES:
                ok, frame = cap.read()
                if not ok:
                    break
                if idx % step == 0:
                    frame = limit_side(frame, self.state.settings.video_max_side)
                    _, result = self.state.engine.process(frame, options, session)
                    totals.append(result["timings_ms"]["total"])
                    fogs[result["visibility"]["category"]] += 1
                idx += 1
        finally:
            cap.release()
            self.state.engine.close_session(session)
        if not totals:
            raise ValueError("No frames decoded from video")
        wall = time.time() - t0
        return {"frames_sampled": len(totals), "timings_ms": {"total": float(np.mean(totals))},
                "video_fps": round(len(totals) / wall, 2) if wall else None, "fog_distribution": dict(fogs)}

    # ---------- summary / reports ----------
    def _results(self, run_id: str) -> list[dict]:
        rows = self._q("SELECT * FROM results WHERE run_id = ?", (run_id,))
        for r in rows:
            r["data"] = json.loads(r["data"] or "{}")
        return rows

    def _summarize(self, run_id: str, elapsed: float, cpu: list[float], rss: list[float]) -> dict:
        rows = self._results(run_id)
        ok = [r for r in rows if r["status"] == "ok"]
        stage_vals: dict[str, list[float]] = defaultdict(list)
        for r in ok:
            for k, v in (r["data"].get("timings_ms") or {}).items():
                stage_vals[k].append(v)
        latency = {k: {"mean": round(float(np.mean(v)), 2), "p95": round(float(np.percentile(v, 95)), 2), "n": len(v)}
                   for k, v in stage_vals.items()}

        dh = [r["data"]["dehaze"] for r in ok if "dehaze" in r["data"]]
        dehaze = None
        if dh:
            dehaze = {"n": len(dh), "psnr_in": _mean([d["psnr_in"] for d in dh]),
                      "psnr_out": _mean([d["psnr_out"] for d in dh]),
                      "ssim_in": _mean([d["ssim_in"] for d in dh]), "ssim_out": _mean([d["ssim_out"] for d in dh]),
                      "note": "PSNR excludes items identical to their reference (infinite PSNR)"}
            pairs = [(d["psnr_in"], d["psnr_out"]) for d in dh if d["psnr_in"] is not None and d["psnr_out"] is not None]
            dehaze["psnr_gain"] = _mean([b - a for a, b in pairs])
            dehaze["ssim_gain"] = _mean([d["ssim_out"] - d["ssim_in"] for d in dh])

        lm = [r["data"]["lane_metrics"] for r in ok if "lane_metrics" in r["data"]]
        lanes = None
        if lm:
            lanes = {"n": len(lm), "precision": _mean([m["precision"] for m in lm]),
                     "recall": _mean([m["recall"] for m in lm]), "f1": _mean([m["f1"] for m in lm]),
                     "iou": _mean([m["iou"] for m in lm]), "false_positives": sum(m["lane_fp"] for m in lm),
                     "false_negatives": sum(m["lane_fn"] for m in lm), "true_positives": sum(m["lane_tp"] for m in lm)}

        det = [r["data"]["detection"] for r in ok if "detection" in r["data"]]
        objects = None
        if det:
            tp, fp, fn = (sum(d[k] for d in det) for k in ("tp", "fp", "fn"))
            scored: dict[str, list] = defaultdict(list)
            n_gt: dict[str, int] = defaultdict(int)
            for d in det:
                for s in d["scored"]:
                    scored[s["label"]].append(s)
                for label, c in d["gt_counts"].items():
                    n_gt[label] += c
            per_class = {c: metrics.average_precision(scored.get(c, []), n_gt[c]) for c in n_gt}
            aps = [v for v in per_class.values() if v is not None]
            objects = {"n_images": len(det), "precision": round(tp / (tp + fp), 4) if tp + fp else None,
                       "recall": round(tp / (tp + fn), 4) if tp + fn else None,
                       "map50": round(float(np.mean(aps)), 4) if aps else None,
                       "ap50_per_class": {k: round(v, 4) if v is not None else None for k, v in per_class.items()},
                       "note": "AP over detections above the run's confidence threshold, IoU 0.5"}

        fog_rows = [r["data"] for r in ok if "fog_label" in r["data"]]
        fog = None
        if fog_rows:
            confusion: dict[str, dict[str, int]] = {k: {p: 0 for p in visibility.CATEGORY_KEYS} for k in visibility.CATEGORY_KEYS}
            for d in fog_rows:
                confusion[d["fog_label"]][d["fog_predicted"]] += 1
            correct = sum(confusion[k][k] for k in confusion)
            fog = {"n": len(fog_rows), "accuracy": round(correct / len(fog_rows), 4), "confusion": confusion}

        by_cat: dict[str, dict] = {}
        for cat in CATEGORIES:
            rs = [r for r in ok if cat in r["data"].get("categories", [])]
            if not rs:
                continue
            gains = [r["data"]["dehaze"]["psnr_out"] - r["data"]["dehaze"]["psnr_in"] for r in rs
                     if "dehaze" in r["data"] and r["data"]["dehaze"]["psnr_in"] is not None
                     and r["data"]["dehaze"]["psnr_out"] is not None]
            by_cat[cat] = {
                "n": len(rs),
                "mean_ms": _mean([r["data"]["timings_ms"].get("total") for r in rs]),
                "psnr_gain": _mean(gains),
                "lane_f1": _mean([r["data"]["lane_metrics"]["f1"] for r in rs if "lane_metrics" in r["data"]]),
                "fog_accuracy": _mean([float(r["data"]["fog_label"] == r["data"]["fog_predicted"])
                                       for r in rs if "fog_label" in r["data"]]),
            }

        stage_means = {k: v["mean"] for k, v in latency.items() if k != "total"}
        bottleneck = max(stage_means, key=stage_means.get) if stage_means else None
        gpu = self.state.monitor.gpu_utilisation()
        summary = {
            "total": len(rows), "succeeded": len(ok), "failed": len(rows) - len(ok),
            "elapsed_s": round(elapsed, 2),
            "throughput_items_per_s": round(len(ok) / elapsed, 3) if elapsed else None,
            "latency_ms": latency,
            "bottleneck": {"stage": bottleneck,
                           "share": round(stage_means[bottleneck] / latency["total"]["mean"], 3)
                           if bottleneck and "total" in latency else None},
            "dehaze": dehaze, "lanes": lanes, "objects": objects, "fog_classification": fog,
            "lpips": {"available": False, "reason": "LPIPS needs PyTorch and pretrained weights; not installed"},
            "by_category": by_cat,
            "system": {"cpu_percent_mean": _mean(cpu), "cpu_percent_max": max(cpu) if cpu else None,
                       "process_rss_mb_max": round(max(rss), 1) if rss else None,
                       "gpu": gpu, "gpu_note": None if gpu else "No NVIDIA GPU detected; GPU utilisation not measured"},
            "errors": [{"item": r["data"].get("filename"), "error": r["error"]} for r in rows if r["status"] != "ok"],
        }
        summary["recommendations"] = self._recommend(summary)
        return summary

    @staticmethod
    def _recommend(s: dict) -> list[str]:
        recs = []
        b, lat = s["bottleneck"], s["latency_ms"].get("total")
        if b["stage"] and b["share"] and b["share"] > 0.4:
            recs.append(f"'{b['stage']}' takes {b['share']:.0%} of processing time; lower the processing "
                        f"resolution or move that stage to a GPU.")
        if lat and lat["mean"] > 33:
            recs.append(f"Mean latency {lat['mean']:.0f} ms (~{1000 / lat['mean']:.1f} FPS) is below real-time "
                        f"30 FPS on this hardware; expect frame skipping in live mode.")
        weak_lanes = [f"{c} ({v['lane_f1']:.2f})" for c, v in s["by_category"].items()
                      if v["lane_f1"] is not None and v["lane_f1"] < 0.6]
        if weak_lanes:
            recs.append(f"Lane F1 below 0.6 on: {', '.join(weak_lanes)}. Check the region calibration; recall is "
                        f"also limited because the far field near the horizon is not searched.")
        lossy = [f"{c} ({v['psnr_gain']:+.2f} dB)" for c, v in s["by_category"].items()
                 if v["psnr_gain"] is not None and v["psnr_gain"] < 0]
        if lossy:
            recs.append(f"Fog removal lowers PSNR on: {', '.join(lossy)}; consider a lower strength for those conditions.")
        fog = s["fog_classification"]
        if fog and fog["accuracy"] < 0.8:
            recs.append(f"Fog category accuracy is {fog['accuracy']:.0%}; refit thresholds on labelled real footage.")
        if s["failed"]:
            recs.append(f"{s['failed']} file(s) failed; see the error list.")
        if not recs:
            recs.append("No issues detected by the automatic checks.")
        return recs

    def get_run(self, run_id: str) -> dict:
        run = self._q("SELECT * FROM runs WHERE id = ?", (run_id,), one=True)
        if run is None:
            raise HTTPException(404, "Run not found")
        for k in ("version", "options", "summary"):
            run[k] = json.loads(run[k] or "null")
        job = self.state.jobs.get(run_id)
        run["progress"] = job.snapshot() if job else None
        run["results"] = [{"item_id": r["item_id"], "status": r["status"], "error": r["error"], **r["data"]}
                          for r in self._results(run_id)]
        return run

    def run_file(self, run_id: str, name: str) -> Path | None:
        if not re.fullmatch(r"[0-9a-f]{32}", run_id) or not re.fullmatch(r"[0-9a-f]{32}_annotated\.jpg", name):
            return None
        path = self.root / "runs" / run_id / name
        return path if path.is_file() else None

    def report_csv(self, run_id: str) -> str:
        run = self.get_run(run_id)
        cols = ["filename", "kind", "categories", "status", "error", "total_ms", "dehaze_ms", "lanes_ms",
                "objects_ms", "fog_label", "fog_predicted", "haze_index", "clarity", "lane_status", "lane_left",
                "lane_right", "psnr_in", "psnr_out", "ssim_in", "ssim_out", "lane_precision", "lane_recall",
                "lane_f1", "lane_iou", "det_tp", "det_fp", "det_fn", "objects"]
        buf = io.StringIO()
        w = csv.DictWriter(buf, fieldnames=cols)
        w.writeheader()
        for r in run["results"]:
            t, dh, lm, dt = r.get("timings_ms") or {}, r.get("dehaze") or {}, r.get("lane_metrics") or {}, r.get("detection") or {}
            w.writerow({
                "filename": r.get("filename"), "kind": r.get("kind"), "categories": "|".join(r.get("categories", [])),
                "status": r["status"], "error": r["error"], "total_ms": t.get("total"), "dehaze_ms": t.get("dehaze"),
                "lanes_ms": t.get("lanes"), "objects_ms": t.get("objects"), "fog_label": r.get("fog_label"),
                "fog_predicted": r.get("fog_predicted"), "haze_index": r.get("haze_index"), "clarity": r.get("clarity"),
                "lane_status": r.get("lane_status"), "lane_left": r.get("lane_left"), "lane_right": r.get("lane_right"),
                "psnr_in": dh.get("psnr_in"), "psnr_out": dh.get("psnr_out"), "ssim_in": dh.get("ssim_in"),
                "ssim_out": dh.get("ssim_out"), "lane_precision": lm.get("precision"), "lane_recall": lm.get("recall"),
                "lane_f1": lm.get("f1"), "lane_iou": lm.get("iou"), "det_tp": dt.get("tp"), "det_fp": dt.get("fp"),
                "det_fn": dt.get("fn"), "objects": json.dumps(r.get("object_counts") or {}),
            })
        return buf.getvalue()

    def compare(self, base_id: str, target_id: str) -> dict:
        base, target = self.get_run(base_id), self.get_run(target_id)
        if not base["summary"] or not target["summary"]:
            raise HTTPException(409, "Both runs must be completed")
        checks = [
            ("Mean latency (ms)", ("latency_ms", "total", "mean"), "lower"),
            ("Throughput (items/s)", ("throughput_items_per_s",), "higher"),
            ("Failed items", ("failed",), "lower"),
            ("PSNR gain (dB)", ("dehaze", "psnr_gain"), "higher"),
            ("SSIM gain", ("dehaze", "ssim_gain"), "higher"),
            ("Lane F1", ("lanes", "f1"), "higher"),
            ("Lane IoU", ("lanes", "iou"), "higher"),
            ("Lane false positives", ("lanes", "false_positives"), "lower"),
            ("Detection precision", ("objects", "precision"), "higher"),
            ("Detection recall", ("objects", "recall"), "higher"),
            ("Detection mAP@0.5", ("objects", "map50"), "higher"),
            ("Fog category accuracy", ("fog_classification", "accuracy"), "higher"),
        ]

        def dig(s: dict, path: tuple) -> float | None:
            for k in path:
                if not isinstance(s, dict) or s.get(k) is None:
                    return None
                s = s[k]
            return float(s)

        rows = []
        for name, path, better in checks:
            a, b = dig(base["summary"], path), dig(target["summary"], path)
            if a is None or b is None:
                continue
            delta = b - a
            tol = max(abs(a) * 0.05, 1e-6) if path[0] in ("latency_ms", "throughput_items_per_s") else max(abs(a) * 0.01, 0.005)
            if abs(delta) <= tol:
                verdict = "unchanged"
            else:
                verdict = "improved" if (delta < 0) == (better == "lower") else "regressed"
            rows.append({"metric": name, "base": round(a, 4), "target": round(b, 4), "delta": round(delta, 4),
                         "better": better, "verdict": verdict})
        return {
            "base": {"id": base_id, "label": base["label"], "version": base["version"], "dataset_id": base["dataset_id"]},
            "target": {"id": target_id, "label": target["label"], "version": target["version"], "dataset_id": target["dataset_id"]},
            "same_dataset": base["dataset_id"] == target["dataset_id"],
            "rows": rows,
            "regressions": sum(r["verdict"] == "regressed" for r in rows),
            "improvements": sum(r["verdict"] == "improved" for r in rows),
        }
