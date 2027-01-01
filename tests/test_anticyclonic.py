"""Tornadoes spinning the other way (anticyclonic) on grids that resolve them: found, followed apart from the cyclonic
ones, in the EF swath and the survey -- and no auto zoom's business."""
import math
import unittest
from types import SimpleNamespace as N

import numpy as np

try:
    import arhtmodelviewer  # noqa: F401 - first: it chooses the backend cupy is
    import cupy as cp
    from arhtmodelviewer import radar as rd, sim, survey
    from arhtmodelviewer.efswath import EFSwath
except Exception:           # noqa: BLE001 - no CuPy
    rd = None

L = 12000.0                 # m, the grid's side


def winds(dx, vortices, wind=(8.0, 4.0)):
    """Cell-centred u, v with Rankine-like vortices (x, y, peak m/s, + anticlockwise, radius m)."""
    n = int(L / dx)
    g = (np.arange(n) + 0.5) * dx
    X, Y = np.meshgrid(g, g)
    u, v = np.full((n, n), wind[0]), np.full((n, n), wind[1])
    for x, y, vm, rm in vortices:
        r = np.hypot(X - x, Y - y) + 1e-6
        vt = vm * 2.0 * (r / rm) / (1.0 + (r / rm) ** 2) * np.exp(-(r / 2500.0) ** 2)
        u, v = u - vt * (Y - y) / r, v + vt * (X - x) / r
    return u, v


def found(dx, vortices, cyc=1.0, env=None):
    u, v = winds(dx, vortices)
    a = lambda q: cp.asarray(q, dtype=cp.float32)[None]
    f = N(dx=dx, x0=0.0, y0=0.0, nx=u.shape[1], ny=u.shape[0], cyc=cyc, uc=a(u), vc=a(v), vrot=None)
    return rd.find_tornadoes(f, env or N())


