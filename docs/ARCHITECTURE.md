# Architecture

## Components

```
frontend/  Next.js 16 (App Router, React 19, Tailwind 4) — static pages, all processing calls go to the API
backend/   FastAPI (Python 3.12)
  app/inference/   pipeline.py   unified pipeline: visibility → fog removal → lanes → objects → (smog)
                   dehaze.py     Dark Channel Prior + guided filter (OpenCV, CPU)
                   lanes.py      classical lane detection with confidence (OpenCV, CPU)
                   visibility.py haze index + fog category (OpenCV, CPU)
                   detector.py   YOLO11n via ONNX Runtime (CPU / CUDA / DirectML / OpenVINO)
                   smog_roboflow.py  optional Roboflow smog-detection/4 (remote API)
                   engine.py     LocalEngine | RemoteEngine — the inference abstraction
  app/services/    video.py (FFmpeg), jobs.py, storage.py (TTL), history.py (SQLite), monitor.py
  app/lab/         Vision Lab service, metrics (PSNR/SSIM/lanes/mAP), synthetic fog generator
  app/api/         analyze, jobs + files, live WebSocket, system/model status, history, lab
```

## One pipeline, three inputs

Every input goes through `engine.process(bgr, options, session)`:

| Input | Transport | Session (temporal state) |
|---|---|---|
| Image | `POST /api/analyze/image` (multipart) | none — stateless |
| Video | `POST /api/analyze/video` → background job | one per job (smoothed airlight, lane tracking) |
| Live camera | `WS /ws/live` (binary frames) | one per connection, may use the faster live detector |

Processing order: visibility is assessed on the **original** frame. Its haze index sets the automatic fog-removal
strength. Lanes run on the enhanced frame. Objects run on the enhanced or original frame (configurable). The result
JSON (`AnalysisResult`) is the same everywhere and uses normalised coordinates, so the UI draws overlays at any size.

## Inference abstraction

`LocalEngine` runs the pipeline in-process. `RemoteEngine` sends a JPEG plus the options to
`POST {INFERENCE_SERVER_URL}/internal/infer` (header `X-Inference-Secret`). Live and video sessions keep their ID,
so temporal state lives on the worker. Execution providers are chosen at start-up from what ONNX Runtime
actually reports, and the active provider is shown in the UI. If a requested provider is missing, the backend
falls back to CPU and records a warning; it never crashes for lack of CUDA.

## Live camera protocol

Frames in both directions use `[uint32 BE header length][JSON header][JPEG]`.

```
browser                                         server
  draw <video> → canvas (e.g. 640 px) → JPEG
  send {id, ts} + jpeg  ───────────────────▶  receiver: overwrite "pending" slot (older frame dropped)
  (no new frame while one is in flight)        processor: take latest → pipeline (thread pool)
  ◀───────────────────────  {id, ts, server_ms, queue_ms, stats, result} + enhanced JPEG
  latency = now − ts ; draw frame + overlays
  latency or result age > staleMs ⇒ dim + "STALE — NOT LIVE"
```

Two guards keep the view honest. The client keeps one frame in flight, so the rate adapts to real speed. The server
always processes the newest frame and counts the ones it drops. Paused or stale enhanced frames are labelled and
never shown as live.

## Video pipeline

`ffmpeg` decodes to raw BGR at a constant frame rate, scaled to `VIDEO_MAX_SIDE`. A reader thread fills a bounded
queue of 12 frames, so the video is never fully in memory. Each frame is processed in order and written to two
`libx264` encoders: `enhanced.mp4`, with overlays and the original audio track muxed (`-map 1:a:0?`), and
`original.mp4`, with the same size and frame count, for frame-accurate side-by-side playback. Progress (frames,
FPS, ETA) streams over `WS /ws/jobs/{id}`, with polling as a fallback. On cancellation the encoders are killed and
waited for, then partial outputs are deleted. The browser player keeps the original video aligned to the enhanced
one, which carries the audio.

## Storage and privacy

- Uploads and results are written to `storage/jobs/<uuid>/` and deleted after `STORAGE_TTL_MINUTES`, by a sweep
  every 5 minutes. Files are only reachable by their random 128-bit job ID, and file names are whitelisted.
- History (SQLite) stores **metadata only**: category, lane status, object counts and timing. Saving history is a
  user setting.
- Camera captures and recordings stay in the browser (IndexedDB) until the user deletes them or sends them for
  analysis.
- Vision Lab datasets are kept until a developer deletes them.

## Security controls

| Control | Where |
|---|---|
| Image type by magic bytes, full decode (truncated files rejected), pixel limit, EXIF orientation | `security.decode_image` |
| Video: extension whitelist, `ffprobe` container/stream validation, duration and resolution limits | `services/video.py` |
| Size limits enforced from `Content-Length` before parsing, and again while streaming to disk | `main.py`, `api/analyze.py` |
| Per-IP token-bucket rate limiting | `security.RateLimiter` |
| CORS restricted to `FRONTEND_URL`; WebSocket `Origin` check (cross-site pages rejected with 1008) | `main.py`, `security.ws_origin_allowed` |
| Vision Lab behind `X-Admin-Token` (constant-time compare); disabled in production without a token | `security.require_admin` |
| `/internal/*` behind `X-Inference-Secret`; disabled in production without a secret | `security.require_inference_secret` |
| Path traversal: job IDs and file names validated, resolved paths checked | `services/storage.py` |
| Roboflow key used server-side only; error messages never echo the request URL | `smog_roboflow.py` |
| Frontend: CSP, `Permissions-Policy: camera=(self)`, `X-Frame-Options: DENY`, no secrets | `next.config.ts` |
| Camera only after an explicit button press; denial, missing camera and disconnects have messages | `components/live/use-camera.ts` |
| Live frames capped at 2 MB, max 4 live sessions, malformed frames rejected | `api/live.py` |

**Deployment model:** single tenant. The API has no user accounts, so anyone who can reach it can analyse media
and read or clear the metadata-only history. For a restricted deployment, use the IP allowlist block in
`deploy/oracle/Caddyfile`, or put both the frontend and the API behind one identity-aware proxy (e.g. Cloudflare
Access). Per-user accounts are not implemented.
