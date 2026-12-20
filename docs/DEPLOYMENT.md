# Deployment

Three independently deployable parts:

```
Browser ──HTTPS──▶ Vercel (Next.js UI)            static pages, no inference
   │
   └──HTTPS/WSS──▶ Oracle VM: Caddy ▶ FastAPI      API, uploads, jobs, live WebSocket, storage
                         │  ROLE=full: runs inference itself (CPU)
                         └─ ROLE=api ──HTTP──▶ GPU worker (ROLE=inference)   optional, later
```

Switching from CPU to GPU inference is configuration only (`ROLE`, `INFERENCE_SERVER_URL`,
`INFERENCE_SHARED_SECRET`). That path is covered by `backend/tests/test_remote_and_live_model.py`.

> **Status:** local development and the remote-inference split were run and tested. The Docker images, Oracle
> setup and Vercel deployment were written but **not executed** (no Docker on the build machine and no cloud
> accounts were used). Treat the first deploy as a test run.

---

## 1. Local development (Windows)

Requirements: Python 3.12 (or `uv`), Node 20.9+, FFmpeg on `PATH`.

```powershell
# backend
cd backend
uv venv --python 3.12 .venv
uv pip install --python .venv -r requirements-dev.txt
copy .env.example .env          # defaults work locally
.\.venv\Scripts\python -m uvicorn app.main:create_app --factory --port 8000

# frontend (second terminal)
cd frontend
npm install
copy .env.example .env.local    # NEXT_PUBLIC_BACKEND_URL=http://localhost:8000
npm run dev                      # http://localhost:3000
```

Model files are in `backend/models/`. To regenerate them (needs PyTorch, installed only in a tooling venv):

```powershell
uv venv --python 3.12 tools\.venv-export
uv pip install --python tools\.venv-export torch --index-url https://download.pytorch.org/whl/cpu
uv pip install --python tools\.venv-export ultralytics onnx onnxslim
tools\.venv-export\Scripts\python tools\export_yolo.py
```

Tests:

```powershell
cd backend;  .\.venv\Scripts\python -m pytest            # 53 tests
cd frontend; npx playwright test                          # 32 tests, uses Microsoft Edge (channel msedge)
```

GPU locally: install `onnxruntime-gpu` (NVIDIA) or `onnxruntime-directml` (any DirectX 12 GPU) **instead of**
`onnxruntime`, then set `INFERENCE_DEVICE=cuda` or `dml`. Measured: DirectML on Iris Xe is slower than the CPU.

## 2. Vercel (frontend)

1. Import the repository in Vercel and set **Root Directory** to `frontend` (framework is detected as Next.js).
2. Add the environment variable `NEXT_PUBLIC_BACKEND_URL=https://api.your-domain.com` (Production and Preview).
   It is inlined at build time and also used in the Content-Security-Policy, so redeploy after changing it.
3. Deploy. On the backend, add the Vercel URL(s) to `FRONTEND_URL` (comma-separated), otherwise CORS and the
   WebSocket origin check reject the browser.

No inference runs on Vercel; there are no API routes or server secrets in the frontend. The camera requires HTTPS,
which Vercel provides. The backend must also be HTTPS/WSS, because browsers block mixed content.

## 3. Oracle Cloud (backend, CPU)

Works on the Always Free Ampere A1 shape (ARM64; the Dockerfile is multi-arch) or any x86 VM.

1. Create an Ubuntu 22.04/24.04 instance (e.g. 4 OCPU / 24 GB). In the VCN security list, allow TCP 80 and 443.
2. Point a DNS A record (e.g. `api.your-domain.com`) at the instance's public IP.
3. On the VM:
   ```bash
   git clone <your repo> fogvision && cd fogvision
   bash deploy/oracle/setup.sh        # installs Docker, opens 80/443 in iptables, creates deploy/oracle/.env
   nano deploy/oracle/.env            # DOMAIN, FRONTEND_URL, ADMIN_TOKEN (openssl rand -hex 32)
   bash deploy/oracle/setup.sh        # builds and starts backend + Caddy (automatic TLS)
   ```
