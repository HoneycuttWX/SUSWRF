"""The Radeon backend for Windows (arhtmodelviewer.hip) as far as it goes without a Radeon: which card and backend are
chosen, what setup installs, and the changes to ArWen's AMD code.  With AMD's compiler present (rocm-sdk-core, in the
venv or in the folder ARHT_TEST_ROCM names) kernels are compiled for real too."""
import io, os, subprocess, sys, tarfile, tempfile, unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("ARHTMODELVIEWER_BACKEND", "auto")

from arhtmodelviewer import backend, hip
from arhtmodelviewer.hip import install

GB = 2 ** 30


def device(index, name, gb, gfx, integrated=False):
    return {"index": index, "name": name, "bytes": gb * GB, "gfx": gfx, "integrated": integrated}


class ChooseDevice(unittest.TestCase):
    def pick(self, *devices, env=None):
        with mock.patch.dict(os.environ, env or {}):
            if env is None:
                os.environ.pop(hip.DEVICE_ENV, None)
            d = hip.choose_device(list(devices))
            return d and d["name"]

    def test_card_before_integrated_graphics_with_more_memory(self):
        self.assertEqual(self.pick(device(0, "780M", 18, "gfx1103", True), device(1, "7600M XT", 8, "gfx1102")), "7600M XT")

    def test_unsupported_graphics_do_not_hide_the_card(self):
        self.assertEqual(self.pick(device(0, "RX 6600", 8, "gfx1032"), device(1, "Vega 8", 14, "gfx90c", True)), "RX 6600")

    def test_larger_of_two_cards(self):
        self.assertEqual(self.pick(device(0, "RX 6600", 8, "gfx1032"), device(1, "RX 7900", 24, "gfx1100")), "RX 7900")

    def test_strong_integrated_graphics_alone(self):
        self.assertEqual(self.pick(device(0, "780M", 18, "gfx1103", True)), "780M")

    def test_none(self):
        self.assertIsNone(self.pick())
        self.assertIsNone(self.pick(device(0, "Ryzen 7000", 16, "gfx1036", True), device(1, "Vega", 8, "gfx906")))
        self.assertIsNone(self.pick(device(0, "no chip name", 16, None)))

    def test_asked_for(self):
        two = device(0, "RX 7900", 24, "gfx1100"), device(1, "780M", 18, "gfx1103", True)
        self.assertEqual(self.pick(*two, env={hip.DEVICE_ENV: "1"}), "780M")
        self.assertIsNone(self.pick(*two, env={hip.DEVICE_ENV: "7"}))


