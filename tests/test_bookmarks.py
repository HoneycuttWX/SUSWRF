"""Chase replay bookmarks (chaserec.tornado_marks, Replay.marks, GET /api/replay?marks=1).  Synthetic recordings;
python -m tests.test_bookmarks --real DIR ...  lists what real run folders hold (read only) and how long it took."""
import http.client, json, math, sys, tempfile, threading, time, unittest
from pathlib import Path
import numpy as np
from arhtmodelviewer import chaserec as cr

NAN = float('nan')


def pts(t0, winds, every=20, ef=None):
    return [[t0 + every * i, 0.0, 0.0, ef if ef is not None else 1, w, 20.0, None, 100.0, None, 0] for i, w in enumerate(winds)]


def brief(ev):
    return [(e['k'], e['t'], e['n']) for e in ev]


def record(run, snaps, fine=()):
    """A run folder with s*.npz of {t: (tracks or None, targets)} and f*.npz of {t: targets}: the JSON parts alone."""
    f = run / 'chase'
    f.mkdir(parents=True)
    (f / 'meta.json').write_text(json.dumps(dict(proj=dict(lat0=35.2, lon0=-97.6, truelat1=30.2, truelat2=40.2), start_ms=0, every=20)))
    js = lambda ids: cr._js(dict(tornadoes=[dict(id=i, x=0, y=0, wind=None) for i in ids]))
    for t, (tracks, ids) in snaps.items():
        d = dict(t=np.array([t]), targets=js(ids), grid=np.zeros(9))
        if tracks is not None: d['state'] = cr._js(dict(tornado_tracks=tracks))
        np.savez_compressed(f / f's{round(t * 10):08d}.npz', **d)
    for t, ids in dict(fine).items():
        np.savez_compressed(f / f'f{round(t * 10):08d}.npz', t=np.array([t]), targets=js(ids))
    return run


def wait(rp):
    end = time.monotonic() + 20
    while not rp.marks()['v']:
        assert time.monotonic() < end, 'the scan never finished'
        time.sleep(.01)
    return rp.marks()


class Marks(unittest.TestCase):
    def go(self, tracks, seen=None, t0=0, t1=1000):
        ev = cr.tornado_marks(tracks, seen or {}, t0, t1)
        json.dumps(ev, allow_nan=False)
        self.assertEqual([e['t'] for e in ev], sorted(e['t'] for e in ev))
        return ev

    def test_none(self):
        for tr in ([], None, [None, 3, {}, dict(id=1, pts=None), dict(id=2, pts=[]), dict(id=3, pts=[None, [], ['x']])]):
            self.assertEqual(self.go(tr), [])

    def test_several(self):
        ev = self.go([dict(id=9, active=False, pts=pts(300, [30, 50, 44], ef=2)), dict(id=4, active=True, pts=pts(100, [31, 40, 35, 33]))])
        self.assertEqual(brief(ev), [('down', 100, 1), ('peak', 120, 1), ('down', 300, 2), ('peak', 320, 2), ('end', 340, 2)])
        self.assertTrue(ev[1]['open'])                       # on the ground at the end: no end, its peak only so far
        self.assertNotIn('open', ev[3])
        self.assertEqual((ev[3]['ef'], ev[3]['wind']), (2, 50.0))

    def test_unknown_end(self):
        tr = dict(id=1, pts=pts(100, [30, 40]))              # no "active": nobody knows
        self.assertEqual([e['k'] for e in self.go([tr])], ['down', 'peak'])

    def test_bad_fields(self):
        p = pts(100, [30, NAN, None, 45, math.inf])
        p[3][3] = NAN
        p += [[NAN, 0, 0, 1, 99], [200], None, 'x', [220, 0, 0, None, None]]
        ev = self.go([dict(id=1, active=False, pts=p)])
        self.assertEqual(brief(ev), [('down', 100, 1), ('peak', 160, 1), ('end', 220, 1)])
        ev = self.go([dict(id=1, active=False, pts=[[50], [70]])])         # times only
        self.assertEqual([(e['k'], e['ef'], e['wind']) for e in ev], [('down', None, None), ('end', None, None)])

    def test_one_point(self):
        self.assertEqual(brief(self.go([dict(id=1, active=False, pts=pts(100, [30]))])), [('down', 100, 1), ('peak', 100, 1), ('end', 100, 1)])

    def test_down_again(self):
        ev = self.go([dict(id=1, active=True, pts=pts(100, [30, 35]) + pts(400, [50, 40]))])
        self.assertEqual(brief(ev), [('down', 100, 1), ('peak', 120, 1), ('end', 120, 1), ('down', 400, 1), ('peak', 400, 1)])

    def test_edges(self):
        tr = [dict(id=1, active=False, pts=pts(40, [30, 60, 35, 34, 33, 32]))]           # t 40 .. 140
        self.assertEqual(brief(self.go(tr, t0=100)), [('end', 140, 1)])                   # began before the recording
        self.assertEqual(brief(self.go(tr, t1=100)), [('down', 40, 1), ('peak', 60, 1)])
        self.assertEqual(brief(self.go(tr, t1=139.6)), [('down', 40, 1), ('peak', 60, 1), ('end', 139.6, 1)])   # whole seconds

    def test_no_track(self):
        ev = self.go([dict(id=1, active=False, pts=pts(100, [30, 40]))], {1: 90, 7: 555.0})
        self.assertEqual(brief(ev)[-1], ('down', 555.0, 2))
        self.assertTrue(ev[-1]['approx'])

    def test_cap(self):
        ev = self.go([dict(id=i, active=False, pts=pts(i, [30 + i / 10])) for i in range(cr.MARK_MAX + 50)])
        self.assertEqual(len({e['id'] for e in ev}), cr.MARK_MAX)
        self.assertNotIn(0, {e['id'] for e in ev})           # the weakest went


