"""Chase mode's sky must come evenly and whole: the near sky was skipped each time the far one was due (its picture drew in
round the tornado, then sprang out: the "pulsing"), and a moving nest's rounding left a side of it without cloud."""
import unittest
from concurrent.futures import Future
from types import SimpleNamespace as N
from unittest import mock

import numpy as np

from arhtmodelviewer import runahead, volume


class NearSkyComesEvenly(unittest.TestCase):
    def record(self, dt, near=1):
        """The model times each near box is recorded at, with two far boxes; a volume takes less than a step."""
        sim = N(engine=N(t=0.0), settings={"speed_limit": 1.0}, display_t=lambda: sim.engine.t - 29.0)
        tape, got, jobs = runahead.Tape(sim), {}, []

        def queue(s, a):
            got.setdefault(a["box"], []).append(s.engine.t)
            jobs.append(Future())
            return jobs[-1]
        asks = [(("near", i), dict(field="cloud", wind=True, far=False, box=("near", i))) for i in range(near)]
        asks += [(("far", i), dict(field="cloud", wind=False, far=True, box=("far", i))) for i in range(2)]
        with mock.patch.object(runahead, "queue_volume", queue):
            for _ in range(int(120 / dt)):
                for key, a in asks:
                    tape.ask(key, "vol", a)
                sim.engine.t += dt
                tape.record()
                while jobs:
                    jobs.pop().set_result((sim.engine.t, b""))
        return got

    def test_the_far_sky_never_takes_the_near_skys_turn(self):
        for dt in (1.5, 3.0, 6.0):
            with self.subTest(dt=dt):
                got = self.record(dt)
                self.assertLessEqual(max(np.diff(got["near", 0])), dt + 1e-6)
                for i in range(2):
                    self.assertLessEqual(max(np.diff(got["far", i])), 12.0 + 2 * dt)

    def test_two_players_take_turns(self):
        got = self.record(1.5, near=2)
        for i in range(2):
            self.assertLessEqual(max(np.diff(got["near", i])), 3.0 + 1e-6)


class NestsKeepTheirSides(unittest.TestCase):
    def test_a_moving_nests_rounding(self):
        try:
            import cupy as cp
            cp.zeros(1)
        except Exception:
            self.skipTest("no GPU")
        dx, n = 1000.0 / 27.0, 108
        zv = np.array([100.0, 200.0])
        for step in range(200):                                # (as the zoom's box moves with the storm)
            x0, y0 = 16132.229383033497 + step * 101.34478921, 12688.79676783588 + step * 38.00580013
            f = N(patch_id=1, nx=n, ny=n, dx=dx, x0=x0, y0=y0)
            (_, b, r, nx, ny), = volume._plan_insets([(1, x0, y0, x0 + n * dx, y0 + n * dx, dx)],
                                                     (-5e4, -5e4, 5e4, 5e4), 500.0, crop=True)
            self.assertEqual((nx, ny), (n, n), step)
            X, Y = np.meshgrid(b[0] + (np.arange(nx) + 0.5) * (b[2] - b[0]) / nx,
                               b[1] + (np.arange(ny) + 0.5) * (b[3] - b[1]) / ny)
            ok = volume._sample_points(f, X, Y, zv, np.array([50.0, 150.0, 250.0]), x0, y0, (3, n, n))[5]
            self.assertEqual(ok.shape[1:], (n, n), step)
            self.assertTrue(bool(ok.all()), step)


if __name__ == "__main__":
    unittest.main()
