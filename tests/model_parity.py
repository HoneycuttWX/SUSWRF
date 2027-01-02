"""Is a faster build's storm the same storm?  One seeded run, its storm measures every 5 model minutes, as JSON.

    runtime/venv/Scripts/python.exe tests/model_parity.py OUT.json [--snd FILE] [--minutes 80] [--nudge 0.0] [--set JSON]

A change that only moves rounding still moves a storm after an hour, as any tiny change does.  So run the old build
several times with --nudge (a start push a few millionths stronger) for the storm's own spread, and ask whether the
new build falls inside it.  ARHTMODELVIEWER_FAST_STEP=0 is the old step; --set merges settings (terrain, physics)."""
import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
a = argparse.ArgumentParser()
a.add_argument("out")
a.add_argument("--snd", default="")
a.add_argument("--minutes", type=float, default=80.0)
a.add_argument("--nudge", type=float, default=0.0)
a.add_argument("--set", default="{}")
o = a.parse_args()

from arhtmodelviewer.cpucores import prefer_fast                            # noqa: E402
from arhtmodelviewer.sim import Simulation                                 # noqa: E402
import cupy as cp                                                          # noqa: E402

prefer_fast()
s = {"seed": 7, "grid": "1km", "terrain": {"on": False}, "radars": [],
     "storms": [dict(x=0.0, y=0.0, kind="nudge", motion="rm", strength=10.0 * (1.0 + o.nudge), radius=10000)]}
if o.snd:
    s["sounding"] = {"file": o.snd}
s.update(json.loads(o.set))
sim = Simulation(s)
sim.build()
e = sim.engine
rows, nxt, w0 = [], 300.0, time.perf_counter()
while e.t < o.minutes * 60:
    e.step()
    if e.t >= nxt:
        nxt += 300.0
        r = dict(t=round(e.t / 60), w=0.0, zeta=0.0, cold=0.0, rain=0.0, cells=0, finite=True)
        for p in e.patches:
            q, dx = p.state, p.env.grid.dx
            u, v = q.u[:12], q.v[:12]
            uc, vc = (u[:, :, 1:] + u[:, :, :-1]) / 2, (v[:, 1:, :] + v[:, :-1, :]) / 2
            z = ((vc[:, 1:-1, 2:] - vc[:, 1:-1, :-2]) - (uc[:, 2:, 1:-1] - uc[:, :-2, 1:-1])) / (2 * dx)
            r["w"] = max(r["w"], float(q.w.max()))
            r["zeta"] = max(r["zeta"], float(z.max()))
            r["cold"] = min(r["cold"], float(q.thp[0].min() - cp.median(q.thp[0])))
            r["rain"] += float(q.qr.sum(dtype=cp.float64))
            r["cells"] += int((q.w[20] > 10).sum())
            r["finite"] &= bool(cp.isfinite(q.w).all() and cp.isfinite(q.thp).all())
        rows.append(r)
json.dump({"rows": rows, "wall": time.perf_counter() - w0, "steps": e.nstep, "events": [x["text"] for x in e.events if x["kind"] in ("watchdog", "error")]}, open(o.out, "w"))
print(o.out, "wall", round(time.perf_counter() - w0, 1), rows[-1])
sys.stdout.flush()
os._exit(0)
