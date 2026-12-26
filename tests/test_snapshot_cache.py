import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from arhtmodelviewer.chaseperf import Weather

class Cache(unittest.TestCase):
    def setUp(self):
        self.w=Weather()
        self.addCleanup(self.w.work.shutdown)
    def test_shared(self):
        called=[]
        def load(step):
            return self.w.get(('r',1,2,step,'box'),lambda:called.append(step) or step)
        with ThreadPoolExecutor(4) as pool:
            self.assertEqual(list(pool.map(load,[1,1,1,1])),[1]*4)
        self.assertEqual(called,[1])
        self.assertEqual(load(2),2)
    def test_superseded(self):
        import time
        started=threading.Event()
        gate=threading.Event()
        def blocked():
            started.set()
            gate.wait(4)
            return 0
        with ThreadPoolExecutor(3) as pool:
            base=('r',1,2)
            first=pool.submit(self.w.get,base+(0,'a'),blocked)
            self.assertTrue(started.wait(2))
            old=pool.submit(self.w.get,base+(1,'b'),lambda:1)
            for _ in range(100):
                if len(self.w.jobs)==2:break
                time.sleep(.005)
            new=pool.submit(self.w.get,base+(2,'b'),lambda:2)
            self.assertIsNone(old.result(timeout=2))
            gate.set()
            self.assertEqual(first.result(),0)
            self.assertEqual(new.result(),2)
    def test_retry(self):
        k=('r',1,2,1,'a')
        with self.assertRaises(ZeroDivisionError):
            self.w.get(k,lambda:1/0)
        self.assertEqual(self.w.get(k,lambda:42),42)