class ChooseBackend(unittest.TestCase):
    def resolve(self, nvidia, amd, cupy=True):
        with (mock.patch.object(backend, "_nvidia_driver", return_value=nvidia), mock.patch.object(backend, "_rocm", return_value=False),
              mock.patch.object(hip, "available", return_value=amd),
              mock.patch.object(backend.importlib.util, "find_spec", return_value=object() if cupy else None)):
            return backend.resolve("auto")

    def test_auto(self):
        self.assertEqual(self.resolve(nvidia=True, amd=True), "cuda")
        self.assertEqual(self.resolve(nvidia=True, amd=False), "cuda")
        self.assertEqual(self.resolve(nvidia=False, amd=True, cupy=False), "hip")
        self.assertEqual(self.resolve(nvidia=False, amd=False, cupy=False), "cpu")
        self.assertEqual(self.resolve(nvidia=False, amd=False), "cpu")

    @unittest.skipUnless(os.name == "nt", "Windows")
    def test_half_installed_is_not_available(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.object(hip, "package", return_value=Path(t)):
            self.assertFalse(hip.available())
            (Path(t) / "include").mkdir()
            (Path(t) / hip.HEADERS_MARKER).write_text("x")
            self.assertTrue(hip.available())


class Install(unittest.TestCase):
    def test_packages_name_the_chip(self):
        r = install.requirements("gfx1100")
        self.assertIn("rocm-sdk-device-gfx1100", r)
        self.assertEqual(len({v.split("==")[1] for v in r.values()}), 1)

    def test_same_arwen_everywhere(self):
        pins = {next(x.split("==")[1].strip() for x in (ROOT / f).read_text().splitlines() if x.startswith("gpuwm"))
                for f in ("requirements.txt", "requirements-cpu.txt", "requirements-amd.txt")}
        self.assertEqual(len(pins), 1)

    def test_only_the_needed_headers_are_copied(self):
        with tempfile.TemporaryDirectory() as t:
            archive, include = Path(t) / "_devel.tar", Path(t) / "out" / "include"
            with tarfile.open(archive, "w") as tar:
                for name in ("thrust/a.h", "rocprim/b/c.hpp", "rocblas/d.h", "thrust/../../../escaped.h"):
                    info = tarfile.TarInfo("_rocm_sdk_devel/include/" + name)
                    info.size = 1
                    tar.addfile(info, io.BytesIO(b"x"))
            self.assertEqual(install.copy_headers(archive, include), 2)
            files = sorted(p.relative_to(t).as_posix() for p in Path(t).rglob("*") if p.is_file())
            self.assertEqual(files, ["_devel.tar", "out/include/rocprim/b/c.hpp", "out/include/thrust/a.h"])

    def run_main(self, devices):
        with (mock.patch.object(install, "fetch") as fetch, mock.patch.object(install, "list_devices", return_value=devices),
              mock.patch.object(install, "install_headers") as headers, mock.patch.object(install.ctypes, "WinDLL", create=True),
              mock.patch("builtins.print")):
            return install.main(), [a for c in fetch.call_args_list for a in c.args], headers.called

    def test_only_this_cards_kernels(self):
        code, fetched, headers = self.run_main([device(0, "RX 7900", 24, "gfx1100")])
        self.assertEqual((code, headers), (0, True))
        self.assertEqual([f.split("==")[0] for f in fetched], ["rocm-sdk-core", "rocm-sdk-libraries", "rocm-sdk-device-gfx1100"])

    def test_remove_leaves_nothing_behind(self):
        with tempfile.TemporaryDirectory() as t:
            root = Path(t) / "_rocm_sdk_core"
            (root / "include" / "thrust").mkdir(parents=True)
            (root / hip.HEADERS_MARKER).write_text("x")
            with mock.patch.object(install, "core", return_value=root), mock.patch.object(install, "pip") as pip:
                self.assertEqual(install.remove(), 0)
            self.assertFalse(root.exists())
            self.assertIn("rocm-sdk-device-gfx1100", pip.call_args.args)
            self.assertNotIn("rocm-sdk-device-", pip.call_args.args)

    def test_no_radeon_falls_back(self):
        code, fetched, headers = self.run_main([])
        self.assertEqual((code, headers, len(fetched)), (2, False, 1))


COMPILE = r'''
import os, sys
if os.environ.get("ARHT_TEST_ROCM"):
    sys.path.append(os.environ["ARHT_TEST_ROCM"])
import arhtmodelviewer
from arhtmodelviewer import hip
os.environ["GPUWM_BACKEND"] = "hip"
hip.load_runtime(hip.core())
hip.arwen_windows.apply()
from gpuwm import hiprtc
kernel = 'extern "C" __global__ void k(unsigned* p) { p[0] = __ballot_sync(0xffffffffu, p[1] > 0) + %s; }'
image, _ = hiprtc.compile(kernel % "1", ("-std=c++17", "--fmad=false", "--ftz=false"), "gfx1100", r"C:\some\folder\kern.cu")
assert image[:4] == b"\x7fELF"
if (hip.core() / "include" / "thrust").is_dir():             # install.py's headers: CuPy's own kernels need them
    cupy_kernel = """#include <cupy/complex.cuh>
#include <cupy/carray.cuh>
#include <cupy/atomics.cuh>
extern "C" __global__ void k(CArray<float, 1, 1, 1> a, CArray<complex<float>, 1, 1, 1> b) { b[0] = complex<float>(a[0], 1); }"""
    include = "-I" + str(hip.CUPY / "cupy" / "_core" / "include")
    assert hiprtc.compile(cupy_kernel, ("-std=c++17", include), "gfx1100")[0][:4] == b"\x7fELF"
    print("CUPY")
assert os.environ["CUPY_ACCELERATORS"] == ""
try:
    hiprtc.compile(kernel % "not_a_name", (), "gfx1100")
except RuntimeError as e:
    assert "not_a_name" in str(e), e
    print("COMPILED")

# a process ArWen starts, such as the one that makes its Thompson tables: no arhtmodelviewer in it.  Without a Radeon
# AMD's own library must be the one that answers, with a HIP error, not a missing Linux file
import subprocess
child = """
import sys
from gpuwm import hip_backend, hiprtc
assert "arhtmodelviewer" not in sys.modules
assert "-nostdlibinc" in hiprtc.options_for_amd(())
for ask in (lambda: hip_backend.wall_clock_rate_khz(0), lambda: hip_backend.runtime_limit(0, runtime=type("R", (), {"is_hip": True}))):
    try:
        ask()
    except RuntimeError as e:
        assert "HIP error" in str(e), e
print("CHILD")
"""
os.environ["PYTHONPATH"] = str(hip.STARTUP)
r = subprocess.run([sys.executable, "-c", child], capture_output=True, text=True, cwd=os.environ["CUPY_CACHE_DIR"])
print(r.stdout, r.stderr[-2000:])
'''


def rocm():
    folder = os.environ.get("ARHT_TEST_ROCM")
    return os.name == "nt" and (hip.core() is not None or bool(folder and (Path(folder) / "_rocm_sdk_core").is_dir()))


@unittest.skipUnless(rocm(), "needs AMD's rocm-sdk-core")
class Compile(unittest.TestCase):
    def test_arwens_compiler_route_on_windows(self):
        with tempfile.TemporaryDirectory() as cache:
            r = subprocess.run([sys.executable, "-c", COMPILE], cwd=ROOT, capture_output=True, text=True, timeout=120,
                               env=dict(os.environ, ARHTMODELVIEWER_BACKEND="cpu", CUPY_CACHE_DIR=cache))
        self.assertIn("COMPILED", r.stdout, r.stderr[-3000:])
        self.assertIn("CHILD", r.stdout)
        print(" CuPy's kernels:", "compiled" if "CUPY" in r.stdout else "not tried, no thrust headers")


if __name__ == "__main__":
    unittest.main()
