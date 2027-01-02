"""Several vortex cores in one tornado zoom: one on each tornado that is one on its own, merged when theirs merge."""
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np

try:
    import arhtmodelviewer  # noqa: F401 - first: it chooses the backend cupy is
    import cupy as cp
    from arhtmodelviewer import radar as rd, sim
except Exception:           # noqa: BLE001 - no CuPy
    rd = None


@unittest.skipIf(rd is None, "needs ArWen")
class SeveralCores(unittest.TestCase):
    """A real run's 111 m zoom with vortices painted into its winds."""
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        r = cls.r = sim.Simulation(dict(
            radars=[], grid="1km", seed=7, sounding=dict(analytic=dict(cape=2500)), storms=[dict(x=0, y=0, t0_min=0)],
            physics=dict(suite="", mp_physics=28), auto_storms=dict(on=False), auto_zoom=dict(on=False), refine=dict(ratio=1),
            domain=dict(mode="fixed", size_km=36, size_km_y=36, storm_patches=False)))
        r.run_dir = Path(cls.tmp.name)
        r.build()
        r.engine.step()
        z = cls.z = r.engine.tornado_box(1000.0, 0.0, 9, "high", snap_km=0)
        z.follow = lambda: None
        r.engine.step()
        st = z.finest().state
        cls.calm = [a.copy() for a in (st.u, st.v)]
        cls.notes = []
        r.engine.note = lambda kind, text: cls.notes.append(text)

    @classmethod
    def tearDownClass(cls):
        cls.r.engine = cls.z = None
        cls.tmp.cleanup()

    def setUp(self):
        self.t = 1000.0
        self.most(3)
        self.z.set_core(False)
        self.z.set_core(True, 50.0, 1.5)
        self.notes.clear()

    def most(self, n, anti=False):
        self.r.settings["auto_zoom"] = dict(self.r.settings["auto_zoom"], core_max=n, anti=anti)

    def paint(self, *vs):
        """Vortices (x, y m from the zoom's middle, m/s, radius m), and nothing else, in the zoom's finest grid."""
        p = self.z.finest()
        st, dx, nx, ny = p.state, float(p.env.grid.dx), p.rect.nx, p.rect.ny
        self.mid = mx, my = p.world_x0() + 0.5 * nx * dx, p.world_y0() + 0.5 * ny * dx

        def wind(ni, nj, oi, oj):
            X = p.world_x0() + (np.arange(ni) + oi) * dx - mx
            Y = (p.world_y0() + (np.arange(nj) + oj) * dx - my)[:, None]
            u = v = 0.0
            for x, y, vm, rm in vs:
                rr = np.hypot(X - x, Y - y) + 1e-6
                vt = vm * 1.3983 * (rm / rr) * (1.0 - np.exp(-1.2564 * (rr / rm) ** 2)) * np.exp(-(rr / 2500.0) ** 2)
                u, v = u - vt * (Y - y) / rr, v + vt * (X - x) / rr
            return u, v
        st.u[...], st.v[...] = self.calm
        st.u[:6] += cp.asarray(wind(nx + 1, ny, 0.0, 0.5)[0], st.u.dtype)
        st.v[:6] += cp.asarray(wind(nx, ny + 1, 0.5, 0.0)[1], st.v.dtype)

    def look(self, seconds=8.0):
        for _ in range(int(seconds / 0.5)):
            self.t += 0.5
            self.z._core_tick(self.t)
        for c in self.z.cores:                                       # (each where its nest is, and no nest without one)
            n = self.z._core_nest(c)
            if n is not None:
                d = n.patch.to_json()
                self.assertLess(math.hypot(0.5 * (d["x0"] + d["x1"]) - c.xy[0], 0.5 * (d["y0"] + d["y1"]) - c.xy[1]), 700.0)
        self.assertEqual(len(self.z.core.items), sum(self.z._core_nest(c) is not None for c in self.z.cores))
        self.assertEqual(len(self.z.core.pins), len(self.z.core.items))
        return sorted((round((c.xy[0] - self.mid[0]) / 1000.0, 1), round((c.xy[1] - self.mid[1]) / 1000.0, 1))
                      for c in self.z.cores if c.xy and self.z._core_nest(c) is not None)

    def near(self, got, want):
        self.assertEqual(len(got), len(want), (got, want, self.notes))
        for g, w in zip(got, sorted(want)):
            self.assertLess(math.hypot(g[0] - w[0], g[1] - w[1]), 0.35, (got, want))

    def test_one_each_up_to_the_most(self):
        vs = [(-2000.0, 0.0, 60.0, 250.0), (1500.0, 1500.0, 50.0, 250.0), (1000.0, -2000.0, 45.0, 250.0)]
        at = [(x / 1000.0, y / 1000.0) for x, y, *_ in vs]
        self.paint(*vs)
        self.most(1)
        self.assertEqual(len(self.look()), 1)
        self.most(2)
        self.assertEqual(len(self.look()), 2)
        self.most(3)
        self.near(self.look(), at)
        self.assertEqual(sum(q["placed"] for q in self.z._core_json()["each"]), 3)
        self.assertTrue(all(math.isfinite(float(n.patch.state.u.max())) for n in self.z.core.items))
        self.most(1)                                                 # fewer: the strongest stays
        self.assertEqual(len(self.look()), 1)

    def test_one_zooms_own_settings(self):
        """The zoom bar's controls: one zoom's spacing, box and number, kept from the auto zoom's."""
        r, z = self.r, self.z
        self.paint((-1800.0, 0.0, 60.0, 250.0), (1800.0, 0.0, 50.0, 250.0))
        self.most(1)
        r._handle("tornado_core", {"id": z.id, "max": 2})                  # (only how many: the core stays as it is)
        self.assertEqual((z._core_json()["max"], z.core_dx, z.core_km), (2, 50.0, 1.5))
        self.assertEqual(len(self.look()), 2)
        r._handle("tornado_core", {"id": z.id, "on": False})
        self.assertFalse(z._core_json()["on"])
        r._az_core(z, {"core": True, "core_dx": 30, "core_km": 1.0})
        self.assertIsNone(z.core)                                          # off by hand stays off
        r._handle("tornado_core", {"id": z.id, "on": True, "dx": 30, "km": 1.0})
        j = z._core_json()
        self.assertEqual((j["on"], j["ask_dx"], j["ask_km"], j["max"]), (True, 30.0, 1.0, 2))
        r._handle("auto_zoom", {"core_max": 1})                            # (unchanged: the zoom keeps its own)
        self.assertEqual(z.core_max, 2)
        r._handle("auto_zoom", {"core_max": 3})                            # every zoom's number changed
        self.assertEqual((z.core_max, z._core_json()["max"]), (None, 3))

    def test_only_what_is_a_tornado_itself(self):
        # weak spin elsewhere, though the strong one's wind is near; and one tornado's own flank
        self.paint((0.0, 0.0, 75.0, 400.0), (1300.0, 0.0, 9.0, 150.0))
        self.near(self.look(12), [(0.0, 0.0)])

    def test_one_that_ends_goes_alone(self):
        a, b = (-1800.0, 0.0, 60.0, 250.0), (1800.0, 0.0, 50.0, 250.0)
        self.paint(a, b)
        self.assertEqual(len(self.look()), 2)
        self.paint(b)                                                # (the first core's)
        self.near(self.look(50), [(1.8, 0.0)])
        self.paint(a, b)
        self.assertEqual(len(self.look()), 2)

    def test_merging_tornadoes_share_one(self):
        gap = 2400.0
        while gap >= 0.0:
            self.paint((-gap / 2, 0.0, 60.0, 250.0), (gap / 2, 0.0, 50.0, 250.0))
            got = self.look(3.5 if gap < 2400.0 else 8.0)
            if gap >= 1200.0:
                self.assertEqual(len(got), 2, (gap, self.notes))
            gap -= 100.0
        self.near(self.look(10), [(0.0, 0.0)])
        self.assertEqual(sum("taken off: its tornado merged" in q for q in self.notes), 1, self.notes)

    def off_centre(self):
        c = self.z.cores[0]
        d = self.z._core_nest(c).patch.to_json()
        return math.hypot(0.5 * (d["x0"] + d["x1"]) - c.xy[0], 0.5 * (d["y0"] + d["y1"]) - c.xy[1]), (d["x0"], d["y0"])

    def test_it_keeps_its_tornado_in_the_middle(self):
        self.most(1)
        self.paint((-1200.0, 0.0, 45.0, 300.0))
        self.look()
        still = self.off_centre()[1]
        self.look(20.0)
        self.assertEqual(self.off_centre()[1], still)                 # (a tornado that stays: so does the core)
        side, worst, places = self.z._core_side(), 0.0, {still}
        for k in range(1, 41):                                        # 25 m/s for 40 s
            self.paint((-1200.0 + 25.0 * k, 0.0, 45.0, 300.0))
            self.look(1.0)
            off, at = self.off_centre()
            worst = max(worst, off)
            places.add(at)
        self.assertLess(worst, 0.16 * side)
        self.assertLessEqual(len(places), 12)                         # (not at every look)

    def test_the_model_runs_with_them(self):
        e, z = self.r.engine, self.z
        self.paint((-1800.0, 0.0, 45.0, 400.0), (1800.0, 0.0, 45.0, 400.0))
        self.t = e.t
        self.assertEqual(len(self.look()), 2)
        z.core_next = z.core_look = e.t
        t0 = e.t
        for _ in range(3):
            e.step()
        self.assertGreater(e.t, t0)
        self.assertEqual(len(z.core.items), 2, self.notes)
        for n in z.core.items:
            self.assertGreater(float(n.patch.state.elapsed_seconds), t0)
            for a in (n.patch.state.u, n.patch.state.w, n.patch.state.thp):
                self.assertTrue(bool(cp.isfinite(a).all()))
            self.assertLess(float(abs(n.patch.state.u).max()), 120.0)

    def test_fewer_keeps_the_stronger_winds(self):
        """Two to one: the tornado with the stronger winds keeps its core, not a smaller one that spins tighter."""
        for first, big in ((1, 1), (-1, 1), (1, -1)):                # (which spin the zoom is on; the big one's)
            self.most(2, anti=True)
            self.z.set_core(False)
            self.z.spin = float(first)
            self.z.set_core(True, 50.0, 1.5)
            self.paint((-1800.0, 0.0, big * 60.0, 500.0), (1800.0, 0.0, -big * 45.0, 180.0))
            self.assertEqual(len(self.look()), 2, (first, big, self.notes))
            tight = {c.spin: c.zeta for c in self.z.cores}
            self.assertGreater(tight[-big], tight[big])
            self.most(1, anti=True)
            self.near(self.look(60), [(-1.8, 0.0)])                  # (and it stays there)
            self.assertEqual([c.spin for c in self.z.cores], [float(big)])
        self.z.spin = 1.0

    def test_the_other_spin_only_with_the_option(self):
        self.paint((-1800.0, 0.0, 60.0, 250.0), (1800.0, 0.0, -50.0, 250.0))
        self.assertEqual(len(self.look()), 1)
        self.most(3, anti=True)
        self.near(self.look(), [(-1.8, 0.0), (1.8, 0.0)])
        self.assertEqual(sorted(c.spin for c in self.z.cores), [-1.0, 1.0])
        self.most(3)
        self.near(self.look(), [(-1.8, 0.0)])


if __name__ == "__main__":
    unittest.main()
