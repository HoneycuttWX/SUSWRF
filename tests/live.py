from arhtmodelviewer import server as s, chaseperf as perf
import subprocess, threading
if __name__=='__main__':
    perf.players.start()
    srv=s._Server(('127.0.0.1',0),s.Handler)
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    try:
        import time
        from types import SimpleNamespace as N
        from unittest.mock import patch
        sim=N(engine=N(t=37),lock=threading.Lock(),tape=N(ask=lambda *args:None),ra_on=lambda:False)
        s.APP.sim=sim
        mock=N(headers={},client_address=['127.0.0.1'],_json=lambda data:data,_send=lambda code,b:code)
        sample=[{'u':14}]
        with patch('arhtmodelviewer.chase.air',return_value=sample) as air:
            q={'p':'1,1','grid':'1'}
            assert s.Handler._chase_air(mock,q)['t']==37
            sample[0]['u']=30
            with sim.lock:
                snap=s.Handler._chase_air(mock,q)
                assert snap['stale'] and snap['air'][0]['u']==14
                assert s.Handler._chase_air(mock,{'p':'1500,1500','grid':'1'})==204
                assert air.call_count==1
        s.APP.sim=None
        token=perf.players.call('join',{'name':'sequence test'},'127.0.0.1',True)['token']
        perf.players.call('sync',token,{'seq':2,'s':{'p':[1,0,0],'v':[0,0,0]}})
        assert perf.players.call('sync',token,{'seq':1,'s':{}})['discarded']
        perf.players.call('leave',token)
        print('stale message rejected')
        print('snapshot checks passed')
        subprocess.run(['node','tests/live.cjs',str(srv.server_port)],check=True,timeout=22)
    finally:
        srv.shutdown()
        srv.server_close()
        perf.players.close()
