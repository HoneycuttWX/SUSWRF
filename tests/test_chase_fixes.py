"""Chase mode's damage map (no gaps in a tornado's path) and what is shown while a run is paused."""
import queue
import threading
import time
import unittest
from types import SimpleNamespace as NS
from unittest.mock import patch

import numpy as np

from arhtmodelviewer import chase
from arhtmodelviewer.runahead import Tape
from arhtmodelviewer.sim import HandOverLock, Simulation


def covers(dx, cell):
    x0, y0, n = -517.3, 1204.9, 9
    jj, ii = (a.ravel() for a in np.meshgrid(np.arange(n), np.arange(n), indexing="ij"))
    g = np.random.default_rng(3).uniform(30, 90, n * n)
    with patch.dict(chase._DMG, run="r", fine={}, coarse={}, ver=0, asked=0.0, sim=None, thread=None):
        fine = cell == chase.DMG_FINE
        with patch.object(chase, "DMG_FINE_DX", 1e9 if fine else 0.0), patch.object(chase, "_damage_loop", lambda s: None):
            chase._damage_merge([(fine, x0, y0, dx, jj, ii, g)])
            sim = NS(run_id="r")
            d = chase.damage(sim, (-100.0, -100.0, 100.0, 100.0))
            rows = d["fine" if fine else "coarse"]
            got = {(i, j): v for i, j, v in rows}
            assert len(got) == len(rows) and d["ver"] == 1      # each cell once
            chase._damage_merge([(fine, x0, y0, dx, jj, ii, g)])
            assert chase._DMG["ver"] == 1                       # the same gusts again raise nothing
            up = np.where(np.arange(g.size) == 0, 99.0, g)
            chase._damage_merge([(fine, x0, y0, dx, jj, ii, up)])
            new = chase.damage(sim, (-100.0, -100.0, 100.0, 100.0), 1)["fine" if fine else "coarse"]
            assert new and {v for *_, v in new} == {990}        # only what rose is sent
    for a in range(int(np.floor(x0 / cell)), int(np.ceil((x0 + n * dx) / cell))):
        for b in range(int(np.floor(y0 / cell)), int(np.ceil((y0 + n * dx) / cell))):
            over = ((x0 + ii * dx < (a + 1) * cell - 1e-3) & (x0 + (ii + 1) * dx > a * cell + 1e-3)
                    & (y0 + jj * dx < (b + 1) * cell - 1e-3) & (y0 + (jj + 1) * dx > b * cell + 1e-3))
            if over.any():
                assert got.get((a, b)) == round(g[over].max() * 10), (dx, cell, a, b)


class Chase(unittest.TestCase):
    def test_damage_covers_the_models_cells(self):
        for dx in (12.5, 25.0, 33.3, 70.0, 100.0, 111.1):
            covers(dx, chase.DMG_FINE)
        for dx in (166.7, 250.0, 333.3, 1000.0, 1333.0):
            covers(dx, chase.DMG_COARSE)

    def test_a_paused_run_shows_one_time(self):
        s = object.__new__(Simulation)
        s.settings = {"speed_limit": 1.0, "run_ahead": {"on": True, "lead": 30.0}, "gpu": {"max": False}}
        s.engine = NS(t=100.0, note=lambda *a: None, patches=[1], apply_gpu_mode=lambda: "")
        s.cmds, s.lock, s._stop, s._pause = queue.Queue(), HandOverLock(), threading.Event(), threading.Event()
        s._disp, s._disp_lock, s._last_lim, s._thread, s._held = None, threading.Lock(), 1.0, None, None
        s.status, s.run_id, s.tape = "x", "t", Tape(s)
        s._pause.set()
        th = threading.Thread(target=s._run, daemon=True)
        th.start()
        try:
            time.sleep(0.3)
            s.tape.touch()                                  # chase mode opens: shown 30 s behind the model
            s._disp, s._model0, s.wall_start, s._held = None, 70.0, time.perf_counter(), None
            time.sleep(0.3)
            seen = []
            for _ in range(12):
                s.tape.touch()
                seen.append(s.display_t())
                time.sleep(0.1)
            assert s.status == "paused"
            assert 69.9 < seen[0] < 71.5                            # held where it was shown, not at the model's 100 s
            assert max(seen) - min(seen) < 1e-6, seen
            assert abs(s._model0 - seen[0]) < 1e-6                  # and it goes on from there
            assert time.perf_counter() - s.wall_start < 0.2
        finally:
            s._stop.set()
            th.join(5)


if __name__ == "__main__":
    unittest.main()
