import json
import time

from .conftest import ffprobe_frames, has_audio, requires_ffmpeg, wait_job

pytestmark = requires_ffmpeg


def _upload(client, path, options=None):
    data = {"options": json.dumps(options)} if options else {}
    return client.post("/api/analyze/video", files={"file": (path.name, path.read_bytes())}, data=data)


def test_mp4_processed_with_audio_and_exact_frames(client, media_dir, tmp_path):
    r = _upload(client, media_dir / "road.mp4")
    assert r.status_code == 200, r.text
    job_id = r.json()["job_id"]
    snap = wait_job(client, job_id)
    assert snap["status"] == "completed", snap
    assert snap["processed_frames"] == snap["total_frames"] == 30

    res = client.get(f"/api/jobs/{job_id}/result").json()
    summary = res["summary"]
    assert summary["audio_preserved"] is True
    assert summary["output"]["frames"] == 30

    for key in ("enhanced", "original"):
        f = tmp_path / f"{key}.mp4"
        resp = client.get(res["files"][key])
        assert resp.status_code == 200
        f.write_bytes(resp.content)
        assert ffprobe_frames(f) == 30  # frame ordering/count preserved for synchronized playback
    assert has_audio(tmp_path / "enhanced.mp4")
    frames = client.get(res["files"]["frames"]).json()
    assert [f["i"] for f in frames] == list(range(30))


def test_range_requests_for_seeking(client, media_dir):
    job_id = _upload(client, media_dir / "road.mov").json()["job_id"]
    assert wait_job(client, job_id)["status"] == "completed"
    r = client.get(f"/api/files/{job_id}/enhanced.mp4", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.content) == 100


def test_webm_processed(client, media_dir):
    job_id = _upload(client, media_dir / "road.webm", {"overlays": False}).json()["job_id"]
    snap = wait_job(client, job_id)
    assert snap["status"] == "completed", snap
    assert snap["processed_frames"] >= 14


def test_cancellation_stops_and_cleans_up(client, media_dir):
    job_id = _upload(client, media_dir / "long.mp4").json()["job_id"]
    deadline = time.time() + 60
    while client.get(f"/api/jobs/{job_id}").json()["processed_frames"] < 3 and time.time() < deadline:
        time.sleep(0.2)
    assert client.delete(f"/api/jobs/{job_id}").status_code == 200
    deadline = time.time() + 60
    status = None
    while time.time() < deadline:
        r = client.get(f"/api/jobs/{job_id}")
        if r.status_code == 404:
            status = "removed"
            break
        status = r.json()["status"]
        time.sleep(0.3)
    assert status == "removed"
    assert client.get(f"/api/files/{job_id}/enhanced.mp4").status_code == 404


def test_progress_websocket(client, media_dir):
    job_id = _upload(client, media_dir / "road.mov").json()["job_id"]
    seen = []
    with client.websocket_connect(f"/ws/jobs/{job_id}") as ws:
        while True:
            msg = json.loads(ws.receive_text())
            seen.append(msg)
            if msg["status"] in ("completed", "failed", "cancelled"):
                break
    assert seen[-1]["status"] == "completed"
    assert all("processed_frames" in m for m in seen)


def test_invalid_video_rejected(client, media_dir):
    assert _upload(client, media_dir / "not_video.mp4").status_code == 422


def test_unsupported_extension_rejected(client, media_dir):
    r = client.post("/api/analyze/video", files={"file": ("clip.gif", b"GIF89a")})
    assert r.status_code == 415


def test_unknown_job_404(client):
    assert client.get("/api/jobs/" + "0" * 32).status_code == 404
