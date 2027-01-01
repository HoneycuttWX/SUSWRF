"""Faults found by the code audits of 3.5.4.11: nests over water, edge tables after a change of the air, swaths after a
rollback, missing winds, incomplete HRRR hours, ERA5 far from the US, drylines after their tables end, setups and files
overwritten, and what other computers may ask of the server."""
import datetime as dt
import http.client
import inspect
import json
import math
import re
import tempfile
import threading
import time
import types
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import numpy as np

from arhtmodelviewer import chase, dryline, era5, hrrr, landscape, library, okubo, server, setups, sounding, synoptic
from arhtmodelviewer.geo import Lambert


class Nests(unittest.TestCase):
    def test_water_is_read_under_the_nest(self):
        from arhtmodelviewer.hurricane import Ocean
        asked = []
        run = types.SimpleNamespace(ground_xy=lambda r, **k: self.fail("the run's spacing used for a nest"))
        nest = types.SimpleNamespace(ground_xy=lambda r, **k: (np.full((2, 2), 5.0), np.full((2, 2), 7.0)))
        o = Ocean.__new__(Ocean)
        o.env = run
        o.sst_c = lambda X, Y: asked.append((X[0, 0], Y[0, 0])) or np.full(X.shape, 20.0)
        o.water = lambda X, Y: np.ones(X.shape, bool)
        p = types.SimpleNamespace(rect=types.SimpleNamespace(i0=0, j0=0, nx=2, ny=2), env=nest)
        sst, water = o.maps(p, 0.0)
        self.assertEqual(asked, [(5.0, 7.0)])
        self.assertAlmostEqual(float(sst[0, 0]), 293.15, places=3)

    def test_large_scale_air_on_a_nests_own_levels(self):
        z = np.arange(50.0, 6400.0, 100.0)
        am = synoptic.SynopticAirMass.__new__(synoptic.SynopticAirMass)
        am.env = types.SimpleNamespace(z_h=z)
        m = {"_3d": tuple(np.broadcast_to((z * s)[:, None, None], (len(z), 3, 4)) for s in (1, 2, 3, 4))}
        self.assertIs(am.fields_3d(m, z), m["_3d"])
        zn = np.linspace(10.0, 6300.0, 90)
        out = am.fields_3d(m, zn)
        self.assertEqual(out[0].shape, (90, 3, 4))
        want = np.clip(zn, z[0], z[-1])
        for a, s in zip(out, (1, 2, 3, 4)):
            np.testing.assert_allclose(a[:, 1, 2], want * s, rtol=1e-9)
        self.assertEqual(am.fields_3d({"_3d": tuple(a[:, 0, 0] for a in m["_3d"])}, zn)[0].shape, (90,))


class Edges(unittest.TestCase):
    def test_changed_air_gets_new_frames(self):
        from arhtmodelviewer.patch import Patch
        p = Patch.__new__(Patch)
        p.state = types.SimpleNamespace(_lbc_frames={"frames": "old"})
        p.cfg = p.rect = None
        p.env = types.SimpleNamespace(attach_boundaries=lambda st, *a, **k: st._lbc_frames)
        p.renew_boundaries(10.0)
        self.assertEqual(p.lbc_end, {"frames": "old"})             # an ordinary renewal keeps them
        p.renew_boundaries(10.0, changed=True)
        self.assertIsNone(p.lbc_end)

    def test_every_change_of_the_air_says_so(self):
        from arhtmodelviewer.engine import Engine
        src = Path(inspect.getsourcefile(Engine)).read_text(encoding="utf-8")
        calls = re.findall(r"renew_boundaries\(self\.t(.*?)\)", src)
        self.assertEqual(sorted(calls), ["", ", changed=True", ", changed=True", ", changed=True", ", changed=True"])


class SeaUnderZooms(unittest.TestCase):
    def test_fluxes_use_the_nests_own_lowest_layer(self):
        from arhtmodelviewer import hurricane
        from arhtmodelviewer.engine import Engine
        used = []
        e = Engine.__new__(Engine)
        oc = types.SimpleNamespace(maps=lambda p, t: (1, 1), u10={}, ambient=0.3)
        run, own = types.SimpleNamespace(ocean=oc, cd=1.0), types.SimpleNamespace(cd=2.0)
        e.__dict__.update(t=0.0, env=run)
        e._cd_map = lambda p: None
        e._surface_drag = lambda st, cd, dt=None, env=None: used.append(env)
        with patch.object(hurricane, "sea_surface", lambda env, st, dt, sst, w, land: used.extend((env, land)) or (1, 1)):
            e._sea_surface(None, types.SimpleNamespace(id=3, env=own), 1.0)
        self.assertEqual(used, [own, 2.0, own])


