"""Windows/NVIDIA live engine + isolated Chase WebGL renderer benchmark. Run as python -m tests.chase_gpu."""
import argparse, json, pathlib, tempfile, subprocess, threading, time, statistics
import os
browser_env=os.environ.copy()
from arhtmodelviewer import sim,server
import cupy as cp

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--seconds',type=float,default=30)
    parser.add_argument('--mode',choices=['auto','sim','off'],default='auto')
    parser.add_argument('--nested',action='store_true')
    parser.add_argument('--output')
    parser.add_argument('--detail',choices=['high','ultra','extreme'],default='high')
    parser.add_argument('--browser',default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args=parser.parse_args()
    compiled=threading.Event()
    resume=threading.Event()
    reports=[]
    ready=threading.Event()
    clock=dict(status='running',run_id='test',speed=1,mode=args.mode,nests=[])
    class Handler(server.Handler):
        def do_GET(self):
            if self.path=='/favicon.ico': return self._send(204,b'')
            if self.path=='/check':
                return self._send(200,pathlib.Path('tests/chase_gpu.html').read_bytes(),'text/html')
            if self.path=='/clock':
                compiled.set()
                if not resume.is_set(): return self._json({'waiting':True})
                return self._json(clock)
            if self.path.startswith('/api/volume?') and not ready.is_set(): print('Fetching warmup volume',flush=True)
            if self.path.startswith(('/static/js/','/api/volume?')):
                return super().do_GET()
            self.send_error(404)
        def do_POST(self):
            if self.path!='/report':
                return self.send_error(404)
            d=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            if 'stage' in d:
                print(d,flush=True)
                return self._json({})
            d['wall']=round(time.monotonic(),3)
            reports.append(d)
            compiled.set()
            if 'error' in d or (d.get('volumes',0)>=3 and d.get('fps',0)>0): ready.set()
            self._json({})
    srv=server._Server(('127.0.0.1',0),Handler)
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        def setup():
            r=sim.Simulation(dict(radars=[],storms=[dict(x=0,y=0)],domain=dict(mode='fixed',size_km=64),
                                  physics=dict(suite='',mp_physics=10)))
            r.run_dir=pathlib.Path(tmp)/'model'
            r.build()
            for _ in range(4): r.engine.step()
            if args.nested:
                r.engine.tornado_box(0,0,8,args.detail)
                for _ in range(3): r.engine.step()
                assert r.engine.nest_patches(), 'no active nest'
            cp.cuda.Device().synchronize()
            print('ready',r.engine.t,'nests',len(r.engine.nest_patches()),flush=True)
            return r
        def measure(r,count=None):
            start=time.monotonic()
            t=r.engine.t
            at=start
            before=t
            i=0
            while (i<count if count else time.monotonic()-start<args.seconds):
                with r.lock:
                    r.engine.step()
                    cp.cuda.get_current_stream().synchronize()
                r.lock.hand_over()
                i+=1
                now=time.monotonic()
                if now-at>=2:
                    clock.update(speed=(r.engine.t-before)/(now-at),nests=[p.id for p in r.engine.nest_patches()])
                    before=r.engine.t
                    at=now
                if reports and reports[-1].get('error'): raise RuntimeError(reports[-1])
            return dict(steps=i,model_seconds=r.engine.t-t,wall_seconds=time.monotonic()-start,
                        speed=(r.engine.t-t)/(time.monotonic()-start))
        browser=None
        try:
            r=setup()
            # Warm the model's initially compiled kernels on an independent copy.
            measure(r,8)
            import gc
            del r
            gc.collect()
            r=setup()
            baseline=measure(r)
            print('closed',baseline,flush=True)
            del r
            import gc
            gc.collect()
            cp.get_default_memory_pool().free_all_blocks()
            r=setup()
            server.APP.sim=r
            clock.update(speed=baseline['speed'],nests=[p.id for p in r.engine.nest_patches()],
                         tornado={'dx':float(r.engine.tornado.chain[-1].env.grid.dx)} if args.nested else None)
            browser=subprocess.Popen([args.browser,'--headless','--edge-skip-compat-layer-relaunch','--no-first-run','--disable-background-networking',
                '--disable-extensions','--disable-sync','--disable-component-update','--no-default-browser-check',
                '--user-data-dir='+tmp+'/edge','http://127.0.0.1:'+str(srv.server_port)+'/check'],
                env=browser_env,stderr=subprocess.PIPE)
            def logs():
                for msg in browser.stderr:
                    if any(k in msg for k in (b'FATAL',b'GPU process',b'crashpad')): print(msg[:200])
            threading.Thread(target=logs,daemon=True).start()
            if not compiled.wait(120):
                raise RuntimeError("WebGL initialization stalled")
            if reports:
                raise RuntimeError(reports[-1])
            resume.set()
            for _ in range(12):
                if ready.wait(5): break
                if browser.poll() is not None: raise RuntimeError('Edge exited early')
                print('Waiting for warm renderer',reports[-1:] or 'no frames yet',flush=True)
            else: raise RuntimeError('No WebGL report within 60 s')
            print(reports[-1],flush=True)
            if reports[-1].get('error'):raise RuntimeError(reports[-1])
            begin=len(reports)
            opened=measure(r,baseline['steps'])
            samples=reports[begin:]
            print('renderer exit',browser.poll(),'opened',opened,'samples',len(samples),flush=True)
            if any('error' in sample for sample in samples): raise RuntimeError(samples[-1])
            elapsed=sum(s['interval'] for s in samples)/1000
            if browser.poll() is not None: raise RuntimeError('Browser exited during the test')
            if elapsed<opened['wall_seconds']*.85: raise RuntimeError('Missing frame telemetry')
            if not samples or samples[-1]['volumes']<=reports[begin-1]['volumes']:
                raise RuntimeError('Insufficient browser samples')
            if 'swiftshader' in reports[0]['gpu'].lower():
                raise RuntimeError('Software WebGL renderer, cannot compare GPU performance')
            result=dict(mode=args.mode,detail=args.detail if args.nested else None,avg_fps=sum(s['frames'] for s in samples)/elapsed,closed=baseline,opened=opened,retained=opened['speed']/baseline['speed'],
                        median_fps=statistics.median(d['fps'] for d in samples),last=samples[-1])
            print(result,flush=True)
            if args.output:
                pathlib.Path(args.output).write_text(json.dumps(dict(result,frames=samples),indent=2))
        finally:
            resume.set()
            if browser is not None:
                if browser.poll() is None: browser.terminate()
                browser.wait(timeout=15)
            srv.shutdown()
            srv.server_close()
if __name__=='__main__': main()
