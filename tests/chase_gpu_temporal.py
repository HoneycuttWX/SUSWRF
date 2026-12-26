"""Extended live engine + Chase WebGL benchmark for the temporal cloud work (3.4.8).

Run from the patch folder as  python -m tests.chase_gpu_temporal [options].  Windows + NVIDIA + Edge (headless, D3D11).

Same live setup as tests/chase_gpu.py (64 km fixed domain, one storm, optional Ultra tornado zoom; the model is timed
with the renderer closed, then for the same number of steps with Edge drawing), plus:
  --path       camera path: stationary (the 3.4.7 benchmark view), under, drive (30 m/s), yaw (180 deg in 0.5 s every
               2 s), tornado (close), distant, zoom (FOV 1.08 <-> 0.35 every 4 s), teleport (new viewpoint every 3 s)
  --res        output size WxH (canvas CSS size and Edge window), e.g. 1280x720 or 1920x1080
  --seed       fixed model seed (settings.seed, NumPy/CuPy RNG) and the page's Math.random
  --temporal / --cloud-scale   passed into the Render.frame view as `temporal` (string) / `cloudScale` (3.4.7 ignores both)
  --scale / --no-dynres        a fixed view.scale instead of the priority policy's, and Dynamic resolution off
  --web DIR    serve /static/ from another web folder (e.g. an instrumented scratch copy; only DIR/js is needed)
  --sections   with an instrumented render.js (Render._sec), per-pass GPU times
  --shots 2,5,10 --shot-dir DIR   PNG captures (canvas.toDataURL) at those seconds of the measured phase
  --mature all|NAME,NAME          the mature nested tornado (tests/chase_mature.py): scripted scenes on a virtual clock,
                                  so every build draws the same frame N; --real t*.npz adds saved run snapshots
  --root DIR                      take arhtmodelviewer (and web/, unless --web) from another patch copy
  --model-idle                    do not step the model while Edge draws (clean GPU timing; no retention figure)
Records avg / median / 1% low FPS, frame-time percentiles, retained model speed, whole-frame GPU time (render.js's own
non-blocking EXT_disjoint_timer_query_webgl2 reads), JS heap, a WebGL allocation estimate and nvidia-smi samples.
"""
import argparse, base64, json, os, pathlib, statistics, subprocess, sys, tempfile, threading, time

HERE = pathlib.Path(__file__).resolve().parent
PATHS = ('stationary', 'under', 'drive', 'yaw', 'tornado', 'distant', 'zoom', 'teleport')


def scene_version():
    """Which version of the scenes drew this: pictures of two versions do not compare."""
    import hashlib
    here = pathlib.Path(__file__).parent
    return hashlib.sha1(b''.join((here / f).read_bytes() for f in ('chase_mature.py', 'chase_gpu_temporal.html'))).hexdigest()[:10]


def pct(a, q):
    if not a: return None
    s = sorted(a)
    return s[min(len(s) - 1, int(q * (len(s) - 1) + .5))]


def r3(x):
    return None if x is None else round(float(x), 3)