@unittest.skipIf(rd is None, "needs ArWen")
class Anticyclonic(unittest.TestCase):
    def test_found_on_the_fine_grids(self):
        for dx in (200.0, 100.0, 62.5):
            for spin in (1.0, -1.0):
                got = found(dx, [(6000.0, 6000.0, spin * 45.0, 300.0)])
                self.assertEqual([d["anti"] for d in got], [spin < 0], (dx, spin))
                self.assertLess(math.hypot(got[0]["x"] - 6000.0, got[0]["y"] - 6000.0), dx)
                self.assertGreater(got[0]["vrot"], 0.0)

    def test_the_same_tornado_mirrored(self):
        a = found(83.0, [(5000.0, 6000.0, 50.0, 250.0)], cyc=1.0)[0]
        b = found(83.0, [(5000.0, 6000.0, 50.0, 250.0)], cyc=-1.0)[0]           # (south: the other way is anticlockwise)
        self.assertFalse(a["anti"])
        self.assertTrue(b["anti"])
        self.assertEqual({k: v for k, v in a.items() if k != "anti"}, {k: v for k, v in b.items() if k != "anti"})

    def test_weak_or_coarse_is_none(self):
        self.assertEqual(found(100.0, [(6000.0, 6000.0, -12.0, 300.0)]), [])
        # a 500 m grid cannot tell one from a splitting storm's left half
        u, v = winds(500.0, [(6000.0, 6000.0, -60.0, 900.0)])
        f = N(dx=500.0, x0=0.0, y0=0.0, nx=u.shape[1], ny=u.shape[0], cyc=1.0, uc=cp.asarray(u, cp.float32)[None].repeat(3, 0),
              vc=cp.asarray(v, cp.float32)[None].repeat(3, 0), wc=cp.full((3,) + u.shape, 20.0, cp.float32), nz=3, vrot=None)
        self.assertEqual(rd.find_tornadoes(f, N(z_h=np.array([50.0, 500.0, 1200.0]))), [])

    def test_on_a_storms_250_m_nest(self):
        """A pair as in a run of the user's: the anticyclonic one is found before any zoom's box reaches it, also under a
        young storm, as is the cyclonic one: a grid of 300 m or finer goes by the vortex's own strength."""
        def on(dx, *vs):
            u, v = winds(dx, vs)
            lev = lambda q: cp.asarray(q, cp.float32)[None].repeat(3, 0)
            f = N(dx=dx, x0=0.0, y0=0.0, nx=u.shape[1], ny=u.shape[0], cyc=1.0, uc=lev(u), vc=lev(v), nz=3, vrot=None,
                  wc=cp.full((3,) + u.shape, 20.0, cp.float32))
            return rd.find_tornadoes(f, N(z_h=np.array([50.0, 500.0, 1200.0]), tornado_ok=lambda x, y: False))
        pair = (4000.0, 3500.0, 55.0, 400.0), (6000.0, 9000.0, -50.0, 400.0)
        got = on(250.0, *pair)
        self.assertEqual(sorted(d["anti"] for d in got), [False, True])
        for d in got:
            x, y = pair[d["anti"]][:2]
            self.assertLess(math.hypot(d["x"] - x, d["y"] - y), 250.0)
            self.assertGreaterEqual(d["wmax"], rd.EF_WIND[1])
        self.assertEqual(len(on(300.0, *pair)), 2)
        self.assertEqual(on(250.0, (6000.0, 6000.0, -14.0, 400.0)), [])
        self.assertEqual(on(500.0, pair[1]), [])

    def test_no_shear_line(self):
        # a gust front's sheet of anticyclonic shear (25 m/s across 200 m) turns nothing round
        for dx in (100.0, 250.0):
            n = int(12000.0 / dx)
            y = (np.arange(n) + 0.5) * dx
            u = np.repeat((12.5 * np.tanh((y - 6000.0) / 100.0) + 20.0)[:, None], n, 1)
            a = lambda q: cp.asarray(q, dtype=cp.float32)[None]
            f = N(dx=dx, x0=0.0, y0=0.0, nx=n, ny=n, cyc=1.0, uc=a(u), vc=a(0 * u), vrot=None)
            self.assertEqual(rd.find_vortex_tornadoes(f, N()), [], dx)

    def test_a_pair_stays_two(self):
        pair = [(5000.0, 6000.0, 75.0, 300.0), (6200.0, 6000.0, -35.0, 200.0)]
        got = rd._merge_tornadoes(found(62.5, pair))                 # (as build_fields puts the grids together: 2 km)
        by = {d["anti"]: d for d in got}
        self.assertEqual(len(got), 2)
        alone = found(62.5, pair[:1])[0]
        self.assertAlmostEqual(by[False]["wmax"], alone["wmax"], delta=12.0)       # (their winds add up between them)
        # the strong one's wind is not the weak one's rating
        self.assertLess(by[True]["wmax"], by[False]["wmax"] - 15.0)
        # crossing paths: each keeps its own number and spin
        k, ids = rd.TornadoTracker(), None
        for i in range(12):
            x = 200.0 * i
            k.update(30.0 * i, [dict(by[False], x=5000.0 + x, y=6000.0), dict(by[True], x=6200.0 - x, y=6000.0)])
            now = {c.anti: c.id for c in k.items}
            self.assertEqual(now, ids or now)
            ids = now
        self.assertEqual(len(k.items), 2)

    def run_of(self, spin):
        """A simulation's tornado book-keeping with one followed tornado."""
        s = sim.Simulation.__new__(sim.Simulation)
        s.settings = {}
        s.tornadoes, s.tor_paths, s._tor_radar = rd.TornadoTracker(), {}, {}
        for i in range(12):
            s.tornadoes.update(30.0 * i, [dict(x=1000.0 + 400.0 * i, y=0.0, s=0.4, ve=None, vrot=40.0, wmax=52.0, width=300.0,
                                               anti=spin < 0)])
            s._record_tornadoes(30.0 * i)
        s.engine = N(_zoom_search_patches=lambda: [], t=330.0)
        return s

    def test_track_and_survey(self):
        for spin, word in ((-1, "anticyclonic"), (1, "cyclonic")):
            tr = self.run_of(spin).tornado_tracks()
            self.assertEqual([t["anti"] for t in tr], [spin < 0])
            sv = survey.Survey(dict(run_id="r", status="stopped", proj=dict(lat0=35.2, lon0=-97.4),
                                    settings=dict(start_time="1999-05-03T22:00:00Z"), tornado_tracks=tr))
            self.assertEqual((sv.rows[0]["spin"], sv.rows[0]["ef"]), (word, 2))
            self.assertEqual("(1 anticyclonic)" in sv.summary(), spin < 0)
            self.assertEqual("anticyclonic" in sv.markdown(), spin < 0)
            self.assertIn(f"<td>{word}</td>", sv.kml())
            self.assertIn("," + word, sv.csv())
            old = {k: v for k, v in tr[0].items() if k != "anti"}              # a run saved before
            sv.state["tornado_tracks"] = [old]
            self.assertEqual(sv._rows()[0]["spin"], "cyclonic")

    def test_auto_zooms_leave_it(self):
        for spin in (-1, 1):
            s = self.run_of(spin)
            c = s.tornadoes.items[0]
            z = N(x=c.x, y=c.y, track=[], found=None)
            s._own_tornado = lambda z, t: None
            for on in (False, True):                               # (the zooms' option)
                s.settings = dict(auto_zoom=dict(anti=on))
                z._tor_t = None
                self.assertEqual(s._zoom_tornado(z, 330.0)[0], spin > 0 or on)
                self.assertEqual(len(s._az_vortices(None, z)), int(spin > 0 or on))
                self.assertEqual(s._zoom_tornadoes(), [(c.x, c.y, spin < 0)] if on else None)
                self.assertEqual(s._tornado_near(c.x, c.y), spin > 0)
            s.settings = {}                                        # (a run set up before the option)
            self.assertFalse(s._zoom_anti())

    def test_ef_swath(self):
        dx = 62.5
        u, v = winds(dx, [(6000.0, 6000.0, -60.0, 250.0)])
        n = u.shape[0]
        uf, vf = np.pad(u, ((0, 0), (0, 1)), "edge"), np.pad(v, ((0, 1), (0, 0)), "edge")
        p = N(id=1, rect=N(i0=0, j0=0, nx=n, ny=n), world_x0=lambda: 0.0, world_y0=lambda: 0.0,
              env=N(grid=N(dx=dx, dy=dx), motion=(0.0, 0.0), terrain=None),
              state=N(u=cp.asarray(uf, cp.float32)[None], v=cp.asarray(vf, cp.float32)[None], w=cp.zeros((2, n, n), cp.float32)))
        e = EFSwath()
        e.step([p], [(d["x"], d["y"]) for d in found(dx, [(6000.0, 6000.0, -60.0, 250.0)])])
        e.flush()
        self.assertGreater(max(int(a.max()) for _, a in e.composite()), 49 * 2)           # EF2 or more


