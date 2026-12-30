"""Setup.cmd amd's check of the graphics card: kernels are compiled for the Radeon, run, and their results compared.

    set ARHTMODELVIEWER_BACKEND=hip
    runtime\\venv\\Scripts\\python.exe -m arhtmodelviewer.hip.selftest
"""
from __future__ import annotations

import sys

SOURCE = r"""
extern "C" __global__ void arht_probe(float* a, unsigned* votes, int n)
{
    int i = blockIdx.x * blockDim.x + threadIdx.x;
    if (i < n) a[i] = 2.0f * a[i] + 1.0f;
    unsigned int m = __ballot_sync(0xffffffffu, (threadIdx.x & 1) == 0);
    if ((threadIdx.x & 31) == 0) votes[i / 32] = m;
}
"""


def problems() -> list[str]:
    import cupy as cp
    import numpy as np
    blocks, width = 40, 256
    n = blocks * width
    a, votes = cp.arange(n, dtype=cp.float32), cp.zeros(n // 32, cp.uint32)
    cp.RawModule(code=SOURCE).get_function("arht_probe")((blocks,), (width,), (a, votes, cp.int32(n)))
    want = 2 * np.arange(n, dtype=np.float32) + 1
    checks = {
        "a kernel of the model's kind": np.array_equal(cp.asnumpy(a), want),
        "votes over 32 lanes": bool((cp.asnumpy(votes) == 0x55555555).all()),
        "CuPy's sums": float(a.sum(dtype=cp.float64)) == float(want.sum(dtype=np.float64)),
        "CuPy's sorting": np.array_equal(cp.asnumpy(cp.sort(-a)), np.sort(-want)),
        "CuPy's running sums": np.array_equal(cp.asnumpy(cp.cumsum(cp.ones(n, cp.int32))), np.arange(1, n + 1)),
        "CuPy's square roots": np.allclose(cp.asnumpy(cp.where(a > 1, cp.sqrt(a), 0)), np.where(want > 1, np.sqrt(want), 0)),
    }
    return [name for name, good in checks.items() if not good]


def main() -> int:
    from arhtmodelviewer import backend
    if backend.NAME != "hip":
        print("the AMD backend is not active (set ARHTMODELVIEWER_BACKEND=hip)")
        return 1
    wrong = problems()
    if wrong:
        print("The graphics card gave wrong results:", ", ".join(wrong))
        return 1
    print("GPU OK:", backend.describe())
    return 0


if __name__ == "__main__":
    sys.exit(main())
