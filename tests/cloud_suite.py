"""Fixed cloud scenes: captures and interleaved GPU benchmarks of one or more web folders (scenes: tests/cloud_scenes.py).

  python -m tests.cloud_suite packets --cache DIR                     build the weather once (uses the GPU: CuPy)
  python -m tests.cloud_suite capture --cache DIR --web WEB --out PNGS [--group storm|base|light|motion|made | --scenes a,b]
                                      [--temporal off] [--res 1280x720]
  python -m tests.cloud_suite bench   --cache DIR --v NAME=WEB[:temporal[:key=value..]] --v ... [--set full|small | --scenes a,b]
                                      [--res WxH] [--rounds 3] [--block 48] --output F.json
  python -m tests.cloud_suite compile --cache DIR --v ... --output F.json     cold and warm start-up (fresh Edge profiles)

Run each through the GPU lock.  Windows, Edge headless, D3D11.  The renderer's clock is the frame count, so every
build draws the same frame N.  Capture: PNGs <scene>_f<frame>.png and capture.json (settings, console warnings).
Bench: all variants are alive in one browser (an iframe each) and draw blocks of the same frames in the order
A B .. B A, repeated, with no frame cap (--pace), so that they share the GPU's clocks and whatever
else the PC does.  A frame's GPU ms is
render.js's own TIME_ELAPSED query (whole Render.frame).  Give the same folder twice (A=X --v A2=X) for the noise floor.

Cut off?  Give the same command again.  Every finished scene (capture), round A B .. B A (bench) and start-up launch
(compile) is on disk at once, in <output>.parts.jsonl or <out>/parts.jsonl, and is kept if it was measured with the same
web files (by content), page, scene, settings and Edge, and for timings with the same background load (is pid 44364, a
browser left over from another session, running?).  Half a round is measured again whole.  --fresh measures all again: use
it, or another --output, for a second independent launch.
"""
import argparse, base64, ctypes, hashlib, json, os, pathlib, re, statistics as st, struct, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from tests import cloud_scenes as CS

HERE = pathlib.Path(__file__).resolve().parent
EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
H = 50e3


def key(p): return hashlib.sha1(json.dumps(p, sort_keys=True).encode()).hexdigest()[:14]


def recentre(blob, cx, cy):
    n = struct.unpack('<I', blob[:4])[0]
    h = json.loads(blob[4:4 + n])
    for g in [h] + h.get('insets', []):
        g['box'] = [g['box'][0] - cx, g['box'][1] - cy, g['box'][2] - cx, g['box'][3] - cy]
    b = json.dumps(h).encode()
    return struct.pack('<I', len(b)) + b + blob[4 + n:]


_rec = {}
def build(p, tdjs):
    import zlib
    if p['kind'] == 'made':
        from tests import chase_mature
        blob = chase_mature.snapshot(p['t'], p['k'], **{a: b for a, b in p.items() if a in ('twin', 'wrap')})
        return recentre(blob, chase_mature.MOTION[0] * p['t'] * 0, 0)
    if p['kind'] == 'td':
        js = ("const T=new Function(require('fs').readFileSync(process.argv[1],'utf8')+';return TDStorm')();T.setMode(process.argv[3]);const t=+process.argv[2],q=T.tornado(t);"
              "const b=[q.x-50,q.y-50,q.x+50,q.y+50];process.stdout.write(JSON.stringify([q.x*1000,q.y*1000])+'\\n');"
              "process.stdout.write(Buffer.from(T.volume(b,t)))")
        out = subprocess.run(['node', '-e', js, tdjs, str(p['t']), p['mode']], capture_output=True, check=True).stdout
        at, blob = out.split(b'\n', 1)
        return recentre(blob, *json.loads(at))
    from arhtmodelviewer import volume, chaserec
    from arhtmodelviewer.chaseperf import quality
    cx, cy = p['at']
    box = (cx - H, cy - H, cx + H, cy + H)
    if p['kind'] == 'rec':
        r = _rec.setdefault(p['run'], None) or chaserec.Replay(p['run'])
        _rec[p['run']] = r
        blob = zlib.decompress(r.volume(box, 'cloud', True, False, 0, 0, quality(0), t=p['t'])[1])
    else:
        src = pathlib.Path(p['path'])
        if 'keep' in p:
            import numpy as np
            with np.load(src) as z:
                ks = sorted({k.split('_')[0] for k in z.files}, key=lambda k: -z[k + '_meta'][2])
                want = {ks[i] for i in p['keep']}
                d = {k: z[k] for k in z.files if k.split('_')[0] in want}
            tmp = pathlib.Path(tempfile.mkdtemp())
            np.savez(tmp / src.name, **d)
            src = tmp / src.name
        blob, _ = volume.extract_past(src.parent, float(src.stem[1:]), box, 'cloud')
    return recentre(blob, cx, cy)


