"""The nests' vapour when they step: never below 0, whatever the drift correction took off it since their last sub-step."""
import contextlib
import unittest
import unittest.mock
from dataclasses import dataclass
from types import SimpleNamespace as N

import numpy as np

from arhtmodelviewer import engine as E, patch


@dataclass
class Cfg:
    dt: float


class NestVapour(unittest.TestCase):
    def test_what_the_drift_correction_leaves(self):
        """_drift_correction takes the column's gain off the nests too; the first thing a nest's sub-step may do is radiation."""
        import cupy as cp
        f = lambda *a: cp.asarray(np.array(a, np.float32)[:, None, None] * np.ones((1, 4, 4), np.float32))
        grid = N(nz=3)
        nests = [N(env=N(grid=N(nz=3)), state=N(qv=f(1e-2, 1e-4, 2e-9))) for _ in range(4)]
        e = E.Engine.__new__(E.Engine)
        e.t, e.dt, e.patches, e._ref = 1518.0, 5.5, [], N(qv=f(1.1e-2, 1e-4, 1e-8))
        e.env = N(grid=grid, ocean=None, own_drag=False, suite=None)
        e._late_checks = contextlib.nullcontext
        e._ref_cfg, e._ref_profile = Cfg(dt=5.5), {"qv": cp.asarray(np.array([1e-2, 1e-4, 2e-9], np.float32))}
        e.nest_patches = lambda: nests
        seen = []
        e.nests = N(step=lambda t, dt, sub: seen.extend(float(p.state.qv.min()) for p in nests))
        with unittest.mock.patch.object(patch, "step_on_time", lambda st, cfg: None):
            e._drift_correction()
        self.assertTrue(all(float(p.state.qv.min()) < 0 for p in nests))          # (what the radiation refused)
        e._step_nests()
        self.assertEqual(seen, [0.0] * 4)
        for p in nests:
            np.testing.assert_allclose(cp.asnumpy(p.state.qv)[1], 1e-4, rtol=1e-5)  # (the rest as it was)


if __name__ == "__main__":
    unittest.main()
