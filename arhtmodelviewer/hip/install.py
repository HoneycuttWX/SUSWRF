"""Setup.cmd amd's step for the graphics card: AMD's packages for this PC's Radeon, from AMD's package index.

    runtime\\venv\\Scripts\\python.exe -m arhtmodelviewer.hip.install [--remove]

Exit 0: installed; 2: no supported Radeon answered (Setup.cmd then sets up the processor); 1: a step failed.
--remove takes the packages out again, so that the viewer goes back to the processor.
"""
from __future__ import annotations

import ctypes
import importlib
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

from . import CHIPS, DEVICE_ENV, HEADERS_MARKER, choose_device, core, list_devices, package

INDEX = "https://stable.repo.amd.com/rocm/whl-next/"
REQUIREMENTS = Path(__file__).resolve().parents[2] / "requirements-rocm.txt"
HEADERS = ("thrust", "rocprim", "hipcub")        # what CuPy's kernels include, out of rocm-sdk-devel's many


def requirements(gfx: str) -> dict[str, str]:
    """{package: pip requirement}, without the version in the key."""
    lines = (line.split("#", 1)[0].strip().replace("{gfx}", gfx) for line in REQUIREMENTS.read_text().splitlines())
    return {line.split("==")[0]: line for line in lines if line}


def pip(*arguments: str) -> None:
    subprocess.run([sys.executable, "-m", "pip", *arguments], check=True)
    importlib.invalidate_caches()


def fetch(*wanted: str) -> None:
    pip("install", "--no-deps", "--index-url", INDEX, *wanted)


def copy_headers(archive: Path, include: Path) -> int:
    """HEADERS out of rocm-sdk-devel's archive into the runtime's include folder; the number of files."""
    copied = 0
    with tarfile.open(archive) as tar:
        for member in tar:
            _, found, name = member.name.partition("/include/")
            parts = name.split("/")
            if not (found and member.isfile() and parts[0] in HEADERS) or ".." in parts:
                continue
            target = include.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(member) as source, open(target, "wb") as out:
                shutil.copyfileobj(source, out)
            copied += 1
    return copied


def install_headers(requirement: str) -> None:
    marker = core() / HEADERS_MARKER
    if marker.exists() and marker.read_text() == requirement:
        return
    fetch(requirement)
    copied = copy_headers(package("rocm_sdk_devel") / "_devel.tar", marker.parent)
    pip("uninstall", "--yes", requirement.split("==")[0])
    if not copied:
        raise RuntimeError("AMD's rocm-sdk-devel holds none of the headers CuPy needs")
    marker.write_text(requirement)


def remove() -> int:
    root = core()
    if root is not None:
        pip("uninstall", "--yes", *requirements("").keys() - {"rocm-sdk-device-"}, *(f"rocm-sdk-device-{g}" for g in CHIPS))
        shutil.rmtree(root, ignore_errors=True)          # the copied headers, which pip does not know
    return 0


def main() -> int:
    try:
        ctypes.WinDLL("msvcp140.dll")
    except OSError:
        print("AMD's libraries need Microsoft's Visual C++ runtime. Install it, then run this setup again:")
        print("  https://aka.ms/vs/17/release/vc_redist.x64.exe")
        return 1
    print("Installing AMD's HIP runtime and compiler (about 780 MB) ...", flush=True)
    fetch(requirements("")["rocm-sdk-core"])
    devices = list_devices()
    for d in devices:
        kind = "integrated" if d["integrated"] else "card"
        print(f"  {d['index']}: {d['name']}, {d['bytes'] / 2**30:.1f} GB, {d['gfx']} ({kind})")
    device = choose_device(devices)
    if device is None:
        print("No Radeon that AMD supports for this answered. If yours is an RX 5000 or newer, update its driver from")
        print("https://www.amd.com/support and try again.")
        return 2
    print(f"Using {device['index']}: {device['name']} ({CHIPS[device['gfx']]}). Set {DEVICE_ENV} to choose another.")
    wanted = requirements(device["gfx"])
    print("Installing AMD's math libraries and this card's kernels ...", flush=True)
    fetch(wanted["rocm-sdk-libraries"], wanted[f"rocm-sdk-device-{device['gfx']}"])
    install_headers(wanted["rocm-sdk-devel"])
    return 0


if __name__ == "__main__":
    try:
        sys.exit(remove() if "--remove" in sys.argv[1:] else main())
    except (subprocess.SubprocessError, OSError, RuntimeError) as e:
        print(f"AMD's packages were not installed: {e}")
        sys.exit(1)
