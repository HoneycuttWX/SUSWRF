"""The run-ahead buffer: while chase mode is open the model runs up to LEAD wall seconds ahead of what is shown, so a
hitch (a zoom built or rebuilt, a regrid, a radar refresh) is taken out of that lead instead of freezing the game.

What is shown follows a display clock (Simulation.display_t): the run loop's own pacing clock -- model0 + wall
seconds x the speed cap -- never past the model.  The loop sleeps only once the model is LEAD ahead of it; when the
model falls behind it, the clock waits for the model, as it always did (an empty buffer is today's behaviour).

The tape (Tape) is what chase mode reads, recorded after every model step under the run's lock -- the cloud volumes it
asks for, the air round each car (a wider wind grid, so the car can move within it while the entry waits), the
lightning, the tornado and storm targets, the damage gusts -- one entry a step, and answered at the display clock:
the newest entry at or before it.  Everything chase mode shows and feels comes from the same moment, so a tornado
reaches the car when it is seen to.  A request the tape has nothing for yet (a box first asked for) is answered live.
"""
from __future__ import annotations

from concurrent.futures import Future
import collections
import math
import threading
import time
import zlib

LEAD = 30.0               # s of wall time the model may run ahead of what is shown (x the speed cap: model s)
LEAD_MODEL_MAX = 600.0    # s of model time at most (a fast speed cap)
ACTIVE_S = 20.0           # s since chase mode last asked for something: the buffer is on while it is open
WATCH_S = 20.0            # s a request is recorded for after it was last asked
CAR_MAX = 45.0            # m/s: the fastest a car moves, for the air grid's reach while an entry waits
AIR_SPAN_MAX = 6000.0     # m: the air grid's side at most
AIR_HALF_MAX = 48         # its cells each side of the car at most


