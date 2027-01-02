"""The run-maximum swaths (swaths.py): nests' tracks at their own spacing, codes, placefile, and that the page knows them."""
import re
import unittest
from pathlib import Path

import numpy as np

from arhtmodelviewer import okubo, placefile, products, swaths
from tests.test_okubo_weiss_swath import vortex, whole

ROOT = Path(__file__).resolve().parents[1]


def grid(*a, cyc=1.0, motion=(0.0, 0.0), **k):
    p = vortex(*a, **k)
    p.env.cyc, p.env.motion = cyc, motion
    return p


def top(tiles, x, y):
    """(spacing, code) drawn at a place: the last tile there with something in it."""
    hit = [(m["dx"], int(a[int((y - m["y0"]) / (m["y1"] - m["y0"]) * m["ny"]), int((x - m["x0"]) / (m["x1"] - m["x0"]) * m["nx"])]))
           for m, a in tiles if m["x0"] <= x < m["x1"] and m["y0"] <= y < m["y1"]]
    return next((h for h in reversed(hit) if h[1]), None)


class Swaths(unittest.TestCase):
    def test_vorticity_and_wind_are_the_maps_own(self):
        import cupy as cp
        for cyc in (1.0, -1.0):
            p = grid(4000, 4000, 100.0, cyc=cyc, motion=(3.0, -2.0))
            want = {"windtrack": cp.asnumpy(products.low_wind(p)[0])}
            _, u, v = products.low_wind(p)
            want["vorttrack"] = cyc * cp.asnumpy(cp.gradient(v, 100.0, axis=1) - cp.gradient(u, 100.0, axis=0))
            for name, w in want.items():
                s = swaths.MaxSwath(name)
                s.step(0, [p], {1})
                got, e = -whole(s.snapshot(), 100.0, 0, 0, 80), s.own_edge
                np.testing.assert_allclose(got[e:80 - e, e:80 - e], w[e:80 - e, e:80 - e], atol=1e-5, err_msg=name)

    def test_a_nests_track_keeps_its_spacing(self):
        """A nest over a vortex, gone again: its track is drawn with its cells, the rest with the run's."""
        s = swaths.MaxSwath("vorttrack")
        for k in range(8):
            x = 3500 + 150.0 * k
            s.add(grid(x, 4000, 50.0, x0=x - 1500, y0=2500, n=60, pid=5))
            nest = grid(x, 4000, 50.0, x0=x - 1500, y0=2500, n=60, pid=5)
            s.step(k, [grid(x, 4000, 200.0, n=60, om=0.1)], {1, 5}, nests=[nest])       # (even a stronger one)
        s.step(9, [], {1})
        s.step(10, [grid(9000, 9000, 200.0, n=60, om=0.05)], {1})                  # later, elsewhere: the run's grid only
        tiles = swaths.map_tiles(s.snapshot(), "vorttrack")
        self.assertEqual([m["dx"] for m, _ in tiles], sorted((m["dx"] for m, _ in tiles), reverse=True))
        self.assertEqual({top(tiles, x, 4000.0 + d)[0] for x in range(3525, 4500, 50) for d in (-75, 25, 75)}, {50.0})
        self.assertEqual(top(tiles, 9000.0, 9000.0)[0], 200.0)
        big = [(m, a) for m, a in tiles if m["dx"] == 200.0]
        self.assertIsNone(top(big, 4025.0, 4025.0))                                # nothing left under the finer cells

    def test_a_stronger_time_before_the_nest_stays(self):
        """The coarse grid's value from before the nest came, where the nest had less since."""
        s = swaths.MaxSwath("windtrack")
        s.step(0, [grid(3300, 3300, 200.0, n=40, om=0.3)], {1})
        nest = grid(4000, 4000, 50.0, x0=2000, y0=2000, n=80, om=0.01, pid=2)
        s.add(nest)
        s.step(1, [grid(6000, 6000, 200.0, n=40, om=0.01)], {1, 2}, nests=[nest])
        tiles = swaths.map_tiles(s.snapshot(), "windtrack")
        cell = {top(tiles, x, y) for x in range(3025, 3200, 50) for y in range(3225, 3400, 50)}
        self.assertEqual((len(cell), next(iter(cell))[0]), (1, 200.0))

    def test_no_place_is_lost_and_none_is_above_the_maximum(self):
        s = swaths.MaxSwath("windtrack")
        s.add(grid(4100, 3900, 1000 / 9, x0=2000, y0=2000, n=40, pid=2))
        s.add(grid(4100, 3900, 1000 / 27, x0=3000, y0=3000, n=50, pid=3))
        s.step(0, [grid(4000, 4000, 1000 / 3, n=30)], {1, 2, 3})
        layers = s.snapshot()
        self.assertEqual(len(layers), 3)
        tiles = swaths.map_tiles(layers, "windtrack")
        r = np.random.default_rng(1)
        for x, y in r.uniform(50, 9950, (400, 2)):
            dx, code = top(tiles, x, y)
            each = {d: okubo._sample(t, d, np.array([x]), np.array([y]))[0, 0] for d, t in layers.items()}
            self.assertAlmostEqual(min(each, key=each.get), dx, 3)
            self.assertEqual(code, swaths.encode(np.array([each[min(each, key=lambda d: abs(d - dx))]]), "windtrack")[0])

    def test_vorticity_codes(self):
        v = np.array([0.002, 0.01, 0.1, 1.0, 1.99])
        c = swaths.encode(-v, "vorttrack").astype(float)
        scale, off = products.CODECS["vorttrack"][:2]
        back = products.VORT_S * np.sinh((c - off) / scale)
        self.assertLess((np.abs(back - v) / np.hypot(v, products.VORT_S)).max(), 0.02)
        self.assertEqual(list(swaths.encode(np.array([np.inf, 0.0, -50.0, 1.0]), "vorttrack")), [0, 1, 255, 1])

    def test_helicity(self):
        """The kernel's field is updraft_helicity's; the strongest place is where it was."""
        import cupy as cp
        r = np.random.default_rng(3)
        z = np.arange(13) * 500.0
        f = lambda *n: cp.asarray(r.normal(size=n).astype(np.float32) * 8)
        p = grid(4000, 4000, 100.0, n=40)
        p.env.z_w, p.env.z_h = z, 0.5 * (z[1:] + z[:-1])
        p.state.u, p.state.v, p.state.w = f(12, 40, 41), f(12, 41, 40), f(13, 40, 40)
        want = cp.asnumpy(products.updraft_helicity(p))
        s = swaths.MaxSwath("uhtrack")
        s.step(0, [p], {1})
        np.testing.assert_allclose(cp.asnumpy(s.fields[1]), want, rtol=1e-4, atol=1e-2)
        np.testing.assert_allclose(-whole(s.snapshot(), 100.0, 0, 0, 40), want, rtol=1e-4, atol=1e-2)


    def test_updraft_and_pressure_are_the_maps_own(self):
        import cupy as cp
        from types import SimpleNamespace as N
        r = np.random.default_rng(4)
        for terrain in (None, object()):
            p = grid(4000, 4000, 100.0, n=40)
            p.env.terrain, p.env.base = terrain, N(pb=np.array([95000.0, 90000.0]))
            p.state.w = cp.asarray(r.normal(size=(13, 40, 40)).astype(np.float32) * 9 - 12)           # (some columns only sink)
            p.state.pb = cp.asarray(np.full((2, 40, 40), 94000.0, np.float32) + r.normal(size=(2, 40, 40)).astype(np.float32) * 900)
            p.state.p = p.state.pb + cp.asarray(r.normal(size=(2, 40, 40)).astype(np.float32) * 3000)
            want = {"wtrack": -cp.asnumpy(cp.maximum(p.state.w.max(axis=0), 0.0)), "ptrack": cp.asnumpy(products.pressure_perturbation(p))}
            for name, w in want.items():
                s = swaths.MaxSwath(name)
                s.step(0, [p], {1})
                np.testing.assert_allclose(whole(s.snapshot(), 100.0, 0, 0, 40), w, atol=2e-3, err_msg=name)
                before, w0, p0 = whole(s.snapshot(), 100.0, 0, 0, 40), p.state.w, p.state.p
                p.state.w, p.state.p = 0.5 * w0, p0 + 5000.0                        # weaker: nothing changes
                s.step(1, [p], {1})
                np.testing.assert_array_equal(whole(s.snapshot(), 100.0, 0, 0, 40), before)
                p.state.w, p.state.p = w0, p0

    def test_a_warm_bubbles_pulse_leaves_no_mark(self):
        import cupy as cp
        from types import SimpleNamespace as N
        from arhtmodelviewer.forcing import StormStart
        p = grid(4000, 4000, 100.0, n=80)
        p.env.terrain, p.env.base = None, N(pb=np.array([95000.0]))
        p.state.p = cp.full((1, 80, 80), 94000.0, cp.float32)                        # -10 hPa everywhere
        b = StormStart(x=2000.0, y=2000.0, t0=0.0, kind="bubble", radius=1000.0, applied=True, applied_t=0.0)
        push = StormStart(x=6000.0, y=6000.0, t0=0.0, kind="nudge", radius=1000.0, applied=True, applied_t=0.0)
        s, now = swaths.MaxSwath("ptrack"), [0.0]
        s.quiet = lambda: swaths.pulses([b, push], now[0], 1.0)
        s.step(0, [p], {1})
        got = whole(s.snapshot(), 100.0, 0, 0, 80)
        self.assertFalse(np.isfinite(got[2:38, 2:38]).any())                          # (1.5 km + 350 m from its middle)
        self.assertTrue(np.isfinite(got[40:, 40:]).all())
        now[0] = swaths.PULSE_S
        s.step(1, [p], {1})
        np.testing.assert_allclose(whole(s.snapshot(), 100.0, 0, 0, 80), -10.0, atol=1e-3)

    def test_deeper_pressure_has_the_higher_code(self):
        v = np.array([-200.0, -125.0, -60.0, -2.0, 0.0, 9.0, np.inf])
        c = swaths.encode(v, "ptrack")
        self.assertEqual(c.tolist(), [255, 255, 125, 9, 5, 1, 0])
        self.assertEqual(placefile.first_code("ptrack"), 9)
        scale, off = products.CODECS["ptrack"][:2]
        self.assertEqual((c[2] - off) / scale, -60.0)


