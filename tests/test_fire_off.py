"""A run without a fire: the fire's and the smoke's code is never even loaded, so it can neither cost nor change it."""
import pathlib
import subprocess
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
RUN = r"""
import pathlib, sys, tempfile
from arhtmodelviewer import sim
with tempfile.TemporaryDirectory() as d:
    r = sim.Simulation(dict(radars=[], grid='1km', grid_motion='none', seed=7, sounding=dict(analytic=dict(cape=2500)),
                            domain=dict(mode='fixed', size_km=48, size_km_y=48), physics=dict(suite=''), storms=[dict(x=0, y=0, t0_min=0)],
                            fire=dict(on=False, ignitions=[dict(x=0, y=0, at_min=0)])))
    r.run_dir = pathlib.Path(d)
    r.build()
    for _ in range(5):
        r.engine.step()
        r._wild_step()
    assert r.engine.t > 0 and r.engine.patches, 'the run did not go'
    assert r.fire is None and r.winter is None
    assert 'fire' not in r.wild(0.0, 0.0)
    bad = [m for m in ('fire', 'firefuel', 'smoke', 'winter') if 'arhtmodelviewer.' + m in sys.modules]
    assert not bad, bad
print('RAN')
"""


class FireOff(unittest.TestCase):
    def test_nothing_of_the_fire_runs(self):
        p = subprocess.run([sys.executable, "-c", RUN], cwd=ROOT, capture_output=True, text=True, timeout=240)
        self.assertEqual((p.returncode, p.stdout.strip().splitlines()[-1:]), (0, ["RAN"]), p.stderr[-2000:])


if __name__ == "__main__":
    unittest.main()