class Tape:
    def __init__(self, sim):
        self.sim = sim
        self.lock = threading.Lock()
        self.watch: dict = {}                      # key -> [kind, args, asked (monotonic)]
        self.entries = collections.deque()         # (model t, {key: value})
        self.damage = collections.deque()          # (model t, damage samples) not merged yet (chase._damage_loop)
        self.chase_at = -1.0e9
        self.flash_at = -1.0e9     # when the shared lightning's source was last recorded
        self.vol_times = {}
        self.last_cloud = {}
        self.pending = {}          # the snapshot being encoded: of the near sky (False), of the far (True)

    # ---- what chase mode asks for
    def ask(self, key, kind: str, args) -> None:
        with self.lock:
            self.watch[key] = [kind, args, time.monotonic()]
            self.chase_at = time.monotonic()

    def touch(self) -> None:
        """Chase mode is open (any of its requests)."""
        self.chase_at = time.monotonic()

    def active(self) -> bool:
        return time.monotonic() - self.chase_at < ACTIVE_S

    # ---- after each model step (the run loop, under the run's lock)
    def record(self) -> None:
        from . import chase
        sim, eng = self.sim, self.sim.engine
        if eng is None:
            return
        t = float(eng.t)
        now = time.monotonic()
        with self.lock:
            for k in [k for k, w in self.watch.items() if now - w[2] >= WATCH_S]:
                del self.watch[k]
            items = [(k, w[0], w[1]) for k, w in self.watch.items()]
        out = {}
        d = sim.display_t()
        # One bounded snapshot at a time of the near sky and one of the far, the near first: with one slot for both, the
        # two far boxes took the near sky's turns every 12 s, and its picture, carried on along the wind until the late
        # volume came, drew in round the tornado and sprang out again. Within each, the least recently served box goes
        # first so that no box and no additional player starves.
        watched = {w[0] for w in items}
        self.vol_times = {k:v for k,v in self.vol_times.items() if k in watched and v < t}
        items.sort(key=lambda w:(w[1] == 'vol' and bool(w[2]['far']), self.vol_times.get(w[0],-math.inf)))
        for key, kind, args in items:
            try:
                if kind == 'vol' and args['field']=='cloud' and (args['wind'] or args['far']):
                    # No lead: serve live on demand instead of rebuilding every step.
                    if t <= d + 1e-6:
                        continue
                    gap = (12 if args['far'] else (1,2,4)[args.get('tier',0)])
                    gap *= float(sim.settings.get('speed_limit') or 1)
                    if t - self.vol_times.get(key,-math.inf) < gap:
                        continue
                    slot = bool(args['far'])
                    if slot in self.pending and not self.pending[slot].done():
                        continue
                    self.vol_times[key] = t
                    out[key] = self.pending[slot] = queue_volume(sim,args)
                    continue
                if kind == 'flash':                # (the shared lightning's: once a second is enough; carried forward)
                    if now - self.flash_at < 1.0 and self.entries and key in self.entries[-1][1]:
                        out[key] = self.entries[-1][1][key]
                        continue
                    self.flash_at = now
                out[key] = MAKERS[kind](sim, args)
            except Exception:                      # never stop the run over it: that request is answered live
                pass
        dmg = None
        if time.time() - chase._DMG.get("asked", 0.0) < 120.0:
            try:
                dmg = chase._damage_scan(sim)
            except Exception:
                dmg = None
        with self.lock:
            if self.entries and self.entries[-1][0] >= t - 1e-6:
                self.last_cloud.clear()
            while self.entries and self.entries[-1][0] >= t - 1e-6:      # (a rollback or a regrid's restart)
                self.entries.pop()
            self.entries.append((t, out))
            while len(self.entries) > 1 and self.entries[1][0] <= d + 1e-6:
                _, old = self.entries.popleft()
                # Sparse cloud frames keep their own timestamp when carried forward.
                current = self.entries[0][1]
                for key, value in old.items():
                    if isinstance(value, Future) and key in self.watch:
                        if value.done() and not value.cancelled() and value.exception() is None:
                            self.last_cloud[key] = value.result()
                        current.setdefault(key, value)
            for key in list(self.last_cloud):
                if key not in self.watch:
                    del self.last_cloud[key]
            if dmg:
                self.damage.append((t, dmg))

    def at(self, key, d: float):
        """(model t, value) of the newest entry at or before display time ``d`` holding ``key``, else None."""
        with self.lock:
            best = self.last_cloud.get(key)
            if best and best[0] > d + 1e-6:
                best = None
            for t, out in self.entries:
                if t > d + 1e-6:
                    break
                if key in out:
                    value = out[key]
                    if isinstance(value, Future):
                        if not value.done() or value.cancelled() or value.exception() is not None:
                            continue
                        stamp, data = value.result()
                        if stamp <= d + 1e-6:
                            best = (stamp, data)
                    else:
                        best = (t, value)
        return best

    def damage_upto(self, d: float) -> list:
        """The damage samples recorded at or before display time ``d``, taken off the tape (merged once)."""
        got = []
        with self.lock:
            while self.damage and self.damage[0][0] <= d + 1e-6:
                got.append(self.damage.popleft()[1])
        return got

    def clear(self) -> None:
        with self.lock:
            self.entries.clear()
            self.damage.clear()
            self.last_cloud.clear()
            self.vol_times.clear()
            for job in self.pending.values():
                job.cancel()


# ---------------------------------------------------------------- what the tape records
def queue_volume(sim, a):
    from . import volume
    from .chaseperf import weather, quality
    eng = sim.engine
    t = float(eng.t)
    box = [1000.0 * float(v) for v in a['box']]
    patches = {p.id:p for p in eng.patches + eng.nest_patches()}
    fields = volume.live_grids((getattr(sim,'vol_fields',None) or ({},t))[0], patches)
    frozen = None if sim._dynamic_drylines() else volume.chase_snapshot(fields,patches,box,not a['far'])
    if frozen is None:
        # Keep the conservative path for memory pressure and dynamic drylines.
        ready = Future()
        ready.set_result((t,make_volume(sim,a)))
        return ready
    drift = tuple(getattr(sim.env,'storm_motion',None) or (0.,0.))
    options = (dict(max_side=a['side'],nz=a['nz'],insets=False) if a['far'] else
               dict(wind=True,t=t,drift=drift,**quality(a.get('tier',0))))
    def encode():
        blob = volume.extract(frozen[0],box,'cloud',frozen[1],**options)
        return t, None if blob is None else zlib.compress(blob,1)
    return weather.work.submit(encode)


