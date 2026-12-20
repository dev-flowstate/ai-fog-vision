# Final development report — AI Fog Vision

Date: 2026-12-20. This report states what was built, what was tested (and how), and what was not.

## 1. Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md). In short:
- **Frontend:** Next.js 16 static pages on Vercel.
- **Backend:** FastAPI on an Oracle VM (CPU) behind Caddy (TLS/WSS).
- **Inference:** the same backend code, in-process (`ROLE=full`) or on a separate GPU worker
  (`ROLE=api` + `ROLE=inference`).
- **Shared pipeline:** images, videos, the live camera and Vision Lab all use one pipeline and one result schema.

## 2. Starting point and decisions

The project folder was **empty**: no code, no model files, no design files. The only model linked was Roboflow
`smog-detection/4`, a hosted smog/fire box detector that needs an API key. With the owner's approval, the gaps were
filled with open methods behind swappable interfaces:
- Fog removal: Dark Channel Prior.
- Lanes: classical computer vision.
- Fog severity: a haze index.
- Objects: YOLO11n, downloaded from the official Ultralytics release and exported to ONNX.

The UI follows the owner's light brutalist reference screenshots, a decision the owner made over the dark palette
in the written brief.

## 3. Features implemented

| Area | Delivered |
|---|---|
| Image | JPG/PNG/WEBP, drag and drop, preview, remove; magic-byte and full-decode validation; enhancement, lanes, objects, fog; slider and side-by-side comparison with synchronised zoom/pan (buttons, Ctrl+wheel, pinch, keyboard); downloads (PNG, JPG, annotated JPG, JSON) |
| Video | MP4/MOV/WEBM/AVI; upload progress; FFmpeg decode → per-frame pipeline → H.264 with the original audio; live progress over WebSocket (frames, FPS, elapsed, ETA, stage); cancellation; synchronised player (shared play/seek/speed, frame step, side-by-side / original / enhanced); per-frame haze and lane timeline with click-to-seek; downloads |
| Live camera | getUserMedia after an explicit click; activate, stop, pause/resume, switch camera (device list or front/back), capture (original + enhanced only if current), recording (MediaRecorder: WebM, or MP4 on Safari; camera or enhanced view) → download or process as video; adaptive frame rate (one frame in flight, server drops stale frames); end-to-end, server and network latency; stale results dimmed and labelled "STALE — NOT LIVE"; drive view; error states for denied, missing, busy and disconnected cameras |
| Lanes | Left/right boundaries coloured by confidence (green ≥0.7, yellow 0.4–0.7, red dashed <0.4); corridor only when both sides are ≥0.6 and pass sanity checks; centre line; curvature direction (metric radius only when calibrated); lane-centre offset; departure awareness only when the user confirms a centred, calibrated camera; drawn only where markings were detected; region calibration with a live overlay |
| Visibility | Five categories with the requested colours, margin-based confidence, haze index gauge, separate image-clarity score, processing time, live trend chart, degraded-visibility and low-light warnings, raw signal values; no visibility-in-metres claim |
| Vision Lab | Admin-gated datasets, 17 categories, multi-file image/video upload, ground truth per item (clear reference, lane mask, YOLO labels), synthetic benchmark generator, automated runs with per-stage latency, CPU/RAM sampling, PSNR/SSIM, lane P/R/F1/IoU/TP/FP/FN, detection P/R/mAP@0.5, fog accuracy + confusion matrix, per-category table, bottleneck, recommendations, errors; JSON/CSV export, PDF via print; regression comparison between runs with improved/regressed verdicts |
| Platform | Hardware and provider detection shown in the UI, CPU fallback; remote inference engine; metadata-only history with filters and deletion; settings (processing, live stream, privacy, admin token); temporary storage with expiry; rate limiting; CORS and WebSocket origin checks |

## 4. Models and I/O specifications

| Model | Input | Output |
|---|---|---|
| YOLO11n `models/yolo11n.onnx` | `images` 1×3×640×640 float32, RGB 0–1, letterboxed (pad 114) | 1×84×8400 (cx, cy, w, h + 80 class scores) → conf ≥0.35 (configurable), class-wise NMS IoU 0.45, road classes (person, bicycle, car, motorcycle, bus, train, truck, traffic light, stop sign, dog, horse, cow), normalised boxes |
| YOLO11n `models/yolo11n-480.onnx` (live, optional) | 1×3×480×480 | 1×84×4725, same post-processing |
| Fog removal (DCP) | BGR uint8, any size; transmission estimated at ≤640 px | BGR uint8, same size; atmospheric light, mean transmission, applied strength |
| Lanes | BGR, resized to 640 px wide; trapezoid calibration | left/right polylines (normalised), confidence, level, centre, corridor, status, curvature, position, sanity |
| Visibility | BGR, resized to 320 px wide | category, haze index 0–100, confidence, clarity, low-light flag, warnings, raw features |
| Roboflow `smog-detection/4` | base64 JPEG ≤640 px, HTTPS POST | predictions (centre x/y, width, height, class, confidence) → normalised boxes. Streams are sampled at ≤1 Hz and never block a frame |

