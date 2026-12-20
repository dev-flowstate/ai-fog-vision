"""Video processing with FFmpeg pipes.

decode (ffmpeg -> raw BGR, constant frame rate) -> pipeline per frame -> two encoders:
  enhanced.mp4  (H.264 + original audio track, overlays optionally burned in)
  original.mp4  (same size/frame count, no audio) for frame-accurate side-by-side playback.
Frames stream through bounded queues, so the whole video is never held in memory.
"""

import json
import queue
import shutil
import subprocess
import threading
import time
from collections import Counter
from pathlib import Path

import numpy as np

from ..inference.pipeline import PipelineOptions, render_overlays
from .jobs import Job, JobCancelled

VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".avi", ".m4v", ".mkv"}
ALLOWED_FORMATS = ("mov", "mp4", "m4a", "3gp", "matroska", "webm", "avi")


class VideoError(ValueError):
    pass


def _ffmpeg() -> str:
    exe = shutil.which("ffmpeg")
    if not exe:
        raise VideoError("FFmpeg is not installed on the server")
    return exe


def _ffprobe() -> str:
    exe = shutil.which("ffprobe")
    if not exe:
        raise VideoError("ffprobe is not installed on the server")
    return exe


def _rate(text: str | None) -> float | None:
    if not text or text in ("0/0", "N/A"):
        return None
    num, _, den = text.partition("/")
    try:
        v = float(num) / float(den or 1)
    except (ValueError, ZeroDivisionError):
        return None
    return v if 1.0 <= v <= 120.0 else None


def probe(path: Path) -> dict:
    try:
        out = subprocess.run(
            [_ffprobe(), "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(path)],
            capture_output=True, text=True, timeout=30,
        )
    except subprocess.TimeoutExpired as exc:
        raise VideoError("Timed out reading the video file") from exc
    if out.returncode != 0:
        raise VideoError("Not a readable video file")
    data = json.loads(out.stdout or "{}")
    fmt = data.get("format", {})
    if not any(f in fmt.get("format_name", "") for f in ALLOWED_FORMATS):
        raise VideoError(f"Unsupported container: {fmt.get('format_name')}")
    video = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), None)
    if video is None:
        raise VideoError("No video stream found")
    audio = next((s for s in data.get("streams", []) if s.get("codec_type") == "audio"), None)
    duration = None
    for src in (fmt.get("duration"), video.get("duration")):
        try:
            duration = float(src)
            break
        except (TypeError, ValueError):
            continue
    fps = _rate(video.get("avg_frame_rate")) or _rate(video.get("r_frame_rate")) or 30.0
    nb = video.get("nb_frames")
    return {
        "format": fmt.get("format_name"),
        "codec": video.get("codec_name"),
        "width": int(video.get("width", 0)),
        "height": int(video.get("height", 0)),
        "fps": round(fps, 3),
        "duration_s": round(duration, 3) if duration else None,
        "nb_frames": int(nb) if nb and str(nb).isdigit() else None,
        "has_audio": audio is not None,
        "audio_codec": audio.get("codec_name") if audio else None,
    }


