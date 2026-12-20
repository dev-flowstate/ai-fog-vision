"""Hardware detection and ONNX Runtime execution-provider selection.

Never assumes a GPU: everything reported here is detected at runtime.
"""

import logging
import platform
import shutil
import subprocess

import onnxruntime as ort
import psutil

log = logging.getLogger(__name__)

PROVIDER_ALIASES = {
    "cuda": "CUDAExecutionProvider",
    "tensorrt": "TensorrtExecutionProvider",
    "dml": "DmlExecutionProvider",
    "openvino": "OpenVINOExecutionProvider",
    "coreml": "CoreMLExecutionProvider",
    "cpu": "CPUExecutionProvider",
}


def _cpu_name() -> str:
    """Marketing CPU name (platform.processor() is vague on Windows and empty on many Linux builds)."""
    try:
        if platform.system() == "Windows":
            import winreg

            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as k:
                return str(winreg.QueryValueEx(k, "ProcessorNameString")[0]).strip()
        if platform.system() == "Linux":
            with open("/proc/cpuinfo", encoding="utf-8") as f:
                for line in f:
                    if line.lower().startswith(("model name", "hardware", "cpu model")):
                        return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor() or platform.machine()


def _nvidia_gpus() -> list[dict]:
    exe = shutil.which("nvidia-smi")
    if not exe:
        return []
    try:
        out = subprocess.run(
            [exe, "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5, check=True,
        ).stdout
    except (subprocess.SubprocessError, OSError) as exc:
        log.warning("nvidia-smi present but failed: %s", exc)
        return []
    gpus = []
    for line in out.strip().splitlines():
        name, mem, driver = (p.strip() for p in line.split(","))
        gpus.append({"name": name, "memory_mb": int(float(mem)), "driver": driver})
    return gpus


def detect_hardware() -> dict:
    vm = psutil.virtual_memory()
    gpus = _nvidia_gpus()
    providers = ort.get_available_providers()
    return {
        "os": f"{platform.system()} {platform.release()}",
        "arch": platform.machine(),
        "cpu": _cpu_name(),
        "cpu_physical_cores": psutil.cpu_count(logical=False),
        "cpu_logical_cores": psutil.cpu_count(logical=True),
        "ram_total_gb": round(vm.total / 1024**3, 1),
        "nvidia_gpus": gpus,
        "cuda_available": bool(gpus) and "CUDAExecutionProvider" in providers,
        "onnxruntime_version": ort.__version__,
        "onnxruntime_providers": providers,
    }


def select_providers(requested: str) -> tuple[list[str], str | None]:
    """Return (providers, warning). CPU is always appended as the fallback."""
    available = ort.get_available_providers()
    requested = (requested or "auto").lower()
    warning = None
    if requested == "auto":
        chosen = ["CUDAExecutionProvider"] if "CUDAExecutionProvider" in available else []
    else:
        name = PROVIDER_ALIASES.get(requested)
        if name is None:
            warning = f"Unknown INFERENCE_DEVICE '{requested}', using CPU."
            chosen = []
        elif name not in available:
            warning = f"{name} is not available in this onnxruntime build; using CPU."
            chosen = []
        else:
            chosen = [name] if name != "CPUExecutionProvider" else []
    if warning:
        log.warning(warning)
    return chosen + ["CPUExecutionProvider"], warning


def describe_device(active_providers: list[str], hw: dict) -> str:
    """Human label for the provider ONNX Runtime actually used."""
    first = active_providers[0] if active_providers else "CPUExecutionProvider"
    if first in ("CUDAExecutionProvider", "TensorrtExecutionProvider") and hw["nvidia_gpus"]:
        return f"NVIDIA GPU (CUDA) - {hw['nvidia_gpus'][0]['name']}"
    if first == "DmlExecutionProvider":
        return "GPU (DirectML)"
    if first == "OpenVINOExecutionProvider":
        return "Intel OpenVINO"
    return f"CPU - {hw['cpu']}"