@unittest.skipIf(rd is None, "needs ArWen")
class RealGrid(unittest.TestCase):
    """A run with an 83 m zoom, a vortex turned the other way put into its winds: found by the radar's own look at the
    grids, in the EF swath, and followed by the zoom only with the option on."""
    def test_zoom_and_swath(self):
        import tempfile
        from pathlib import Path
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        r = sim.Simulation(dict(radars=[], grid="1km", seed=7, sounding=dict(analytic=dict(cape=2500)),
                                storms=[dict(x=0, y=0, t0_min=0)], physics=dict(suite="", mp_physics=28),
                                domain=dict(mode="fixed", size_km=36, size_km_y=36, storm_patches=False),
                                auto_storms=dict(on=False), auto_zoom=dict(on=False), refine=dict(ratio=1)))
        r.run_dir = Path(tmp.name)
        r.build()
        self.addCleanup(lambda: setattr(r, "engine", None))
        e = r.engine
        e.step()
        z = e.tornado_box(1000.0, 0.0, 8, "high", snap_km=0)
        e.step()
        p = z.finest()
        self.assertLessEqual(p.env.grid.dx, 200.0)
        dx, st = float(p.env.grid.dx), p.state
        cx, cy = p.world_x0() + 0.5 * p.rect.nx * dx + 900.0, p.world_y0() + 0.5 * p.rect.ny * dx

        def swirl(ni, nj, oi, oj):
            X = p.world_x0() + (np.arange(ni) + oi) * dx - cx
            Y = p.world_y0() + ((np.arange(nj) + oj) * dx - cy)[:, None]
            rr = np.hypot(X, Y) + 1e-6
            vt = -55.0 * 2.0 * (rr / 300.0) / (1.0 + (rr / 300.0) ** 2) * np.exp(-(rr / 1500.0) ** 2)
            return -vt * Y / rr, vt * X / rr
        ny, nx = p.rect.ny, p.rect.nx
        st.u[:6] += cp.asarray(swirl(nx + 1, ny, 0.0, 0.5)[0], st.u.dtype)
        st.v[:6] += cp.asarray(swirl(nx, ny + 1, 0.5, 0.0)[1], st.v.dtype)
        nests = e.nest_patches()
        def seen():
            got = rd.TornadoTracker()
            rd.build_fields(e.patches, r.env, got, nests=nests, holes=e.nests.holes())
            return [c.anti for c in got.items if c.found]
        self.assertEqual(seen(), [True])        # inside the storm start's push: counted ...
        r._handle("push_tornadoes", {"on": False})
        self.assertTrue(r.env.tornado_forced(cx, cy))
        self.assertEqual(seen(), [])                                 # ... unless that is switched off
        r._handle("push_tornadoes", {"on": True})
        self.assertTrue(e.starts and e.starts[0].t1 > e.t)           # (still pushing at all the looks below)
        for k in range(8):
            r.env.clock = e.t + 30.0 * k
            rd.build_fields(e.patches, r.env, r.tornadoes, nests=nests, holes=e.nests.holes())
        got = [c for c in r.tornadoes.items if c.found]
        self.assertEqual([c.anti for c in got], [True])
        self.assertLess(math.hypot(got[0].x - cx, got[0].y - cy), 2 * dx)
        r.tornadoes.t = None
        r._ef_step()
        r.efswath.flush()
        self.assertGreater(max(int(a.max()) for _, a in r.efswath.composite()), 49 * 2)
        # the zoom: on it only with the option
        z.follow()
        self.assertEqual(z.spin, 1.0)
        r.settings["auto_zoom"] = dict(r.settings["auto_zoom"], anti=True)
        z.follow()
        self.assertEqual(z.spin, -1.0)
        self.assertLess(math.hypot(z.x - cx, z.y - cy), 3 * dx)
        self.assertGreater(z.track[-1][4], 0.0)
        aim = e.tornado_aim(cx + 400.0, cy, 3.0)
        self.assertTrue(aim.get("anti"))
        z.recentre(cx, cy)                                          # (the auto zoom's way onto it)
        self.assertEqual(z.spin, -1.0)
        # a cyclonic tornado beside it keeps a zoom that is on it
        z.spin, both = 1.0, r.tornadoes.items + [rd.Tornado(cx - 1500.0, cy, seen=999.0)]
        r.tornadoes.items = both
        z.follow()
        self.assertEqual(z.spin, 1.0)
        # switched off: back to cyclonic rotation at the next look
        r.settings["auto_zoom"] = dict(r.settings["auto_zoom"], anti=False)
        z.follow()
        self.assertEqual(z.spin, 1.0)
        self.assertNotIn("anti", e.tornado_aim(cx + 400.0, cy, 3.0))


