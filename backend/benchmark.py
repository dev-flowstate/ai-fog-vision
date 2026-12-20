"""Per-stage inference benchmark. Run it on every target (laptop, Oracle VM, GPU server):

    python benchmark.py --device cpu --runs 30 --out results-cpu.json
    python benchmark.py --device cuda        # needs onnxruntime-gpu + NVIDIA driver
    python benchmark.py --device dml         # Windows, needs onnxruntime-directml

Uses a synthetic foggy road (no external data). Reports median / p95 milliseconds per stage
and end-to-end pipeline FPS at several input resolutions. Numbers are measured, never estimated.
"""

import argparse
import json
import platform
import statistics
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort

from app.config import Settings
from app.inference import visibility
from app.inference.dehaze import Dehazer
from app.inference.lanes import LaneDetector
from app.inference.pipeline import PipelineOptions, VisionPipeline
from app.lab.synthetic import add_fog, ground_plane_depth, road_scene

RESOLUTIONS = [(640, 360), (960, 540), (1280, 720), (1920, 1080)]


def timeit(fn, runs: int) -> dict:
    fn()  # warm-up
    fn()
    samples = []
    for _ in range(runs):
        t0 = time.perf_counter()
        fn()
        samples.append((time.perf_counter() - t0) * 1000)
    samples.sort()
    return {"median_ms": round(statistics.median(samples), 2),
            "p95_ms": round(samples[min(len(samples) - 1, int(len(samples) * 0.95))], 2),
            "min_ms": round(samples[0], 2)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--device", default="cpu", help="cpu | cuda | dml | openvino | auto")
    ap.add_argument("--runs", type=int, default=20)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()

    pipeline = VisionPipeline(Settings(inference_device=args.device))
    det = pipeline.detector
    report = {
        "device_requested": args.device,
        "device_active": pipeline.device,
        "providers_active": det.active_providers if det else [],
        "provider_warning": pipeline.provider_warning,
        "hardware": pipeline.hardware,
        "python": platform.python_version(),
        "onnxruntime": ort.__version__,
        "runs": args.runs,
        "results": [],
    }
    print(f"Device: {pipeline.device}  providers={report['providers_active']}")
    for w, h in RESOLUTIONS:
        clear, _ = road_scene(w, h, seed=1, curve=0.2)
        img = add_fog(clear, ground_plane_depth(h, w), 90.0)
        hi = visibility.assess(img)["haze_index"]
        dehazer, lanes = Dehazer(), LaneDetector()
        row = {
            "resolution": f"{w}x{h}",
            "visibility": timeit(lambda: visibility.assess(img), args.runs),
            "dehaze": timeit(lambda: dehazer(img, haze_index=hi), args.runs),
            "lanes": timeit(lambda: lanes.detect(img), args.runs),
            "objects": timeit(lambda: det.detect(img), args.runs) if det else None,
        }
        opts = PipelineOptions(smog=False)
        session = pipeline.new_session()
        row["pipeline"] = timeit(lambda: pipeline.process(img, opts, session), args.runs)
        row["pipeline_fps"] = round(1000 / row["pipeline"]["median_ms"], 2)
        no_obj = PipelineOptions(smog=False, objects=False)
        row["pipeline_no_objects"] = timeit(lambda: pipeline.process(img, no_obj, session), args.runs)
        row["pipeline_no_objects_fps"] = round(1000 / row["pipeline_no_objects"]["median_ms"], 2)
        report["results"].append(row)
        print(f"{w}x{h}: vis {row['visibility']['median_ms']} | dehaze {row['dehaze']['median_ms']} | lanes "
              f"{row['lanes']['median_ms']} | objects {row['objects']['median_ms'] if row['objects'] else '-'} | "
              f"pipeline {row['pipeline']['median_ms']} ms ({row['pipeline_fps']} FPS) | "
              f"no objects {row['pipeline_no_objects']['median_ms']} ms ({row['pipeline_no_objects_fps']} FPS)")
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(report, indent=2))
        print("wrote", args.out)


if __name__ == "__main__":
    main()