def summarize(samples):
    """Frame statistics over the measured browser reports."""
    elapsed = sum(s['interval'] for s in samples) / 1000
    frames = sum(s['frames'] for s in samples)
    iv = [x for s in samples for x in s.get('intervals', [])]
    worst = sorted(iv, reverse=True)[:max(1, len(iv) // 100)] if iv else []
    gpu = [x for s in samples for x in s.get('gpu_frame_ms') or []]
    cpu = [x for s in samples for x in s.get('cpu_ms', [])]
    out = dict(avg_fps=r3(frames / elapsed) if elapsed else None,
               median_fps=statistics.median(s['fps'] for s in samples),
               low1_fps=r3(1000 / statistics.mean(worst)) if worst else None,
               frame_ms=dict(p50=r3(pct(iv, .5)), p95=r3(pct(iv, .95)), p99=r3(pct(iv, .99)), max=r3(max(iv) if iv else None),
                             stdev=r3(statistics.pstdev(iv)) if len(iv) > 1 else None),
               render_cpu_ms=dict(p50=r3(pct(cpu, .5)), p99=r3(pct(cpu, .99))),
               gpu_frame_ms=dict(n=len(gpu), mean=r3(statistics.mean(gpu)) if gpu else None, p50=r3(pct(gpu, .5)),
                                 p95=r3(pct(gpu, .95)), p99=r3(pct(gpu, .99))),
               render_scale=sorted({s.get('render_scale') for s in samples if s.get('render_scale') is not None}),
               heap_mb=dict(first=samples[0].get('heap_mb'), last=samples[-1].get('heap_mb'),
                            max=max((s.get('heap_mb') or 0) for s in samples)),
               webgl_est=samples[-1].get('webgl'), canvas=samples[-1].get('canvas'), nests_shown=samples[-1].get('nests'))
    by = {}
    for s in samples:
        for v, name in zip(s.get('gpu_frame_ms') or [], s.get('gpu_scene') or []): by.setdefault(name, []).append(v)
    if by: out['scene_gpu_ms'] = {k: dict(n=len(v), p50=r3(pct(v, .5)), p95=r3(pct(v, .95))) for k, v in by.items()}
    secs = [r for s in samples if s.get('sections') for r in s['sections']['samples']]
    vt = [v for s in samples for v in s.get('variant_ms') or []]
    if vt: out['variant_ms'] = vt
    out['links'] = samples[-1].get('links'); out['first_frames_ms'] = samples[-1].get('firstFrameMs')
    if secs:
        names = sorted({k for r in secs for k in r if k != 'total'})
        tot = statistics.mean(r['total'] for r in secs)
        out['sections'] = dict(n=len(secs), lost=samples[-1]['sections']['lost'], total_ms=r3(tot),
                               total_p50=r3(pct([r['total'] for r in secs], .5)),
                               ms={k: r3(statistics.mean(r.get(k, 0) for r in secs)) for k in names},
                               share={k: r3(statistics.mean(r.get(k, 0) for r in secs) / tot) for k in names} if tot else None)
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--seconds', type=float, default=20, help='closed-model timing (the opened phase runs the same steps)')
    ap.add_argument('--mode', choices=['auto', 'sim', 'off'], default='auto')
    ap.add_argument('--nested', action='store_true')
    ap.add_argument('--detail', choices=['high', 'ultra', 'extreme'], default='high')
    ap.add_argument('--path', choices=PATHS, default='stationary')
    ap.add_argument('--res', default='1280x720')
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--view-seed', choices=['frame', 'zero'], default='frame', help="view.seed: frame index %% 64 (as game.js) or 0 (as chase_gpu.html)")
    ap.add_argument('--temporal', default=None, help='view.temporal (string mode), passed through unchanged')
    ap.add_argument('--profile-dir', default=None, help='persistent Edge profile (keeps the GPU shader cache between runs; default: a fresh temp profile)')
    ap.add_argument('--init-hint', action='store_true', help='pass {temporal} to Render.init (as game.js does with the saved setting)')
    ap.add_argument('--car', action='store_true', help='draw a parked SUV ~12 m in front of the stationary camera (foreground halo check)')
    ap.add_argument('--blend', type=float, default=None, help='view.blend override (3.4.7 frame blending; default 0.3 as before)')
    ap.add_argument('--diag', action='store_true', help='view.temporalDiag=true (split cloud/resolve GPU timing)')
    ap.add_argument('--debug-view', default=None, help='view.temporalDebug')
    ap.add_argument('--cloud-off', default=None, help='view.cloudOff: parts of the cloud march left out, e.g. erosion,warp (none: the debug program with all of it, the base for costs)')
    ap.add_argument('--cloud-view', default=None, help='view.cloudView: a quantity in place of the picture: density tau steps lit nests mip alias pixel light missed reads; steps:800 sets its full scale')
    ap.add_argument('--variants', default=None, help='with --mature: at each shot the same instant drawn once per variant, without history or frame blending (temporal off): "none;off=erosion;off=skip+ref;view=steps;quality=0"; _vNN_name in the file names')
    ap.add_argument('--time-variants', type=int, default=0, help='with --variants: also so many rounds of GPU timings of every variant, in turn, at the first shot of each scene (variant_ms in the output; use --uncapped)')
    ap.add_argument('--view', default=None, help='JSON merged into every view, e.g. {"density":2,"nestStep":1}')
    ap.add_argument('--cloud-scale', type=float, default=None, help='view.cloudScale, passed through unchanged')
    ap.add_argument('--scale', type=float, default=None, help='fixed view.scale (default: the priority policy)')
    ap.add_argument('--no-dynres', action='store_true', help='view.dynRes=false (no GPU-budget scale)')
    ap.add_argument('--fps', type=float, default=None, help='override the policy frame cap')
    ap.add_argument('--web', default=None, help='serve /static/ from this folder instead of web/')
    ap.add_argument('--sections', action='store_true', help='per-pass GPU timing (needs an instrumented render.js)')
    ap.add_argument('--fixed-dt', action='store_true', help='path time = measured frame count / fps (deterministic camera per frame for A/B shots); view.seed counts from the measured phase')
    ap.add_argument('--shots', default='', help='comma-separated seconds of the measured phase to capture')
    ap.add_argument('--shot-dir', default=None)
    ap.add_argument('--tag', default=None, help='name prefix for screenshots')
    ap.add_argument('--spinup', type=int, default=4, help='model steps before the zoom and timing (4 as chase_gpu.py; more for a mature storm)')
    ap.add_argument('--model-idle', action='store_true', help='do not step the model while Edge draws')
    ap.add_argument('--test-storm', action='store_true', help='Chase-Test fixed camera sequence: wedge, rain, night, cone')
    ap.add_argument('--mature', default=None, help='scripted mature tornado scenes: all, or names from tests/chase_mature.py')
    ap.add_argument('--real', action='append', default=[], help='with --mature: a saved vol3d/t*.npz of a real run (scenes real0, real1 ...)')
    ap.add_argument('--uncapped', action='store_true', help='with --mature: no vsync or frame cap, so the GPU is busy and at its full clocks (GPU ms at 60 fps are taken at whatever low clocks the driver picks, and do not compare)')
    ap.add_argument('--root', default=None, help='patch copy to import arhtmodelviewer from (default: the current folder)')
    ap.add_argument('--debris', action='store_true', help='with --test-storm: the CPU debris (damage.js) in the fixture wind')
    ap.add_argument('--tdust', type=float, default=1, help='the Tornado dust slider (0: the debris pieces alone)')
    ap.add_argument('--closed-speed', type=float, default=None, help='skip the closed timing and use this speed')
    ap.add_argument('--timeout', type=float, default=900, help='abort the whole run after this many seconds')
    ap.add_argument('--output')
    ap.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args = ap.parse_args()
    try:
        width, height = (int(v) for v in args.res.lower().split('x'))
    except ValueError:
        ap.error('--res must look like 1280x720')
    shots = [float(v) for v in args.shots.split(',') if v.strip()]
    if shots and not args.shot_dir: ap.error('--shots needs --shot-dir')
    tag = args.tag or f"{args.path}_{'nest' if args.nested else 'flat'}_{args.mode}_{width}x{height}"
    if args.shot_dir: pathlib.Path(args.shot_dir).mkdir(parents=True, exist_ok=True)

    if args.root:
        root = pathlib.Path(args.root).resolve()
        if not (root / 'arhtmodelviewer' / 'volume.py').is_file(): ap.error(f'--root {root}: no arhtmodelviewer')
        sys.path.insert(0, str(root))
    import numpy as np
    import cupy as cp
    from arhtmodelviewer import sim, server
    source = pathlib.Path(server.__file__).resolve().parent
    if args.root and source.parent != root: raise RuntimeError(f'--root ignored: arhtmodelviewer came from {source}')
    if args.web:
        web = pathlib.Path(args.web).resolve()
        if not (web / 'js' / 'chase' / 'render.js').is_file(): ap.error(f'--web {web}: no js/chase/render.js')
        server.WEB = web
    np.random.seed(args.seed); cp.random.seed(args.seed)

    deadline = time.monotonic() + args.timeout
    def check_deadline():
        if time.monotonic() > deadline: raise TimeoutError(f'run exceeded --timeout {args.timeout} s')

    plan, blobs = None, []
    if args.mature:
        import hashlib
        from tests import chase_mature
        names = list(chase_mature.scenes(args.real)) if args.mature == 'all' else args.mature.split(',')
        plan, blobs = chase_mature.packets(names, args.real)
        plan['hash'] = [hashlib.sha1(b).hexdigest()[:12] for b in blobs]
        print('mature', [(s['name'], s['start']) for s in plan['scenes']], 'packets', plan['hash'], flush=True)
        args.model_idle = args.fixed_dt = args.no_dynres = True
        args.fps = 5000 if args.uncapped else args.fps or 60
        args.seconds = args.timeout             # (the page says when it is done)
    if args.cloud_off or args.cloud_view or args.variants and ('off=' in args.variants or 'none' in args.variants or 'view=' in args.variants):
        if 'cloudOff' not in (pathlib.Path(args.web or server.WEB) / 'js/chase/render.js').read_text(encoding='utf-8'):
            ap.error('this web folder has no cloudOff / cloudView (3.4.10 on): it would draw the ordinary picture')
    if args.uncapped and not args.mature: ap.error('--uncapped needs --mature (its clock is the frame count)')
    fixture = bool(args.test_storm or args.mature)
    if args.test_storm:
        args.model_idle = args.fixed_dt = args.no_dynres = True
        args.fps = 60
    config = dict(testStorm=args.test_storm,debris=args.debris,tdust=args.tdust,path=args.path, width=width, height=height, seed=args.seed, viewSeed=args.view_seed,
                  temporal=args.temporal, cloudScale=args.cloud_scale, diag=args.diag, blend=args.blend, car=args.car, initHint=args.init_hint, debugView=args.debug_view, cloudOff=args.cloud_off, cloudView=args.cloud_view, viewMore=json.loads(args.view) if args.view else None, variants=args.variants, timeVariants=args.time_variants, scale=args.scale, dynres=not args.no_dynres,
                  fps=args.fps, fixedDt=args.fixed_dt, sections=args.sections, shots=shots, tag=tag,
                  mature=plan, capture=bool(args.shot_dir))
    compiled, resume, ready, done = (threading.Event() for _ in range(4))
    reports, stages, saved = [], [], []
    phase = dict(measure=False)
    clock = dict(status='running', run_id='test', speed=1, mode=args.mode, nests=[])
    page = (HERE / 'chase_gpu_temporal.html').read_bytes()

    class Handler(server.Handler):
        def log_message(self, *a): pass
        def do_GET(self):
            if self.path == '/favicon.ico': return self._send(204, b'')
            if self.path == '/check': return self._send(200, page, 'text/html')
            if self.path == '/config': return self._json(config)
            if self.path.startswith('/fixture/'): return self._send(200, blobs[int(self.path[9:])], 'application/octet-stream')
            if self.path == '/phase': return self._json(phase)
            if self.path == '/clock':
                compiled.set()
                if not resume.is_set(): return self._json({'waiting': True})
                return self._json(clock)
            if self.path.startswith(('/static/js/', '/api/volume?')): return super().do_GET()
            self.send_error(404)
        def do_POST(self):
            body = self.rfile.read(int(self.headers['Content-Length']))
            if self.path == '/shot':
                d = json.loads(body)
                name = pathlib.Path(d['name']).name
                png = base64.b64decode(d['data'].split(',', 1)[1])
                (pathlib.Path(args.shot_dir) / name).write_bytes(png)
                saved.append(dict(file=name, t=d['t'], frame=d['frame'], bytes=len(png)))
                return self._json({})
            if self.path != '/report': return self.send_error(404)
            d = json.loads(body)
            if 'error' in d: print('WebGL error',d,flush=True)
            if 'stage' in d:
                if d['stage'] == 'done': done.set()
                print('stage', d, flush=True); stages.append(d)
                return self._json({})
            d['wall'] = round(time.monotonic(), 3)
            reports.append(d)
            compiled.set()
            if 'error' in d or (d.get('volumes', 0) >= 3 and d.get('fps', 0) > 0): ready.set()
            self._json({})

    smi = []
    def smi_loop(stop):
        while not stop.wait(2):
            try:
                o = subprocess.run(['nvidia-smi', '--query-gpu=memory.used,utilization.gpu,clocks.sm,clocks.mem,pstate', '--format=csv,noheader,nounits'],
                                   capture_output=True, text=True, timeout=5).stdout.strip().split(',')
                smi.append(dict(t=round(time.monotonic(), 1), mem_mb=int(o[0]), util=int(o[1]), sm=int(o[2]), mem=int(o[3]), pstate=o[4].strip()))
            except Exception:
                pass

    srv = server._Server(('127.0.0.1', 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    browser = None
    smi_stop = threading.Event()
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        def setup():
            r = sim.Simulation(dict(radars=[], storms=[dict(x=0, y=0)], domain=dict(mode='fixed', size_km=64),
                                    physics=dict(suite='', mp_physics=10), seed=args.seed))
            r.run_dir = pathlib.Path(tmp) / 'model'
            r.build()
            for _ in range(args.spinup): r.engine.step()
            if args.nested:
                r.engine.tornado_box(0, 0, 8, args.detail)
                for _ in range(3): r.engine.step()
                assert r.engine.nest_patches(), 'no active nest'
            cp.cuda.Device().synchronize()
            print('ready', r.engine.t, 'nests', len(r.engine.nest_patches()), flush=True)
            return r

        def measure(r, count=None, seconds=None, idle=False):
            start = time.monotonic(); t = r.engine.t; at = start; before = t; i = 0
            while (i < count if count is not None else (time.monotonic() - start < seconds and not done.is_set())):
                check_deadline()
                if idle:
                    time.sleep(.05)
                else:
                    with r.lock:
                        r.engine.step()
                        cp.cuda.get_current_stream().synchronize()
                    r.lock.hand_over()
                i += 1
                now = time.monotonic()
                if now - at >= 2 and not idle:
                    clock.update(speed=(r.engine.t - before) / (now - at), nests=[p.id for p in r.engine.nest_patches()])
                    before = r.engine.t; at = now
                if reports and reports[-1].get('error'): raise RuntimeError(reports[-1]['error'])
                if browser is not None and browser.poll() not in (0, None): raise RuntimeError('Edge exited during the test')
            wall = time.monotonic() - start
            return dict(steps=i, model_seconds=r.engine.t - t, wall_seconds=wall, speed=(r.engine.t - t) / wall)

        import gc
        result = None
        try:
            if not fixture:
                r = setup()
                measure(r, 8)
                del r; gc.collect()
            if fixture:
                closed = dict(speed=2, steps=None, fixture=True)
            elif args.closed_speed:
                closed = dict(speed=args.closed_speed, steps=None, reused=True)
            else:
                r = setup()
                closed = measure(r, seconds=args.seconds)
                print('closed', closed, flush=True)
                del r; gc.collect()
            cp.get_default_memory_pool().free_all_blocks()
            if fixture:
                from types import SimpleNamespace
                r = SimpleNamespace(engine=SimpleNamespace(t=0))
                clock.update(speed=2, testdrive=True)
            else:
                r = setup()
                server.APP.sim = r
                clock.update(speed=closed['speed'], nests=[p.id for p in r.engine.nest_patches()],
                             tornado={'dx': float(r.engine.tornado.chain[-1].env.grid.dx)} if args.nested else None)
            browser = subprocess.Popen([args.browser, '--headless', '--edge-skip-compat-layer-relaunch', '--no-first-run', '--disable-background-networking',
                *(['--disable-gpu-vsync', '--disable-frame-rate-limit'] if args.uncapped else []), '--disable-extensions', '--disable-sync', '--disable-component-update', '--no-default-browser-check',
                f'--window-size={width},{height}', '--user-data-dir=' + str(pathlib.Path(args.profile_dir or tmp + '/edge').resolve()),
                'http://127.0.0.1:' + str(srv.server_port) + '/check'], env=os.environ.copy(), stderr=subprocess.PIPE)
            def logs():
                for msg in browser.stderr:
                    if any(k in msg for k in (b'FATAL', b'GPU process', b'crashpad')): print(msg[:200], flush=True)
            threading.Thread(target=logs, daemon=True).start()
            if not compiled.wait(120): raise RuntimeError('WebGL initialization stalled (no /clock or report in 120 s)')
            if reports: raise RuntimeError(reports[-1].get('error', reports[-1]))
            resume.set()
            for _ in range(24):
                if ready.wait(5): break
                check_deadline()
                if browser.poll() not in (0, None): raise RuntimeError(f'Browser exited early ({browser.returncode})')
                print('Waiting for warm renderer', len(reports), flush=True)
            else:
                raise RuntimeError('No WebGL report within 120 s')
            if reports[-1].get('error'): raise RuntimeError(reports[-1]['error'])
            time.sleep(2)                 # let the page settle on the policy's level before timing
            threading.Thread(target=smi_loop, args=(smi_stop,), daemon=True).start()
            phase['measure'] = True
            time.sleep(.6)                # the page restarts its camera path clock at this point
            begin = len(reports)
            if args.model_idle:
                opened = measure(r, seconds=args.seconds, idle=True)
            else:
                opened = measure(r, closed['steps']) if closed.get('steps') else measure(r, seconds=args.seconds)
            time.sleep(1.2)
            samples = reports[begin:]
            smi_stop.set()
            print('opened', opened, 'samples', len(samples), flush=True)
            if any('error' in s for s in samples): raise RuntimeError(samples[-1])
            if not samples: raise RuntimeError('No browser samples during the measured phase')
            elapsed = sum(s['interval'] for s in samples) / 1000
            if elapsed < opened['wall_seconds'] * .85: raise RuntimeError(f'Missing frame telemetry ({elapsed:.1f} of {opened["wall_seconds"]:.1f} s)')
            gpu = next((s.get('gpu') for s in stages if s.get('gpu')), samples[0].get('gpu', ''))
            if 'swiftshader' in gpu.lower(): raise RuntimeError('Software WebGL renderer, cannot compare GPU performance')
            ready_stage = next((s for s in stages if s.get('stage') == 'ready'), {})
            result = dict(harness='chase_gpu_temporal', args=vars(args), gpu=gpu, timer_query=ready_stage.get('timer'),
                          sections_build=ready_stage.get('sections'), limits=ready_stage.get('limits'),
                          mode=args.mode, nested=args.nested, detail=args.detail if args.nested else None, path=args.path,
                          res=[width, height], closed=closed, opened=opened,
                          retained=None if args.model_idle else r3(opened['speed'] / closed['speed']),
                          **summarize(samples),
                          nvidia_smi=dict(mem_mb_max=max((x['mem_mb'] for x in smi), default=None),
                                          util_mean=r3(statistics.mean(x['util'] for x in smi)) if smi else None, n=len(smi), samples=smi),
                          source=str(source), scene_version=scene_version(), web=str(server.WEB), mature=plan,
                          screenshots=saved)
            short = {k: result[k] for k in ('mode', 'nested', 'path', 'res', 'avg_fps', 'median_fps', 'low1_fps', 'retained')}
            short.update(frame_p99=result['frame_ms']['p99'], gpu_ms_p50=result['gpu_frame_ms']['p50'])
            if 'sections' in result: short['sections_ms'] = result['sections']['ms']
            print('RESULT', json.dumps(short), flush=True)
            if args.output:
                pathlib.Path(args.output).parent.mkdir(parents=True, exist_ok=True)
                pathlib.Path(args.output).write_text(json.dumps(dict(result, frames=samples), indent=1))
        finally:
            smi_stop.set()
            resume.set()
            if browser is not None:
                if browser.poll() is None:
                    if sys.platform == 'win32':  # this Edge and its own GPU / renderer children only
                        subprocess.run(['taskkill', '/T', '/F', '/PID', str(browser.pid)], capture_output=True)
                    else:
                        browser.terminate()
                try: browser.wait(timeout=15)
                except subprocess.TimeoutExpired: browser.kill()
                if sys.platform == 'win32':          # Edge can start itself again under another id: none on our profile folder may outlive the run
                    from tests.cloud_suite import leftovers
                    leftovers(args.profile_dir or tmp + '/edge')
            srv.shutdown(); srv.server_close()
    return result


if __name__ == '__main__':
    main()