def packets(cache, names, make=False):
    cache = pathlib.Path(cache)
    want = {key(p): p for n in names for _, p, _ in CS.ALL[n]['ev']}
    miss = [k for k in want if not (cache / (k + '.bin')).is_file()]
    if miss and not make: raise SystemExit(f'{len(miss)} packets missing in {cache}: run "packets" first')
    cache.mkdir(parents=True, exist_ok=True)
    tdjs = str((HERE.parent / 'web/js/chase/testdrive-storm.js').resolve())
    for k in miss:
        t = time.time(); b = build(want[k], tdjs)
        (cache / (k + '.bin')).write_bytes(b)
        h = json.loads(b[4:4 + struct.unpack('<I', b[:4])[0]])
        print(k, want[k]['kind'], want[k].get('t', want[k].get('path', ''))if want[k]['kind'] != 'snap' else want[k]['path'][-46:], len(b) >> 10, 'KB nests',
              [round(i['dx']) for i in h.get('insets', [])], 'wind', 'wind' in h, round(time.time() - t, 1), 's', flush=True)
    return want


def sha(*parts):
    h = hashlib.sha1()
    for p in parts: h.update(p if isinstance(p, bytes) else json.dumps(p, sort_keys=True).encode()); h.update(b'|')
    return h.hexdigest()[:16]


def load_web(web):
    """The js files of a web folder as they are now: what is served, whatever is written there meanwhile."""
    w = pathlib.Path(web).resolve()
    if not (w / 'js/chase/render.js').is_file(): raise SystemExit(f'{w}: no js/chase/render.js')
    f = {'js/' + p.relative_to(w / 'js').as_posix(): p.read_bytes() for p in sorted((w / 'js').rglob('*.js'))}
    return f, sha(*[x for n, b in f.items() for x in (n, b)])


PAGE = (HERE / 'cloud_page.html').read_bytes()
def edge_version(): return sorted(p.name for p in pathlib.Path(EDGE).parent.glob('[0-9]*.*'))


def load44364():
    """Is the left-over browser with this id running?  (It takes part of the GPU; it must not be stopped.)"""
    k = ctypes.WinDLL('kernel32'); k.OpenProcess.restype = ctypes.c_void_p
    h = k.OpenProcess(0x1000, False, 44364)
    if not h: return False
    c, n, b = ctypes.c_ulong(), ctypes.c_ulong(400), ctypes.create_unicode_buffer(400)
    k.GetExitCodeProcess(ctypes.c_void_p(h), ctypes.byref(c)); k.QueryFullProcessImageNameW(ctypes.c_void_p(h), 0, b, ctypes.byref(n)); k.CloseHandle(ctypes.c_void_p(h))
    return c.value == 259 and b.value.lower().endswith('msedge.exe')


