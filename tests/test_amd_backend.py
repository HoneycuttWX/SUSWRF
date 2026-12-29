"""The ROCm path of arhtmodelviewer.backend without an AMD card: the installed CUDA CuPy reports itself as a ROCm build
of a chosen card, and the kernels are caught where ArWen would hand them to AMD's compiler.  Needs an NVIDIA GPU."""
import json, os, subprocess, sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

PROBE = r'''
import json, os, sys
import arhtmodelviewer
from arhtmodelviewer import backend
import cupy as cp
out = {"cuda_patched": backend.hip_compat(), "cuda_env": os.environ.get("GPUWM_BACKEND")}
real = cp.cuda.runtime

class Runtime(type(real)):
    is_hip = True
    def __getattr__(self, name):
        return getattr(real, name)
    def getDeviceProperties(self, i):
        return dict(real.getDeviceProperties(i), gcnArchName=b"gfx1100")

cp.cuda.runtime = Runtime("runtime")
out["patched"] = backend.hip_compat()
out["env"] = os.environ.get("GPUWM_BACKEND")
from gpuwm import hip_backend, hip_source
from gpuwm.backend import get_backend
out["selected"] = get_backend().name

class Caught(Exception):
    pass

def aot(source, options, target, **kw):
    raise Caught(json.dumps([hip_source.translate(source), hip_source.options_for_amd(options), target]))

hip_backend.compile_aot = aot
from cupy.cuda import compiler
bridge = compiler._compile_module_with_cache

def as_cupy_14_2(*args, use_bundled_headers=None, use_toolkit_headers=None, **kw):
    return bridge(*args, **kw)         # CuPy 14.3's two extra arguments; docs/AMD.md installs 14.2, which has neither

compiler._compile_module_with_cache = as_cupy_14_2

def caught(make):
    try:
        make()
    except Exception as e:
        while e is not None and not isinstance(e, Caught):
            e = e.__cause__ or e.__context__
        if e is not None:
            return json.loads(str(e))
    raise SystemExit("the kernel did not reach ArWen's AMD compiler")

VOTE = 'extern "C" __global__ void k(unsigned* p) { unsigned int m = __ballot_sync(0xffffffffu, p[0] > 0); p[1] = m; }'
x = cp.zeros(4, cp.uint32)
out["module"] = caught(lambda: cp.RawModule(code=VOTE, options=("--std=c++14", "--use_fast_math")).get_function("k"))
out["kernel"] = caught(lambda: cp.RawKernel(VOTE, "k", ("-fmad=false",))((1,), (1,), (x,)))
out["elementwise"] = caught(lambda: cp.ElementwiseKernel("uint32 a", "uint32 b", "b = a + 41", "arht_amd_probe")(x))
print("RESULT" + json.dumps(out))
'''


def gpu():
    try:
        import cupy as cp
        return not getattr(cp, "__cpu_backend__", False) and cp.cuda.runtime.getDeviceCount() > 0
    except Exception:
        return False


@unittest.skipUnless(gpu(), "needs CuPy and an NVIDIA GPU")
class AmdBackend(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        env = {k: v for k, v in os.environ.items() if k != "GPUWM_BACKEND"}
        env["ARHTMODELVIEWER_BACKEND"] = "cuda"
        r = subprocess.run([sys.executable, "-c", PROBE], cwd=ROOT, env=env, capture_output=True, text=True, timeout=120)
        line = next((x for x in r.stdout.splitlines() if x.startswith("RESULT")), None)
        assert line, r.stdout + r.stderr
        cls.out = json.loads(line[6:])

    def test_nvidia_is_left_alone(self):
        self.assertFalse(self.out["cuda_patched"])
        self.assertIsNone(self.out["cuda_env"])

    def test_rocm_selects_arwens_amd_backend(self):
        self.assertTrue(self.out["patched"])
        self.assertEqual(self.out["selected"], "hip")
        self.assertIn(self.out["env"], ("amd", "hip"))

    def test_votes_keep_their_32_lane_mask(self):
        for kind in ("module", "kernel"):
            source, _, target = self.out[kind]
            self.assertIn("unsigned int m = gpuwm_ballot_sync(0xffffffffu, p[0] > 0)", source)
            self.assertEqual(target, "gfx1100")

    def test_options_suit_amds_compiler(self):
        options = self.out["module"][1]
        self.assertIn("-ffast-math", options)
        self.assertNotIn("--use_fast_math", options)
        self.assertFalse([o for o in self.out["kernel"][1] if "fmad" in o])

    def test_cupys_own_kernels_go_the_same_way(self):
        self.assertIn("b = a + 41", self.out["elementwise"][0])


if __name__ == "__main__":
    unittest.main()