class Store(okubo.MinSwath):
    """MinSwath with numpy buffers put straight on the tiles."""

    def add(self, patch, edge=0, nests=()):
        self._put({"a": np.full((4, 4), patch, np.float32), "dx": 100.0, "i0": 0, "j0": 0})

    def flush(self):
        pass

    def low(self):
        s = self.snapshot()
        return float(s[100.0][(0, 0)][0, 0]) if s else math.inf


class Swaths(unittest.TestCase):
    def test_rolled_back_winds_are_dropped(self):
        for back in (597.0, 600.0):                     # blown up later, and in the first step after the checkpoint
            s = Store()
            s.step(597.0, [-1.0], (), None)
            s.sub_step(-2.0, (), None)
            s.step(600.0, [-1.0], (), None)
            s.sub_step(-9.0, (), 600.0)                 # the checkpoint was made before this nest step
            if back == 597.0:
                s.step(603.0, [-8.0], (), 600.0)
            s.step(600.0, [], (), 600.0)                # taken back to it
            self.assertEqual(s.low(), -2.0)

    def test_healthy_winds_stay(self):
        s = Store()
        s.step(597.0, [-1.0], (), None)
        s.sub_step(-3.0, (), 597.0)
        s.step(600.0, [-1.0], (), 597.0)
        s.step(603.0, [-1.0], (), 600.0)
        s.step(600.0, [], (), 600.0)
        self.assertEqual(s.low(), -3.0)


class Weather(unittest.TestCase):
    ROWS = [(1000, 100, 26, 20, 180, 20), (900, 1000, 20, 15, 999, 999), (800, 2000, 12, 5, 180, 20),
            (700, 3100, 4, -5, 180, 40), (500, 5800, -12, -25, 180, 40)]

    def test_missing_wind(self):
        text = "%RAW%\n" + "\n".join(", ".join(map(str, r)) for r in self.ROWS) + "\n%END%"
        for mark in ("999", "-9999", "9999", "-999"):
            s = sounding.parse_sharppy(text.replace("999, 999", f"{mark}, {mark}"))
            self.assertLess(float(np.hypot(s.u, s.v).max()), 21.0, mark)
            self.assertAlmostEqual(float(np.hypot(s.u, s.v)[1]), 20 * sounding.KT, places=3)

    def test_dryline_goes_on_after_its_tables(self):
        d = dryline.DrylineDay.__new__(dryline.DrylineDay)
        h = np.arange(0, dryline.HOURS * 3600 + 1, dryline.STEP) / 3600.0
        d.T = h
        one = 3000.0 * h + 40000.0 * np.sin(2 * np.pi * h / 24)
        d.pos = np.stack([one] * len(dryline.F_LEVELS))
        t = np.arange(38 * 3600.0, 90 * 3600.0, 60.0)
        x = np.array([d.advance(q) for q in t])
        self.assertLess(np.abs(np.diff(x)).max(), 400.0)
        np.testing.assert_allclose(x, 3000.0 * t / 3600 + 40000.0 * np.sin(2 * np.pi * t / 86400), atol=5.0)

    def test_incomplete_hrrr_hour(self):
        L = np.ones((len(hrrr.LVARS), len(hrrr.LEVELS), 3, 4), np.float32)
        S = np.ones((len(hrrr.SFC), 3, 4), np.float32)
        S[hrrr.SFC.index(("MAXUVV", "100-1000 mb above ground"))] = np.nan      # none at F00
        self.assertEqual(hrrr._missing(L, S), [])
        bad = L.copy()
        bad[1, 3] = np.nan
        self.assertEqual(len(hrrr._missing(bad, S)), 1)
        skipped = L.copy()
        skipped[:, 3] = np.nan                                  # (no field of that level: _build leaves it out)
        self.assertEqual(hrrr._missing(skipped, S), [])
        skipped[:, 3:9] = np.nan
        self.assertTrue(hrrr._missing(skipped, S))
        topless = L.copy()
        topless[:, -1] = np.nan
        self.assertTrue(hrrr._missing(topless, S))
        cycle = dt.datetime(2024, 5, 6, 12)
        with tempfile.TemporaryDirectory() as tmp, patch.object(hrrr, "HCACHE", Path(tmp)):
            f = Path(tmp) / f"{cycle:%Y%m%d%H}" / "f00.npz"
            f.parent.mkdir()
            np.savez(f, levels=bad, sfc=S, gk=np.array(["Nx"]), gv=np.array([4.0]))
            with patch.object(hrrr, "_get", side_effect=ConnectionError("asked again")), self.assertRaises(ConnectionError):
                hrrr.fetch_hour(cycle, 0)
            np.savez(f, levels=L, sfc=S, gk=np.array(["Nx"]), gv=np.array([4.0]))
            self.assertEqual(hrrr.fetch_hour(cycle, 0)["grid"], {"Nx": 4.0})


