"""Asynchronous background jobs (video processing, Vision Lab runs) with progress and cancellation."""

import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

TERMINAL = {"completed", "failed", "cancelled"}


class JobCancelled(Exception):
    pass


@dataclass
class Job:
    id: str
    kind: str
    dir: Path
    params: dict = field(default_factory=dict)
    status: str = "queued"
    stage: str = "queued"
    created_at: float = field(default_factory=time.time)
    started_at: float | None = None
    finished_at: float | None = None
    total: int | None = None
    processed: int = 0
    fps: float | None = None
    error: str | None = None
    result: dict | None = None
    cancel_event: threading.Event = field(default_factory=threading.Event)
    future: Future | None = None

    def check_cancel(self) -> None:
        if self.cancel_event.is_set():
            raise JobCancelled()

    def update(self, processed: int, total: int | None = None, stage: str | None = None) -> None:
        self.processed = processed
        if total is not None:
            self.total = total
        if stage:
            self.stage = stage
        if self.started_at and processed:
            elapsed = time.time() - self.started_at
            self.fps = processed / elapsed if elapsed > 0 else None

    def snapshot(self) -> dict:
        now = time.time()
        elapsed = (self.finished_at or now) - self.started_at if self.started_at else 0.0
        eta = None
        if self.status == "processing" and self.fps and self.total:
            eta = max(0.0, (self.total - self.processed) / self.fps)
        return {
            "id": self.id, "kind": self.kind, "status": self.status, "stage": self.stage,
            "total_frames": self.total, "processed_frames": self.processed,
            "progress": round(self.processed / self.total, 4) if self.total else None,
            "fps": round(self.fps, 2) if self.fps else None,
            "elapsed_s": round(elapsed, 2), "eta_s": round(eta, 1) if eta is not None else None,
            "error": self.error, "created_at": self.created_at, "params": self.params,
        }


class JobManager:
    def __init__(self, workers: int = 1):
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="job")
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()

    def submit(self, job: Job, fn: Callable[[Job], dict]) -> Job:
        def run() -> None:
            if job.cancel_event.is_set():
                job.status, job.finished_at = "cancelled", time.time()
                return
            job.status, job.stage, job.started_at = "processing", "starting", time.time()
            try:
                job.result = fn(job)
                job.status, job.stage = "completed", "done"
            except JobCancelled:
                job.status, job.stage = "cancelled", "cancelled"
            except Exception as exc:  # reported to the client through the job snapshot
                job.status, job.stage, job.error = "failed", "failed", f"{type(exc).__name__}: {exc}"
            finally:
                job.finished_at = time.time()

        with self._lock:
            self._jobs[job.id] = job
        job.future = self._pool.submit(run)
        return job

    def get(self, job_id: str) -> Job | None:
        return self._jobs.get(job_id)

    def cancel(self, job_id: str) -> Job | None:
        job = self._jobs.get(job_id)
        if job and job.status not in TERMINAL:
            job.cancel_event.set()
            if job.future and job.future.cancel():
                job.status, job.finished_at = "cancelled", time.time()
        return job

    def remove(self, job_id: str) -> None:
        with self._lock:
            self._jobs.pop(job_id, None)

    def active_ids(self) -> set[str]:
        return {j.id for j in self._jobs.values() if j.status not in TERMINAL}

    def counts(self) -> dict:
        out: dict[str, int] = {}
        for j in self._jobs.values():
            out[j.status] = out.get(j.status, 0) + 1
        return out

    def forget_finished(self, max_age_s: float) -> None:
        now = time.time()
        with self._lock:
            for jid in [j.id for j in self._jobs.values()
                        if j.status in TERMINAL and j.finished_at and now - j.finished_at > max_age_s]:
                self._jobs.pop(jid, None)