## 5. Image testing (automated)

Backend (pytest): JPG, PNG and WEBP are processed and the enhanced PNG keeps identical dimensions (960×540). Also
covered:
- **Rejected inputs:** unsupported type (415), truncated/corrupted file (422), empty upload, oversize pixels and
  bytes (413), invalid options (422).
- **Detection:** YOLO detects the bus and people in the real Ultralytics `bus.jpg`.
- **Downloads and storage:** downloads send `attachment`; path traversal is refused; history stores metadata only.

Browser (Playwright, Edge):
- Upload → analyse → slider (keyboard), synchronised zoom (identical transforms on both layers), lanes/visibility
  panels, three downloads return 200 with `attachment`, history lists the file.
- An unsupported file is rejected client-side.

## 6. Video testing (automated)

- **MP4 with AAC audio:** 30/30 frames; enhanced and original outputs both have exactly 30 frames (ffprobe);
  audio is present; frame records are in order.
- **Other formats:** MOV completes and serves HTTP range requests (206); WEBM (VP8/Opus) completes.
- **Cancellation:** a 20 s video is cancelled, the job disappears and partial output is deleted.
- **Progress and rejection:** the progress WebSocket streams to completion; an invalid file returns 422 and an
  unsupported extension 415.
- **Browser:** upload → progress 45/45 → audio preserved → shared play (videos agree within 0.1 s) → seek to
  2 s (both within 0.1 s) → 2× speed applies to both → layout modes → MP4 download.

## 7. Live camera testing

Automated in Edge with Chromium's **simulated camera**, fed a synthetic foggy-road video:
- **Streaming:** activation, real streamed results (>5 frames), enhanced canvas with real pixels, latency shown.
- **Controls:** capture saved and visible in Image Analysis; pause shows "PAUSED — NOT LIVE" and resume clears it;
  switch keeps streaming; a 2.5 s recording opens in Video Analysis.
- **Stale handling:** server messages delayed by 2.5 s with `routeWebSocket` → "STALE — NOT LIVE" appears.
- **Error paths:** permission denied, no camera, and disconnection each show their message.

Backend WebSocket tests cover the round trip, latest-frame-wins dropping (newest frame always processed,
intermediate frames dropped), malformed frames, invalid config, and rejection of foreign origins (1008).

**Not done:** verification with a physical webcam or phone camera. The multi-device switch path was not exercised,
because the simulated camera is a single device.

## 8. Lane detection results

On 50 held-out synthetic images:
- **Lane level:** precision 0.974, TP 96 / FP 0 / FN 0.
- **Pixel level:** recall 0.452, F1 0.613, IoU 0.448.

Recall is capped because the far field above the calibrated horizon is not searched. On a featureless road no
lanes are drawn (tested). Testing found and fixed one false-positive mode, where grass texture next to a dashed line
was taken as a boundary on curves; whiteness and blob-size filtering resolved it. **Not tested on real road
footage.**

## 9. Performance benchmarks

See [BENCHMARKS.md](BENCHMARKS.md).
- **Local CPU (i5-1135G7):** 640×360 runs the full pipeline in 178 ms (5.6 FPS), or 55 ms without objects.
  YOLO640 takes about 110 ms of that.
- **Live camera** with the 480 live detector: 9.3 FPS at 103 ms end to end.
- **DirectML on Iris Xe:** slower than the CPU for YOLO.
- **Video:** 0.33× real time at 640×360.
- **Web (production build):** LCP 100–188 ms warm (228–928 ms cold), CLS ≤0.03, 326 KB gzip JavaScript.
- **Not measured:** Oracle Ampere and NVIDIA GPUs (no hardware available).

## 10–13. Deployment

Local, Vercel, Oracle and GPU migration instructions, plus the full environment-variable reference, are in
[DEPLOYMENT.md](DEPLOYMENT.md).

## 14. Acceptance criteria

