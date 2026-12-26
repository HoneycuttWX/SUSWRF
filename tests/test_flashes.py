"""The shared lightning (flashes.py): the same flashes for every page, at the model's rate, from maps of the anvil.
python -m tests.test_flashes --real RUN_DIR ...  times it on recorded runs (read only)."""
import json, math, sys, time, unittest
import numpy as np
from arhtmodelviewer import flashes as fl

BOX = (-80., -80., 80., 80.)


def anvil():
    """A tower 10 km across at 0, 0 (cloud from 1 to 13 km) under an anvil from 9 to 13 km reaching 60 km to +x."""
    n, dx, zh = 200, 1000., np.arange(250., 18000., 500.)
    y, x = np.mgrid[0:n, 0:n] * dx - 1e5 + dx / 2
    z = zh[:, None, None]
    c = ((np.hypot(x, y) < 5000)[None] & (z > 1000) & (z < 13000)) | (((x > 0) & (x < 60000) & (abs(y) < 20000))[None] & (z > 9000) & (z < 13000))
    return np.where(c, 90, 0).astype(np.uint8), zh, -1e5, -1e5, dx


def source(rate=2.0, n=40):
    c = np.zeros((n, 5)); r = np.random.default_rng(1)
    c[:, 0:2] = r.uniform(-4, 4, (n, 2)); c[:, 2] = rate / n; c[:, 3] = 7000; c[:, 4] = 13000
    s = dict(t=0.0, cells=c, sky=[fl.sky(*anvil())])
    return lambda: s


class Flashes(unittest.TestCase):
    def test_sky(self):
        k = fl._Sky([fl.sky(*anvil())])
        self.assertIsNone(k.base(0, 0)); self.assertIsNone(k.base(-30000, 0)); self.assertIsNone(k.base(9e6, 0))
        self.assertAlmostEqual(k.base(30000, 0), 9250, delta=1)
        self.assertTrue(k.clear(30000, 0, 5000)); self.assertFalse(k.clear(30000, 0, 11000)); self.assertFalse(k.clear(0, 0, 5000))

    def test_same_for_all(self):
        f, src, a, b = fl.Feed(3), source(), {}, {}
        for i in range(200):                       # two pages, 10 km apart, each asking every 2 s at its own moment
            for got, now, box in ((a, 100 + 2 * i, BOX), (b, 101.1 + 2 * i, tuple(v + 10 for v in BOX))):
                d = json.loads(json.dumps(f.poll(('r',), now, src, box)))
                for e in d['flashes']:
                    if e[0] in got: self.assertEqual(got[e[0]], e)
                    elif now > 105: self.assertGreater(e[1] - now, 1.5, 'told too late')
                    got[e[0]] = e
        both = [k for k in a if k in b]
        self.assertGreater(len(both), 1000)
        self.assertGreater(len(both) / len(a), .98)
        for k in both: self.assertEqual(a[k], b[k])
        self.assertEqual(sum(x[1] > y[1] for x, y in zip(list(a.values()), list(a.values())[1:])), 0)

    def test_rate_and_kinds(self):
        f, src, ev = fl.Feed(5), source(1.5), {}
        for i in range(1500):
            for e in f.poll(1, 10 + 2 * i, src, BOX)['flashes']: ev[e[0]] = e
        E = list(ev.values()); std = [e for e in E if e[7] < 1]
        self.assertAlmostEqual(len(std) / 3000, 1.5, delta=.12)
        self.assertAlmostEqual(np.mean([e[6] for e in E]), .25, delta=.02)
        cr = [e for e in E if e[10] and e[10]['crawl']]; bo = [e for e in E if e[10] and not e[10]['crawl']]
        self.assertGreater(len(cr), 100); self.assertGreater(len(bo), 500)
        for e in cr: self.assertLess(sum(1 for o in cr if 0 <= e[1] - o[1] < fl.CRAWL_S), fl.CRAWL_N + 1)
        for e in cr + bo:
            self.assertLessEqual(sum(len(p['p']) for p in e[10]['paths']), 700)
            for p in e[10]['paths']:
                self.assertEqual(len(p['p']), len(p['t'])); self.assertEqual(p['t'], sorted(p['t']))
        z = [q[2] for e in cr for p in e[10]['paths'] for q in p['p']]
        self.assertTrue(8700 < min(z) and max(z) < 9700, (min(z), max(z)))

    def test_moves(self):
        f, src = fl.Feed(1), source()
        a = f.poll(('r', 0), 50, src, BOX); b = f.poll(('r', 1), 51, src, BOX)
        self.assertNotEqual(a['ep'], b['ep']); self.assertFalse({e[0] for e in a['flashes']} & {e[0] for e in b['flashes']})
        c = f.poll(('r', 1), 5000, src, BOX)       # (nobody asked for long: no backlog)
        self.assertTrue(c['flashes'] and all(4999 < e[1] < 5010 for e in c['flashes']))

    def test_none(self):
        e = dict(t=1.0, cells=np.zeros((0, 5)), sky=[])
        self.assertEqual(fl.Feed().poll(1, 1, lambda: e, BOX)['flashes'], [])
        far = fl.Feed(1).poll(1, 1, source(5), (500., 500., 660., 660.))
        self.assertEqual((far['flashes'], far['total']), ([], 0.0))


if __name__ == '__main__':
    if '--real' in sys.argv:
        from arhtmodelviewer.chaserec import Replay
        for d in sys.argv[sys.argv.index('--real') + 1:]:
            r = Replay(d)
            for u in (.4, .95):
                r.control(paused=True, seek=r.t0 + u * (r.t1 - r.t0))
                w = time.perf_counter(); s = r.flash_source(); a = time.perf_counter() - w
                f = fl.Feed(1); c = s['cells']; m = c[:, :2].mean(axis=0) if len(c) else (0, 0)
                box = (m[0] - 80, m[1] - 80, m[0] + 80, m[1] + 80); n = k = b = 0; w = time.perf_counter()
                for i in range(30):
                    g = f.poll(1, 10 + 2 * i, lambda: s, box); n = f.n; b = max(b, len(json.dumps(g)))
                    k += sum(1 for e in g['flashes'] if e[10])
                print(f"{r.id} t={r.now():.0f}: {len(c)} columns, {c[:, 2].sum():.3f} flashes/s, source {a*1e3:.0f} ms, poll {(time.perf_counter()-w)/30*1e3:.2f} ms, {n} flashes a minute, {k} channels sent, answer at most {b/1024:.0f} KB")
    else:
        unittest.main()
