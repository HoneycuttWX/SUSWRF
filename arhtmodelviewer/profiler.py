"""Where a run's time goes: a short profile of every part of its model steps, on the GPU's own clock.

Domain tab, Run speed: **Profile 60 s** (or POST /api/run/profile {"seconds": 60}).  For that long the run loop and
Engine.step mark the end of each of their parts (``PROF.lap(name)``); each mark first waits for the GPU to finish
what was queued (so a part's time is its GPU work plus its Python, not just the time to queue it -- the run is a
little slower while it measures, the waits cost a few %).  The parts are named "sim/..." (the run loop: page
requests, the radar fields, the warnings, the volumes, the map frames, pacing sleeps) and "step/..." (Engine.step:
managing the patches, the patches' dynamics, their forcing and edges, the nests -- with each nest level's own time
from nest.Nests._timing --, the tornado zooms' searches and parcels).  At the end it writes output/profile-*.json
and a summary in the Log: each part's ms a model step and share of the wall time, the run's speed while measured,
and its patches, nests and zooms.  Off, ``lap`` is one attribute check.
"""
from __future__ import annotations

import json
import time

from . import PROJECT


def _sync() -> None:
    try:
        import cupy as cp
        cp.cuda.Device().synchronize()
    except Exception:                        # noqa: BLE001 - the CPU backend
        pass


class Profiler:
    def __init__(self):
        self.on = False
        self.acc: dict[str, float] = {}
        self.issue: dict[str, float] = {}       # of each part's time: Python queuing it (the rest: waiting for the GPU)
        self.count: dict[str, int] = {}
        self.last = 0.0

    def start(self, seconds: float) -> None:
        self.acc, self.count, self.issue = {}, {}, {}
        self.seconds = max(10.0, min(float(seconds or 60.0), 600.0))
        _sync()
        self.t0 = self.last = time.perf_counter()
        self.steps = 0
        self.model = 0.0
        self.on = True

    def lap(self, name: str) -> None:
        """The part just finished is ``name``: the time since the last mark (the GPU's queue drained first)."""
        if not self.on:
            return
        pre = time.perf_counter()              # (Python done queuing the part's work)
        _sync()
        now = time.perf_counter()
        self.issue[name] = self.issue.get(name, 0.0) + pre - self.last
        self.acc[name] = self.acc.get(name, 0.0) + now - self.last
        self.count[name] = self.count.get(name, 0) + 1
        self.last = now

    def skip(self) -> None:
        """Time since the last mark not counted anywhere (outside the run loop's parts)."""
        if self.on:
            self.last = time.perf_counter()

    def step_done(self, dt: float) -> None:
        if self.on:
            self.steps += 1
            self.model += float(dt)

    def due(self) -> bool:
        return self.on and time.perf_counter() - self.t0 >= self.seconds

    def finish(self, sim) -> dict:
        self.on = False
        wall = time.perf_counter() - self.t0
        eng = sim.engine
        n = max(self.steps, 1)
        parts = sorted(self.acc.items(), key=lambda kv: -kv[1])
        out = {
            "wall_s": round(wall, 2), "model_s": round(self.model, 1), "steps": self.steps,
            "speed": round(self.model / wall, 3) if wall > 0 else 0.0,
            "dt": round(self.model / n, 2),
            "parts": [{"part": k, "ms_per_step": round(1000.0 * v / n, 1), "share": round(v / wall, 4),
                       "calls_per_step": round(self.count.get(k, 0) / n, 2),
                       "ms_per_call": round(1000.0 * v / max(self.count.get(k, 0), 1), 2),
                       # Python queuing it vs waiting for the GPU: mostly queuing = the CPU side holds it up
                       "python_share": round(self.issue.get(k, 0.0) / v, 3) if v > 0 else 0.0} for k, v in parts],
            "unaccounted_share": round(max(0.0, 1.0 - sum(self.acc.values()) / wall), 4) if wall > 0 else 0.0,
            "nest_ms": dict(getattr(eng, "nest_ms", {}) or {}),
            "patches": [{"id": p.id, "nx": p.rect.nx, "ny": p.rect.ny} for p in eng.patches],
            "levels": len(eng.env.z_h),
            "grid_dx": float(eng.env.grid.dx),
            "zooms": [{"id": z.id, "detail": z.detail, "box_km": round(z.size_km, 2),
                       "finest_dx": round(float(z.chain[-1].env.grid.dx), 1) if z.chain else None}
                      for z in getattr(eng, "zooms", []) or []],
            "overlap_nests": bool(getattr(eng, "overlap_nests", False)),
            "speed_target": sim.gov.to_json() if getattr(sim, "gov", None) is not None else None,
        }
        try:
            import cupy as cp
            p = cp.cuda.runtime.getDeviceProperties(0)
            nm = p.get("name", b"gpu")
            out["device"] = nm.decode(errors="replace") if isinstance(nm, bytes) else str(nm)
        except Exception:                    # noqa: BLE001
            out["device"] = "cpu"
        stamp = time.strftime("%Y%m%d-%H%M%S")
        path = PROJECT / "output" / f"profile-{stamp}.json"
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(out, indent=1))
            out["file"] = str(path)
        except OSError:
            out["file"] = None
        top = ", ".join(f"{q['part']} {q['ms_per_step']:.0f} ms ({q['share'] * 100:.0f} %, "
                        f"{q['python_share'] * 100:.0f} % Python)" for q in out["parts"][:10])
        eng.note("speed", f"profile over {wall:.0f} s ({self.steps} steps, {out['speed']:.2f}x real time, "
                          f"dt {out['dt']:.1f} s): {top}" + (f"; saved to {path.name}" if out["file"] else ""))
        return out


PROF = Profiler()
