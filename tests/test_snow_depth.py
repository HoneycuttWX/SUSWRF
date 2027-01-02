"""Winter mode's snow on the ground (winter.SnowDepth): added up where it falls, at the temperature it falls in."""
import json
import unittest
from types import SimpleNamespace as N

import numpy as np

from arhtmodelviewer import rain, winter
from tests.test_rain_total import EVERY, grid, level, mm_at, nest, run_step


def cold(p, tc, mm=1.0, water=None):
    """Grid ``p`` with ``mm`` of water fallen as snow in its last step, its lowest air at ``tc`` C and 1000 hPa."""
    import cupy as cp
    n = p.state.w.shape[1]
    p.state._scratch["mp_snowncv"] = cp.full((n, n), mm, cp.float32)
    p.state.thb, p.state.thp = None, cp.full((1, n, n), tc + 273.15 - 300.0, cp.float32)
    p.state.p = cp.full((1, n, n), 1.0e5, cp.float32)
    p.env.base, p.env.clock, p.env.ocean = N(thb=[300.0]), 0.0, None
    if water is not None:
        X, Y = np.meshgrid(p.world_x0() + (np.arange(n) + 0.5) * p.env.grid.dx, p.world_y0() + (np.arange(n) + 0.5) * p.env.grid.dx)
        p.env.ocean = N(maps=lambda q, t: (None, cp.asarray(water(X, Y))))
    return p


def picture(b):
    n = int.from_bytes(b[:4], "little")
    h = json.loads(b[4:4 + n])
    for m in h["patches"]:
        c = np.frombuffer(b, np.uint8, m["nx"] * m["ny"], 4 + n + m["offset"]).reshape(m["ny"], m["nx"])
        x = m["x0"] + (np.arange(m["nx"]) + 0.5) * (m["x1"] - m["x0"]) / m["nx"]
        y = m["y0"] + (np.arange(m["ny"]) + 0.5) * (m["y1"] - m["y0"]) / m["ny"]
        yield (*np.meshgrid(x, y), np.where(c > 0, (c - 1.0) / 2.0, 0.0))


class SnowDepth(unittest.TestCase):
    def test_each_steps_snow_at_its_own_temperature(self):
        for tc in (-40, -25, -20, -15, -11, -8, -5, -2, 0, 1, 2, 3, 8):
            s = winter.SnowDepth(5.0)
            s.step(1.0, [cold(grid(1, 1000.0, 0.0, 0.0, 40), tc, 2.0)], {1})
            want = 0.1 * 2.0 * float(winter.snow_ratio(np.asarray(float(tc))))
            np.testing.assert_allclose(mm_at(s.snapshot(), [5500.0], [5500.0]), want, atol=2e-4, err_msg=str(tc))

    def test_warmer_air_later_takes_none_away(self):
        """The old depth was all the snow so far at the temperature now: 30 cm at -15 C were none at +3 C."""
        s = winter.SnowDepth(0.0)
        s.step(1.0, [cold(grid(1, 1000.0, 0.0, 0.0, 40), -15.0, 15.0)], {1})
        s.step(2.0, [cold(grid(1, 1000.0, 0.0, 0.0, 40), 4.0, 0.0)], {1})
        np.testing.assert_allclose(mm_at(s.snapshot(), EVERY[::9], EVERY[::9]), 30.0, rtol=1e-4)

    def test_nests_that_come_and_move(self):
        s = winter.SnowDepth(5.0)
        for k in range(8):
            p = cold(grid(1, 1000.0, 0.0, 0.0, 40), -8.0)
            root = None
            if k >= 3:
                a = nest(10, p, 5 + k, 8, 16, 4)
                cold(a.patch, -8.0)
                root = level([a], [p])
            run_step(s, k + 1.0, root, [p])
            if root:                                       # a new nest has the snow that fell before it
                np.testing.assert_allclose(np.asarray(s.on(a.patch).get() if hasattr(s.on(a.patch), "get") else s.on(a.patch)),
                                           1.5 * (k + 1), rtol=1e-4)
        np.testing.assert_allclose(mm_at(s.snapshot(), EVERY, EVERY), 12.0, rtol=1e-4)

    def test_the_map(self):
        """The snowpack over the ground the run has covered and nowhere else, the new snow on it, none on the lake."""
        lake = lambda x, y: (x - 20000.0) ** 2 + (y - 12000.0) ** 2 < 6000.0 ** 2
        s = winter.SnowDepth(5.0)
        s.water = lake
        p = cold(grid(1, 1000.0, -3000.0, 2000.0, 40), -8.0, 2.0, water=lake)
        s.step(1.0, [p], {1})
        a = nest(10, p, 10, 12, 16, 4)
        cold(a.patch, -8.0, 0.0, water=lake)
        run_step(s, 2.0, level([a], [p]), [cold(p, -8.0, 0.0, water=lake)])
        b = s.pack(2.0, s.snapshot(), s.seen)
        area = 0.0
        for X, Y, cm in picture(b):
            inside = (X > -3000.0) & (X < 37000.0) & (Y > 2000.0) & (Y < 42000.0)
            np.testing.assert_allclose(cm, np.where(inside & ~lake(X, Y), 8.0, 0.0))
            area += inside.sum() * (X[0, 1] - X[0, 0]) ** 2
        self.assertAlmostEqual(area, 40000.0 ** 2, delta=1.0)
        self.assertIsNone(winter.SnowDepth(5.0).pack(0.0, {}, {}))

    def test_bare_ground_stays_bare(self):
        s = winter.SnowDepth(0.0)
        s.step(1.0, [cold(grid(1, 1000.0, 0.0, 0.0, 40), -8.0, 0.0)], {1})
        self.assertIsNone(s.pack(1.0, s.snapshot(), s.seen))


if __name__ == "__main__":
    unittest.main()
