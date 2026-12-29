import threading, http.client,json,time,os,struct,zlib,statistics
from types import SimpleNamespace as N
from concurrent.futures import ThreadPoolExecutor
from arhtmodelviewer import server as s,volume, chaseperf as perf

def run():
    import cupy as cp, numpy as np
    perf.players.start()
    assert perf.players.proc.pid != os.getpid()
    srv=s._Server(('127.0.0.1',0),s.Handler)
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    def req(path,body=None,token=None,remote=True):
        c=http.client.HTTPConnection('127.0.0.1',srv.server_port,timeout=60)
        h={'Host':'chase.test'} if remote else {}
        if token:h['X-Chase-Token']=token
        c.request('GET' if body is None else 'POST','/api/'+path,None if body is None else json.dumps(body),h)
        r=c.getresponse()
        data=r.read()
        c.close()
        assert r.status==200,(r.status,data[:100])
        return json.loads(data) if 'json' in r.getheader('Content-Type','') else zlib.decompress(data)
    info=req('c/host',{'on':True},remote=False)
    tokens=[req('c/join',{'code':info['code'],'name':'Car'+str(i)})['token'] for i in range(3)]
    print('joined',len(tokens),flush=True)
    grids=[]; fields={}
    n=112; m=18
    for i,dx in enumerate([1000,250,100,50,25]):
        def arr(z=m,y=n,x=n):return cp.random.random((z,y,x),dtype=cp.float32)
        st=N(p=arr(),u=arr(x=n+1),v=arr(y=n+1),w=arr(z=m+1))
        setattr(st,volume.CLOUD_SPECIES[0],arr()*.0001)
        setattr(st,volume.PRECIP_SPECIES[0],arr()*.0001)
        grids.append(N(id=i,state=st,env=N(grid=N(dx=dx),motion=(0,0))))
        fields[i]=N(nx=n,ny=n,dx=dx,x0=-n*dx/2,y0=-n*dx/2,patch_id=i,z_h=np.linspace(10,17000,m))
    cp.cuda.Device().synchronize()
    s.APP.sim=N(lock=threading.Lock(),engine=N(t=1.,patches=grids[:1],nest_patches=lambda:grids[1:]),env=None,
        vol_fields=(fields,1.),run_dir='test',ra_on=lambda:False)
    def sync(i):
        a=time.perf_counter()
        d=req('c/sync',{'s':{'p':[1,2,3],'q':[0,0,0,1],'v':[4,5,6],'st':[0,0],'sp':[0]*4,'L':[0]*4,'wx':[5,6,7]}},tokens[i])
        assert 'sync_ms' in d
        return (time.perf_counter()-a)*1000
    def sky(i,tier):
        data=req('volume?field=cloud&wind=1&x0=-50&y0=-50&x1=50&y1=50&adaptive='+str(tier),token=tokens[i])
        head=json.loads(data[4:4+struct.unpack('<I',data[:4])[0]])
        return (head['nx'],head['nz'],len(head['insets']),len(data))
    print('baseline',sync(0))
    s.APP.sim.lock.acquire()
    try:
        assert sync(1)<500
    finally:
        s.APP.sim.lock.release()
    assert req('c/host',remote=False)['on']
    with ThreadPoolExecutor(8) as pool:
        jobs=[pool.submit(sky,i,0) for i in range(3)]
        samples=[]
        while not all(j.done() for j in jobs) or len(samples)<30:
            samples.extend(pool.map(sync,range(3)))
            time.sleep(.05)
        print('full', [j.result() for j in jobs], 'cache',len(perf.weather.jobs))
        print('local RTT median,p95,max',statistics.median(samples),statistics.quantiles(samples,n=20)[-1],max(samples))
        print('mid',sky(0,1))
        print('low',sky(0,2))
        assert perf.weather.clients[tokens[0]][0] == 2 and perf.weather.clients[tokens[1]][0] == 0
    assert len(req('c/players',remote=False)['players'])==3
    print('stats',req('c/host',remote=False)['stats'])
    assert req('c/role',{'spectate':True},tokens[1])['spectate']
    req('c/leave',{},tokens[2])
    req('c/host',{'on':False},remote=False)
    assert not perf.players.call('enabled')
    srv.shutdown()
    srv.server_close()
    print('PASS')
if __name__=='__main__':
    try:run()
    finally:perf.players.close()