| Criterion | Status |
|---|---|
| Existing AI models integrated | ◐ YOLO11n integrated and tested; Roboflow `smog-detection/4` integration built but **untested** (no API key) |
| Image upload / enhancement | ✅ tested |
| Video upload / processing / download | ✅ tested |
| Live camera | ✅ tested with a simulated camera · ⬜ physical camera not tested |
| Camera switching | ◐ front/back path tested; multi-device path not exercised |
| Camera capture / recording | ✅ tested (WebM in Edge) |
| Image / video / live comparison | ✅ tested |
| Lane detection and overlays | ✅ on synthetic data · ⬜ real roads not tested |
| Object detection | ✅ tested on real photos |
| Fog severity monitoring | ✅ heuristic, 82–86% on held-out synthetic fog |
| Vision Lab, batch testing, reports | ✅ tested (JSON/CSV; PDF via print) |
| CPU inference | ✅ |
| GPU inference | ◐ DirectML (Iris Xe) runs and was benchmarked; CUDA **untested** (no NVIDIA GPU) |
| Vercel deployment | ⬜ configured and documented, **not deployed** |
| Oracle backend deployment | ⬜ Dockerfile/Compose/Caddy/setup written, **not executed** (no Docker or account used) |
| GPU server configuration documented | ✅ |
| Automated browser tests pass | ✅ 32/32 |
| Automated backend tests pass | ✅ 53/53 |
| Performance measured | ✅ (local hardware only) |
| Responsive layouts verified | ✅ 390 px and 1440 px screenshots, no horizontal overflow |
| Security checks | ◐ controls implemented and tested (validation, limits, CORS/origin, auth gates, traversal); no external audit; single-tenant model |
| No major unresolved bugs | ◐ none known in tested paths; limitations below |

## 14b. Real night-fog footage (added 2026-12-20, 21:00)

Three in-car phone clips (464×832, night, dense fog/smog, dashboard in frame; not published) exposed issues
the synthetic tests missed. Each was fixed and re-measured:

| Issue on real footage | Fix | Result |
|---|---|---|
| Fog removal made night video 48–84% darker, with banding | Airlight floor removed; strength scales down in dim scenes; brightness-loss limit for dim scenes | Brightness change −1% to −5%, no banding |
| Fog removal barely visible at night | Visibility boost stage: CLAHE on lightness + shadow lift (on by default, toggle in settings) | Clearly more legible; also reveals compression banding already in the source |
| False lanes on speedometer arcs, lamps, glare | Lanes on original frame at night (`lanes_on=auto`), geometric plausibility, light-blob filter, 3-of-5 frame confirmation | Clips with no markings: 0% false-lane frames; clip with vehicles/lamps: 60% → 29% |
| Fog read as "clear" with the dashboard in frame | (framing) analysing the windshield region only | Moderate/dense readings matching the footage; a crop setting is not in the app yet |

Synthetic benchmarks were re-run after every fix: lane F1 0.613 (TP 96 / FP 0) and dehaze PSNR gains are
unchanged.

## 15. Known limitations

- **No real foggy road footage was tested.** Quality numbers come from simulated fog. The only real photos used
  were the Ultralytics samples, for detection.
- Dark Channel Prior darkens road surfaces, can leave a halo at the sky/horizon boundary, and loses PSNR on light
  and moderate fog. It cannot reveal what the camera did not capture.
- Fog categories are a heuristic fitted on simulated fog. Real-world accuracy must be established with labelled
  footage in Vision Lab. Low light makes the estimate unreliable, and this is flagged.
- The classical lane detector does not search the far field and has not been evaluated at night, in glare, on wet
  roads or with worn markings.
- YOLO11n at 640 limits CPU throughput to about 5 FPS for the full pipeline. A GPU only speeds up detection;
  fog removal and lanes stay on the CPU.
- Object storage (S3-compatible) is not implemented; storage is local disk with expiry. Rate limiting and job state
  are in memory, so the backend runs as one process.
- There are no user accounts: the deployment is single tenant (see ARCHITECTURE.md, security).
- LPIPS and GPU utilisation are not measured. Lab video items report latency and fog distribution only, with no
  ground-truth metrics.
- Live recordings are video-only (the microphone is never requested).
- The YOLO11n weights are AGPL-3.0.

## 16. Remaining bugs

- None open in the automated suites. Two bugs found during testing were fixed:
  - a Windows-only race where a cancelled video's partial output could survive deletion;
  - lane false positives on curved roads.
- The built-in preview browser logged one `getComputedStyle` error from an injected anonymous script. It did not
  reproduce in the Edge test runs, which assert zero console errors on every page.
