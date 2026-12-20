import base64
import json
from pathlib import Path

import cv2
from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool

from ..inference.pipeline import render_overlays
from ..security import decode_image, limit_side
from ..services.jobs import Job
from ..services.video import VIDEO_EXTENSIONS, VideoError, probe, run_video_job, validate
from ..state import get_state
from .common import file_url, parse_options

router = APIRouter(prefix="/api/analyze", tags=["analyze"])
IMAGE_MAX_SIDE = 1920


@router.post("/image")
def analyze_image(file: UploadFile = File(...), options: str | None = Form(None),
                  save_history: bool = Form(True)):
    st = get_state()
    data = file.file.read(st.settings.max_image_size * 1024 * 1024 + 1)
    bgr = limit_side(decode_image(data, st.settings), IMAGE_MAX_SIDE)
    opts = parse_options(options)
    enhanced, result = st.engine.process(bgr, opts)
    st.monitor.record_latency("image", result["timings_ms"]["total"])

    job_id, d = st.storage.new_dir()
    q = [cv2.IMWRITE_JPEG_QUALITY, 92]
    cv2.imwrite(str(d / "original.jpg"), bgr, q)
    cv2.imwrite(str(d / "enhanced.jpg"), enhanced, q)
    cv2.imwrite(str(d / "enhanced.png"), enhanced)
    cv2.imwrite(str(d / "annotated.jpg"), render_overlays(enhanced, result), q)
    (d / "result.json").write_text(json.dumps(result))
    history_id = st.history.add("image", file.filename, result, job_id) if save_history else None
    return {
        "id": job_id,
        "result": result,
        "files": {
            "original": file_url(job_id, "original.jpg"),
            "enhanced": file_url(job_id, "enhanced.jpg"),
            "enhanced_png": file_url(job_id, "enhanced.png"),
            "annotated": file_url(job_id, "annotated.jpg"),
            "result": file_url(job_id, "result.json"),
        },
        "expires_at": st.storage.expires_at(d),
        "history_id": history_id,
    }


@router.post("/frame")
async def analyze_frame(request: Request, options: str | None = None):
    """Single-frame HTTP endpoint (the live camera normally uses the /ws/live WebSocket)."""
    st = get_state()
    data = await request.body()
    bgr = decode_image(data, st.settings)
    opts = parse_options(options)
    enhanced, result = await run_in_threadpool(st.engine.process, bgr, opts)
    ok, buf = cv2.imencode(".jpg", enhanced, [cv2.IMWRITE_JPEG_QUALITY, 82])
    return {"result": result, "enhanced_jpeg": base64.b64encode(buf.tobytes()).decode() if ok else None}


def _video_history_result(summary: dict, device: str) -> dict:
    stats = summary.get("stage_ms_avg", {})
    lanes = summary.get("lane_status_distribution") or {}
    return {
        "visibility": {"category": summary.get("dominant_fog")},
        "lanes": {"status": max(lanes, key=lanes.get)} if lanes else None,
        "object_counts": summary.get("max_objects_in_frame"),
        "timings_ms": {"total": stats.get("total")},
        "device": device,
    }


@router.post("/video")
def analyze_video(file: UploadFile = File(...), options: str | None = Form(None),
                  save_history: bool = Form(True)):
    st = get_state()
    ext = Path(file.filename or "").suffix.lower()
    if ext not in VIDEO_EXTENSIONS:
        raise HTTPException(415, "Unsupported video type. Upload MP4, MOV, WEBM or AVI.")
    opts = parse_options(options)
    job_id, d = st.storage.new_dir()
    dest = d / f"input{ext}"
    limit = st.settings.max_upload_size * 1024 * 1024
    written = 0
    with dest.open("wb") as out:
        while chunk := file.file.read(1 << 20):
            written += len(chunk)
            if written > limit:
                out.close()
                st.storage.delete(job_id)
                raise HTTPException(413, f"Video exceeds the {st.settings.max_upload_size} MB limit")
            out.write(chunk)
    try:
        info = probe(dest)
        validate(info, st.settings.max_video_seconds)
    except VideoError as exc:
        st.storage.delete(job_id)
        raise HTTPException(422, str(exc)) from exc

    device = st.engine.status().get("device", "")

    def on_done(summary: dict) -> None:
        if save_history:
            st.history.add("video", file.filename, _video_history_result(summary, device), job_id,
                           extra={"frames": summary["output"]["frames"], "avg_fps": summary["avg_fps"]})

    job = Job(id=job_id, kind="video", dir=d,
              params={"filename": (file.filename or "")[:200], "input": info, "options": opts.model_dump()})
    st.jobs.submit(job, lambda j: run_video_job(j, st.engine, opts, dest, info, st.settings.video_max_side, on_done))
    return {"job_id": job_id, "status": job.status, "input": info}
