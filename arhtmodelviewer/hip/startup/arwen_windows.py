"""ArWen's AMD backend on Windows: the three places where it holds a Linux file name or relies on Linux's C++ headers.

sitecustomize.py beside this file does the same in the Python processes ArWen starts, so this module must not import
arhtmodelviewer, and finds AMD's files through the variables hip.load_runtime() sets.
"""
from __future__ import annotations

import ctypes
import functools
import os
from pathlib import Path

CUPY = Path(__file__).resolve().parents[1] / "cupy-hip"


def apply() -> None:
    """Change ArWen's modules in this process; once is enough, more does no harm."""
    from gpuwm import hip_backend, hip_runtime, hiprtc

    def runtime_limit(limit, value=None, *, runtime=None):
        if runtime is None:
            import cupy as cp
            runtime = cp.cuda.runtime
        if value is None:
            size = ctypes.c_size_t()
            hip_runtime._checked("hipDeviceGetLimit", [ctypes.POINTER(ctypes.c_size_t), ctypes.c_int],
                                 ctypes.byref(size), int(limit))
            return size.value
        hip_runtime._checked("hipDeviceSetLimit", [ctypes.c_int, ctypes.c_size_t], int(limit), int(value))
        return None

    @functools.lru_cache(maxsize=32)
    def wall_clock_rate_khz(device):
        rate = ctypes.c_int()
        hip_runtime._checked("hipDeviceGetAttribute", [ctypes.POINTER(ctypes.c_int), ctypes.c_int, ctypes.c_int],
                             ctypes.byref(rate), 10017, int(device))         # hipDeviceAttributeWallClockFrequency
        if rate.value <= 0:
            raise RuntimeError("HIP gave no wall clock rate")
        return rate.value

    hip_backend.runtime_limit = runtime_limit
    hip_backend.wall_clock_rate_khz = wall_clock_rate_khz

    # Without the first three flags the compiler takes the C++ headers of whatever Visual Studio the PC has, or finds
    # none.  The last folder holds thrust for CuPy's kernels: hiprtc finds it by itself on Linux only
    headers = ("-nostdinc++", "-nostdlibinc", f"-I{CUPY / 'cupy' / '_core' / 'include' / 'hip_rtc_std'}",
               f"-I{Path(os.environ['ROCM_HOME']) / 'include'}")
    compile_, options_ = hiprtc.compile, hiprtc.options_for_amd
    if getattr(compile_, "_on_windows", False):
        return

    def compile(source, options, target, filename="kernel.hip.cpp", name_expressions=None):
        # hiprtc on Windows fails, with an empty log, on a name that holds a drive
        return compile_(source, options, target, os.path.basename(filename) or "kernel.hip.cpp", name_expressions)

    compile._on_windows = True
    hiprtc.compile = compile
    hiprtc.options_for_amd = lambda options: (*options_(options), *headers)
