import io
import json

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.main import create_app

from .conftest import ASSETS, make_settings


@pytest.mark.parametrize("name,mime", [("foggy.jpg", "image/jpeg"), ("foggy.png", "image/png"), ("foggy.webp", "image/webp")])
def test_image_formats_processed(client, media_dir, name, mime):
    r = client.post("/api/analyze/image", files={"file": (name, (media_dir / name).read_bytes(), mime)})
    assert r.status_code == 200, r.text
    body = r.json()
    res = body["result"]
    assert res["width"] == 960 and res["height"] == 540
    assert res["visibility"]["category"] in {"moderate", "dense", "very_dense"}
    assert res["lanes"]["status"] in {"TRACKING", "PARTIAL"}
    for key in ("visibility", "dehaze", "lanes", "objects", "timings_ms"):
        assert key in res
    png = client.get(body["files"]["enhanced_png"])
    assert png.status_code == 200
    out = cv2.imdecode(np.frombuffer(png.content, np.uint8), cv2.IMREAD_COLOR)
    assert out.shape == (540, 960, 3)  # identical dimensions to the original


def test_download_header(client, media_dir):
    body = client.post("/api/analyze/image", files={"file": ("a.jpg", (media_dir / "foggy.jpg").read_bytes())}).json()
    r = client.get(body["files"]["annotated"] + "?download=1")
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"]


def test_object_detection_through_api(client):
    r = client.post("/api/analyze/image", files={"file": ("bus.jpg", (ASSETS / "bus.jpg").read_bytes())},
                    data={"options": json.dumps({"detect_on": "original"})})
    labels = {d["label"] for d in r.json()["result"]["objects"]}
    assert {"bus", "person"} <= labels


def test_options_disable_stages(client, media_dir):
    opts = {"dehaze": False, "lanes": False, "objects": False}
    res = client.post("/api/analyze/image", files={"file": ("a.png", (media_dir / "foggy.png").read_bytes())},
                      data={"options": json.dumps(opts)}).json()["result"]
    assert res["dehaze"] is None and res["lanes"] is None and res["objects"] == []


def test_invalid_options_rejected(client, media_dir):
    r = client.post("/api/analyze/image", files={"file": ("a.png", (media_dir / "foggy.png").read_bytes())},
                    data={"options": json.dumps({"dehaze_strength": 5})})
    assert r.status_code == 422


def test_unsupported_format_rejected(client, media_dir):
    r = client.post("/api/analyze/image", files={"file": ("x.jpg", (media_dir / "not_image.jpg").read_bytes())})
    assert r.status_code == 415


def test_corrupted_image_rejected(client, media_dir):
    r = client.post("/api/analyze/image", files={"file": ("t.jpg", (media_dir / "truncated.jpg").read_bytes())})
    assert r.status_code == 422


def test_empty_upload_rejected(client):
    assert client.post("/api/analyze/image", files={"file": ("e.jpg", b"")}).status_code == 422


def test_large_images_rejected_and_resized(tmp_path):
    app = create_app(make_settings(tmp_path, max_image_pixels=2_000_000, max_image_size=1))
    with TestClient(app) as c:
        buf = io.BytesIO()
        Image.new("RGB", (2000, 1500), (120, 120, 120)).save(buf, "PNG")
        assert c.post("/api/analyze/image", files={"file": ("big.png", buf.getvalue())}).status_code == 413
        noise = (np.random.default_rng(0).random((1200, 1200, 3)) * 255).astype(np.uint8)
        ok, enc = cv2.imencode(".png", noise)
        assert len(enc) > 1024 * 1024
        assert c.post("/api/analyze/image", files={"file": ("n.png", enc.tobytes())}).status_code == 413


def test_history_records_metadata_only(client, media_dir):
    client.post("/api/analyze/image", files={"file": ("hist.jpg", (media_dir / "foggy.jpg").read_bytes())})
    items = client.get("/api/history?limit=5").json()["items"]
    assert any(i["filename"] == "hist.jpg" for i in items)
    row = next(i for i in items if i["filename"] == "hist.jpg")
    assert row["fog_category"] and "image" not in json.dumps(row["extra"])
    assert client.delete(f"/api/history/{row['id']}").status_code == 200


def test_files_cannot_escape_storage(client):
    assert client.get("/api/files/../../etc/passwd").status_code == 404
    assert client.get("/api/files/" + "a" * 32 + "/..%2F..%2Fhistory.db").status_code == 404
    assert client.get("/api/files/notanid/enhanced.jpg").status_code == 404


def test_frame_endpoint_returns_enhanced_jpeg(client, media_dir):
    r = client.post("/api/analyze/frame", content=(media_dir / "foggy.jpg").read_bytes(),
                    headers={"Content-Type": "image/jpeg"})
    assert r.status_code == 200 and r.json()["enhanced_jpeg"]