def shifted(blob, s):
    """The packet s model seconds later in its run (the same weather)."""
    if not s: return blob
    n = struct.unpack('<I', blob[:4])[0]; h = json.loads(blob[4:4 + n])
    def go(o):
        for k, v in (o.items() if isinstance(o, dict) else enumerate(o) if isinstance(o, list) else ()):
            if k == 't' and isinstance(v, (int, float)): o[k] = v + s
            else: go(v)
    go(h); b = json.dumps(h).encode()
    return struct.pack('<I', len(b)) + b + blob[4 + n:]


def flat(png):
    """The picture as a screen shows it.  The canvas is premultiplied, but toDataURL divides by alpha: rain streaks, where the
    renderer leaves alpha under 1, came out up to three times too strong in the file."""
    import io
    import numpy as np
    from PIL import Image
    im = Image.open(io.BytesIO(png))
    if im.mode != 'RGBA' or im.getextrema()[3][0] == 255: return png
    a = np.asarray(im, np.float32); o = io.BytesIO()
    Image.fromarray((a[..., :3] * a[..., 3:] / 255 + .5).astype('uint8')).save(o, 'png')
    return o.getvalue()


class Parts:
    """Finished pieces of a run, one JSON line each, on disk before the next one starts."""
    def __init__(s, path, fresh=False):
        s.path = pathlib.Path(path); s.path.parent.mkdir(parents=True, exist_ok=True); s.rows = []
        if fresh: s.path.unlink(missing_ok=True)
        if s.path.is_file():
            for l in s.path.read_text(encoding='utf-8').splitlines():
                try: s.rows.append(json.loads(l))
                except ValueError: pass                                     # (a line cut off while it was written)
    def add(s, row):
        row = dict(row, at=time.strftime('%Y-%m-%d %H:%M:%S')); s.rows.append(row)
        with open(s.path, 'ab') as f: f.write(b'\n' + json.dumps(row).encode()); f.flush(); os.fsync(f.fileno())
    def of(s, key): return [r for r in s.rows if r['key'] == key]


def write(path, text):
    p = pathlib.Path(path); p.parent.mkdir(parents=True, exist_ok=True); t = p.with_name(p.name + '.tmp')
    t.write_text(text, encoding='utf-8'); os.replace(t, p)


def pct(a, q):
    s = sorted(a); return s[min(len(s) - 1, int(q * (len(s) - 1) + .5))] if s else None


def leftovers(profile):
    """Ends the Edge that runs on exactly this profile folder (ours alone), whatever its process id."""
    p = str(pathlib.Path(profile).resolve()).replace("'", "''")
    ps = ("Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | ? { $_.CommandLine -and $_.CommandLine -match ([regex]::Escape('" + p + "') + '(\"|\\s|$)') -and $_.CommandLine -notmatch '--type=' }"
          " | % { $_.ProcessId }")
    for i in subprocess.run(['powershell', '-NoProfile', '-Command', ps], capture_output=True, text=True).stdout.split():
        subprocess.run(['taskkill', '/T', '/F', '/PID', i], capture_output=True)


