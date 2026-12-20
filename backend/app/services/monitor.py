"""Runtime metrics: request counters, inference latency and host utilisation (all measured)."""

import os
import shutil
import subprocess
import threading
import time
from collections import deque

import numpy as np
import psutil


class Monitor:
    def __init__(self):
        self.started = time.time()
        self._lock = threading.Lock()
        self.requests_total = 0
        self.requests_failed = 0
        self.live_frames = 0
        self.live_dropped = 0
        self.live_sessions = 0
        self._latency: dict[str, deque] = {}
        self._proc = psutil.Process(os.getpid())
        psutil.cpu_percent(interval=None)  # prime the counter
        self._proc.cpu_percent(interval=None)

    def record_request(self, status: int) -> None:
        with self._lock:
            self.requests_total += 1
            if status >= 500:
                self.requests_failed += 1

    def record_latency(self, kind: str, ms: float) -> None:
        with self._lock:
            self._latency.setdefault(kind, deque(maxlen=300)).append(ms)

    def latency_summary(self) -> dict:
        with self._lock:
            out = {}
            for k, d in self._latency.items():
                arr = np.array(d)
                out[k] = {"n": len(arr), "avg_ms": round(float(arr.mean()), 1),
                          "p95_ms": round(float(np.percentile(arr, 95)), 1)} if len(arr) else {"n": 0}
        return out

    @staticmethod
    def gpu_utilisation() -> list[dict] | None:
        exe = shutil.which("nvidia-smi")
        if not exe:
            return None
        try:
            out = subprocess.run([exe, "--query-gpu=utilization.gpu,memory.used,memory.total",
                                  "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=3).stdout
        except (subprocess.SubprocessError, OSError):
            return None
        rows = []
        for line in out.strip().splitlines():
            util, used, total = (float(x) for x in line.split(","))
            rows.append({"utilization_pct": util, "memory_used_mb": used, "memory_total_mb": total})
        return rows

    def snapshot(self) -> dict:
        vm = psutil.virtual_memory()
        return {
            "uptime_s": round(time.time() - self.started, 1),
            "cpu_percent": psutil.cpu_percent(interval=None),
            "process_cpu_percent": self._proc.cpu_percent(interval=None),
            "ram_used_gb": round(vm.used / 1024**3, 2),
            "ram_total_gb": round(vm.total / 1024**3, 2),
            "ram_percent": vm.percent,
            "process_rss_mb": round(self._proc.memory_info().rss / 1024**2, 1),
            "gpu": self.gpu_utilisation(),
            "requests_total": self.requests_total,
            "requests_failed": self.requests_failed,
            "live_sessions": self.live_sessions,
            "live_frames": self.live_frames,
            "live_dropped": self.live_dropped,
            "latency": self.latency_summary(),
        }
