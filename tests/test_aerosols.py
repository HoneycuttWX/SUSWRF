"""The aerosols a run's edges let in (aerosols.py)."""
import unittest
from types import SimpleNamespace
from unittest import mock

import numpy as np

try:
    import arhtmodelviewer  # noqa: F401 - first: it chooses the backend cupy is
    import cupy as cp
    from arhtmodelviewer import aerosols, forcing
except Exception:           # noqa: BLE001 - no CuPy
    aerosols = None

P = np.array([98000, 70000, 30000, 2000.0], np.float32)


def state(nz=4, ny=9, nx=12):
    zero = lambda *s: cp.zeros(s, cp.float32)  # noqa: E731
    return SimpleNamespace(nwfa=zero(nz, ny, nx), nifa=zero(nz, ny, nx), nwfa2d=zero(ny, nx), nifa2d=zero(ny, nx),
                           pb=cp.asarray(P), phb=cp.asarray(np.arange(nz + 1, dtype=np.float32) * 981.0))


@unittest.skipIf(aerosols is None, "needs ArWen")
class Edges(unittest.TestCase):
    def test_edges_keep_what_they_started_with(self):
        st = state()
        st.nwfa[...] = cp.arange(st.nwfa.size, dtype=cp.float32).reshape(st.nwfa.shape)
        was = cp.asnumpy(st.nwfa).copy()
        aerosols.keep_edges(st)
        st.nwfa[...] = 0
        aerosols.hold_edges(st)
        now = cp.asnumpy(st.nwfa)
        r = aerosols.RING
        self.assertTrue((now[:, r:-r, r:-r] == 0).all())
        now[:, r:-r, r:-r] = was[:, r:-r, r:-r]
        np.testing.assert_array_equal(now, was)

    def test_a_scheme_without_aerosols(self):
        st = SimpleNamespace()
        aerosols.keep_edges(st)
        aerosols.hold_edges(st)

    def test_the_edge_rim_leaves_nuclei_alone(self):
        from gpuwm.core import moist
        with mock.patch.object(moist, "_extra_water_species", lambda st: ("qg", "qnn", "nwfa", "nifa")):
            st = SimpleNamespace(**dict.fromkeys(("qc", "qr", "qg", "qnn", "nwfa", "nifa"), 1))
            self.assertEqual(forcing.hydrometeor_fields(st), ("qc", "qr", "qg"))


if __name__ == "__main__":
    unittest.main()
