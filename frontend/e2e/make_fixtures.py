"""Generate e2e fixtures from the backend's synthetic fog generator (no downloads).

Writes foggy.jpg, road.mp4 (with an audio track) and camera.y4m (fake webcam feed).
Usage: <backend venv python> e2e/make_fixtures.py <output dir>
"""

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

import cv2  # noqa: E402
import numpy as np  # noqa: E402

from app.lab.synthetic import add_fog, ground_plane_depth, road_scene  # noqa: E402

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)

clear, _ = road_scene(960, 540, seed=5, curve=0.2)
cv2.imwrite(str(out / "foggy.jpg"), add_fog(clear, ground_plane_depth(540, 960), 80.0))


def frames(n: int, w: int, h: int):
    depth = ground_plane_depth(h, w)
    for i in range(n):
        img, _ = road_scene(w, h, seed=2, curve=0.35 * np.sin(i / 12))
        yield add_fog(img, depth, 70.0 + 30 * np.sin(i / 20))


def encode(path: Path, n: int, fps: int, w: int, h: int, extra: list[str]) -> None:
    cmd = ["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", str(fps),
           "-i", "-", *extra, str(path)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for f in frames(n, w, h):
        proc.stdin.write(f.tobytes())
    proc.stdin.close()
    assert proc.wait() == 0, path


encode(out / "road.mp4", 45, 15, 640, 360,
       ["-f", "lavfi", "-i", "sine=frequency=330:duration=3", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"])
encode(out / "camera.y4m", 90, 15, 640, 360, ["-pix_fmt", "yuv420p"])
print("fixtures written to", out)
