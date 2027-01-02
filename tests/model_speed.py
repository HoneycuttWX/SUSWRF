"""Model speed and parity: one seeded storm run without the page, timed after a warm-up, its state hashed.

    runtime/venv/Scripts/python.exe tests/model_speed.py SCENE [--warm MIN] [--time MIN] [--prof] [--save FILE] [--set JSON]

SCENE: storm (one 1 km storm), wide (a fixed 400 km domain, three storms), zoom (the storm with a High tornado zoom),
full (storm, through the run loop: radar, frames, warnings).  Two builds that print the same hash made the same storm,
bit for bit.  --save keeps the final fields for a difference when the hash moves."""
import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
a = argparse.ArgumentParser()
a.add_argument("scene", choices=("storm", "wide", "zoom", "full"))
a.add_argument("--warm", type=float, default=30.0)
a.add_argument("--time", type=float, default=20.0)
a.add_argument("--prof", action="store_true")
a.add_argument("--cprof", default="")
a.add_argument("--save", default="")
a.add_argument("--set", default="{}")
o = a.parse_args()

import numpy as np                                                        # noqa: E402
from arhtmodelviewer.profiler import PROF                                  # noqa: E402
from arhtmodelviewer.sim import Simulation                                 # noqa: E402
import cupy as cp                                                          # noqa: E402


def start(x, y):
    return dict(x=x, y=y, kind="nudge", motion="rm", strength=10.0, radius=10000)


s = {"seed": 7, "grid": "1km", "terrain": {"on": False}, "storms": [start(0.0, 0.0)]}
if o.scene != "full":
    s["radars"] = []
if o.scene == "wide":
    s["domain"] = {"mode": "fixed", "size_km": 400.0, "max_km": 0.0, "storm_patches": False}
    s["storms"] = [start(0.0, -100e3), start(0.0, 0.0), start(0.0, 100e3)]
s.update(json.loads(o.set))
from arhtmodelviewer.cpucores import prefer_fast                            # noqa: E402

prefer_fast()                    # as the app's run loop does: on a slow core the same run takes twice as long
sim = Simulation(s)
sim.build()
e = sim.engine
print("physics", e.env.physics.suite or e.env.physics.mp_physics, "grid", e.env.grid.label, flush=True)


def sync():
    cp.cuda.Device().synchronize()


def digest():
    h = hashlib.sha256()
    for p in e.patches + e.nest_patches():
        for n in ("u", "v", "w", "thp", "php", "mup", "qv", "qc", "qr", "qi", "qs", "qg"):
            v = getattr(p.state, n, None)
            if v is not None:
                h.update(cp.asnumpy(v).tobytes())
    return h.hexdigest()[:16]


def run_to(t):
    if o.scene == "full":
        while e.t < t:
            time.sleep(0.002)
            if sim.error:
                sys.exit(f"run failed: {sim.error}")
    else:
        while e.t < t:
            e.step()
    sync()


if o.scene == "full":
    sim.start()
run_to(o.warm * 60)
if o.scene == "zoom":
    p = e.patches[0]
    k, j, i = np.unravel_index(int(p.state.w.argmax()), p.state.w.shape)
    e.tornado_box(p.world_x0() + (i + .5) * 1000, p.world_y0() + (j + .5) * 1000, 10.0, "high")
    run_to(e.t + 60)
for p in e.patches + e.nest_patches():
    print("grid", p.rect.nx, p.rect.ny, p.state.thp.shape[0], "dx", p.env.grid.dx)
if o.prof:
    PROF.start(600)
if o.cprof:
    import cProfile
    pr = cProfile.Profile()
    pr.enable()
n0, t0, w0, c0 = e.nstep, e.t, time.perf_counter(), time.process_time()
run_to(t0 + o.time * 60)
w, c, n = time.perf_counter() - w0, time.process_time() - c0, e.nstep - n0
if o.cprof:
    pr.disable()
    pr.dump_stats(o.cprof)
print(f"RESULT {o.scene} steps {n} ms/step {1000 * w / n:.2f} cpu-ms/step {1000 * c / n:.2f} "
      f"speed {(e.t - t0) / w:.1f}x model-s {e.t - t0:.0f}", flush=True)
if o.prof:
    for k, v in sorted(PROF.acc.items(), key=lambda q: -q[1])[:16]:
        print(f"  {1000 * v / n:8.2f} ms/step  python {100 * PROF.issue[k] / max(v, 1e-9):3.0f} %  {k}")
if o.scene != "full":
    print("hash", digest(), "wmax", float(max(p.state.w.max() for p in e.patches)), flush=True)
if o.save:
    np.savez(o.save, **{n: cp.asnumpy(getattr(e.patches[0].state, n)) for n in ("u", "v", "w", "thp", "qv", "qr")})
sys.stdout.flush()
os._exit(0)
