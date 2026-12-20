import json
import struct

from fastapi import HTTPException
from pydantic import ValidationError

from ..inference.pipeline import PipelineOptions


def parse_options(raw: str | None) -> PipelineOptions:
    if not raw:
        return PipelineOptions()
    try:
        return PipelineOptions.model_validate_json(raw)
    except ValidationError as exc:
        err = exc.errors()[0]
        raise HTTPException(422, f"Invalid options: {'.'.join(map(str, err['loc']))} {err['msg']}") from exc


def file_url(job_id: str, name: str) -> str:
    return f"/api/files/{job_id}/{name}"


# Live-stream binary framing: [uint32 big-endian header length][UTF-8 JSON header][payload bytes]
def pack_frame(header: dict, payload: bytes) -> bytes:
    hb = json.dumps(header, separators=(",", ":")).encode()
    return struct.pack(">I", len(hb)) + hb + payload


def unpack_frame(data: bytes, max_header: int = 64 * 1024) -> tuple[dict, bytes]:
    if len(data) < 4:
        raise ValueError("frame too short")
    (n,) = struct.unpack(">I", data[:4])
    if n > max_header or 4 + n > len(data):
        raise ValueError("bad header length")
    return json.loads(data[4:4 + n]), data[4 + n:]
