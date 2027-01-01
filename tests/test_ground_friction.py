"""Ground friction from the 10 m land cover (friction.py): each cell the mean drag of what is in it, and never a wait."""
import threading
import time
import unittest
from types import SimpleNamespace as N
from unittest import mock

import numpy as np

from arhtmodelviewer import friction as F

M = 1.0 / 111000.0                                # degrees a metre, near enough for a made-up ground
inv = lambda X, Y: (40.0 + np.asarray(Y, float) * M, -100.0 + np.asarray(X, float) * M)


def half_lake(lat, lon, lv):                      # trees west of x = 0, water east of it
    return np.where(np.asarray(lon) < -100.0, 10, 80).astype(np.uint8)


def ready(g, *a, **k):
    end = time.monotonic() + 10
    while True:
        z, missing = g.cells(*a, **k)
        if not missing:
            return z
        if time.monotonic() > end:
            raise AssertionError("its tiles never came")
        time.sleep(0.005)


class Cells(unittest.TestCase):
    def setUp(self):
        for p in (mock.patch.object(F, "_classes", half_lake), mock.patch.object(F.Ground, "ahead", lambda *a: None)):
            p.start()
            self.addCleanup(p.stop)
        self.g = F.Ground(inv)
        self.assertTrue(self.g.open())
        self.addCleanup(self.g.close)

    def test_a_cell_has_the_mean_drag_of_what_is_in_it(self):
        wood, lake = float(F.CD[10]), float(F.CD[80])
        for dx in (1000.0, 250.0, 62.5, 1000 / 18, 31.25, 10.0):
            for part in (0.0, 0.25, 0.5, 0.8):                     # of the middle cell over the wood
                z = ready(self.g, -(1 + part) * dx, 0.0, dx, 3, 2)
                cd = (F.KARMAN / np.log(F.Z_REF / z)) ** 2
                want = [wood, part * wood + (1 - part) * lake, lake]
                np.testing.assert_allclose(cd, [want, want], atol=0.06 * wood, err_msg=str((dx, part)))

    def test_the_drag_over_an_area_is_the_same_on_every_grid(self):
        cd = lambda z: float(((F.KARMAN / np.log(F.Z_REF / z)) ** 2).mean())
        got = [cd(ready(self.g, -3000.0, -2000.0, dx, int(4000 / dx), int(4000 / dx))) for dx in (1000.0, 250.0, 62.5)]
        np.testing.assert_allclose(got, got[0], rtol=2e-3)

    def test_points_and_a_grid_of_points(self):
        x = np.arange(4) * 250.0 - 1000.0
        ready(self.g, -1125.0, -125.0, 250.0, 4, 4)
        np.testing.assert_array_equal(self.g(*np.meshgrid(x, x + 1000.0)), ready(self.g, -1125.0, -125.0, 250.0, 4, 4))
        self.assertEqual(self.g(np.array([-5e3, 5e3]), np.array([0.0, 0.0])).round(4).tolist(), [0.5, 0.0001])


class NoWaiting(unittest.TestCase):
    def test_the_overview_until_the_tiles_come(self):
        gate = threading.Event()

        def slow(lat, lon, lv):
            if lv < F.COARSE:
                gate.wait(10)
            return half_lake(lat, lon, lv)
        with mock.patch.object(F, "_classes", slow):
            g = F.Ground(inv)
            self.assertTrue(g.open())
            t = time.monotonic()
            z, missing = g.cells(-500.0, 0.0, 62.5, 16, 16)
            self.assertLess(time.monotonic() - t, 2.0)
            self.assertGreater(missing, 0)
            self.assertAlmostEqual(float(z[0, 0]), 0.5, places=3)
            v = g.version
            gate.set()
            ready(g, -500.0, 0.0, 62.5, 16, 16)
            self.assertGreater(g.version, v)
            g.close()

    def test_no_connection(self):
        def none(*a):
            raise OSError("no network")
        with mock.patch.object(F, "_classes", none):
            self.assertFalse(F.Ground(inv).open())

    def test_a_run_without_it_keeps_the_1_km_map(self):
        from arhtmodelviewer import sim
        lc = N(roughness=lambda lat, lon: np.full(np.shape(lat), 0.25))
        for kind, opens, want in (("landcover", False, 0.25), ("landcover1km", True, 0.25), ("uniform", True, None)):
            s = sim.Simulation.__new__(sim.Simulation)
            s.env = N(cd=0.01, landcover=lc, roughness=None, drag_coefficient=lambda z: np.asarray(z) * 0.1)
            s.proj, s.notes = N(inv=inv), []
            with mock.patch.object(F.Ground, "open", lambda self: opens):
                s._set_roughness({"roughness": kind})
            self.assertEqual(None if s.env.roughness is None else float(s.env.roughness(0.0, 0.0)), want)
            self.assertEqual(len(s.notes), int(kind == "landcover"))


if __name__ == "__main__":
    unittest.main()
