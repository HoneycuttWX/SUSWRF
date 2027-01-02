"""The EF swath (efswath.py): each place keeps the strongest wind any grid had there, whatever the grids' spacings."""
import unittest
from types import SimpleNamespace as N

import numpy as np

from arhtmodelviewer import efswath
from tests.test_okubo_weiss_swath import vortex

AT = (4000.0, 4000.0)


def grid(dx, om, pid, n=40, at=AT):
    """A still grid centred on the tornado, whose wind goes with ``om``."""
    half = n * dx / 2
    p = vortex(*at, dx, x0=at[0] - half, y0=at[1] - half, n=n, om=om, pid=pid)
    p.env.motion = (0.0, 0.0)
    p.rect = N(i0=0, j0=0, nx=n, ny=n)
    return p


def pixel(s, x, y):
    """(the wind in m/s the map shows at a place, 0: none, the middle of its pixel there)."""
    for m, a in s.composite():
        if m["x0"] <= x < m["x1"] and m["y0"] <= y < m["y1"]:
            i, j = int((x - m["x0"]) / m["dx"]), int((y - m["y0"]) / m["dx"])
            return wind(a[j, i]), (m["x0"] + (i + 0.5) * m["dx"], m["y0"] + (j + 0.5) * m["dx"])
    return 0.0, (x, y)


def wind(code):
    return (float(code) - efswath.OFFSET) / efswath.SCALE if code else 0.0


def shown(s, x, y):
    return pixel(s, x, y)[0]


def had(s, dx, x, y):
    """The strongest wind the grid of spacing ``dx`` recorded there."""
    return wind(s._sample(s.layers[dx], np.array([x]), np.array([y]))[0, 0])


def swath(*steps):
    s = efswath.EFSwath()
    for grids in steps:
        s.step(grids, [AT])
    s.flush()
    return s


NEAR = [(AT[0] + a, AT[1] + b) for a in (-225, -125, 25, 175, 225) for b in (-175, 25, 225)]


class Strongest(unittest.TestCase):
    def test_a_weaker_zoom_later_hides_nothing(self):
        s = swath([grid(100.0, 0.4, 1)], [grid(25.0, 0.2, 2, n=80)])
        hidden = []
        for q in NEAR:
            got, mid = pixel(s, *q)
            coarse, fine = had(s, 100.0, *mid), had(s, 25.0, *mid)
            self.assertEqual(got, max(coarse, fine), q)
            hidden.append(coarse - fine)
        self.assertGreater(max(hidden), 10.0)                                  # (there was something to hide)
        self.assertGreater(max(a.max() for _, a in s.composite()) + 2, max(a.max() for a in s.layers[100.0]["tiles"].values()))

    def test_a_stronger_zoom_later_shows_in_its_own_cells(self):
        after = swath([grid(100.0, 0.2, 1)], [grid(25.0, 0.4, 2, n=80)])
        fine = swath([grid(25.0, 0.4, 2, n=80)])
        self.assertLessEqual(min(m["dx"] for m, _ in after.composite()), 25.5)
        for x, y in ((AT[0] + 212, AT[1] + 12), (AT[0] - 212, AT[1] - 12), (AT[0] + 12, AT[1] + 212)):
            self.assertAlmostEqual(shown(after, x, y), shown(fine, x, y), delta=0.51)

    def test_the_grid_under_a_zoom_adds_nothing_there(self):
        """Both at once: the ground is the zoom's, even where the coarse cells have more."""
        fine = grid(25.0, 0.2, 2)                                      # (1 km across: its edge zone ends 350 m out)
        both, alone = swath([grid(100.0, 0.4, 1), fine]), swath([fine])
        for x, y in NEAR:
            self.assertGreater(shown(alone, x, y), 0.0)
            self.assertEqual(shown(both, x, y), shown(alone, x, y), (x, y))
        out = (AT[0] + 750, AT[1] + 50)
        self.assertEqual(shown(alone, *out), 0.0)
        self.assertGreater(shown(both, *out), 0.0)                                              # (round it, the coarse one's)


if __name__ == "__main__":
    unittest.main()
