"""Temporary local storage with automatic expiry.

Uploads and results live in storage/jobs/<id>/ and are deleted after STORAGE_TTL_MINUTES.
Nothing is retained permanently; Vision Lab datasets (storage/lab) are kept until a developer
deletes them.
"""

import re
import shutil
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

ID_RE = re.compile(r"^[0-9a-f]{32}$")
NAME_RE = re.compile(r"^[a-z0-9_]{1,40}\.(jpg|png|mp4|json|csv|webm)$")


class Storage:
    def __init__(self, root: Path, ttl_minutes: int):
        self.root = Path(root)
        self.ttl_s = ttl_minutes * 60
        self.jobs_dir = self.root / "jobs"
        self.lab_dir = self.root / "lab"
        self.tmp_dir = self.root / "tmp"
        for d in (self.jobs_dir, self.lab_dir, self.tmp_dir):
            d.mkdir(parents=True, exist_ok=True)

    def new_dir(self) -> tuple[str, Path]:
        job_id = uuid.uuid4().hex
        path = self.jobs_dir / job_id
        path.mkdir()
        return job_id, path

    def job_dir(self, job_id: str) -> Path | None:
        if not ID_RE.match(job_id or ""):
            return None
        path = self.jobs_dir / job_id
        return path if path.is_dir() else None

    def file(self, job_id: str, name: str) -> Path | None:
        d = self.job_dir(job_id)
        if d is None or not NAME_RE.match(name or ""):
            return None
        path = (d / name).resolve()
        if path.parent != d.resolve() or not path.is_file():
            return None
        return path

    def expires_at(self, path: Path) -> str:
        return datetime.fromtimestamp(path.stat().st_mtime + self.ttl_s, timezone.utc).isoformat()

    def delete(self, job_id: str) -> bool:
        d = self.job_dir(job_id)
        if d is None:
            return False
        shutil.rmtree(d, ignore_errors=True)
        return True

    def cleanup(self, protected: set[str] | None = None) -> int:
        """Delete expired job directories. Returns the number removed."""
        protected = protected or set()
        now, removed = time.time(), 0
        for d in self.jobs_dir.iterdir():
            if d.name in protected or not d.is_dir():
                continue
            if now - d.stat().st_mtime > self.ttl_s:
                shutil.rmtree(d, ignore_errors=True)
                removed += 1
        for f in self.tmp_dir.iterdir():
            if now - f.stat().st_mtime > self.ttl_s:
                if f.is_dir():
                    shutil.rmtree(f, ignore_errors=True)
                else:
                    f.unlink(missing_ok=True)
        return removed
