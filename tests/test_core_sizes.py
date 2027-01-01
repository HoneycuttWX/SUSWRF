"""The vortex core's spacings: the page's choices, what each gives inside a zoom, and one too coarse for its zoom."""
import json
import re
import shutil
import subprocess
import unittest
import unittest.mock
from pathlib import Path
from types import SimpleNamespace as N

from arhtmodelviewer import tornado

ROOT = Path(__file__).resolve().parents[1]
FINE = [125.0, 1000 / 9, 100.0, 1000 / 12, 1000 / 15, 62.5, 1000 / 18, 1000 / 27, 10.0]
read = lambda p: (ROOT / p).read_text(encoding="utf-8")


def asks():
    sel = re.search(r'<select id="tornadoCore".*?</select>', read("web/index.html"), re.S)[0]
    return [int(v) for v in re.findall(r'<option value="(\d+)"', sel)]


def zoom(fine, core=None):
    z = tornado.TornadoZoom.__new__(tornado.TornadoZoom)
    z.log = []
    z.eng = N(note=lambda kind, text: z.log.append(text), env=N(grid=N(ztop=20000.0, dz_top=500.0)))
    z.core, z.core_on, z.core_dx, z.core_km = core, core is not None, 20.0, 0.8
    z.size_km, z.out = 6.0, 2.0
    z.chain = [N(env=N(grid=N(dx=fine)), inner=core)]
    z._fit_memory = lambda have, r, d, v, size: size
    if core is not None:
        core.parent = z.chain[0]
    return z


class CoreSizes(unittest.TestCase):
    def test_the_choices(self):
        self.assertEqual(asks(), [10, 15, 20, 25, 30, 40])

    def test_what_each_gives(self):
        got = lambda fine: [fine / r if (r := tornado.core_ratio(fine, a)) else None for a in asks()]
        r1 = lambda v: [x and round(x, 1) for x in v]
        self.assertEqual(r1(got(62.5)), [10.4, 15.6, 20.8, 20.8, 31.2, 31.2])
        self.assertEqual(r1(got(1000 / 12)), [10.4, 13.9, 20.8, 27.8, 27.8, 41.7])
        self.assertEqual(r1(got(1000 / 27)), [9.3, 12.3, 18.5, None, None, None])
        for fine in FINE:                                        # 10 and 20 m as they were
            for a in (10, 20):
                if fine >= 1.5 * a and fine / a % 1 != 0.5:           # (halfway: either)
                    self.assertEqual(tornado.core_ratio(fine, a), max(2, int(round(fine / a))), (fine, a))

    @unittest.skipUnless(shutil.which("node"), "needs node")
    def test_the_page_says_the_same(self):
        js = re.search(r"function coreSpacing\(.*?\n}\n", read("web/js/app.js").replace("\r\n", "\n"), re.S)[0]
        out = subprocess.run(["node", "-e", js + f"console.log(JSON.stringify({json.dumps(FINE)}.map(f => {asks()}.map(a => coreSpacing(f, a)))))"],
                             capture_output=True, text=True, check=True).stdout
        for fine, row in zip(FINE, json.loads(out)):
            for a, d in zip(asks(), row):
                r = tornado.core_ratio(fine, a)
                self.assertEqual(d is None, r is None, (fine, a))
                if r:
                    self.assertAlmostEqual(d, fine / r, places=6)

    def test_each_is_built(self):
        from arhtmodelviewer import nest
        for a in asks():
            z = zoom(62.5)
            with unittest.mock.patch.object(nest, "Nests", lambda eng, r, size, n, parent, vertical: N(ratio=r, size_km=size, vertical=vertical)):
                z.set_core(True, a, 1.5)
            self.assertEqual((z.core_dx, z.core.ratio, z.core.size_km), (a, tornado.core_ratio(62.5, a), 1.5))

    def test_too_coarse_keeps_the_running_core(self):
        core = N(clear=lambda why: self.fail("taken off"))
        z = zoom(1000 / 27, core)
        with self.assertRaisesRegex(ValueError, "finer core"):
            z.set_core(True, 40.0, 0.8)
        self.assertEqual((z.core, z.core_dx, z.core_on), (core, 20.0, True))

    def test_too_coarse_keeps_another_zooms_core(self):
        from arhtmodelviewer import sim
        core = N(clear=lambda why: self.fail("taken off"))
        one, two = zoom(62.5, core), zoom(1000 / 27)
        one.id, two.id = 1, 2
        s = sim.Simulation.__new__(sim.Simulation)
        s.engine = N(zooms=[one, two])
        with self.assertRaisesRegex(ValueError, "finer core"):
            s._handle("tornado_core", {"id": 2, "on": True, "dx": 40})
        self.assertIs(one.core, core)

    def _asked(self, zooms, **kw):
        from arhtmodelviewer import nest, sim
        s = sim.Simulation.__new__(sim.Simulation)
        notes = []
        s.engine = N(zooms=zooms, note=lambda kind, text: notes.append(text))
        for i, z in enumerate(zooms, 1):
            z.id = i
        with unittest.mock.patch.object(nest, "Nests", lambda eng, r, size, n, parent, vertical: N(
                ratio=r, size_km=size, vertical=vertical, parent=parent, pins={}, clear=lambda why: None)):
            s._handle("tornado_core", kw)
        return notes

    def test_every_zoom_has_its_own(self):
        zs = [zoom(62.5), zoom(62.5), zoom(1000 / 27)]
        notes = self._asked(zs, on=True, dx=30)
        self.assertEqual([z.core is not None for z in zs], [True, True, False])     # (30 m: too coarse for 37 m)
        self.assertIsNot(zs[0].core, zs[1].core)
        self.assertTrue(len(notes) == 1 and "#3" in notes[0], notes)
        self._asked(zs, on=False, id=1)
        self.assertEqual([z.core is not None for z in zs], [False, True, False])
        self._asked(zs, on=False)
        self.assertEqual([z.core for z in zs], [None] * 3)

    def test_an_auto_zoom_gets_it_once_built_up(self):
        from arhtmodelviewer import sim
        s = sim.Simulation.__new__(sim.Simulation)
        s.engine = N(note=lambda *a: None)
        asked = []
        z = N(id=1, core=None, set_core=lambda *a: asked.append(a))
        s._az_core(z, {"core": False})
        s._az_core(z, {"core": True, "core_dx": 30, "core_km": 1})
        z.core = object()
        s._az_core(z, {"core": True, "core_dx": 30, "core_km": 1})
        self.assertEqual(asked, [(True, 30, 1)])


if __name__ == "__main__":
    unittest.main()
