# Benchmarks

Everything here was measured on 2026-12-20. Raw data is in [`benchmarks/`](benchmarks/). Nothing is extrapolated:
targets that were not available (Oracle Ampere, NVIDIA GPU) are listed as **not measured**, with the command to
measure them.

**Test machine:** Intel Core i5-1135G7 (4 cores / 8 threads, 2.4 GHz), Intel Iris Xe (no NVIDIA GPU), 19.7 GB RAM,
Windows 11, Python 3.12, ONNX Runtime 1.32 (CPU) / onnxruntime-directml 1.24.

Reproduce on any target:

```bash
cd backend
python benchmark.py --device cpu  --runs 20 --out results-cpu.json   # any machine
python benchmark.py --device cuda --runs 20 --out results-gpu.json   # NVIDIA, onnxruntime-gpu
python benchmark.py --device dml  --runs 20 --out results-dml.json   # Windows GPU, onnxruntime-directml
```

## 1. Per-stage latency (median of 20 runs, synthetic foggy road)

### Local CPU — `CPUExecutionProvider` ([local-cpu.json](benchmarks/local-cpu.json))

| Input | Visibility | Fog removal | Lanes | Objects (YOLO11n 640) | **Full pipeline** | Without objects |
|---|---|---|---|---|---|---|
| 640×360 | 4.2 ms | 38.4 ms | 15.0 ms | 110.1 ms | **177.8 ms (5.6 FPS)** | 55.0 ms (18.2 FPS) |
| 960×540 | 3.3 ms | 52.4 ms | 15.3 ms | 113.7 ms | **200.0 ms (5.0 FPS)** | 70.2 ms (14.3 FPS) |
| 1280×720 | 4.0 ms | 63.9 ms | 14.0 ms | 110.7 ms | **219.5 ms (4.6 FPS)** | 84.1 ms (11.9 FPS) |
| 1920×1080 | 5.3 ms | 104.7 ms | 15.1 ms | 105.6 ms | **289.9 ms (3.4 FPS)** | 154.0 ms (6.5 FPS) |

### Local GPU — Iris Xe via `DmlExecutionProvider` ([local-directml-irisxe.json](benchmarks/local-directml-irisxe.json))

| Input | Objects (YOLO11n 640) | Full pipeline | Without objects |
|---|---|---|---|
| 640×360 | 126.5 ms | 177.2 ms (5.6 FPS) | 49.6 ms (20.2 FPS) |
| 960×540 | 131.5 ms | 203.1 ms (4.9 FPS) | 72.3 ms (13.8 FPS) |
| 1280×720 | 148.7 ms | 209.5 ms (4.8 FPS) | 82.9 ms (12.1 FPS) |
| 1920×1080 | 125.6 ms | 260.7 ms (3.8 FPS) | 126.3 ms (7.9 FPS) |

**Finding:** DirectML on the integrated Iris Xe is *slower* than the CPU for YOLO (126–149 ms vs 106–114 ms).
Only ONNX models are accelerated by an execution provider; fog removal, lanes and visibility are OpenCV/NumPy and
always run on the CPU. CPU remains the right default on this laptop.

### Object-detector input size (CPU, real photo `bus.jpg`, median of 25)

| Model | Latency | Detections |
|---|---|---|
| `yolo11n.onnx` (640) | 115.8 ms | bus 0.94, person ×4 (0.90, 0.85, 0.83, 0.40) |
| `yolo11n-480.onnx` (480) | 69.5 ms | bus 0.88, person ×4 (0.88, 0.80, 0.79, 0.40) |
| `yolo11n-320.onnx` (320) | 30.8 ms | bus 0.85, person ×3 — lost the partly visible person |

The 480 model is used for **live camera sessions only** (`LIVE_MODEL_PATH`); uploads and Vision Lab keep 640.
Smaller inputs lose small/distant objects — validate with labelled data in Vision Lab before relying on them.

## 2. End-to-end measurements (real browser, Playwright + Edge)

