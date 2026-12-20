"""One-time export of Ultralytics YOLO11n (COCO, AGPL-3.0) to ONNX for the runtime backend.

Run with the tooling venv (needs torch + ultralytics, which the runtime does not):
    tools\\.venv-export\\Scripts\\python tools\\export_yolo.py

Writes backend/models/yolo11n.onnx (640 input, used for images/videos/Vision Lab) and
backend/models/yolo11n-480.onnx (faster, optional LIVE_MODEL_PATH for CPU live camera), and
copies the Ultralytics sample image bus.jpg into backend/tests/assets.
"""

import shutil
import tempfile
from pathlib import Path

from ultralytics import YOLO
from ultralytics.utils import ASSETS

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "backend" / "models"
TEST_ASSETS = ROOT / "backend" / "tests" / "assets"
TARGETS = {640: "yolo11n.onnx", 480: "yolo11n-480.onnx"}


def main() -> None:
    MODELS.mkdir(parents=True, exist_ok=True)
    TEST_ASSETS.mkdir(parents=True, exist_ok=True)
    weights = MODELS / "yolo11n.pt"
    if not weights.exists():
        YOLO("yolo11n.pt")  # downloads from the official Ultralytics release into the CWD
        shutil.move("yolo11n.pt", weights)

    for size, name in TARGETS.items():
        # Export from a temporary copy: Ultralytics writes <weights>.onnx next to the .pt file,
        # which would otherwise overwrite an existing model.
        with tempfile.TemporaryDirectory() as tmp:
            pt = Path(tmp) / "yolo11n.pt"
            shutil.copy(weights, pt)
            onnx = Path(YOLO(str(pt)).export(format="onnx", imgsz=size, opset=17, simplify=True, dynamic=False))
            shutil.move(str(onnx), MODELS / name)
        print("exported", MODELS / name)

    for name in ("bus.jpg",):
        shutil.copy(Path(ASSETS) / name, TEST_ASSETS / name)


if __name__ == "__main__":
    main()