class Placefile(unittest.TestCase):
    def tiles(self):
        s = swaths.MaxSwath("vorttrack")
        s.add(grid(4000, 4000, 50.0, x0=2500, y0=2500, n=60, pid=5))
        s.step(0, [grid(8000, 9000, 200.0, n=60)], {1, 5})
        return swaths.map_tiles(s.snapshot(), "vorttrack")

    def test_picture_is_the_maps(self):
        tiles = self.tiles()
        codes, (x0, y0, x1, y1) = placefile.mosaic(tiles, "vorttrack")
        ny, nx = codes.shape
        self.assertAlmostEqual((x1 - x0) / nx, 50.0)
        for x, y in ((4025, 4025), (3925, 4125), (8100, 9100), (7900, 8900)):
            got = codes[ny - 1 - int((y - y0) / 50), int((x - x0) / 50)]
            self.assertEqual(got, top(tiles, x, y)[1], (x, y))
        png, box = placefile.image(tiles, "vorttrack")
        self.assertTrue(png.startswith(b"\x89PNG") and box == (x0, y0, x1, y1))
        self.assertIsNone(placefile.image([], "uhtrack"))

    def test_large_swaths_keep_their_peaks(self):
        tiles, old = self.tiles(), placefile.MAX_SIDE
        whole_, _ = placefile.mosaic(tiles, "vorttrack")
        try:
            placefile.MAX_SIDE = 40
            small, _ = placefile.mosaic(tiles, "vorttrack")
        finally:
            placefile.MAX_SIDE = old
        self.assertLessEqual(max(small.shape), 40)
        self.assertEqual(small.max(), whole_.max())

    def test_every_swath_has_its_colours(self):
        for name in swaths.NAMES:
            lut = placefile.lut(name)
            first = placefile.first_code(name)
            self.assertTrue(lut[first:, 3].all() and not lut[:first, 3].any(), name)
            self.assertIn(name, placefile.NAMES)


class OnThePage(unittest.TestCase):
    def test_known_everywhere(self):
        read = lambda p: (ROOT / p).read_text(encoding="utf-8")
        fam = re.search(r"const PRODUCT_PALETTE = \{(.*?)\};", read("web/js/colors.js"), re.S)[1]
        for name in swaths.NAMES:
            self.assertIn(name, products.CODECS)
            self.assertIn(f"['{name}',", read("web/js/app.js"))
            self.assertIn(f"['{name}',", read("web/js/chase/minimap.js"))
            self.assertRegex(fam, rf"\b{name}: ")
            self.assertIn(name, read("arhtmodelviewer/server.py"))


if __name__ == "__main__":
    unittest.main()
