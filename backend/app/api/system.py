import base64
import time

import cv2
import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from .. import __version__
from ..inference.engine import RemoteEngine
from ..security import decode_image, require_inference_secret
from ..state import get_state
from .common import parse_options

router = APIRouter(tags=["system"])
REMOTE_SESSION_TTL_S = 300


@router.get("/api/health")
def health():
    return {"status": "ok", "version": __version__}


@router.get("/api/system/status")
def system_status():
    st = get_state()
    p = st.pipeline
    return {
        "version": __version__,
        "role": st.settings.role,
        "environment": st.settings.app_env,
        "inference": {
            **st.engine.status(),
            "providers": p.detector.active_providers if p and p.detector else [],
            "provider_warning": p.provider_warning if p else None,
            "requested_device": st.settings.inference_device,
        },
        "hardware": p.hardware if p else None,
        "runtime": st.monitor.snapshot(),
        "jobs": st.jobs.counts(),
        "limits": {
            "max_image_mb": st.settings.max_image_size,
            "max_video_mb": st.settings.max_upload_size,
            "max_video_seconds": st.settings.max_video_seconds,
            "video_max_side": st.settings.video_max_side,
            "storage_ttl_minutes": st.settings.storage_ttl_minutes,
        },
        "vision_lab_protected": bool(st.settings.admin_token),
    }


@router.get("/api/model/status")
def model_status():
    st = get_state()
    if isinstance(st.engine, RemoteEngine):
        try:
            return httpx.get(f"{st.engine.url}/api/model/status", timeout=5.0).json()
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"Inference server unreachable ({type(exc).__name__})") from exc
    return {"components": st.pipeline.model_status(), "pipeline_version": st.pipeline.version()}


# ---------- internal inference endpoint (ROLE=inference, e.g. a GPU server) ----------
@router.post("/internal/infer", dependencies=[Depends(require_inference_secret)], include_in_schema=False)
def internal_infer(image: UploadFile = File(...), options: str | None = Form(None), session_id: str = Form(""),
                   live: bool = Form(False)):
    st = get_state()
    if st.pipeline is None:
        raise HTTPException(503, "This server has no local inference pipeline")
    bgr = decode_image(image.file.read(), st.settings)
    opts = parse_options(options)
    session = None
    if session_id:
        now = time.time()
        for sid in [k for k, s in st.remote_sessions.items() if now - s.last_used > REMOTE_SESSION_TTL_S]:
            st.remote_sessions.pop(sid, None)
        session = st.remote_sessions.get(session_id) or st.pipeline.new_session(opts.calibration, session_id, live)
        st.remote_sessions[session_id] = session
    enhanced, result = st.pipeline.process(bgr, opts, session)
    ok, buf = cv2.imencode(".jpg", enhanced, [cv2.IMWRITE_JPEG_QUALITY, 92])
    return {"result": result, "enhanced_jpeg": base64.b64encode(buf.tobytes()).decode()}


@router.post("/internal/session/close", dependencies=[Depends(require_inference_secret)], include_in_schema=False)
def internal_close(session_id: str = Form(...)):
    get_state().remote_sessions.pop(session_id, None)
    return {"closed": session_id}
