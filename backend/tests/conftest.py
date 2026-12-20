import shutil
import subprocess
import time
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.lab.synthetic import add_fog, ground_plane_depth, road_scene
from app.main import create_app

ASSETS = Path(__file__).parent / "assets"


def make_settings(tmp: Path, **overrides) -> Settings:
    base = dict(storage_dir=tmp / "storage", frontend_url="http://localhost:3000", rate_limit_per_minute=100000)
    base.update(overrides)
    return Settings(_env_file=None, **base)  # tests never read a developer's backend/.env


@pytest.fixture(scope="session")
def media_dir(tmp_path_factory) -> Path:
    """Synthetic foggy-road test media (images + videos with audio), generated once."""
    d = tmp_path_factory.mktemp("media")
    depth = ground_plane_depth(540, 960)
    clear, mask = road_scene(seed=3)
    foggy = add_fog(clear, depth, 90.0)
    cv2.imwrite(str(d / "foggy.jpg"), foggy)
    cv2.imwrite(str(d / "foggy.png"), foggy)
    cv2.imwrite(str(d / "foggy.webp"), foggy, [cv2.IMWRITE_WEBP_QUALITY, 90])
    cv2.imwrite(str(d / "clear.png"), clear)
    cv2.imwrite(str(d / "mask.png"), mask)
    data = (d / "foggy.jpg").read_bytes()
    (d / "truncated.jpg").write_bytes(data[: len(data) // 3])
    (d / "not_image.jpg").write_bytes(b"GIF89a this is not a supported image")
    (d / "not_video.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42 garbage garbage garbage")

    def write_video(path: Path, seconds: float, fps: int = 15, extra: list[str] | None = None) -> None:
        n = int(seconds * fps)
        cmd = ["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", "640x360", "-r", str(fps),
               "-i", "-", "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}",
               "-shortest", *(extra or []), str(path)]
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
        for i in range(n):
            frame, _ = road_scene(640, 360, seed=1, curve=0.3 * np.sin(i / 10))
            fog = add_fog(frame, ground_plane_depth(360, 640), 60.0 + i)
            cv2.putText(fog, str(i), (10, 30), cv2.FONT_HERSHEY_SIMPLEX, 1, (0, 0, 255), 2)
            proc.stdin.write(fog.tobytes())
        proc.stdin.close()
        assert proc.wait() == 0

    write_video(d / "road.mp4", 2.0, extra=["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"])
    write_video(d / "road.mov", 1.0, extra=["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"])
    write_video(d / "road.webm", 1.0, extra=["-c:v", "libvpx", "-b:v", "1M", "-c:a", "libopus"])
    write_video(d / "long.mp4", 20.0, extra=["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac"])
    return d


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("app")
    app = create_app(make_settings(tmp))
    with TestClient(app) as c:
        yield c


def wait_job(client: TestClient, job_id: str, timeout: float = 180) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        snap = client.get(f"/api/jobs/{job_id}").json()
        if snap["status"] in ("completed", "failed", "cancelled"):
            return snap
        time.sleep(0.3)
    raise TimeoutError(job_id)


def ffprobe_frames(path: Path) -> int:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries",
                          "stream=nb_read_frames", "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    return int(out.stdout.strip())


def has_audio(path: Path) -> bool:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type",
                          "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    return "audio" in out.stdout


requires_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
