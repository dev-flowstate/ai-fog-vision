"""Process-wide singletons, created once at startup."""

import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar

from .config import Settings
from .inference.engine import LocalEngine, RemoteEngine
from .inference.pipeline import VisionPipeline
from .services.history import History
from .services.jobs import JobManager
from .services.monitor import Monitor
from .services.storage import Storage


class AppState:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.storage = Storage(settings.storage_dir, settings.storage_ttl_minutes)
        # Large multipart uploads spool to disk; keep them inside the managed storage folder.
        tempfile.tempdir = str(self.storage.tmp_dir)
        self.monitor = Monitor()
        self.history = History(settings.storage_dir / "history.db")
        self.jobs = JobManager(settings.video_workers)
        self.live_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="live")

        remote = bool(settings.inference_server_url) and settings.role != "inference"
        self.pipeline: VisionPipeline | None = None if remote else VisionPipeline(settings)
        self.engine = (RemoteEngine(settings.inference_server_url, settings.inference_shared_secret)
                       if remote else LocalEngine(self.pipeline))
        self.remote_sessions: dict = {}  # sessions owned by /internal/infer callers

        from .lab.service import Lab  # local import: lab depends on state pieces above
        self.lab = Lab(self)


_state: AppState | None = None
_current: ContextVar[AppState | None] = ContextVar("fogvision_state", default=None)


def init_state(settings: Settings) -> AppState:
    global _state
    _state = AppState(settings)
    return _state


def get_state() -> AppState:
    """State of the app serving the current request (falls back to the last created app)."""
    state = _current.get() or _state
    if state is None:
        raise RuntimeError("Application state not initialised")
    return state


class StateMiddleware:
    """Pure ASGI middleware (runs for HTTP and WebSocket) binding requests to their app's state."""

    def __init__(self, app, state: AppState):
        self.app, self.state = app, state

    async def __call__(self, scope, receive, send):
        token = _current.set(self.state)
        try:
            await self.app(scope, receive, send)
        finally:
            _current.reset(token)
