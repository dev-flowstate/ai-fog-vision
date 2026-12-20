"""Inference abstraction: a second backend in ROLE=inference serves an API-only backend.

This is the same split used for a GPU server: only configuration changes.
"""

import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.common import pack_frame, unpack_frame
from app.main import create_app

from .conftest import make_settings

BACKEND = Path(__file__).parents[1]
SECRET = "test-shared-secret"


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="module")
def inference_server(tmp_path_factory):
    port = _free_port()
    env = {**os.environ, "ROLE": "inference", "INFERENCE_SHARED_SECRET": SECRET, "APP_ENV": "production",
           "STORAGE_DIR": str(tmp_path_factory.mktemp("inference-storage")), "ADMIN_TOKEN": "x"}
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:create_app", "--factory",
                             "--host", "127.0.0.1", "--port", str(port)], cwd=BACKEND, env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    url = f"http://127.0.0.1:{port}"
    deadline = time.time() + 60
    while time.time() < deadline:
        try:
            if httpx.get(f"{url}/api/health", timeout=1).status_code == 200:
                break
        except httpx.HTTPError:
            time.sleep(0.3)
    else:
        proc.kill()
        pytest.fail("inference server did not start")
    yield url
    proc.terminate()
    proc.wait(timeout=10)


def test_internal_endpoint_requires_secret(inference_server, media_dir):
    files = {"image": ("f.jpg", (media_dir / "foggy.jpg").read_bytes(), "image/jpeg")}
    assert httpx.post(f"{inference_server}/internal/infer", files=files).status_code == 401
    ok = httpx.post(f"{inference_server}/internal/infer", files=files, headers={"X-Inference-Secret": SECRET}, timeout=30)
    assert ok.status_code == 200 and ok.json()["enhanced_jpeg"]


def test_api_server_delegates_to_inference_server(inference_server, media_dir, tmp_path):
    settings = make_settings(tmp_path, role="api", inference_server_url=inference_server, inference_shared_secret=SECRET)
    with TestClient(create_app(settings)) as c:
        status = c.get("/api/system/status").json()
        assert status["inference"]["kind"] == "remote"
        assert status["inference"]["device"] != "unreachable"
        assert "object_detection" in c.get("/api/model/status").json()["components"]

        r = c.post("/api/analyze/image", files={"file": ("foggy.jpg", (media_dir / "foggy.jpg").read_bytes())})
        assert r.status_code == 200, r.text
        assert r.json()["result"]["lanes"]["status"] in {"TRACKING", "PARTIAL"}

        with c.websocket_connect("/ws/live") as ws:
            import cv2

            ok, buf = cv2.imencode(".jpg", cv2.imread(str(media_dir / "foggy.jpg")))
            ws.send_bytes(pack_frame({"id": 1, "ts": 0}, buf.tobytes()))
            while True:
                msg = ws.receive()
                if msg.get("bytes"):
                    header, jpeg = unpack_frame(msg["bytes"])
                    break
            assert header["id"] == 1 and len(jpeg) > 1000


def test_live_sessions_use_fast_detector(media_dir, tmp_path):
    fast = BACKEND / "models" / "yolo11n-480.onnx"
    if not fast.exists():
        pytest.skip("yolo11n-480.onnx not exported")
    with TestClient(create_app(make_settings(tmp_path, live_model_path=fast))) as c:
        img = c.post("/api/analyze/image", files={"file": ("f.jpg", (media_dir / "foggy.jpg").read_bytes())}).json()
        assert img["result"]["detector_input"] == 640
        import cv2

        ok, buf = cv2.imencode(".jpg", cv2.imread(str(media_dir / "foggy.jpg")))
        with c.websocket_connect("/ws/live") as ws:
            ws.send_text(json.dumps({"type": "config", "options": {}}))
            ws.receive_text()
            ws.send_bytes(pack_frame({"id": 7, "ts": 0}, buf.tobytes()))
            header, _ = unpack_frame(ws.receive()["bytes"])
        assert header["result"]["detector_input"] == 480
