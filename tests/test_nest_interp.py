"""A nest is filled from a window cut out of its parent's arrays: nest._interp on such a window, whatever the backend,
gives the bilinear values NumPy does (an Apple GPU once refused the kernel, and no nest or tornado zoom was placed)."""
import unittest

import numpy as np

try:
    import arhtmodelviewer                       # noqa: F401 - first: it chooses the backend cupy is
    import cupy as cp
    cp.zeros(1)
except Exception:                                # noqa: BLE001 - no CuPy, no card
    cp = None


@unittest.skipIf(cp is None, "needs CuPy or a stand-in for it")
class NestInterp(unittest.TestCase):
    def check(self, shape, cut):
        from arhtmodelviewer.nest import _interp
        host = np.random.default_rng(3).normal(0.0, 10.0, shape).astype(np.float32)
        a = host[cut]
        jpos = np.linspace(0.2, a.shape[-2] - 1.3, 17)
        ipos = np.linspace(0.1, a.shape[-1] - 1.4, 23)
        j, i = jpos.astype(int), ipos.astype(int)
        wj, wi = (jpos - j)[:, None], ipos - i
        row = lambda q: a[..., q, :][..., i] * (1 - wi) + a[..., q, :][..., i + 1] * wi
        want = row(j) * (1 - wj) + row(j + 1) * wj
        got = _interp(cp.asarray(host)[cut], jpos, ipos)
        self.assertEqual(got.shape, want.shape)
        np.testing.assert_allclose(got.get(), want, atol=2e-5, rtol=0)

    def test_window_of_a_field(self):
        self.check((6, 30, 40), np.s_[:, 5:21, 7:33])

    def test_window_of_some_levels(self):
        self.check((6, 30, 40), np.s_[1:5, 5:21, 7:33])

    def test_window_of_a_surface(self):
        self.check((30, 40), np.s_[5:21, 7:33])

    def test_whole_field(self):
        self.check((6, 30, 40), np.s_[:])


if __name__ == "__main__":
    unittest.main()
