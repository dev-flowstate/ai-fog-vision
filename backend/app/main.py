"""AI Fog Vision API.

Run locally:  uvicorn app.main:create_app --factory --port 8000
"""

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from . import __version__
from .api import analyze, history, jobs, lab, live, system
from .config import Settings, get_settings
from .security import RateLimiter
from .state import StateMiddleware, init_state

log = logging.getLogger("fogvision")
CLEANUP_INTERVAL_S = 300


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    state = init_state(settings)
    log.info("Inference engine: %s", state.engine.status())

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        async def cleanup_loop() -> None:
            while True:
                await asyncio.sleep(CLEANUP_INTERVAL_S)
                removed = state.storage.cleanup(protected=state.jobs.active_ids())
                state.jobs.forget_finished(settings.storage_ttl_minutes * 60)
                if removed:
                    log.info("Storage cleanup removed %d expired job folders", removed)

        task = asyncio.create_task(cleanup_loop())
        yield
        task.cancel()

    app = FastAPI(title="AI Fog Vision API", version=__version__, lifespan=lifespan)
    limiter = RateLimiter(settings.rate_limit_per_minute)
    upload_paths = ("/api/analyze/video", "/api/lab/")

    @app.middleware("http")
    async def guard(request: Request, call_next):
        path = request.url.path
        if path.startswith("/api/") and not path.startswith("/api/files/") and request.method != "OPTIONS":
            ip = request.client.host if request.client else "unknown"
            if not limiter.allow(ip):
                return JSONResponse({"detail": "Too many requests"}, status_code=429)
        length = request.headers.get("content-length")
        if request.method == "POST" and length and length.isdigit():
            mb = settings.max_upload_size if path.startswith(upload_paths) else settings.max_image_size
            if int(length) > mb * 1024 * 1024 + 256 * 1024:
                return JSONResponse({"detail": f"Upload exceeds the {mb} MB limit"}, status_code=413)
        response = await call_next(request)
        state.monitor.record_request(response.status_code)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    # Added last so it is the outermost middleware: CORS headers also go on 413/429 responses.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "X-Admin-Token"],
        max_age=600,
    )
    app.add_middleware(StateMiddleware, state=state)
    for module in (system, analyze, jobs, live, history, lab):
        app.include_router(module.router)
    return app
