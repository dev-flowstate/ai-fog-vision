import json
import time

from fastapi.testclient import TestClient

from app.main import create_app

from .conftest import make_settings


def test_system_status_reports_detected_hardware(client):
    s = client.get("/api/system/status").json()
    assert s["hardware"]["cpu_logical_cores"] >= 1
    assert s["inference"]["providers"][-1] == "CPUExecutionProvider"
    assert isinstance(s["hardware"]["nvidia_gpus"], list)
    if not s["hardware"]["nvidia_gpus"]:
        assert s["runtime"]["gpu"] is None and s["hardware"]["cuda_available"] is False


def test_model_status(client):
    comps = client.get("/api/model/status").json()["components"]
    assert comps["object_detection"]["loaded"] is True
    assert comps["smog_detection"]["enabled"] is False  # no ROBOFLOW_API_KEY in tests


def test_cors_allows_only_configured_origin(client):
    ok = client.options("/api/health", headers={"Origin": "http://localhost:3000", "Access-Control-Request-Method": "GET"})
    assert ok.headers.get("access-control-allow-origin") == "http://localhost:3000"
    bad = client.options("/api/health", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in bad.headers


def test_rate_limit(tmp_path):
    with TestClient(create_app(make_settings(tmp_path, rate_limit_per_minute=40))) as c:
        codes = [c.get("/api/health").status_code for _ in range(30)]
    assert 429 in codes


def test_unsupported_device_falls_back_to_cpu(tmp_path):
    with TestClient(create_app(make_settings(tmp_path, inference_device="cuda"))) as c:
        s = c.get("/api/system/status").json()
    assert s["inference"]["providers"] == ["CPUExecutionProvider"] or "CUDAExecutionProvider" in s["inference"]["providers"]
    if "CUDAExecutionProvider" not in s["inference"]["providers"]:
        assert "not available" in s["inference"]["provider_warning"]


def test_empty_live_model_path_means_disabled(tmp_path, monkeypatch):
    monkeypatch.setenv("LIVE_MODEL_PATH", "")
    s = make_settings(tmp_path)
    assert s.live_model_path is None


def test_vision_lab_requires_token_when_configured(tmp_path):
    with TestClient(create_app(make_settings(tmp_path, admin_token="s3cret"))) as c:
        assert c.get("/api/lab/datasets").status_code == 401
        assert c.get("/api/lab/datasets", headers={"X-Admin-Token": "wrong"}).status_code == 401
        assert c.get("/api/lab/datasets", headers={"X-Admin-Token": "s3cret"}).status_code == 200


def test_vision_lab_disabled_in_production_without_token(tmp_path):
    with TestClient(create_app(make_settings(tmp_path, app_env="production"))) as c:
        assert c.get("/api/lab/datasets").status_code == 503


def _wait_run(c, run_id, timeout=300):
    deadline = time.time() + timeout
    while time.time() < deadline:
        run = c.get(f"/api/lab/runs/{run_id}").json()
        if run["status"] in ("completed", "failed", "cancelled"):
            return run
        time.sleep(0.5)
    raise TimeoutError


def test_vision_lab_end_to_end(client, media_dir):
    ds = client.post("/api/lab/datasets", json={"name": "synthetic + uploads"}).json()
    assert client.post(f"/api/lab/datasets/{ds['id']}/synthetic", data={"scenes": 2, "seed": 9}).json()["created"] == 10
    up = client.post(f"/api/lab/datasets/{ds['id']}/items",
                     files=[("files", ("foggy.jpg", (media_dir / "foggy.jpg").read_bytes())),
                            ("files", ("road.mp4", (media_dir / "road.mp4").read_bytes())),
                            ("files", ("bad.txt", b"nope"))],
                     data={"categories": "dense,highway"}).json()
    assert len(up["added"]) == 2 and len(up["errors"]) == 1
    img_item = next(a for a in up["added"] if a["kind"] == "image")
    gt = client.post(f"/api/lab/items/{img_item['id']}/ground-truth",
                     data={"kind": "reference"}, files={"file": ("ref.png", (media_dir / "clear.png").read_bytes())})
    assert gt.status_code == 200
    bad_gt = client.post(f"/api/lab/items/{img_item['id']}/ground-truth",
                         data={"kind": "labels"}, files={"file": ("l.txt", b"not labels")})
    assert bad_gt.status_code == 422

    run_a = client.post(f"/api/lab/datasets/{ds['id']}/runs", data={"label": "baseline"}).json()["run_id"]
    run = _wait_run(client, run_a)
    assert run["status"] == "completed", run
    s = run["summary"]
    assert s["total"] == 12 and s["succeeded"] == 12 and s["failed"] == 0
    assert s["dehaze"]["n"] == 11  # 10 synthetic + 1 uploaded reference
    assert s["lanes"]["n"] == 10 and 0 <= s["lanes"]["f1"] <= 1
    assert s["fog_classification"]["n"] == 11
    assert s["objects"] is None  # no detection labels supplied -> not reported
    assert s["lpips"]["available"] is False
    assert s["recommendations"]

    csv_text = client.get(f"/api/lab/runs/{run_a}/report.csv").text
    assert csv_text.count("\n") == 13
    report = json.loads(client.get(f"/api/lab/runs/{run_a}/report.json").text)
    assert report["summary"]["total"] == 12
    item = run["results"][0]["item_id"]
    assert client.get(f"/api/lab/runs/{run_a}/files/{item}_annotated.jpg").status_code == 200

    run_b = client.post(f"/api/lab/datasets/{ds['id']}/runs",
                        data={"label": "no-dehaze", "options": json.dumps({"dehaze": False})}).json()["run_id"]
    assert _wait_run(client, run_b)["status"] == "completed"
    cmp = client.get(f"/api/lab/compare?base={run_a}&target={run_b}").json()
    assert cmp["same_dataset"] is True
    metric_names = {r["metric"] for r in cmp["rows"]}
    assert "PSNR gain (dB)" in metric_names and "Mean latency (ms)" in metric_names
    psnr_row = next(r for r in cmp["rows"] if r["metric"] == "PSNR gain (dB)")
    assert psnr_row["target"] == 0  # no dehazing -> zero gain, measured not assumed

    assert client.delete(f"/api/lab/datasets/{ds['id']}").status_code == 200
    assert client.get(f"/api/lab/datasets/{ds['id']}").status_code == 404
