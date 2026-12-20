# AI Fog Vision

A visibility and driving-awareness assistant for fog and smog. It covers image, video and live-camera input, with
haze removal, lane boundaries with explicit confidence, road-object detection, fog-severity monitoring and a
developer testing lab. The Next.js frontend, FastAPI backend and inference engine can each be deployed on their own.

> AI-enhanced visuals may contain artifacts or omit hazards. Lane and object detection may fail in poor visibility.
> Never rely on this system as your sole source of driving information. Always maintain a safe speed and following
> distance and obey road conditions and traffic laws. **This is not a certified ADAS: it never steers or brakes.**

**Live demo:** https://ai-fog-vision.vercel.app (frontend on Vercel; inference API served from the team laptop through a Cloudflare tunnel at https://fogvision-api.oneforallsat.com)

## What actually runs

| Feature | Implementation | Type |
|---|---|---|
| Fog / smog removal | Dark Channel Prior + guided filter (He et al. 2009/2010), strength scaled by measured haze | classical, physics-based |
| Lane detection | CLAHE + top-hat + bird's-eye sliding window + polynomial fit, with per-boundary confidence | classical CV |
| Object detection | Ultralytics **YOLO11n** (COCO-80, road classes) through ONNX Runtime | neural network |
| Fog severity | Haze index from dark-channel density, contrast and saturation; five categories | heuristic, fitted on simulated fog |
| Smog regions | Roboflow `smog-detection/4` (optional, needs `ROBOFLOW_API_KEY`) | remote neural network |

None of the results are hardcoded. Metrics that need ground truth are only reported when ground truth exists.

## Quick start (Windows)

```powershell
cd backend
uv venv --python 3.12 .venv
uv pip install --python .venv -r requirements-dev.txt
.\.venv\Scripts\python -m uvicorn app.main:create_app --factory --port 8000
```

```powershell
cd frontend
npm install
npm run dev
```

Open http://localhost:3000. You need Python 3.12, Node 20.9+ and FFmpeg on `PATH`.

## Pages

Overview · Live Camera · Image Analysis · Video Analysis · Lane Assistance · Visibility Monitor · Vision Lab ·
Detection History · Settings

## Tests

```powershell
cd backend;  .\.venv\Scripts\python -m pytest       # 53 backend tests
cd frontend; npx playwright test                     # 32 browser tests in Microsoft Edge (fake camera)
```

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): components, pipeline, live protocol, security
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): local, Vercel, Oracle Cloud, GPU worker, environment variables
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md): measured CPU/DirectML latency, web vitals, quality on synthetic fog
- [docs/REPORT.md](docs/REPORT.md): final development report, acceptance status, limitations

## Licences

The YOLO11n weights and Ultralytics are **AGPL-3.0**: closed-source commercial use needs an Ultralytics licence.
The Roboflow dataset is CC BY 4.0.