def make_volume(sim, a: dict):
    """The cloud volume server._volume answers for query ``a`` (box km, field, wind, far, side, nz), compressed;
    None where there is no storm."""
    from . import volume
    vf = getattr(sim, "vol_fields", None)
    fields = dict(vf[0]) if vf else {}
    eng = sim.engine
    patches = {p.id: p for p in eng.patches + eng.nest_patches()}
    box = [1000.0 * float(v) for v in a["box"]]
    sky = getattr(sim, "dryline_sky", None) if a["field"] == "cloud" else None
    if a["field"] == "cloud" or a["far"]:
        fields = volume.live_grids(fields, patches)
    t = float(eng.t)
    if a["far"]:
        blob = volume.extract(fields, box, "cloud", patches, max_side=a["side"], nz=a["nz"], insets=False, sky=sky)
    elif a["wind"]:
        drift = getattr(sim.env, "storm_motion", None) if sim.env is not None else None
        from .chaseperf import quality
        blob = volume.extract(fields, box, a["field"], patches, wind=True, t=t, drift=drift, sky=sky, **quality(a.get("tier", 0)))
    else:
        blob = volume.extract(fields, box, a["field"], patches, sky=sky)
    return None if blob is None else zlib.compress(blob, 1)


def air_span() -> tuple:
    """The air grid's side (m) and most cells each side of the car while the buffer is on: the car's reach in the lead."""
    from . import chase
    span = min(AIR_SPAN_MAX, chase.GRID_SPAN + 2.0 * CAR_MAX * LEAD)
    return span, AIR_HALF_MAX


def make_air(sim, a: dict):
    from . import chase
    span, half = air_span()
    out = chase.air(sim, a["pts"], grid=a["grid"], span=span, half=half)
    try:
        near = sim.dryline_near(*a["pts"][0]) if a["pts"] else None
    except Exception:
        near = None
    return {"pts": [tuple(p) for p in a["pts"]], "air": out, "dryline": near}


def make_lightning(sim, a: dict):
    from . import chase
    return chase.lightning(sim, list(a["box"]))


def make_flash(sim, a):
    from . import chase
    return chase.flash_source(sim)


def make_targets(sim, a):
    from . import pmw
    return pmw.targets(sim)


MAKERS = {"vol": make_volume, "air": make_air, "ltg": make_lightning, "flash": make_flash, "targets": make_targets}


# ---------------------------------------------------------------- answering at the display clock
def probes_at(rec: dict, pts) -> list:
    """The recorded air for chase mode's field probes (they do not move): per point its own record, found by its place,
    or None where nothing was recorded there yet (a probe just put down)."""
    rp, ra = rec.get("pts") or [], rec.get("air") or []
    out = []
    for x, y in pts:
        k = next((i for i, (a, b) in enumerate(rp) if i < len(ra) and math.hypot(x - a, y - b) < 1.0), None)
        out.append(None if k is None else dict(ra[k]))
    return out


def air_at(rec: dict, pts) -> list | None:
    """The recorded air (make_air) for the car's points now: each point's own recorded values, its wind taken from
    the recorded grid where the car is now (the grid is round the first point), the gust scaled with it.  None when a
    point has left what was recorded (answered live instead)."""
    out = []
    rp, ra = rec.get("pts") or [], rec.get("air") or []
    if len(pts) > len(rp):
        return None
    for k, (x, y) in enumerate(pts):
        d = ra[k] if k < len(ra) else None
        if d is None:
            return None
        d = dict(d)
        g = d.get("grid")
        moved = math.hypot(x - rp[k][0], y - rp[k][1])
        if g is not None:
            fi = (x - g["x0"]) / g["dx"]
            fj = (y - g["y0"]) / g["dx"]
            if not (0.0 <= fi <= g["nx"] - 1 and 0.0 <= fj <= g["ny"] - 1):
                return None
            i0, j0 = min(int(fi), g["nx"] - 2), min(int(fj), g["ny"] - 2)
            a, b = fi - i0, fj - j0

            def bil(arr):
                r0 = j0 * g["nx"]
                r1 = (j0 + 1) * g["nx"]
                return ((1 - a) * (1 - b) * arr[r0 + i0] + a * (1 - b) * arr[r0 + i0 + 1]
                        + (1 - a) * b * arr[r1 + i0] + a * b * arr[r1 + i0 + 1])
            try:
                u, v = float(bil(g["u"])), float(bil(g["v"]))
            except (IndexError, TypeError):
                return None
            s0 = math.hypot(d["u"], d["v"])
            s1 = math.hypot(u, v)
            d["u"], d["v"] = round(u, 2), round(v, 2)
            if s0 > 0.5:
                d["gust"] = round(max(s1, d["gust"] * s1 / s0), 2)
        elif moved > 300.0:
            return None
        out.append(d)
    return out