class Era5Far(unittest.TestCase):
    def world(self, lat, lon):
        asked = []

        def hour(valid, area, progress=None, local=False):
            asked.append(area)
            south, west, north, east = area
            la, lo = np.arange(south, north + .01, .25), np.arange(west, east + .01, .25)
            levels = np.ones((5, len(era5.LEVELS), 1, 1), np.float32) * np.ones((1, 1, len(la), len(lo)), np.float32)
            levels[0] = (np.linspace(0, 16000, len(era5.LEVELS))[:, None, None])
            levels[1], levels[2] = 260.0, 0.002
            sfc = np.ones((len(era5.SFC), len(la), len(lo)), np.float32)
            sfc[0], sfc[2], sfc[3], sfc[6] = 1e5, 290.0, 280.0, 101300.0
            sfc[1] = np.cos(np.radians(lo))[None, :]           # the longitude can be read back
            return {"levels": levels, "sfc": sfc, "grid": {"lat0": south, "lon0": (west + 180) % 360 - 180, "d": .25}}
        t = dt.datetime(2020, 5, 20, 18, tzinfo=dt.timezone.utc)
        with patch.object(era5, "fetch_hour", hour), patch.object(era5.Era5World, "_prefetch", lambda s: None):
            w = era5.Era5World(Lambert(lat, lon), t, {"hrrr": {"cycle": t.isoformat(), "hours": 2, "local": True}})
        return w, asked[0]

    def test_areas(self):
        for lat, lon in ((51.0, 10.0), (-27.5, 153.0), (-35.0, -64.0), (69.0, 20.0), (35.0, 139.7), (-18.0, 178.0)):
            w, (south, west, north, east) = self.world(lat, lon)
            self.assertTrue(-90 < south < north < 90 and -180 <= west < 180 and 0 < east - west < 360, (lat, lon))
            self.assertLessEqual(w.nx * w.ny, 202 * 202)
            self.assertTrue(w._inside[w.ny // 2, w.nx // 2])
            np.testing.assert_allclose(w._zs25, np.cos(np.radians(w.lon)), atol=2e-4)

    def test_us_as_before(self):
        w, area = self.world(35.2, -97.4)
        x0, x1, y0, y1 = synoptic.SynopticWorld._surface_box(w)
        self.assertEqual((w.x0, w.y0), (x0, y0))
        q4 = lambda v, up: (math.ceil(v * 4) if up else math.floor(v * 4)) / 4.0
        self.assertEqual(area, (q4(w.lat.min() - 1, False), q4(w.lon.min() - 1, False),
                                q4(w.lat.max() + 1, True), q4(w.lon.max() + 1, True)))


class Files(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def test_setups(self):
        with patch.object(setups, "SETUPS", self.dir):
            setups.save("May 3", {"grid": "a"})
            with self.assertRaises(FileExistsError) as e:
                setups.save("May:3", {"grid": "b"})
            self.assertEqual(e.exception.args[0], "May 3")
            self.assertEqual(setups.load("May 3")["settings"]["grid"], "a")
            setups.save("May:3", {"grid": "b"}, replace=True)
            self.assertEqual(setups.load("May 3")["settings"]["grid"], "b")
            with self.assertRaises(ValueError):
                setups.save("bad", {"radars": [1]})
            self.assertFalse((self.dir / "bad.json").exists())
            (self.dir / "old bad.json").write_text(json.dumps({"format": setups.FORMAT, "settings": {"radars": [1]}}))
            got = {e["name"]: e["summary"] for e in setups.entries()}
            self.assertEqual(set(got), {"May 3", "old bad"})
            self.assertIsNone(got["old bad"])

    def test_imports(self):
        text = "%RAW%\n" + "\n".join(", ".join(map(str, r)) for r in Weather.ROWS) + "\n%END%\n"
        lib = library.Library.__new__(library.Library)
        lib.lock, lib.entries, lib._cache = threading.RLock(), {}, {}
        lib.roots = lambda: [{"path": str(self.dir)}]
        lib._entry = lambda f, *a: {"path": str(f), "name": f.name, "fmt": "text"}
        with patch.object(library, "IMPORTED", self.dir):
            a = lib.import_file("sounding", "x.txt", text)["path"]
            self.assertEqual(lib.import_file("sounding", "x.txt", text)["path"], a)
            b = lib.import_file("sounding", "x.txt", text.replace("26", "27"))
            self.assertEqual(b["name"], "x (2).txt")
            self.assertEqual(Path(a).read_text(), text)
            self.assertEqual(lib.import_file("sounding", "x.txt", text.replace("26", "28"), replace=True)["path"], a)
            self.assertIn("28", Path(a).read_text())


class Access(unittest.TestCase):
    def setUp(self):
        self.far = "192.168.1.50"
        test = self

        class Far(server.Handler):
            def setup(self):
                super().setup()
                if test.far:
                    self.client_address = (test.far, self.client_address[1])

            def log_message(self, *a):
                pass
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Far)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def ask(self, path, body=b"{}", length=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.httpd.server_port, timeout=10)
        self.addCleanup(c.close)
        c.putrequest("POST", path)
        for k, v in {"Content-Length": str(len(body) if length is None else length), **(headers or {})}.items():
            c.putheader(k, v)
        c.endheaders()
        c.send(body)
        r = c.getresponse()
        return r.status, r.read()

    def test_no_memory_for_strangers(self):
        with patch.object(
                server.Handler, "_read", side_effect=AssertionError("read")):
            self.assertEqual(self.ask("/api/run/new", b"", 3 << 30)[0], 403)
            self.assertEqual(self.ask("/api/r/login", b"", 3 << 30)[0], 413)
            self.assertEqual(self.ask("/api/r/login", b"", "-5")[0], 400)
            self.assertEqual(self.ask("/api/r/login", b"", "abc")[0], 400)
        self.assertEqual(self.ask("/api/run/new", b'{"a": 1}')[0], 403)

    def test_a_refusal_says_whether_the_connection_goes_on(self):
        for path, size, closes in (("/api/run/new", 2, None), ("/api/run/new", 100000, "close"), ("/api/r/login", 2 << 20, "close")):
            c = http.client.HTTPConnection("127.0.0.1", self.httpd.server_port, timeout=10)
            self.addCleanup(c.close)
            c.putrequest("POST", path)
            c.putheader("Content-Length", str(size))
            c.endheaders()
            if closes is None:
                c.send(b"{}")
            r = c.getresponse()
            r.read()
            self.assertEqual(r.getheader("Connection"), closes, (path, size))

    def test_a_body_that_never_comes(self):
        with patch.object(server.Handler, "BODY_WAIT", 0.3):
            t0 = time.time()
            self.assertEqual(self.ask("/api/r/login", b"{", 500)[0], 408)
            self.assertLess(time.time() - t0, 5)

    def test_this_pc_still_posts(self):
        self.far = None
        code, out = self.ask("/api/sounding/parse", json.dumps({"text": "x" * 3_000_000}).encode())
        self.assertNotIn(code, (403, 408, 413))

    def test_phone_stops_only_the_run_it_shows(self):
        stopped = []
        sim = types.SimpleNamespace(run_id="B", stop=lambda: stopped.append(1), pause=lambda: stopped.append(2))
        with patch.object(server.APP, "sim", sim), patch.object(server.Handler, "_remote_role", lambda s: "control"):
            self.assertEqual(self.ask("/api/r/control", b'{"action": "stop", "run_id": "A"}')[0], 409)
            self.assertEqual(self.ask("/api/r/control", b'{"action": "stop"}')[0], 409)
            self.assertEqual(stopped, [])
            self.assertEqual(self.ask("/api/r/control", b'{"action": "pause", "run_id": "B"}')[0], 200)
            self.assertEqual(stopped, [2])

    def test_who_is_asking(self):
        h = server.Handler.__new__(server.Handler)
        h.headers = {"CF-Connecting-IP": "1.2.3.4"}
        h.client_address = ("192.168.1.50", 1)
        self.assertEqual(h._client_ip(), "192.168.1.50")
        h.client_address = ("127.0.0.1", 1)
        self.assertEqual(h._client_ip(), "1.2.3.4")

    def test_codes_from_many_addresses(self):
        with patch.dict(chase._HOST, {"on": True, "code": "123456"}), patch.dict(chase._FAILS, clear=True), \
                patch.object(chase.time, "sleep"):
            said = []
            for k in range(chase.FAILS_ALL + 20):
                try:
                    chase.join({"code": "0"}, f"10.0.0.{k}", False)
                except PermissionError as e:
                    said.append("too many" in str(e))
            self.assertEqual(sum(said), 20)
            for a in chase._FAILS:
                chase._FAILS[a] = [0.0]
            with self.assertRaisesRegex(PermissionError, "wrong join code"):
                chase.join({"code": "0"}, "10.9.9.9", False)
            self.assertEqual(list(chase._FAILS), ["10.9.9.9"])

    def test_huge_boxes(self):
        p = Lambert(35.0, -97.0)
        t0 = time.time()
        for ask in (lambda b: chase.buildings(p, b), lambda b: chase.fuel(p, b), lambda b: landscape.roads(p, b, False)):
            for box in ((-20000, -20000, 20000, 20000), (-1e300, 0, 1e300, 1), (float("nan"), 0, 1, 1)):
                with self.assertRaises(ValueError):
                    ask(box)
        self.assertLess(time.time() - t0, 0.5)


if __name__ == "__main__":
    unittest.main()
