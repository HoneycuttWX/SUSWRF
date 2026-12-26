import unittest
from concurrent.futures import Future
from types import SimpleNamespace as N
from unittest.mock import patch
from arhtmodelviewer import runahead

class BufferTests(unittest.TestCase):
    def setUp(self):
        self.display=0
        self.sim=N(engine=N(t=1),settings={'speed_limit':1},display_t=lambda:self.display)
        self.tape=runahead.Tape(self.sim)
        self.tape.ask('near','vol',dict(field='cloud',wind=True,far=False,tier=1))
    def frame(self,t,d):
        self.sim.engine.t=t
        self.display=d
        self.tape.record()
    @patch.object(runahead,'queue_volume')
    def test_clock(self,queue):
        def make(sim,args):
            f=Future()
            f.set_result((sim.engine.t,b'frame'))
            return f
        queue.side_effect=make
        self.frame(1,1)
        queue.assert_not_called()
        self.frame(2,1)
        self.assertIsNone(self.tape.at('near',1))
        self.frame(3,2)
        self.frame(4,3)
        self.assertEqual(queue.call_count,2)
        self.assertEqual(self.tape.at('near',3),(2,b'frame'))
        self.assertEqual(self.tape.at('near',4),(4,b'frame'))
        self.tape.clear()
        self.assertIsNone(self.tape.at('near',4))
    @patch.object(runahead,'queue_volume')
    def test_backpressure(self,queue):
        queue.return_value=Future()
        for t in range(1,20): self.frame(t,t-1)
        queue.assert_called_once()
        self.assertIsNone(self.tape.at('near',18))
        queue.return_value.set_result((1,b'early'))
        self.assertEqual(self.tape.at('near',18),(1,b'early'))
    @patch.object(runahead,'queue_volume')
    def test_rollback(self,queue):
        queue.return_value=Future()
        queue.return_value.set_result((10,b'later'))
        self.frame(10,9)
        self.frame(3,3)
        self.assertIsNone(self.tape.at('near',3))

    @patch.object(runahead,'queue_volume')
    def test_busy_preserves_previous(self,queue):
        done=Future()
        done.set_result((1,b'old'))
        pending=Future()
        queue.side_effect=[done,pending]
        self.frame(1,0)
        self.frame(3,2)
        self.frame(4,3)
        self.assertEqual(self.tape.at('near',3),(1,b'old'))
        pending.set_result((3,b'new'))
        self.assertEqual(self.tape.at('near',3),(3,b'new'))
