import json
import time

import cv2
import numpy as np
import pytest
from starlette.websockets import WebSocketDisconnect

from app.api.common import pack_frame, unpack_frame


def _frame(media_dir, i: int) -> bytes:
    img = cv2.resize(cv2.imread(str(media_dir / "foggy.jpg")), (640, 360))
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 75])
    return pack_frame({"id": i, "ts": time.time() * 1000}, buf.tobytes())


def _next_result(ws) -> tuple[dict, bytes]:
    while True:
        msg = ws.receive()
        if msg.get("bytes"):
            return unpack_frame(msg["bytes"])
        data = json.loads(msg["text"])
        if data["type"] == "error":
            raise AssertionError(data)


def test_live_round_trip(client, media_dir):
    with client.websocket_connect("/ws/live") as ws:
        ws.send_text(json.dumps({"type": "config", "options": {"objects": True, "lanes": True}}))
        assert json.loads(ws.receive_text())["type"] == "config_ack"
        for i in range(3):
            ws.send_bytes(_frame(media_dir, i))
            header, jpeg = _next_result(ws)
            assert header["id"] == i and header["ts"] is not None
            assert header["result"]["lanes"] is not None
            img = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
            assert img.shape == (360, 640, 3)
            assert header["server_ms"] >= header["result"]["timings_ms"]["total"] * 0.5


def test_live_drops_stale_frames_and_prioritises_latest(client, media_dir):
    with client.websocket_connect("/ws/live") as ws:
        for i in range(6):  # burst faster than the server can process
            ws.send_bytes(_frame(media_dir, i))
        ids = []
        header = None
        deadline = time.time() + 30
        while time.time() < deadline:
            header, _ = _next_result(ws)
            ids.append(header["id"])
            if header["id"] == 5:
                break
        assert ids[-1] == 5  # newest frame is always processed
        assert len(ids) < 6  # intermediate frames were discarded, not queued
        assert header["stats"]["dropped"] >= 1


def test_live_rejects_malformed_frames(client):
    with client.websocket_connect("/ws/live") as ws:
        ws.send_bytes(b"\x00\x00")
        assert json.loads(ws.receive_text())["type"] == "error"
        ws.send_text(json.dumps({"type": "config", "options": {"dehaze_strength": 9}}))
        assert json.loads(ws.receive_text())["type"] == "error"


def test_live_rejects_foreign_origin(client):
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/ws/live", headers={"origin": "https://evil.example"}) as ws:
            ws.receive_text()
    assert exc.value.code == 1008
