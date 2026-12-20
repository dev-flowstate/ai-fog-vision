from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    """All configuration comes from environment variables (or backend/.env)."""

    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    app_env: str = "development"  # development | production
    # full = API + local inference; api = API only, inference delegated to INFERENCE_SERVER_URL;
    # inference = only the internal inference endpoint (for a GPU box).
    role: str = "full"

    frontend_url: str = "http://localhost:3000"  # comma-separated list of allowed browser origins
    inference_server_url: str = ""
    inference_shared_secret: str = ""

    model_path: Path = BACKEND_DIR / "models" / "yolo11n.onnx"
    # Optional faster detector for live camera sessions only (e.g. models/yolo11n-480.onnx on CPU).
    live_model_path: Path | None = None
    inference_device: str = "auto"  # auto | cpu | cuda | dml | openvino
    inference_threads: int = 0  # 0 = number of physical cores

    storage_dir: Path = BACKEND_DIR / "storage"
    storage_ttl_minutes: int = 60

    max_upload_size: int = 200  # MB, videos
    max_image_size: int = 20  # MB
    max_image_pixels: int = 40_000_000
    max_video_seconds: int = 600
    video_max_side: int = 960
    video_workers: int = 1

    rate_limit_per_minute: int = 240
    admin_token: str = ""

    roboflow_api_key: str = ""
    roboflow_model_id: str = "smog-detection/4"
    roboflow_api_url: str = "https://serverless.roboflow.com"

    @field_validator("live_model_path", mode="before")
    @classmethod
    def _empty_path_is_none(cls, v):
        return None if v is None or str(v).strip() == "" else v

    @property
    def allowed_origins(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.frontend_url.split(",") if o.strip()]

    @property
    def is_production(self) -> bool:
        return self.app_env.lower() == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()