4. Check `https://api.your-domain.com/api/system/status`, then benchmark the VM:
   `docker compose -f deploy/oracle/docker-compose.yml exec backend python benchmark.py --device cpu`.

Uploads and results live in the `storage` Docker volume and expire after `STORAGE_TTL_MINUTES`. Rate limiting and
job state are in-memory, so run **one** backend process. Scale by adding a GPU worker, not more API workers.

## 4. GPU inference server (later)

1. Provision an NVIDIA instance with the driver and the NVIDIA Container Toolkit.
2. `cd deploy/gpu && cp .env.example .env`, set `INFERENCE_SHARED_SECRET`, then `docker compose up -d --build`.
3. Run `docker compose exec inference python benchmark.py --device cuda --runs 30` and compare with
   `docs/benchmarks/local-cpu.json` before choosing an instance size. See BENCHMARKS.md §6.
4. On the Oracle API server set `ROLE=api`, `INFERENCE_SERVER_URL=https://gpu.your-domain.com` (or a private IP),
   and the same `INFERENCE_SHARED_SECRET`; restart. `/api/system/status` then reports `"kind": "remote"` and the
   worker's device.
5. Do not expose the worker publicly: restrict port 8001 to the API server (security list or private network),
   or put it behind TLS. `/internal/*` refuses requests without the shared secret, and in production it refuses
   all requests when no secret is set.

## 5. Environment variables

### Backend (`backend/.env`, `deploy/*/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` | `production` locks Vision Lab and `/internal/*` unless their secrets are set |
| `ROLE` | `full` | `full` = API + inference, `api` = delegate inference, `inference` = GPU worker |
| `FRONTEND_URL` | `http://localhost:3000` | Allowed browser origins (CORS + WebSocket), comma-separated |
| `INFERENCE_SERVER_URL` | — | Worker URL when `ROLE=api` |
| `INFERENCE_SHARED_SECRET` | — | Shared by API server and worker (`X-Inference-Secret`) |
| `MODEL_PATH` | `models/yolo11n.onnx` | Object detector for images, videos and Vision Lab |
| `LIVE_MODEL_PATH` | — | Optional faster detector for live camera only (`models/yolo11n-480.onnx` on CPU) |
| `INFERENCE_DEVICE` | `auto` | `auto` (CUDA if present, else CPU), `cpu`, `cuda`, `dml`, `openvino`; falls back to CPU with a warning |
| `INFERENCE_THREADS` | `0` | ONNX Runtime intra-op threads (0 = physical cores) |
| `STORAGE_DIR` | `storage` | Temporary uploads/results, history DB, Vision Lab data |
| `STORAGE_TTL_MINUTES` | `60` | Uploads and results are deleted after this |
| `MAX_UPLOAD_SIZE` | `200` | Max video / Vision Lab upload, MB |
| `MAX_IMAGE_SIZE` | `20` | Max image upload, MB |
| `MAX_VIDEO_SECONDS` | `600` | Max video duration |
| `VIDEO_MAX_SIDE` | `960` | Videos are processed at this long side |
| `VIDEO_WORKERS` | `1` | Concurrent background jobs |
| `RATE_LIMIT_PER_MINUTE` | `240` | Per client IP |
| `ADMIN_TOKEN` | — | Required for Vision Lab in production (`X-Admin-Token`) |
| `ROBOFLOW_API_KEY` | — | Enables Roboflow `smog-detection/4`; never sent to the browser |
| `ROBOFLOW_MODEL_ID` / `ROBOFLOW_API_URL` | `smog-detection/4` / `https://serverless.roboflow.com` | Roboflow model and endpoint |

Object storage (`STORAGE_ENDPOINT`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`) is **not implemented**; storage is
the local disk with automatic expiry. See REPORT.md, known limitations.

### Frontend (`frontend/.env.local`, Vercel)

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_BACKEND_URL` | Public backend URL; WebSocket URL is derived (`http`→`ws`, `https`→`wss`) |
