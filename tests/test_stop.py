"""Exercise the real HTTP and simulation worker with a controllable device step."""
from pathlib import Path
import http.client
import json
import threading
import time
import tempfile
import unittest
from unittest.mock import Mock, patch
from arhtmodelviewer import server, sim

class StopTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.run=sim.Simulation({})
        self.run.run_dir=Path(temp.name)
        self.entered=threading.Event()
        self.resume=threading.Event()
        self.saved=[]
        self.run._autosave=lambda wait=False:self.saved.append(wait)
        self.run._cached_info={'status':'running','run_id':self.run.run_id}
        self.http=server._Server(('127.0.0.1',0),server.Handler)
        threading.Thread(target=self.http.serve_forever,kwargs={'poll_interval':.02},daemon=True).start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)
        for p in [patch.object(server.APP,'sim',self.run),patch.object(sim,'free_gpu')]:
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.run.stop)
        self.addCleanup(self.resume.set)

    def request(self,path,body=None):
        conn=http.client.HTTPConnection('127.0.0.1',self.http.server_port,timeout=1)
        try:
            conn.request('GET' if body is None else 'POST',path,None if body is None else json.dumps(body))
            r=conn.getresponse()
            return r.status,json.loads(r.read())
        finally:
            conn.close()

    def block(self):
        self.entered.set()
        self.resume.wait(4)

    def check_stop(self):
        self.run.start()
        self.assertTrue(self.entered.wait(3),self.run.error)
        self.assertEqual(self.request('/api/run/stop',{'run_id':'old'})[0],409)
        self.assertFalse(self.run._stop.is_set())
        t=time.perf_counter()
        code,data=self.request('/api/run/stop',{'run_id':self.run.run_id})
        print('Stop acknowledgement (ms)',round(1000*(time.perf_counter()-t),1))
        self.assertEqual((code,data['status']),(200,'stopping'))
        self.assertTrue(self.run.stopping)
        self.assertEqual(self.request('/api/state')[1]['status'],'stopping')
        self.assertEqual(self.request('/api/run/stop',{})[0],200)
        self.resume.set()
        self.run._thread.join(2)
        self.assertFalse(self.run._thread.is_alive())
        self.assertEqual(self.run.status,'stopped',self.run.error)
        self.assertEqual(self.saved,[True])

    def test_build(self):
        self.run.build=self.block
        self.check_stop()

    def test_device_step(self):
        self.run.engine=Mock(t=0.,dt=1.,patches=[1])
        self.run.engine.step.side_effect=self.block
        self.check_stop()
        self.run.engine.step.assert_called_once()
        self.run.engine.release_gpu.assert_called_once()

    def test_paused(self):
        self.run.engine=Mock(t=0.,dt=1.,patches=[1])
        self.run.pause()
        self.run.start()
        for _ in range(100):
            if self.run.status=='paused':break
            time.sleep(.005)
        self.assertEqual(self.run.status,'paused')
        self.run.request_stop()
        self.run._thread.join(1)
        self.assertEqual(self.run.status,'stopped')
        self.run.engine.step.assert_not_called()