| Path | Measured |
|---|---|
| Live camera, 640 px frames, 640 detector | 3.7 processed FPS, 270 ms end-to-end (246 ms server, 24 ms network) |
| Live camera, 640 px frames, **480 live detector** | **9.3 processed FPS, 103 ms end-to-end** (90 ms server, 12 ms network), 0 timeouts |
| Video, 640×360 @ 15 fps, 45 frames | 5.0 FPS processing = 0.33× real time, audio preserved |
| Image API, 960×540 upload → results written | 137 ms median (warm), 300 ms (first run) |
| `/api/health` | 3.7 ms median |

Live runs ran concurrently with the browser and the Next.js server on the same laptop.

## 3. Web performance (production build, local, no throttling) ([web-vitals.json](benchmarks/web-vitals.json))

| Page | LCP | CLS | INP* |
|---|---|---|---|
| Overview | 188 ms | 0.018 | 24 ms |
| Live | 156 ms | 0.000 | <16 ms |
| Image | 100 ms | 0.000 | 24 ms |
| Video | 156 ms | 0.000 | 24 ms |
| Lanes | 172 ms | 0.000 | <16 ms |
| Visibility | 136 ms | 0.000 | <16 ms |
| Vision Lab | 164 ms | 0.030 | 24 ms |
| History | 132 ms | 0.000 | <16 ms |
| Settings | 172 ms | 0.001 | 16 ms |

\*INP from one synthetic interaction per page (event-timing entries ≥16 ms); not field data. A cold first run
measured LCP 228–928 ms (Overview slowest: hero images). Client JavaScript: 29 files, 976 KB raw / **326 KB gzip**
for all routes combined.

## 4. Quality on synthetic ground truth (held-out seeds)

Fog generated with the Koschmieder model (visibility 800 / 250 / 90 / 35 m). Real-world accuracy is **unknown** until
labelled footage is run through Vision Lab.

| Metric | Result |
|---|---|
| Fog category accuracy | 86% (50 images, seed 99), 82% (50 images, seed 2024); errors only between clear/light/moderate |
| Fog removal PSNR gain | light −0.09 dB, moderate −0.71 dB, dense +1.21 dB, very dense +2.95 dB |
| Fog removal SSIM gain | light −0.092, moderate −0.158, dense −0.089, very dense +0.023 |
| Clear image after auto-strength dehaze | 28.3 dB PSNR vs original (14 dB without auto-strength) |
| Lane detection (50 images) | precision 0.974, recall 0.452, F1 0.613, IoU 0.448; lanes TP 96 / FP 0 / FN 0 |

Lane recall is capped because the detector only searches the road region below the calibrated horizon (60% of
image height by default); the far field is never drawn.

## 5. Not measured (hardware not available)

| Target | Status | How to measure |
|---|---|---|
| Oracle Ampere A1 (ARM64 CPU) | not measured | `docker compose exec backend python benchmark.py --device cpu` |
| NVIDIA GPU (T4 / L4 / A10 / A100) | not measured | `python benchmark.py --device cuda` in the GPU image |
| GPU utilisation | not measured — no NVIDIA GPU detected; the app reports `null` rather than a number |
| LPIPS | not measured — needs PyTorch + LPIPS weights (not installed) |

## 6. Hardware guidance (reasoned from the measurements above)

- **YOLO11n is tiny** (2.6 M parameters, ~6.5 GFLOPs at 640, 10 MB ONNX). VRAM need is well under 1 GB, so an
  **A100 is not necessary**. Start with the smallest NVIDIA tier your provider offers (T4/L4/A10 class) and confirm
  with `benchmark.py --device cuda`.
- **A GPU only accelerates object detection.** Fog removal (38–105 ms here) and lanes (~15 ms) stay on the CPU. A GPU
  box therefore also needs strong CPU cores, or the dehazer must be ported to CUDA to go beyond roughly 10–20 FPS
  per stream at 640–960 px.
- **Concurrency:** each live stream is processed sequentially (one frame in flight). Measured server time on this
  laptop: ~90 ms/frame with the 480 detector, so expect roughly 9–10 FPS for one stream; multiple streams share the
  cores. The server caps live sessions at 4.
- **Oracle Always Free (4 OCPU / 24 GB, no GPU):** suitable for the API, image analysis and offline video; do not
  promise real-time multi-user live processing until `benchmark.py` has been run on the VM.
