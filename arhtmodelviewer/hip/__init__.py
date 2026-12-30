"""A Radeon on Windows: AMD's HIP runtime, CuPy's HIP build and ArWen's own AMD backend, brought together.

ArWen (gpuwm.hip_*) translates its CUDA kernels for AMD and picks the AMD branches of its physics.  It was written for
Linux, so startup/arwen_windows.py gives it the Windows names of AMD's libraries and compiler.  The rest is where the parts
come from:

- CuPy: no official HIP build for Windows exists.  ``cupy-hip/`` beside this file holds CuPy 14.2.0 with Windows
  changes (cupy-hip/README.txt); it goes on the import path for this backend only;
- AMD's runtime, compiler and math libraries: AMD's packages (requirements-rocm.txt), put into runtime\\venv by
  ``Setup.cmd amd`` (install.py).  They are loaded from there, not from the driver: AMD's drivers leave older copies of
  the compiler in System32 under the same file names.

First run on a real card: 29 December 2026 (docs/AMD.md).
"""
from __future__ import annotations

import ctypes
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

from .startup import arwen_windows
from .startup.arwen_windows import CUPY

DEVICE_ENV = "ARHTMODELVIEWER_HIP_DEVICE"       # the number of the card to use, as `install` lists them
VISIBLE_ENV = "HIP_VISIBLE_DEVICES"
STARTUP = Path(__file__).resolve().parent / "startup"     # what ArWen's child processes load
RUNTIME_DLL = "amdhip64_7.dll"
HIPRTC_DLL = "hiprtc0716.dll"
COMPILER_DLL = "amd_comgr.dll"
HEADERS_MARKER = "include/arht-cupy-headers.txt"         # install.py's last step writes it

# the chips AMD's packages for Windows cover (rocm-sdk-device-gfxNNNN) and cupy-hip is built for
CHIPS = {
    "gfx1010": "RX 5700", "gfx1011": "Radeon Pro V520", "gfx1012": "RX 5500 / 5300",
    "gfx1030": "RX 6800 / 6900", "gfx1031": "RX 6700", "gfx1032": "RX 6600", "gfx1033": "Van Gogh",
    "gfx1034": "RX 6500 / 6400", "gfx1035": "Radeon 680M", "gfx1036": "Ryzen 7000 graphics",
    "gfx1100": "RX 7900", "gfx1101": "RX 7800 / 7700", "gfx1102": "RX 7600", "gfx1103": "Radeon 780M / 760M",
    "gfx1150": "Ryzen AI 300", "gfx1151": "Ryzen AI Max", "gfx1152": "Ryzen AI 300", "gfx1153": "RDNA 3.5",
    "gfx1200": "RX 9060", "gfx1201": "RX 9070",
}
# two compute units: slower than the processor it is part of
TOO_SMALL = ("gfx1036",)

_PROBE = r"""
import ctypes, json, re, sys
hip = ctypes.CDLL(sys.argv[1])
INTEGRATED = 16                                  # hipDeviceAttributeIntegrated
devices, count = [], ctypes.c_int()
if hip.hipInit(0) == 0 and hip.hipGetDeviceCount(ctypes.byref(count)) == 0:
    for i in range(count.value):
        name, size, integrated = ctypes.create_string_buffer(256), ctypes.c_size_t(), ctypes.c_int()
        hip.hipDeviceGetName(name, 256, i)
        hip.hipDeviceTotalMem(ctypes.byref(size), i)
        hip.hipDeviceGetAttribute(ctypes.byref(integrated), INTEGRATED, i)
        # the structure grows between HIP versions: a buffer larger than any, searched for the chip's name
        raw = ctypes.create_string_buffer(65536)
        chip = re.search(rb"gfx[0-9a-f]{3,4}", raw.raw) if hip.hipGetDevicePropertiesR0600(raw, i) == 0 else None
        devices.append({"index": i, "name": name.value.decode(errors="replace"), "bytes": size.value,
                        "integrated": bool(integrated.value), "gfx": chip.group(0).decode() if chip else None})
print("DEVICES" + json.dumps(devices))
"""


def package(name: str) -> Path | None:
    spec = importlib.util.find_spec(name)
    if spec is None or not spec.submodule_search_locations:
        return None
    return Path(next(iter(spec.submodule_search_locations))).resolve()


def core() -> Path | None:
    """rocm-sdk-core's files: HIP's runtime, hiprtc and the compiler."""
    return package("_rocm_sdk_core")


