"""A tornado that does not change keeps the width of its funnel wherever the vortex core's grid lies round it.

The core (~9 m, 0.9 km) stays put while the tornado crosses it and re-centres when it is 0.28 of its side off, every
~18 s.  The funnel is drawn on every grid by itself (volume._funnel); seen here as chase mode shows it: the core over
the zoom's 37 m grid, over its outer 20 %."""
import unittest
from types import SimpleNamespace as N

import numpy as np

from arhtmodelviewer import volume

Z = np.array([10, 30, 60, 100, 160, 240, 340, 460, 600, 760, 940, 1140, 1360.0])
LEVEL = 4                         # 160 m up
CORE, ZOOM = (9.3, 889.0), (37.0, 4000.0)


def grid(dx, side, ox, vm, rc, rh):
    """A steady vortex at 0, 0 (its pressure in balance with its wind) on a grid centred ox m east of it."""
    import cupy as cp
    n = int(round(side / dx))
    xs, ys = ox - side / 2 + (np.arange(n) + .5) * dx, -side / 2 + (np.arange(n) + .5) * dx

    def swirl(x, y):
        X, Y = np.meshgrid(x, y)
        w = vm * 2 * rc / (rc ** 2 + X ** 2 + Y ** 2)
        return -w * Y, w * X
    faces = lambda c: np.append(c - dx / 2, c[-1] + dx / 2)
    levels = lambda a: cp.asarray(np.repeat(a[None], len(Z), 0), cp.float32)
    X, Y = np.meshgrid(xs, ys)
    dp = -1.1 * 2 * vm ** 2 * rc ** 2 / (rc ** 2 + X ** 2 + Y ** 2)
    p0 = 96000 * np.exp(-9.81 * Z / (287 * 297))
    es = 611.2 * np.exp(17.67 * (300 - 273.15) / (300 - 29.65))
    st = N(u=levels(swirl(faces(xs), ys)[0]), v=levels(swirl(xs, faces(ys))[1]),
           p=cp.asarray(p0[:, None, None] + dp[None] * np.exp(-Z / 3000)[:, None, None], cp.float32),
           thp=cp.zeros((len(Z), n, n), cp.float32),
           qv=cp.full((len(Z), n, n), rh * .622 * es / (96000 - es), cp.float32))
    env = N(grid=N(dx=dx), motion=(0.0, 0.0), cyc=1.0, z_h=Z,
            base=N(thb=(300 - .0098 * Z) * (1e5 / p0) ** (287 / 1004)))
    return N(state=st, env=env), xs


def seen(core_at, **storm):
    """The funnel's west and east edge (m) on the line through its middle, the core centred core_at m east of it."""
    import cupy as cp
    zoom, zx = grid(*ZOOM, 0.0, **storm)
    core, cx = grid(*CORE, core_at, **storm)
    core.around = lambda: zoom
    line = lambda p, x: cp.asnumpy(volume._funnel(p, (0, len(x), 0, len(x))))[LEVEL, len(x) // 2]
    x = np.arange(-1500, 1500, 5.0)
    a, b = np.interp(x, zx, line(zoom, zx)), np.interp(x, cx, line(core, cx))
    e = np.clip((CORE[1] / 2 - np.abs(x - core_at)) / CORE[1] / .2, 0, 1)
    shown = x[a + (b - a) * e * e * (3 - 2 * e) > .05]
    return shown[0], shown[-1]


class FunnelWidth(unittest.TestCase):
    def test_steady_tornado_keeps_its_width(self):
        for storm in (dict(vm=70, rc=160, rh=.75), dict(vm=70, rc=160, rh=.85), dict(vm=90, rc=250, rh=.75), dict(vm=60, rc=100, rh=.75)):
            with self.subTest(**storm):
                edges = np.array([seen(-f * CORE[1], **storm) for f in (0, .07, .14, .21, .28)])
                width = edges[:, 1] - edges[:, 0]
                self.assertGreater(width.min(), 100)
                self.assertLess(np.ptp(width) / width.mean(), .06, f"widths {width}")


if __name__ == "__main__":
    unittest.main()
