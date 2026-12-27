"""The run-minimum Okubo-Weiss swath: a vortex over a still grid, moving nests, rollbacks, mixed spacings."""
import json
import math
import unittest

import numpy as np

from arhtmodelviewer import okubo
from tests.test_okubo_weiss import field

R = 300.0


def vortex(x, y, dx, x0=0.0, y0=0.0, n=80, om=0.05, pid=1):
    """A grid of n x n cells with its corner at (x0, y0) and a Gaussian vortex at world (x, y)."""
    mx, my = x0 + n * dx / 2, y0 + n * dx / 2                     # (field's origin: the grid's middle)
    f = lambda a, b: om * np.exp(-((a + mx - x) ** 2 + (b + my - y) ** 2) / R ** 2)
    return field(lambda a, b: -(b + my - y) * f(a, b) + 9.0, lambda a, b: (a + mx - x) * f(a, b), dx, nz=1, ny=n, nx=n,
                 x0=x0, y0=y0, pid=pid)


def low(p):
    import cupy as cp
    return cp.asnumpy(okubo.patch_fields(p)[0])


def whole(layers, dx, i0, j0, n):
    """Cells [i0, i0 + n) x [j0, j0 + n) of a layer."""
    c = (np.arange(n) + 0.5) * dx
    return okubo._sample(layers.get(dx, {}), dx, i0 * dx + c, j0 * dx + c)


