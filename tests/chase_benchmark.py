"""Run from a patch root with python tests/chase_benchmark.py [--base ../3.4.6]."""
import sys, argparse, time, json, statistics, struct, zlib, threading, http.client
from pathlib import Path
from types import SimpleNamespace as N
from concurrent.futures import ThreadPoolExecutor

class TimedLock:
    def __init__(self):
        self.lock = threading.Lock()
        self.times = []
    def __enter__(self):
        self.lock.acquire()
        self.start = time.perf_counter()
        return self
    def __exit__(self,*exc):
        self.times.append(round(1000*(time.perf_counter()-self.start),3))
        self.lock.release()

def grids(cp, np, volume, nested):
    cp.random.seed(346)
    fields, patches = {}, []
    n, m = 112, 18
    for i,dx in enumerate([1000,250,100,50,25] if nested else [1000]):
        def arr(z=m,y=n,x=n):
            return cp.random.random((z,y,x),dtype=cp.float32)
        st=N(p=arr(),u=arr(x=n+1),v=arr(y=n+1),w=arr(z=m+1))
        for species in (volume.CLOUD_SPECIES,volume.PRECIP_SPECIES):
            setattr(st,species[0],arr()*.0001)
        patches.append(N(id=i,state=st,env=N(grid=N(dx=dx),motion=(0,0))))
        fields[i]=N(nx=n,ny=n,dx=dx,x0=-n*dx/2,y0=-n*dx/2,patch_id=i,z_h=np.linspace(10,17000,m))
    cp.cuda.Device().synchronize()
    return fields, patches

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--base',default='.')
    parser.add_argument('--repeat',type=int,default=5)
    parser.add_argument('--output')
    args=parser.parse_args()
    sys.path.insert(0,str(Path(args.base).resolve()))
    from arhtmodelviewer import server as s,volume
    import cupy as cp, numpy as np
    srv=s._Server(('127.0.0.1',0),s.Handler)
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    rows=[]
    def request(tier):
        conn=http.client.HTTPConnection('127.0.0.1',srv.server_port,timeout=90)
        start=time.perf_counter()
        conn.request('GET','/api/volume?field=cloud&wind=1&x0=-50&y0=-50&x1=50&y1=50&adaptive='+str(tier))
        r=conn.getresponse()
        data=r.read()
        conn.close()
        assert r.status==200,r.status
        elapsed=round((time.perf_counter()-start)*1000,2)
        if r.getheader('Content-Encoding')=='deflate':
            data=zlib.decompress(data)
        h=json.loads(data[4:4+struct.unpack('<I',data[:4])[0]])
        assert h['t']==eng.t
        return elapsed,len(data),len(h['insets']),zlib.crc32(data)
    try:
        for nested in (False,True):
            fields,patches=grids(cp,np,volume,nested)
            eng=N(t=0.,patches=patches[:1],nest_patches=lambda:patches[1:])
            lock=TimedLock()
            s.APP.sim=N(lock=lock,engine=eng,env=None,vol_fields=(fields,0.),run_dir='bench',ra_on=lambda:False)
            for tier,clients in [(0,1),(0,4),(1,1),(2,1)]:
                vals=[]
                with ThreadPoolExecutor(clients) as pool:
                    for n in range(args.repeat+1):
                        eng.t+=1
                        lock.times.clear()
                        result=list(pool.map(request,[tier]*clients))
                        assert len(set(x[3] for x in result))==1
                        if n:
                            vals.append([sum(lock.times),max(x[0] for x in result),len(lock.times)])
                row=dict(nested=nested,tier=tier,clients=clients,lock_ms=round(statistics.median(v[0] for v in vals),2),
                         response_ms=statistics.median(v[1] for v in vals),builds=statistics.median(v[2] for v in vals),
                         bytes=result[0][1],insets=result[0][2],crc=result[0][3],samples=vals)
                rows.append(row)
                print({k:v for k,v in row.items() if k!='samples'},flush=True)
    finally:
        srv.shutdown()
        srv.server_close()
    if args.output:
        Path(args.output).write_text(json.dumps(rows,indent=2))

if __name__=='__main__':
    main()