def available() -> bool:
    """Setup.cmd amd finished here."""
    root = core() if os.name == "nt" else None
    return (root is not None and (root / HEADERS_MARKER).exists() and package("_rocm_sdk_libraries") is not None
            and (CUPY / "cupy" / "__init__.py").exists())


def list_devices() -> list[dict]:
    """HIP's devices, asked in a child process: HIP reads HIP_VISIBLE_DEVICES once, at its first call."""
    root = core()
    if root is None:
        return []
    env = {k: v for k, v in os.environ.items() if k != VISIBLE_ENV}
    env["PATH"] = str(root / "bin") + os.pathsep + env.get("PATH", "")
    r = subprocess.run([sys.executable, "-c", _PROBE, str(root / "bin" / RUNTIME_DLL)], capture_output=True, text=True,
                       timeout=60, env=env)
    line = next((x for x in r.stdout.splitlines() if x.startswith("DEVICES")), None)
    if line is None:
        print(f"AMD's HIP runtime did not start (exit {r.returncode}): {r.stderr.strip()[-1500:]}", file=sys.stderr)
        return []
    return json.loads(line[len("DEVICES"):])


def choose_device(devices: list[dict]) -> dict | None:
    """The card asked for (ARHTMODELVIEWER_HIP_DEVICE), else the supported one with the most memory, a graphics card
    before integrated graphics: those report the PC's own memory, often more than a card has."""
    wanted = os.environ.get(DEVICE_ENV, "").strip()
    if wanted:
        return next((d for d in devices if str(d["index"]) == wanted and d["gfx"] in CHIPS), None)
    usable = [d for d in devices if d["gfx"] in CHIPS and d["gfx"] not in TOO_SMALL]
    return max(usable, key=lambda d: (not d["integrated"], d["bytes"]), default=None)


def load_runtime(root: Path) -> None:
    """AMD's libraries from the packages, for this process and its children, and where ArWen and CuPy look for them."""
    folders = [root / "bin"]
    libraries = package("_rocm_sdk_libraries")
    if libraries is not None:
        folders.append(libraries / "bin")
        os.environ.setdefault("ROCM_KPACK_PATH_PREFIX", str(libraries / ".kpack"))
    for folder in folders:
        os.environ["PATH"] = str(folder) + os.pathsep + os.environ.get("PATH", "")
        os.add_dll_directory(str(folder))
    os.environ["ARHT_HIP_FOLDERS"] = os.pathsep.join(map(str, folders))
    os.environ["ROCM_HOME"] = os.environ["ROCM_PATH"] = str(root)
    os.environ["HIPCC"] = str(root / "bin" / "hipcc.exe")
    os.environ["HIPRTC_LIBRARY"] = str(root / "bin" / HIPRTC_DLL)
    os.environ["GPUWM_HIP_RUNTIME_LIBRARY"] = str(root / "bin" / RUNTIME_DLL)
    os.environ["GPUWM_HIP_COMPILER"] = "hiprtc"         # in this process: the hipcc route expects Linux's folders
    os.environ["CUPY_ACCELERATORS"] = ""                # CuPy's sums without hipcub, which needs a full C++ library
    ctypes.CDLL(str(root / "bin" / COMPILER_DLL))       # hiprtc asks for it by name, and System32 may hold an older one


def activate() -> None:
    """The card, AMD's libraries and CuPy's HIP build, before anything imports CuPy (backend.activate)."""
    root = core()
    if not available():
        raise RuntimeError('the AMD backend is not installed: run "Setup.cmd amd"')
    if "cupy" in sys.modules:
        raise RuntimeError("the AMD backend has to be chosen before CuPy is imported")
    if VISIBLE_ENV not in os.environ:                    # set: the parent process chose (the server's engine is a child)
        device = choose_device(list_devices())
        if device is None:
            raise RuntimeError("no supported Radeon answered: update AMD's driver, or run \"Setup.cmd cpu\"")
        os.environ[VISIBLE_ENV] = str(device["index"])
    load_runtime(root)
    sys.path.insert(0, str(CUPY))
    os.environ["PYTHONPATH"] = os.pathsep.join(p for p in (str(STARTUP), str(CUPY), os.environ.get("PYTHONPATH")) if p)
    import cupy as cp
    if not cp.cuda.runtime.is_hip:
        raise RuntimeError(f"CuPy for AMD was expected, not {cp.__file__}")
    arwen_windows.apply()