def count_frames(path: Path) -> int | None:
    """Exact frame count for containers that do not store duration (e.g. MediaRecorder WebM)."""
    out = subprocess.run(
        [_ffprobe(), "-v", "error", "-select_streams", "v:0", "-count_packets",
         "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True, timeout=120,
    )
    try:
        return int(out.stdout.strip().split(",")[0])
    except ValueError:
        return None


def validate(info: dict, max_seconds: int) -> None:
    if info["width"] <= 0 or info["height"] <= 0:
        raise VideoError("Invalid video dimensions")
    if info["width"] * info["height"] > 4096 * 2304:
        raise VideoError("Video resolution above 4K is not supported")
    if info["duration_s"] and info["duration_s"] > max_seconds:
        raise VideoError(f"Video is longer than the {max_seconds}s limit")


def output_size(w: int, h: int, max_side: int) -> tuple[int, int]:
    scale = min(1.0, max_side / max(w, h))
    return max(2, int(w * scale) // 2 * 2), max(2, int(h * scale) // 2 * 2)


def _encoder_cmd(w: int, h: int, fps: float, out: Path, audio_src: Path | None) -> list[str]:
    cmd = [_ffmpeg(), "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}",
           "-r", f"{fps:.6f}", "-i", "-"]
    if audio_src is not None:
        cmd += ["-i", str(audio_src), "-map", "0:v:0", "-map", "1:a:0?", "-c:a", "aac", "-b:a", "128k", "-shortest"]
    cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", str(out)]
    return cmd


def run_video_job(job: Job, engine, options: PipelineOptions, src: Path, info: dict, max_side: int,
                  on_done=None) -> dict:
    w, h = output_size(info["width"], info["height"], max_side)
    fps = info["fps"]
    total = round(info["duration_s"] * fps) if info["duration_s"] else (info["nb_frames"] or count_frames(src))
    job.update(0, total, "decoding")

    frame_bytes = w * h * 3
    logs = {name: open(job.dir / f"{name}.log", "wb") for name in ("decode", "enc_enh", "enc_orig")}
    dec = subprocess.Popen(
        [_ffmpeg(), "-v", "error", "-i", str(src), "-map", "0:v:0", "-vf", f"scale={w}:{h}:flags=area",
         "-r", f"{fps:.6f}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
        stdout=subprocess.PIPE, stderr=logs["decode"], bufsize=frame_bytes * 2,
    )
    enc_enh = subprocess.Popen(_encoder_cmd(w, h, fps, job.dir / "enhanced.mp4", src if info["has_audio"] else None),
                               stdin=subprocess.PIPE, stderr=logs["enc_enh"])
    enc_orig = subprocess.Popen(_encoder_cmd(w, h, fps, job.dir / "original.mp4", None),
                                stdin=subprocess.PIPE, stderr=logs["enc_orig"])
    procs = [dec, enc_enh, enc_orig]

    frames_q: queue.Queue = queue.Queue(maxsize=12)
    stop_reading = threading.Event()

    def put(item) -> bool:
        # Bounded put that gives up once the job stops, so the thread never blocks on a full queue.
        while not stop_reading.is_set():
            try:
                frames_q.put(item, timeout=0.5)
                return True
            except queue.Full:
                continue
        return False

    def reader() -> None:
        try:
            while not stop_reading.is_set():
                buf = dec.stdout.read(frame_bytes)
                if not buf or len(buf) < frame_bytes or not put(buf):
                    break
        except (OSError, ValueError):
            pass  # pipe closed because the job was cancelled
        finally:
            put(None)

    threading.Thread(target=reader, daemon=True, name=f"decode-{job.id[:6]}").start()

    session = engine.new_session(options.calibration)
    per_frame: list[dict] = []
    stage_ms: dict[str, list[float]] = {}
    fog_counter, lane_counter = Counter(), Counter()
    max_objects: Counter = Counter()
    low_light = 0
    processed = 0
    t_start = time.time()
    try:
        job.stage = "processing"
        while True:
            job.check_cancel()
            buf = frames_q.get()
            if buf is None:
                break
            frame = np.frombuffer(buf, np.uint8).reshape(h, w, 3)
            enhanced, result = engine.process(frame, options, session)
            out = render_overlays(enhanced, result) if options.overlays else enhanced
            enc_enh.stdin.write(np.ascontiguousarray(out).tobytes())
            enc_orig.stdin.write(buf)

            processed += 1
            for k, v in result["timings_ms"].items():
                stage_ms.setdefault(k, []).append(v)
            vis, lanes = result["visibility"], result.get("lanes") or {}
            fog_counter[vis["category"]] += 1
            low_light += bool(vis["low_light"])
            if lanes:
                lane_counter[lanes["status"]] += 1
            for label, n in result["object_counts"].items():
                max_objects[label] = max(max_objects[label], n)
            per_frame.append({
                "i": processed - 1, "t": round((processed - 1) / fps, 3),
                "fog": vis["category"], "haze": vis["haze_index"], "clarity": vis["clarity"],
                "low_light": vis["low_light"],
                "lane": lanes.get("status"),
                "lane_l": (lanes.get("left") or {}).get("confidence"),
                "lane_r": (lanes.get("right") or {}).get("confidence"),
                "objects": result["object_counts"], "ms": result["timings_ms"]["total"],
            })
            job.update(processed, max(total or 0, processed) if total else None)
        job.check_cancel()
        job.stage = "finalizing"
        for enc in (enc_enh, enc_orig):
            enc.stdin.close()
        for enc in (enc_enh, enc_orig):
            enc.wait(timeout=300)
        dec.wait(timeout=30)
    except (JobCancelled, Exception):
        for p in procs:
            if p.poll() is None:
                p.kill()
        for p in procs:  # wait until the processes really exit: Windows locks files they hold open
            try:
                p.wait(timeout=15)
            except subprocess.TimeoutExpired:
                pass
        for name in ("enhanced.mp4", "original.mp4"):
            (job.dir / name).unlink(missing_ok=True)
        raise
    finally:
        stop_reading.set()
        engine.close_session(session)
        for f in logs.values():
            f.close()

    if processed == 0:
        raise VideoError("No frames could be decoded: " + (job.dir / "decode.log").read_text(errors="ignore")[-400:])
    for name, enc in (("enc_enh", enc_enh), ("enc_orig", enc_orig)):
        if enc.returncode != 0:
            raise VideoError(f"Encoding failed: {(job.dir / f'{name}.log').read_text(errors='ignore')[-400:]}")

    job.total = processed
    duration = time.time() - t_start
    (job.dir / "frames.json").write_text(json.dumps(per_frame))
    out_info = probe(job.dir / "enhanced.mp4")
    summary = {
        "input": info,
        "output": {"width": w, "height": h, "fps": fps, "frames": processed,
                   "has_audio": out_info["has_audio"], "duration_s": out_info["duration_s"]},
        "audio_preserved": out_info["has_audio"] if info["has_audio"] else None,
        "processing_s": round(duration, 2),
        "avg_fps": round(processed / duration, 2) if duration else None,
        "realtime_factor": round((processed / duration) / fps, 3) if duration else None,
        "stage_ms_avg": {k: round(float(np.mean(v)), 2) for k, v in stage_ms.items()},
        "fog_distribution": dict(fog_counter),
        "dominant_fog": fog_counter.most_common(1)[0][0] if fog_counter else None,
        "low_light_frames": low_light,
        "lane_status_distribution": dict(lane_counter),
        "max_objects_in_frame": dict(max_objects),
        "options": options.model_dump(),
    }
    (job.dir / "summary.json").write_text(json.dumps(summary))
    if on_done:
        on_done(summary)
    return summary