class Run:
    """A server and one headless Edge showing the suite page."""
    def __init__(s, variants, names, cache, res, mode, out=None, uncapped=True, profile=None, **cfg):
        s.w, s.h = (int(v) for v in res.split('x'))
        s.webs = [pathlib.Path(v['web']).resolve() for v in variants]
        s.files, s.hashes = zip(*[load_web(w) for w in s.webs])
        names.sort(key=list(CS.ALL).index)
        ids = sorted(packets(cache, names)); s.cache = pathlib.Path(cache)
        scenes = [dict(CS.ALL[n], name=n, clock=1e6 + 1e5 * list(CS.ALL).index(n), ev=[[f, key(p), ms] for f, p, ms in CS.ALL[n]['ev']]) for n in names]
        s.cfg = dict(cfg, kept={}, mode=mode, width=s.w, height=s.h, scenes=scenes, variants=[{k: v for k, v in d.items() if k != 'web'} for d in variants])
        s.out, s.log, s.data, s.err, s.done = out and pathlib.Path(out), [], [], [], threading.Event(); s.smi, s.on, s.pngs = [], None, {}
        s.last = time.monotonic(); s.uncapped, s.profile = uncapped, profile and str(pathlib.Path(profile).resolve())
        if s.out: s.out.mkdir(parents=True, exist_ok=True)
        run = s
        class Q(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'
            def log_message(self, *a): pass
            def send(self, b, t='application/octet-stream', c=200):
                self.send_response(c); self.send_header('Content-Type', t); self.send_header('Content-Length', str(len(b)))
                self.send_header('Cache-Control', 'no-store'); self.end_headers(); self.wfile.write(b)
            def do_GET(self):
                p = self.path.split('?')[0]
                if p in ('/', '/view'): return self.send(PAGE, 'text/html')
                if p == '/config': return self.send(json.dumps(run.cfg).encode(), 'application/json')
                m = re.fullmatch(r'/packet/(\w+)', p)
                if m: return self.send(shifted((run.cache / (m[1] + '.bin')).read_bytes(), run.cfg.get('shift') or 0))
                m = re.fullmatch(r'/v(\d+)/(js/[\w./-]+\.js)', p)
                if m and m[2] in run.files[int(m[1])]: return self.send(run.files[int(m[1])][m[2]], 'text/javascript')
                self.send(b'', c=404)
            def do_POST(self):
                d = json.loads(self.rfile.read(int(self.headers['Content-Length']))); run.last = time.monotonic()
                if 'png' in d:
                    b = flat(base64.b64decode(d['png'].split(',', 1)[1])); (run.out / d['name']).write_bytes(b); run.pngs[d['name']] = sha(b)
                elif 'error' in d: run.err.append(d['error']); run.done.set()
                elif 'warn' in d: run.log.append(d['warn'])
                elif 'done' in d: run.data.append(d); run.done.set()
                else:
                    run.data.append(d); print(d.get('stage', 'round'), json.dumps(d)[:170], flush=True)
                    if run.on: run.on(d)
                self.send(b'{}', 'application/json')
        s.srv = ThreadingHTTPServer(('127.0.0.1', 0), Q); s.srv.daemon_threads = True; s.srv.handle_error = lambda *a: None      # (Edge is ended with its connections open)
        threading.Thread(target=s.srv.serve_forever, daemon=True).start()

    def go(s, idle=240, total=900):
        t0 = time.monotonic(); smi = s.smi = []; tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        if s.profile: leftovers(s.profile)
        e = subprocess.Popen([EDGE, '--headless', '--edge-skip-compat-layer-relaunch', '--no-first-run', '--disable-background-networking', '--disable-extensions', '--disable-sync',
            '--disable-component-update', '--no-default-browser-check', *(['--disable-gpu-vsync', '--disable-frame-rate-limit'] if s.uncapped else []),
            f'--window-size={s.w},{s.h}', '--user-data-dir=' + str(pathlib.Path(s.profile or tmp.name + '/edge').resolve()), f'http://127.0.0.1:{s.srv.server_port}/'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            while not s.done.wait(1.5):
                if time.monotonic() - s.last > idle or time.monotonic() - t0 > total: raise SystemExit('the page went quiet: ' + str(s.data[-1:]) + str(s.log[-5:]))
                try: smi.append([int(v) for v in subprocess.run(['nvidia-smi', '--query-gpu=memory.used,utilization.gpu,clocks.sm', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=5).stdout.split(',')])
                except Exception: pass
        finally:
            subprocess.run(['taskkill', '/T', '/F', '/PID', str(e.pid)], capture_output=True)      # this Edge and its children
            leftovers(s.profile or tmp.name + '/edge')                       # (Edge can start itself again under another id)
            try: e.wait(timeout=10)
            except subprocess.TimeoutExpired: pass
            s.srv.shutdown(); tmp.cleanup()
        if s.err: raise SystemExit('page error: ' + s.err[0])
        return s.data


def variant(text):
    name, _, rest = text.partition('=')
    m = re.match(r'([A-Za-z]:[^:]*|[^:]*)(?::(.*))?$', rest)
    v = dict(name=name, web=m[1], temporal='off')
    for i, part in enumerate((m[2] or '').split(':')):
        if not part: continue
        if '=' in part:
            a, b = part.split('=', 1)
            v.setdefault('view', {})[a] = json.loads(b) if re.fullmatch(r'-?[\d.]+|true|false', b) else b
        else: v['temporal'] = part
    return v


def summary(d, names, scenes):
    """Per scene: each variant's median of its blocks' medians, their spread, and the paired differences to the first."""
    F = {}
    for r in d['blocks']: F.setdefault((r['scene'], r['v']), []).append(r)
    out = {}
    for sc in scenes:
        o = out[sc] = {}
        for i, n in enumerate(names):
            b = F[(sc, i)]; g = [x for r in b for x in r['gpu']]; iv = [x for r in b for x in r['iv']]; cpu = [x for r in b for x in r['cpu']]
            med = [st.median(r['gpu']) for r in b if r['gpu']]
            worst = sorted(iv, reverse=True)[:max(1, len(iv) // 100)]
            o[n] = dict(gpu=round(st.median(med), 3), lo=round(min(med), 3), hi=round(max(med), 3), p95=round(pct(g, .95), 3), p99=round(pct(g, .99), 3), n=len(g),
                        frame_p50=round(pct(iv, .5), 2), frame_p99=round(pct(iv, .99), 2), fps=round(1000 / st.mean(iv), 1), low1=round(1000 / st.mean(worst), 1),
                        cpu_p50=round(pct(cpu, .5), 2), cpu_p99=round(pct(cpu, .99), 2))
            if i:
                a = F[(sc, 0)]
                p = [100 * (st.median(y['gpu']) / st.median(x['gpu']) - 1) for x, y in zip(a, b) if x['gpu'] and y['gpu']]      # the same block of the same round
                o[n].update(pct=round(st.median(p), 1), pct_lo=round(min(p), 1), pct_hi=round(max(p), 1))
    return out


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument('what', choices=['packets', 'capture', 'bench', 'compile'])
    a.add_argument('--cache', required=True); a.add_argument('--web'); a.add_argument('--out'); a.add_argument('--output')
    a.add_argument('--group'); a.add_argument('--scenes'); a.add_argument('--set', choices=['full', 'small'], default='full')
    a.add_argument('--temporal', help='capture only (default off)'); a.add_argument('--res', default='1280x720'); a.add_argument('--v', action='append', default=[])
    a.add_argument('--pace', choices=['fence', 'finish'], default='fence', help='fence: compare GPU ms; finish: every frame waited for, for frame rates and 1 %% lows')
    a.add_argument('--rounds', type=int, default=3); a.add_argument('--block', type=int, default=48)
    a.add_argument('--view', type=json.loads, help='capture: JSON merged into every view, e.g. {"cloudView":"tau"}')
    a.add_argument('--first', help='capture: the page gets this scene\'s first packet before its own (the picture must not change)')
    a.add_argument('--shift', type=float, default=0, help='capture: the packets as so many model seconds later in the run')
    a.add_argument('--fresh', action='store_true', help='forget the parts kept from an earlier run of this output')
    a.add_argument('--profile', help='a kept Edge profile (shader cache): faster starts')
    o = a.parse_args(); t0 = time.time()
    names = o.scenes.split(',') if o.scenes else list(CS.S[o.group]) if o.group else None
    for n in names or []:
        if n not in CS.ALL: a.error(f'no scene {n}; have {", ".join(CS.ALL)}')
    if o.what == 'packets': packets(o.cache, names or list(CS.ALL), True); return
    profile = o.profile or str(pathlib.Path(o.cache) / 'edge')
    if o.what == 'capture':
        o.temporal = o.temporal or 'off'
        names = names or list(CS.ALL)
        more = dict(first=o.first and key(CS.ALL[o.first]['ev'][0][1]), shift=o.shift)
        r = Run([dict(name='a', web=o.web, temporal=o.temporal, **({'view': o.view} if o.view else {}))], names, o.cache, o.res, 'capture', o.out, profile=profile, **more)
        P, ks = Parts(r.out / 'parts.jsonl', o.fresh), {x['name']: sha('capture2', r.hashes, PAGE, x, o.res, o.temporal, o.view, more, edge_version()) for x in r.cfg['scenes']}
        def whole(x):                                                       # (its pictures, as they were saved)
            q = P.of(ks[x])
            return q[-1] if q and all((r.out / n).is_file() and sha((r.out / n).read_bytes()) == h for n, h in q[-1]['pngs'].items()) else None
        kept = {x: whole(x) for x in names}
        r.cfg['scenes'] = [x for x in r.cfg['scenes'] if not kept[x['name']]]
        def on(d):
            if d.get('stage') == 'scene':
                P.add(dict(key=ks[d['name']], scene=d['name'], data=d, pngs={n: h for n, h in r.pngs.items() if n.rsplit('_f', 1)[0] == d['name']}))
        r.on = on
        old = [q['data'] for q in kept.values() if q]
        if old: print(f'{len(old)} of {len(names)} scenes kept from before (--fresh takes them again)', flush=True)
        d = old + (r.go() if r.cfg['scenes'] else r.srv.shutdown() or [])
        n = len(list(r.out.glob('*.png')))
        want = sum(len(CS.ALL[x]['shots']) for x in names)
        write(r.out / f'capture_{o.group or "scenes"}.json', json.dumps(dict(web=str(r.webs[0]), web_hash=r.hashes[0], temporal=o.temporal, res=o.res, scenes=names, data=d, warnings=r.log), indent=1))
        print(f'{want} pictures of {len(names)} scenes in {time.time() - t0:.0f} s ({n} in the folder); warnings: {len(r.log)}', *r.log[:6], sep='\n  ')
        return
    V = [variant(t) for t in o.v]
    if len(V) < 1: a.error('--v NAME=WEB[:temporal]')
    if o.temporal is not None: a.error(f'--temporal is for capture only; here each variant has its own mode: --v NAME=WEB:{o.temporal}')
    if o.what == 'compile':
        res = {}; P = Parts(o.output + '.parts.jsonl', o.fresh) if o.output else None
        for t, turn in enumerate((V, V[::-1])):
            for v in turn:
                here = load44364(); k = sha('compile', load_web(v['web'])[1], PAGE, v['temporal'], v.get('view'), CS.ALL['supercell'], o.res, edge_version(), here, t)
                old = [q for q in P.of(k) if q['v'] == v['name']] if P else []
                if old:
                    print('kept from', old[-1]['at'], v['name'], 'turn', t, flush=True)
                    for state, x in old[-1]['ms'].items(): res.setdefault(v['name'], {}).setdefault(state, []).append(x)
                    continue
                ms = {}
                with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
                    for state in ('cold', 'warm'):                     # (cold: a fresh profile; the driver's own cache stays)
                        d = Run([v], ['supercell'], o.cache, o.res, 'capture', tmp + '/x', profile=tmp + '/edge').go()
                        x = next(e for e in d if e.get('stage') == 'ready')
                        ms[state] = {q: x[q] for q in ('init', 'first', 'settled')}
                        res.setdefault(v['name'], {}).setdefault(state, []).append(ms[state])
                if P and load44364() == here: P.add(dict(key=k, v=v['name'], turn=t, bg44364=here, ms=ms))
        print(json.dumps(res, indent=1))
        if o.output: write(o.output, json.dumps(res, indent=1))
        return
    names = names or (CS.BENCH if o.set == 'full' else CS.BENCH_SMALL)
    r = Run(V, names, o.cache, o.res, 'bench', profile=profile, rounds=o.rounds, block=o.block, pace=o.pace)
    here = load44364(); P = Parts(o.output + '.parts.jsonl', o.fresh) if o.output else None
    # (the first scene is in every key: the detail's zero time is the first packet a page gets)
    ks = {x['name']: sha('bench', r.hashes, PAGE, [[v['temporal'], v.get('view')] for v in V], x, r.cfg['scenes'][0], o.res, o.pace, o.block, edge_version(), here) for x in r.cfg['scenes']}
    kept = {c: {q['round']: q for q in (P.of(ks[c]) if P else []) if q['round'] < o.rounds} for c in names}
    r.cfg['kept'] = {c: sorted(q) for c, q in kept.items()}
    n0 = sum(map(len, kept.values())); launch, moved = time.strftime('%Y%m%d-%H%M%S'), []
    if n0: print(f'{n0} of {o.rounds * len(names)} rounds kept from before (--fresh measures all again)', flush=True)
    def on(d):
        if 'round' not in d: return
        if load44364() != here: moved.append(d['scene']); return
        q = dict(d, key=ks[d['scene']], launch=launch, bg44364=here, smi=(r.smi or [None])[-1])
        kept[d['scene']][d['round']] = q
        if P: P.add(q)
    r.on = on
    if n0 < o.rounds * len(names): r.go()
    else: r.srv.shutdown()
    if moved: raise SystemExit(f'pid 44364 {"ended" if here else "started"} during the run: rounds of {moved} not kept. Run it again.')
    Q = [kept[c][i] for c in names for i in range(o.rounds)]; last = max(Q, key=lambda q: q['at'] if 'at' in q else '')
    d = dict(blocks=[b for q in Q for b in q['blocks']], mem=[max(m) for m in zip(*(q['mem'] for q in Q))], init=last['init'], gpu_name=last['gpu_name'])
    r.smi = [q['smi'] for q in Q if q['smi']]; vn = [v['name'] for v in V]; s = summary(d, vn, names)
    tot = {n: round(st.mean(s[c][n]['gpu'] for c in names), 3) for n in vn}
    rel = {n: round(100 * (st.mean(s[c][n]['gpu'] / s[c][vn[0]]['gpu'] for c in names) - 1), 1) for n in vn[1:]}
    clocks = [c[2] for c in r.smi]
    out = dict(res=o.res, pace=o.pace, web_hash=r.hashes, bg44364=here, launches=sorted({q['launch'] for q in Q}), variants=V, scenes=s, mean_gpu=tot, mean_pct=rel, webgl_mb=d['mem'], init_ms=d['init'], gpu=d['gpu_name'],
               smi=dict(mem_mb=max((c[0] for c in r.smi), default=None), sm_clock=[min(clocks), st.median(clocks), max(clocks)] if clocks else None), warnings=r.log, blocks=d['blocks'])
    if o.output: write(o.output, json.dumps(out))
    print(f'\n{o.res} GPU ms (median of blocks, lowest .. highest block; % against {vn[0]}, paired blocks)')
    for c in names:
        print(f'{c:14s}', ' | '.join(f"{n} {s[c][n]['gpu']:6.2f} ({s[c][n]['lo']:.2f}..{s[c][n]['hi']:.2f})" + (f" {s[c][n]['pct']:+.1f}% ({s[c][n]['pct_lo']:+.1f}..{s[c][n]['pct_hi']:+.1f})" if n != vn[0] else '') for n in vn))
    print('mean', tot, 'mean of the scenes\' %', rel, 'WebGL MB', d['mem'], 'SM clock', out['smi']['sm_clock'], f'{time.time() - t0:.0f} s', f'launches {len(out["launches"])}', '44364 running' if here else '44364 not running')


if __name__ == '__main__': main()
