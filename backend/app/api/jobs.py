import asyncio
import json
import threading

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse

from ..security import ws_origin_allowed
from ..services.jobs import TERMINAL
from ..state import get_state
from .common import file_url

router = APIRouter(tags=["jobs"])
MEDIA = {"jpg": "image/jpeg", "png": "image/png", "mp4": "video/mp4", "webm": "video/webm",
         "json": "application/json", "csv": "text/csv"}


def _job_or_404(job_id: str):
    job = get_state().jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "Job not found or expired")
    return job


@router.get("/api/jobs/{job_id}")
def job_status(job_id: str):
    return _job_or_404(job_id).snapshot()


@router.get("/api/jobs/{job_id}/result")
def job_result(job_id: str):
    st = get_state()
    job = _job_or_404(job_id)
    if job.status != "completed":
        raise HTTPException(409, f"Job is {job.status}")
    files = {"enhanced": file_url(job_id, "enhanced.mp4"), "original": file_url(job_id, "original.mp4"),
             "frames": file_url(job_id, "frames.json"), "summary": file_url(job_id, "summary.json")}
    return {"job": job.snapshot(), "summary": job.result, "files": files, "expires_at": st.storage.expires_at(job.dir)}


@router.delete("/api/jobs/{job_id}")
def cancel_job(job_id: str):
    st = get_state()
    job = _job_or_404(job_id)
    st.jobs.cancel(job_id)

    def cleanup() -> None:  # wait for FFmpeg to release files before deleting (Windows locks open files)
        if job.future is not None:
            try:
                job.future.result(timeout=60)
            except Exception:
                pass
        st.storage.delete(job_id)
        st.jobs.remove(job_id)

    threading.Thread(target=cleanup, daemon=True).start()
    return {"id": job_id, "status": "cancelling" if job.status not in TERMINAL else job.status}


@router.get("/api/files/{job_id}/{name}")
def get_file(job_id: str, name: str, download: bool = False):
    path = get_state().storage.file(job_id, name)
    if path is None:
        raise HTTPException(404, "File not found or expired")
    ext = name.rsplit(".", 1)[-1]
    return FileResponse(path, media_type=MEDIA.get(ext, "application/octet-stream"),
                        filename=f"fogvision_{name}" if download else None,
                        content_disposition_type="attachment" if download else "inline")


@router.websocket("/ws/jobs/{job_id}")
async def job_progress(ws: WebSocket, job_id: str):
    st = get_state()
    if not ws_origin_allowed(ws, st.settings):
        await ws.close(code=1008)
        return
    await ws.accept()
    try:
        while True:
            job = st.jobs.get(job_id)
            if job is None:
                await ws.send_text(json.dumps({"id": job_id, "status": "not_found"}))
                break
            snap = job.snapshot()
            await ws.send_text(json.dumps(snap))
            if snap["status"] in TERMINAL:
                break
            await asyncio.sleep(0.5)
    except WebSocketDisconnect:
        return
    await ws.close()