class Recording(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def test_read(self):
        early, late = dict(id=1, active=True, pts=pts(100, [30, 35])), dict(id=1, active=False, pts=pts(100, [30, 35, 48, 40]))
        run = record(self.dir / 'a', {60: ([], []), 120: ([early], [1]), 200: ([late], []), 220: (None, [])}, {130: [1, 2], 140: [2]})
        (run / 'chase' / 's00002400.npz').write_bytes(b'broken')
        before = sorted((p.name, p.stat().st_mtime_ns) for p in (run / 'chase').iterdir())
        m = wait(cr.Replay(run))
        self.assertEqual(brief(m['events']), [('down', 100, 1), ('down', 130.0, 2), ('peak', 140, 1), ('end', 160, 1)])
        self.assertEqual(sorted((p.name, p.stat().st_mtime_ns) for p in (run / 'chase').iterdir()), before)

    def test_background(self):
        run = record(self.dir / 'a', {60: ([], []), 80: ([], [])})
        gate, calls, real = threading.Event(), [], cr._part
        def slow(p, name):
            calls.append(name); gate.wait(10)
            return real(p, name)
        cr._part = slow
        self.addCleanup(setattr, cr, '_part', real)
        rp = cr.Replay(run)
        self.assertEqual(calls, [])
        start = time.monotonic()
        self.assertEqual(rp.describe()['marks'], 0)          # neither the poll nor a control waits for the scan
        got = []
        th = threading.Thread(target=lambda: got.append(rp.control(seek=70)))
        th.start(); th.join(2)
        self.assertEqual(got[0]['t'] >= 70, True)
        self.assertEqual(rp.marks()['events'], [])
        self.assertLess(time.monotonic() - start, 2)
        gate.set()
        self.assertEqual(wait(rp)['events'], [])
        n = len(calls)
        for _ in range(5): self.assertEqual(rp.describe()['marks'], 1)
        time.sleep(.05)
        self.assertEqual(len(calls), n)                      # read once
        self.assertNotIn('events', rp.describe())

    def test_server(self):
        from arhtmodelviewer import server
        rp = cr.Replay(record(self.dir / 'a', {60: ([], []), 200: ([dict(id=1, active=False, pts=pts(100, [30, 35]))], [])}))
        class Quiet(server.Handler):
            def log_message(self, *a): pass
        srv = server._Server(('127.0.0.1', 0), Quiet)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close); self.addCleanup(srv.shutdown)
        self.addCleanup(setattr, server.APP, 'replay', None)
        def ask(path, body=None, **head):
            c = http.client.HTTPConnection('127.0.0.1', srv.server_port, timeout=20)
            c.request('GET' if body is None else 'POST', path, None if body is None else json.dumps(body), {k.replace('_', '-'): v for k, v in head.items()})
            r = c.getresponse(); d = r.read(); c.close()
            return r.status, d
        self.assertEqual(ask('/api/replay?marks=1'), (200, b'null'))
        server.APP.replay = rp
        wait(rp)
        code, d = ask('/api/replay?marks=1')
        self.assertEqual((code, brief(json.loads(d)['events'])), (200, [('down', 100, 1), ('peak', 120, 1), ('end', 120, 1)]))
        self.assertEqual(json.loads(ask('/api/replay')[1])['marks'], 1)
        far = dict(X_Forwarded_For='203.0.113.5')            # somebody through the internet link: no token, nothing
        self.assertEqual(ask('/api/replay', **far)[0], 403)
        self.assertEqual(ask('/api/replay?marks=1', **far)[0], 403)
        ask('/api/c/host', dict(on=True))
        self.addCleanup(ask, '/api/c/host', dict(on=False))
        far['X_Chase_Token'] = json.loads(ask('/api/c/join', dict(name='friend'))[1])['token']
        self.assertEqual(ask('/api/replay?marks=1', **far)[0], 200)      # a friend who joined reads, and does not seek
        self.assertEqual(ask('/api/replay/control', dict(seek=100), **far)[0], 403)


if __name__ == '__main__':
    if '--real' in sys.argv:
        for d in sys.argv[sys.argv.index('--real') + 1:]:
            w = time.perf_counter(); rp = cr.Replay(Path(d)); w1 = time.perf_counter(); rp.describe(); w2 = time.perf_counter()
            m = wait(rp)
            print(f"{rp.id}: {len(rp.full)} full + {len(rp.fine)} fine, t {rp.t0}-{rp.t1}; opened {1e3 * (w1 - w):.1f} ms, first poll "
                  f"{1e3 * (w2 - w1):.1f} ms, scan {time.perf_counter() - w1:.2f} s; {len(m['events'])} bookmarks")
            for e in m['events']: print('  ', e)
    else:
        unittest.main()