class Swath(unittest.TestCase):
    def test_a_vortex_crossing(self):
        s, want = okubo.MinSwath(), np.full((80, 80), np.inf)
        E = okubo.EDGE
        for k in range(30):
            p = vortex(1500 + 180 * k, 4000, 100.0)
            s.step(10.0 * k, [p], {1})
            want = np.minimum(want, low(p))
        got = whole(s.snapshot(), 100.0, 0, 0, 80)
        np.testing.assert_array_equal(got[E:-E, E:-E], want[E:-E, E:-E])
        self.assertTrue(np.isinf(got[:E]).all() and np.isinf(got[:, -E:]).all())      # the boundary zone stays out
        track = got[39:41, 16:66].min(axis=0)
        self.assertLess(track.max(), 0.6 * track.min())                              # still there where it began
        self.assertGreater(low(p)[40, 16], 0.01 * track.min())                       # and long gone from there now

    def test_snapshots_keep_their_own_time(self):
        """A frame's swath (what a replay seeks to) does not change as the run goes on."""
        s = okubo.MinSwath()
        s.step(0, [vortex(2000, 4000, 100.0)], {1})
        a = s.snapshot()
        before = whole(a, 100.0, 0, 0, 80)
        s.step(10, [vortex(6000, 4000, 100.0)], {1})
        np.testing.assert_array_equal(whole(a, 100.0, 0, 0, 80), before)
        self.assertLess(whole(s.snapshot(), 100.0, 0, 0, 80)[40, 60], before[40, 60])
        self.assertEqual(okubo.MinSwath().snapshot(), {})                            # a new run starts empty
        self.assertIsNone(okubo.pack(0.0, {}))

    def test_a_moving_nest_leaves_its_track_behind(self):
        """The same track from a nest that follows the vortex (its id kept) as from a grid that stands still."""
        a, b = okubo.MinSwath(), okubo.MinSwath()
        for k in range(20):
            x = 4000 + 150.0 * k
            a.step(k, [vortex(x, 4000, 50.0, n=240)], {1})
            b.step(k, [vortex(x, 4000, 50.0, x0=x - 2000, y0=2000, n=80, pid=5)], {5})
        b.step(99, [], set())                                                        # and the nest is removed
        self.assertFalse(b.bufs)
        A, B = (whole(s.snapshot(), 50.0, 0, 0, 240) for s in (a, b))
        core = A < 0.3 * A.min()
        self.assertGreater(core.sum(), 200)
        np.testing.assert_allclose(B[core], A[core], rtol=1e-3)
        self.assertTrue(np.isinf(B[:, 200:]).all())                                  # nothing where it never was

    def test_resized_nest_and_shared_ground(self):
        s = okubo.MinSwath()
        s.step(0, [vortex(4000, 4000, 100.0)], {1})
        s.step(1, [vortex(4000, 4000, 100.0, n=60, om=0.02)], {1})                   # smaller, weaker, same id
        self.assertAlmostEqual(whole(s.snapshot(), 100.0, 0, 0, 80).min() / low(vortex(4000, 4000, 100.0)).min(), 1, 5)

    def test_invalid_winds_do_not_count(self):
        s, p = okubo.MinSwath(), vortex(4000, 4000, 100.0)
        good = low(p)[40, 40]
        s.step(0, [p], {1})
        p.state.u[0, 40, :] = math.nan
        p.state.u[0, 20, 20] = math.inf
        s.step(1, [p], {1})
        got = whole(s.snapshot(), 100.0, 0, 0, 80)
        self.assertEqual(got[40, 40], good)
        self.assertFalse(np.isnan(got).any() or np.isneginf(got).any())

    def test_a_rolled_back_run_takes_its_minima_with_it(self):
        s = okubo.MinSwath()
        s.step(100, [vortex(2000, 4000, 100.0)], {1}, checkpoint=0)
        s.step(110, [vortex(2000, 4000, 100.0)], {1}, checkpoint=105)                # a new checkpoint
        kept = whole(s.snapshot(), 100.0, 0, 0, 80)
        s.step(120, [vortex(5000, 4000, 100.0, om=5.0)], {1}, checkpoint=105)        # it blows up,
        self.assertLess(whole(s.snapshot(), 100.0, 0, 0, 80)[40, 50], 100 * kept.min())
        s.step(105, [vortex(2000, 4000, 100.0)], {1}, checkpoint=105)                # and goes back
        np.testing.assert_array_equal(whole(s.snapshot(), 100.0, 0, 0, 80), kept)

    def test_map_tiles_show_the_lowest_and_say_whose(self):
        s = okubo.MinSwath()
        coarse = vortex(4000, 4000, 200.0, n=60)
        fine = vortex(4000, 4000, 50.0, x0=2000, y0=2000, n=80, om=0.09, pid=2)
        s.step(0, [coarse, fine], {1, 2})
        # later a stronger vortex passes over the corner of the old nest, seen by the coarse grid only
        s.step(1, [vortex(2600, 2600, 200.0, n=60, om=0.2)], {1})
        layers = s.snapshot()
        tiles = okubo.map_tiles(layers)
        self.assertEqual([m["dx"] for m, _ in tiles], sorted((m["dx"] for m, _ in tiles), reverse=True))

        def top(x, y):
            hit = [(m["dx"], a[int((y - m["y0"]) / (m["y1"] - m["y0"]) * m["ny"]),
                               int((x - m["x0"]) / (m["x1"] - m["x0"]) * m["nx"])])
                   for m, a in tiles if m["x0"] <= x < m["x1"] and m["y0"] <= y < m["y1"]]
            return next(h for h in reversed(hit) if np.isfinite(h[1]))
        for x in np.arange(2425.0, 5600.0, 50.0):
            for y in (2625.0, 4025.0):
                each = {dx: okubo._sample(t, dx, np.array([x]), np.array([y]))[0, 0] for dx, t in layers.items()}
                dx, v = top(x, y)
                self.assertEqual(v, min(each.values()))
                self.assertEqual(v, each[dx])
        self.assertEqual(top(4025.0, 4025.0)[0], 50.0)
        self.assertEqual(top(2625.0, 2625.0)[0], 200.0)

    def test_very_fine_grids_are_packed_at_ten_metres(self):
        s = okubo.MinSwath()
        s.step(0, [vortex(150, 150, 2.0, n=150, om=0.5)], {1})
        layers = s.snapshot()
        tiles = okubo.map_tiles(layers)
        self.assertEqual({(m["nx"], m["dx"]) for m, _ in tiles}, {(16, 2.0)})
        self.assertEqual(min(a.min() for _, a in tiles), min(a.min() for a in layers[2.0].values()))
        blob = okubo.pack(7.0, layers)
        head = json.loads(blob[4:4 + int.from_bytes(blob[:4], "little")])
        self.assertEqual((head["product"], head["patches"][0]["dx"]), ("owtrack", 2.0))


if __name__ == "__main__":
    unittest.main()
