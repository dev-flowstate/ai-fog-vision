"""Live camera processing over WebSocket.

Latest-frame-wins: the receiver always overwrites the pending slot, so a slow server drops old
frames instead of queueing them. Clients additionally keep at most one frame in flight, which
makes the effective frame rate adapt to real processing speed. Every result echoes the client's
capture timestamp so the browser can measure true end-to-end delay and mark stale output.
"""

import asyncio
import json
import time

import cv2
import numpy as np
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from ..inference.pipeline import PipelineOptions
from ..security import ws_origin_allowed
from ..state import get_state
from .common import pack_frame, unpack_frame

router = APIRouter(tags=["live"])
MAX_FRAME_BYTES = 2 * 1024 * 1024
MAX_LIVE_SESSIONS = 4


@router.websocket("/ws/live")
async def live(ws: WebSocket):
    st = get_state()
    if not ws_origin_allowed(ws, st.settings):
        await ws.close(code=1008)
        return
    if st.monitor.live_sessions >= MAX_LIVE_SESSIONS:
        await ws.accept()
        await ws.close(code=1013, reason="Server busy: too many live sessions")
        return
    await ws.accept()
    st.monitor.live_sessions += 1

    options = PipelineOptions(smog=False)
    session = st.engine.new_session(live=True)
    pending: dict | None = None
    wake = asyncio.Event()
    stats = {"received": 0, "processed": 0, "dropped": 0}
    loop = asyncio.get_running_loop()

    async def receiver() -> None:
        nonlocal pending, options
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                raise WebSocketDisconnect(msg.get("code", 1000))
            if msg.get("text") is not None:
                try:
                    data = json.loads(msg["text"])
                    if data.get("type") == "config":
                        options = PipelineOptions.model_validate(data.get("options") or {})
                        await ws.send_text(json.dumps({"type": "config_ack", "options": options.model_dump()}))
                except (ValueError, ValidationError) as exc:
                    await ws.send_text(json.dumps({"type": "error", "message": f"Invalid config: {exc}"[:300]}))
                continue
            payload = msg.get("bytes") or b""
            if len(payload) > MAX_FRAME_BYTES:
                await ws.send_text(json.dumps({"type": "error", "message": "Frame too large"}))
                continue
            try:
                header, jpeg = unpack_frame(payload)
            except ValueError:
                await ws.send_text(json.dumps({"type": "error", "message": "Malformed frame"}))
                continue
            stats["received"] += 1
            if pending is not None:
                stats["dropped"] += 1
                st.monitor.live_dropped += 1
            pending = {"header": header, "jpeg": jpeg, "received_at": time.perf_counter()}
            wake.set()

    def work(item: dict, opts: PipelineOptions) -> tuple[bytes, dict]:
        bgr = cv2.imdecode(np.frombuffer(item["jpeg"], np.uint8), cv2.IMREAD_COLOR)
        if bgr is None:
            raise ValueError("Could not decode frame")
        enhanced, result = st.engine.process(bgr, opts, session)
        ok, buf = cv2.imencode(".jpg", enhanced, [cv2.IMWRITE_JPEG_QUALITY, 80])
        return buf.tobytes(), result

    async def processor() -> None:
        nonlocal pending
        while True:
            await wake.wait()
            wake.clear()
            item, pending = pending, None
            if item is None:
                continue
            started = time.perf_counter()
            try:
                jpeg, result = await loop.run_in_executor(st.live_pool, work, item, options)
            except ValueError as exc:
                await ws.send_text(json.dumps({"type": "error", "message": str(exc), "id": item["header"].get("id")}))
                continue
            done = time.perf_counter()
            stats["processed"] += 1
            st.monitor.live_frames += 1
            st.monitor.record_latency("live_frame", result["timings_ms"]["total"])
            header = {
                "type": "result",
                "id": item["header"].get("id"),
                "ts": item["header"].get("ts"),
                "queue_ms": round((started - item["received_at"]) * 1000, 2),
                "server_ms": round((done - item["received_at"]) * 1000, 2),
                "stats": stats,
                "result": result,
            }
            await ws.send_bytes(pack_frame(header, jpeg))

    tasks = [asyncio.create_task(receiver()), asyncio.create_task(processor())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_EXCEPTION)
        for t in done:
            exc = t.exception()
            if exc and not isinstance(exc, WebSocketDisconnect):
                raise exc
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        for t in tasks:
            t.cancel()
        st.monitor.live_sessions -= 1
        st.engine.close_session(session)
