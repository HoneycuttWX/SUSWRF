"""Which processor runs the model: a GPU through CuPy (NVIDIA's CUDA, or AMD's HIP / ROCm) or the CPU.

Chosen once per process, before ArWen or CuPy is imported, from ``ARHTMODELVIEWER_BACKEND``
(``python -m arhtmodelviewer serve --backend ...`` sets it):

- ``cuda``: CuPy and NVIDIA's CUDA, exactly as before the CPU backend existed;
- ``cpu``: the processor (:mod:`arhtmodelviewer.cpu`): ``import cupy`` finds the viewer's CPU
  stand-in, which runs ArWen's own CUDA kernels compiled for the CPU;
- ``hip``: a Radeon on Windows (:mod:`arhtmodelviewer.hip`), once ``Setup.cmd amd`` has installed AMD's packages;
- ``auto`` (default): ``cuda`` when CuPy is installed and Windows has an NVIDIA driver, ``hip`` when it has none and
  AMD's packages are installed, ``cpu`` otherwise.

AMD GPUs on Linux: CuPy's ROCm build (Linux, or WSL2 on a Radeon that AMD's WSL driver supports) runs the same raw CUDA
kernels through HIP; ``cuda`` is then that build (``cp.cuda.runtime.is_hip``), and hip_compat() selects ArWen's own
AMD backend, which translates the kernels.  ``hip`` uses the same ArWen backend (docs/AMD.md).
"""
from __future__ import annotations

import importlib.util
import os
import sys
from pathlib import Path

ENV = "ARHTMODELVIEWER_BACKEND"
CHOICES = ("auto", "cuda", "hip", "cpu")
NAME: str | None = None          # the active backend once activate() ran


def _nvidia_driver() -> bool:
    if os.name == "nt":
        root = Path(os.environ.get("SystemRoot", r"C:\Windows"))
        return (root / "System32" / "nvcuda.dll").exists()
    return Path("/proc/driver/nvidia/version").exists() or Path("/dev/nvidiactl").exists()


def _rocm() -> bool:
    """A ROCm GPU (Linux / WSL2): AMD's kernel driver, or the WSL2 GPU bridge with ROCm installed."""
    if os.name == "nt":
        return False
    return Path("/dev/kfd").exists() or (Path("/dev/dxg").exists() and Path("/opt/rocm").exists())


def amd_on_windows() -> bool:
    """Windows with an AMD GPU (its HIP runtime ships with the driver) and no NVIDIA one."""
    if os.name != "nt" or _nvidia_driver():
        return False
    root = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
    try:
        return any(root.glob("amdhip64*.dll"))
    except OSError:
        return False


def resolve(requested: str | None = None) -> str:
    want = (requested or os.environ.get(ENV) or "auto").strip().lower()
    if want not in CHOICES:
        raise ValueError(f"{ENV} must be one of {', '.join(CHOICES)} (not {want!r})")
    if want != "auto":
        return want
    if importlib.util.find_spec("cupy") is not None and (_nvidia_driver() or _rocm()):
        return "cuda"
    if not _nvidia_driver():
        from . import hip
        if hip.available():
            return "hip"
    return "cpu"


def activate(requested: str | None = None) -> str:
    """Pick the backend for this process (idempotent; the first call decides)."""
    global NAME
    if NAME is not None:
        return NAME
    name = resolve(requested)
    if name == "cpu":
        if "cupy" in sys.modules and not getattr(sys.modules["cupy"], "__cpu_backend__", False):
            raise RuntimeError("the CPU backend has to be chosen before CuPy is imported")
        from . import cpu
        shim = str(cpu.SHIM)
        if shim not in sys.path:
            sys.path.insert(0, shim)
        cpu.no_gpu_images()
    elif name == "hip":
        from . import hip
        hip.activate()
    NAME = name
    os.environ[ENV] = name                 # child processes (the server's engine) follow
    if name == "hip" or (name == "cuda" and _rocm()):
        hip_compat()
    return name


# NVRTC's fast-math flag, which ArWen's AMD backend passes on as it is; it translates the other options itself
_HIP_OPTIONS = {"-use_fast_math": "-ffast-math", "--use_fast_math": "-ffast-math"}
_HIP_PATCHED = False


def hip_options(options) -> tuple:
    return tuple(_HIP_OPTIONS.get(o, o) for o in options or ())


def hip_compat() -> bool:
    """With CuPy's ROCm build: select ArWen's AMD backend, which translates every kernel compiled through CuPy (the
    viewer's own too), 32-lane warp votes on 64-lane cards included, so kernel source must reach it unchanged.
    Nothing on CUDA.  True when installed."""
    global _HIP_PATCHED
    if _HIP_PATCHED:
        return True
    try:
        import cupy as cp
    except Exception:                       # noqa: BLE001 - no CuPy, no GPU: nothing to patch
        return False
    if not getattr(cp.cuda.runtime, "is_hip", False):
        return False
    os.environ["GPUWM_BACKEND"] = "amd"     # the only one a ROCm CuPy can run; child processes follow
    from gpuwm.backend import get_backend
    get_backend()                           # hooks CuPy's compiler now, before the viewer's first kernel

    base_module, base_kernel = cp.RawModule, cp.RawKernel

    class RawModule(base_module):           # (CuPy's are extension types: subclassed, not patched)
        def __init__(self, *args, **kw):
            if "options" in kw:
                kw["options"] = hip_options(kw["options"])
            super().__init__(*args, **kw)

    class RawKernel(base_kernel):
        def __init__(self, code, name, options=(), **kw):
            super().__init__(code, name, hip_options(options), **kw)

    cp.RawModule, cp.RawKernel = RawModule, RawKernel
    _HIP_PATCHED = True
    return True


def is_cpu() -> bool:
    return (NAME or activate()) == "cpu"


def describe() -> str:
    """What runs the model, for the page and the logs."""
    if is_cpu():
        from .cpu import cpu_name, threads
        return f"CPU ({cpu_name()}, {threads()} threads)"
    try:
        import cupy as cp
        name = cp.cuda.runtime.getDeviceProperties(cp.cuda.Device().id)["name"]
        api = "HIP" if NAME == "hip" else "ROCm" if getattr(cp.cuda.runtime, "is_hip", False) else "CUDA"
        return (name.decode() if isinstance(name, bytes) else str(name)) + f" ({api})"
    except Exception:                       # noqa: BLE001 - no card to ask
        return "NVIDIA GPU (CUDA)"


def note() -> str | None:
    """Why the model runs where it does, when that is not what the user may expect (shown in the Log)."""
    if is_cpu() and amd_on_windows():
        return ("an AMD GPU is installed, but the model runs on the CPU; to try the GPU, which is experimental, "
                "close the viewer and run \"Setup.cmd amd\" (docs/AMD.md)")
    if NAME == "hip":
        return "AMD graphics cards on Windows are experimental: compare a run with one on the CPU before you rely on it"
    return None


def on_nvidia() -> bool:
    """Whether CuPy is the CUDA build on an NVIDIA card: not the CPU stand-in, not ROCm."""
    import cupy as cp
    return not getattr(cp, "__cpu_backend__", False) and not getattr(cp.cuda.runtime, "is_hip", False)