class PairInAPush(unittest.TestCase):
    """A cyclonic tornado with the zoom on it and an anticyclonic one 6 km off, just outside the zoom's box, while the
    storm start still pushes (the radar counts no tornado there): zooms go onto it all the same, with the option on."""
    def setUp(self):
        import tempfile
        from pathlib import Path
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        r = self.r = sim.Simulation(dict(
            radars=[], grid="250m", seed=7, sounding=dict(analytic=dict(cape=2500)), storms=[dict(x=0, y=0, t0_min=0)],
            physics=dict(suite="", mp_physics=28), domain=dict(mode="fixed", size_km=24, size_km_y=24, storm_patches=False),
            auto_storms=dict(on=False), auto_zoom=dict(on=False), refine=dict(ratio=1)))
        r.run_dir = Path(tmp.name)
        r.build()
        self.addCleanup(lambda: setattr(r, "engine", None))
        e = self.e = r.engine
        e.step()
        self.cyc, self.anti = (0.0, -3000.0), (-2000.0, 2700.0)
        self.z = e.tornado_box(*self.cyc, 8, "high", snap_km=0)
        e.step()
        self.paint()
        r.settings["engine"] = dict(r.settings.get("engine") or {}, push_tornadoes=False)   # (none on the radar's list)
        self.assertTrue(r.env.tornado_forced(*self.anti))
        self.option(True)

    def option(self, on):
        self.r.settings["auto_zoom"] = dict(self.r.settings["auto_zoom"], anti=on)

    def paint(self, anti=55.0):
        for p in self.e._zoom_search_patches():
            st, dx = p.state, float(p.env.grid.dx)
            nx, ny = p.rect.nx, p.rect.ny

            def wind(ni, nj, oi, oj):
                u = v = 0.0
                for (x, y), vm in ((self.cyc, 55.0), (self.anti, -anti)):
                    X = p.world_x0() + (np.arange(ni) + oi) * dx - x
                    Y = (p.world_y0() + (np.arange(nj) + oj) * dx - y)[:, None]
                    rr = np.hypot(X, Y) + 1e-6
                    vt = vm * 2.0 * (rr / 300.0) / (1.0 + (rr / 300.0) ** 2) * np.exp(-(rr / 1500.0) ** 2)
                    u, v = u - vt * Y / rr, v + vt * X / rr
                return u, v
            st.u[:6] = cp.asarray(wind(nx + 1, ny, 0.0, 0.5)[0], st.u.dtype)
            st.v[:6] = cp.asarray(wind(nx, ny + 1, 0.5, 0.0)[1], st.v.dtype)

    def near(self, p, q, m=300.0):
        self.assertLess(math.hypot(p[0] - q[0], p[1] - q[1]), m, (p, q))

    def test_put_on_by_hand(self):
        e, at = self.e, lambda a: (a["x"], a["y"])
        for dx, dy in ((0, 0), (600, 400), (-900, 0), (0, -1500)):       # (the last: inside the zoom's box)
            a = e.tornado_aim(self.anti[0] + dx, self.anti[1] + dy, 12.0)
            self.assertTrue(a.get("anti"), (dx, dy, a))
            self.near(at(a), self.anti)
        a = e.tornado_aim(self.cyc[0] + 500.0, self.cyc[1] + 500.0, 12.0)
        self.assertNotIn("anti", a)
        self.near(at(a), self.cyc)
        z = e.tornado_box(self.anti[0] + 500.0, self.anti[1], 4, "high", snap_km=12.0, add=True)
        self.assertEqual(z.spin, -1.0)
        self.near((z.x, z.y), self.anti)
        e.tornado_clear(z.id)
        a = e.tornado_aim(*self.anti, 12.0)                               # (as the page sends it: where it was shown)
        z = e.tornado_box(a["x"], a["y"], 4, "high", snap_km=0.0, add=True)
        self.assertEqual(z.spin, -1.0)
        e.tornado_clear(z.id)
        self.z.move_to(self.anti[0] + 800.0, self.anti[1], 3.0)            # the running one dragged there, and back
        self.assertEqual(self.z.spin, -1.0)
        self.near((self.z.x, self.z.y), self.anti)
        self.z.move_to(*self.cyc, 3.0)
        self.assertEqual(self.z.spin, 1.0)
        self.option(False)
        a = e.tornado_aim(*self.anti, 12.0)
        self.assertNotIn("anti", a)
        self.near(at(a), self.cyc)

    def looks(self):
        r, e = self.r, self.e
        self.z.follow()
        r._az_zooms = {self.z.id: {"storm": 1, "born": e.t, "alive": e.t, "seen": e.t}}
        st = {"storm": 1, "x": 0.0, "y": 0.0, "rx": self.cyc[0], "ry": self.cyc[1], "vrot": 25.0, "vx": 0.0, "vy": 0.0}
        notes = []
        e.note, t0 = (lambda kind, text: notes.append(text)), e.t
        for k in range(3):
            e.t = t0 + 60.0 * k
            self.assertTrue(k or not r._az_vortices(st, self.z, start=True)[1:])   # (not at its first look)
            r._az_twins([st], e.t, r.settings["auto_zoom"])
        e.t = t0
        return notes

    def test_the_auto_zoom_takes_it_in(self):
        notes = self.looks()
        held = self.z.twin is not None and self.r._az_in_box(self.z, *self.anti) and self.r._az_in_box(self.z, *self.cyc)
        comp = [z for z in self.e.zooms if z is not self.z and z.spin < 0 and math.hypot(z.x - self.anti[0], z.y - self.anti[1]) < 400.0]
        self.assertTrue(held or comp, notes)

    def test_the_auto_zoom_leaves_it(self):
        self.option(False)
        self.looks()
        self.assertEqual((len(self.e.zooms), getattr(self.z, "twin", None)), (1, None))
        self.option(True)
        self.paint(anti=12.0)                                            # (a gust front's spin)
        self.looks()
        self.assertEqual((len(self.e.zooms), getattr(self.z, "twin", None)), (1, None))


if __name__ == "__main__":
    unittest.main()
