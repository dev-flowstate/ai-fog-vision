"""Detection history: analysis metadata only (no images or video frames are stored)."""

import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS analyses (
    id TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    source TEXT NOT NULL,
    filename TEXT,
    fog_category TEXT,
    haze_index REAL,
    clarity REAL,
    lane_status TEXT,
    lane_left REAL,
    lane_right REAL,
    objects TEXT,
    processing_ms REAL,
    device TEXT,
    job_id TEXT,
    extra TEXT
);
CREATE INDEX IF NOT EXISTS idx_analyses_created ON analyses(created_at DESC);
"""


class History:
    def __init__(self, db_path: Path):
        self._conn = sqlite3.connect(str(db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        with self._lock:
            self._conn.executescript(SCHEMA)

    def add(self, source: str, filename: str | None, result: dict, job_id: str | None = None,
            extra: dict | None = None) -> str:
        vis = result.get("visibility") or {}
        lanes = result.get("lanes") or {}
        row_id = uuid.uuid4().hex
        with self._lock:
            self._conn.execute(
                "INSERT INTO analyses VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (row_id, time.time(), source, (filename or "")[:200], vis.get("category"), vis.get("haze_index"),
                 vis.get("clarity"), lanes.get("status"), (lanes.get("left") or {}).get("confidence"),
                 (lanes.get("right") or {}).get("confidence"), json.dumps(result.get("object_counts") or {}),
                 (result.get("timings_ms") or {}).get("total"), result.get("device"), job_id,
                 json.dumps(extra or {})),
            )
            self._conn.commit()
        return row_id

    def list(self, limit: int = 50, offset: int = 0, source: str | None = None) -> dict:
        where, args = ("WHERE source = ?", [source]) if source else ("", [])
        with self._lock:
            total = self._conn.execute(f"SELECT COUNT(*) FROM analyses {where}", args).fetchone()[0]
            rows = self._conn.execute(
                f"SELECT * FROM analyses {where} ORDER BY created_at DESC LIMIT ? OFFSET ?", [*args, limit, offset]
            ).fetchall()
        items = []
        for r in rows:
            d = dict(r)
            d["objects"] = json.loads(d["objects"] or "{}")
            d["extra"] = json.loads(d["extra"] or "{}")
            items.append(d)
        return {"items": items, "total": total}

    def stats(self) -> dict:
        with self._lock:
            by_source = dict(self._conn.execute("SELECT source, COUNT(*) FROM analyses GROUP BY source").fetchall())
            by_fog = dict(self._conn.execute(
                "SELECT fog_category, COUNT(*) FROM analyses WHERE fog_category IS NOT NULL GROUP BY fog_category"
            ).fetchall())
        return {"by_source": by_source, "by_fog": by_fog, "total": sum(by_source.values())}

    def delete(self, row_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM analyses WHERE id = ?", (row_id,))
            self._conn.commit()
        return cur.rowcount > 0

    def clear(self) -> int:
        with self._lock:
            cur = self._conn.execute("DELETE FROM analyses")
            self._conn.commit()
        return cur.rowcount
