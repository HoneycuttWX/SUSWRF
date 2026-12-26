"""Dynamic resolution for a speed target: a coarser grid over everything, finer grids only on the storm that matters.

Setup (Domain tab, Run speed): a **speed target** (x real time, e.g. 1x) and the grid **Auto (for the speed target)**.

* At launch (plan_base) the run's grid -- one spacing for all its patches, fixed for the run -- is the finest preset
  predicted to run at the target using BASE_SHARE of the time, so the rest is left for the tornado zooms.  The
  prediction: each patch cell's work a model step (its levels / the grid's time step), the storms' area (a fixed
  domain's, else STORM_PATCH_KM a side per storm planned for), and this card's measured cost of one cell-level step
  (``k``, learnt from every run and kept in output/perf.json per GPU; K_DEFAULT until it has run once).
* During the run (SpeedGovernor) the run is capped at the target (the speed limit), the auto tornado zoom is on (it
  picks the storm: the one just before tornadogenesis), and every GOV_EVERY s of wall time the governor splits each
  model step's real time (sleeps left out) into the base grid's, the zooms' (the nest levels', nest.Nests._timing) and
  the rest (radar, frames, ...).  Short of the target (DOWN of the time a step may take, GOV_TICKS looks running) it
  steps the zooms' detail down one rung of LADDER, or at the bottom rung takes one of the auto zoom's zooms off; with
  room to spare (UP) it steps the detail up, or lets the auto zoom have one more storm, only when the cost predicted
  for it (zoom_cost: each level's cells x levels x sub-steps a base step, at the zooms' measured cost) still fits
  (FIT).  COOLDOWN s between changes (a new detail rebuilds levels and spins up).  Zooms put on by hand change detail
  with the others (they share their levels) but are never taken off.  If even the base grid alone is too slow it says
  so once, with the grid that would keep up.
"""
from __future__ import annotations

import functools
import json
import math
import time

from . import PROJECT

PERF_FILE = PROJECT / "output" / "perf.json"
K_DEFAULT = 5e-8          # s of GPU time a cell-level step (a mid-range card's, until this one has been measured)
BASE_SHARE = 0.6          # of the target's time the base grid may use at launch (the rest: zooms, radar, frames)
STORM_PATCH_KM = 80.0     # km a side of a storm's patch, for the area an unlimited domain plans for
STORMS_DEFAULT = 6
PLAN_GRIDS = ("3km", "2km", "1.5km", "1km", "750m", "650m", "500m", "450m", "350m", "250m")
LADDER = ("lite", "medium", "high", "high100", "high83", "ultra67", "ultra62", "ultra", "extreme")
GOV_EVERY = 20.0          # s of wall time between looks
GOV_WARMUP = 45.0         # s after the start (or a change) before the first look counts
GOV_TICKS = 2             # looks running before a change
COOLDOWN = 60.0           # s between changes
DOWN = 1.03               # a step's real time over this x what the target allows: too slow (the run under ~0.97x of it)
UP = 0.80                 # under this: room to spare
OTHER_SHARE = 0.1         # of a step's allowed time the radar, frames and the rest are assumed to take at the start
FIT = 0.90                # an upgrade only if its predicted time is under this x what the target allows
SAVE_EVERY = 300.0
DETAIL_FIRST = "high"     # the zooms reach this detail before the auto zoom is let onto a second storm
DESIRED_GOAL = 0.98       # x what the target allows a step: the zooms that matter are made cheaper only down to this
UP_ACTIONS = 4            # changes at most in one look with room to spare (_up), the zooms' only
MAX_ACTIONS = 4           # changes at most in one look when too slow (_down)
SEVERE = 0.85             # under this x the target: act on the first slow look, look again one look after a change
FLAP_WINDOW = 300.0       # s: a zoom made cheaper this soon after it was refined or grown is held from that again ...
FLAP_HOLD = 300.0         # ... for this long, doubling each time it happens ...
FLAP_HOLD_MAX = 1800.0    # ... up to this
RA_FILL_SPEEDUP = 1.15    # the run-ahead buffer short (under RA_FILL_ON of its lead): aim this x the target ...
RA_FILL_ON, RA_FILL_OFF = 0.5, 0.9   # ... until it is RA_FILL_OFF full
# this PC's own chase page open and driving (sim.Simulation.host_page_on: the page says so on its /api/state poll): it
# draws its WebGL on the same card as the model, and a model planned to use all of a step's allowed time leaves the
# browser only what the CuPy kernels happen not to take -- both stutter.  So it plans for this share of each step's
# time (settings host_page.share, 0.6..1.0), and the rest becomes the pacer's sleep, i.e. idle GPU for the page's
# frames.  Not at launch (plan_base, start): the page may not be open then; the looks bring it down within a minute
HOST_PAGE_SHARE = 0.85
IMMINENT = 2.0            # sim.zoom_importance from which a zoom's storm looks minutes from a tornado
OUT_STEP = 0.25           # a zoom's outer boxes drawn in / let out by this much of the next one in at a time
BOX_STEP = 0.8            # a box shrunk by the speed target: this x its side a look (~0.64 x its cost)
MIN_DETAIL = "medium"     # the coarsest a zoom is taken to (~200 m; settings speed_target.min_detail): past it, the
                          # least important auto zoom comes off instead (Lite's ~350 m resolves no tornado)
DOMAIN_STEPS = (0.7, 0.85, 1.0)   # the domain's scale (Engine.set_domain_scale): x its margins round the storms
REGRID_TICKS = 3          # looks running too slow (no zooms left, the domain tightest) before the grid coarsens
REGRID_COOLDOWN = 600.0   # s of wall time between regrids (each rebuilds every patch, and the storms re-settle)
REGRID_SAVE = 0.15        # the run's grid coarsened only if that is predicted to save this share of a step
REGRID_UP_FIT = 0.6       # the grid refined back only if its predicted time (x8: twice the cells a side, half the
                          # step) is under this x what the target allows
# real-time chase (dynamic time scaling, set_realtime): the target 1x and held as close to it as the card allows --
# shorter looks and cooldowns, a tight band (the run's own speed, sleeps left out, kept between about 1.03x and
# 1.2x: just over real time, so the pacer can make up a dip), and a trim that costs no rebuild: the radar fields
# (and the auto zoom's looks with them) refreshed every RADAR_FIELDS_EVERY up to RT_FIELDS_MAX s of model time while
# the run is short of its band
RT_EVERY = 10.0
RT_WARMUP = 30.0
RT_COOLDOWN = 30.0
RT_DOWN = 0.97            # a step's real time over this x what 1x allows (the run under ~1.03x): too slow
RT_UP = 0.82              # under this (the run over ~1.22x): room to spare
RT_FIT = 0.92
RT_FIELDS_MAX = 45.0      # s of model time between radar field rebuilds at most (a WSR-88D volume takes ~4-5 min)
RT_TRIM = 1.3             # the trim's step (x or / each look)
RT_SPAN = 4               # looks a real-time decision is made over (~40 s): the radar fields' rebuild and the map
                          # frames come every 20-60 s of model time, so a single 10 s look is too slow or too fast by
                          # whether one fell in it


# ---------------------------------------------------------------- this card's measured cost
def device_name() -> str:
    try:
        import cupy as cp
        p = cp.cuda.runtime.getDeviceProperties(0)
        n = p.get("name", b"gpu")
        return n.decode(errors="replace") if isinstance(n, bytes) else str(n)
    except Exception:                        # noqa: BLE001 - the CPU backend, no device
        return "cpu"


def _load() -> dict:
    try:
        return json.loads(PERF_FILE.read_text())
    except Exception:                        # noqa: BLE001
        return {}


def known_k(dev: str | None = None):
    """(k base, k nest) s a cell-level step on this card from earlier runs, or (None, None)."""
    d = _load().get(dev or device_name()) or {}
    return d.get("k"), d.get("k_nest")


def save_k(k: float | None, k_nest: float | None, dev: str | None = None) -> None:
    if not k and not k_nest:
        return
    data = _load()
    dev = dev or device_name()
    old = data.get(dev) or {}
    for key, v in (("k", k), ("k_nest", k_nest)):
        if v and math.isfinite(v) and v > 0:
            old[key] = v if not old.get(key) else math.exp(0.7 * math.log(old[key]) + 0.3 * math.log(v))
    old["updated"] = time.strftime("%Y-%m-%d %H:%M")
    data[dev] = old
    try:
        PERF_FILE.parent.mkdir(parents=True, exist_ok=True)
        PERF_FILE.write_text(json.dumps(data, indent=1))
    except OSError:
        pass


# ---------------------------------------------------------------- costs
def base_rate(grid, area_km2: float) -> float:
    """Cell-level steps a model second of a grid (environment.GridSpec) over area_km2 of patches."""
    cells = area_km2 * 1e6 / (grid.dx * grid.dx)
    return cells * grid.nz / grid.dt


def plan_area(settings: dict) -> tuple[float, str]:
    """(km2 of patches the run plans for, how it was worked out) from its settings."""
    dom = settings.get("domain") or {}
    if dom.get("mode") == "fixed":
        a = float(dom.get("size_km") or 160.0) * float(dom.get("size_km_y") or dom.get("size_km") or 160.0)
        return a, "the fixed domain"
    st = settings.get("speed_target") or {}
    n = int(st.get("storms") or 0)
    if not n:
        syn = settings.get("synoptic") or {}
        n = int(syn.get("max_storms") or 0) if syn.get("on") else STORMS_DEFAULT
    n = max(1, min(n, 40))
    return n * STORM_PATCH_KM ** 2, f"{n} storm{'s' if n != 1 else ''} of ~{STORM_PATCH_KM:.0f} km"


def plan_base(target: float, settings: dict, presets: dict, k: float | None = None):
    """The finest of PLAN_GRIDS predicted to run at ``target`` x real time on BASE_SHARE of the time: (preset name,
    its predicted speed alone, [(name, speed)...], k used, the area's note)."""
    k = k or known_k()[0] or K_DEFAULT
    area, why = plan_area(settings)
    table = []
    for name in PLAN_GRIDS:
        g = presets.get(name)
        if g is None:
            continue
        table.append((name, 1.0 / max(k * base_rate(g, area), 1e-12)))
    ok = [(n, s) for n, s in table if s * BASE_SHARE >= target]
    pick = ok[-1] if ok else table[0]
    return pick[0], pick[1], table, k, why


def zoom_cost(base_grid, detail: str, size_km: float | None = None, out: float | None = None) -> float:
    """Cell-level steps a base step of one tornado zoom of ``detail`` (box size_km: the detail's usual) over a grid of
    base_grid: its levels (tornado.plan), each OUT x its next one in, the finest on its own levels."""
    return _zoom_cost(float(base_grid.dx), int(base_grid.nz), float(base_grid.ztop), float(base_grid.dz_top), detail,
                      None if size_km is None else round(float(size_km), 3), round(float(out), 3) if out else None)


@functools.lru_cache(maxsize=256)
def _zoom_cost(base_dx: float, base_nz: int, ztop: float, dz_top: float, detail: str, size_km, out=None) -> float:
    from . import tornado as tz
    base_grid = type("Grid", (), {"dx": base_dx, "nz": base_nz, "ztop": ztop, "dz_top": dz_top})
    ratios = tz.plan(base_grid.dx, detail)
    if not ratios:
        return 0.0
    size = float(size_km or tz.DETAIL[detail][2])
    n = len(ratios)
    total, d, sub = 0.0, base_grid.dx, 1
    for i, r in enumerate(ratios):
        d /= r
        sub *= r
        side_km = size * (out or tz.OUT) ** (n - 1 - i)
        cells = (side_km * 1000.0 / d) ** 2
        own = (i == n - 1 and d <= tz.OWN_LEVELS_MAX) or d < tz.OWN_LEVELS_BELOW
        nz = tz.vertical_for(d, base_grid.ztop, base_grid.dz_top)[0] if own else base_grid.nz
        total += cells * nz * sub
    return total


def ladder_for(base_grid, top: str = "extreme") -> list:
    """The zoom details worth having over a grid of base_grid's spacing (one that adds a finer level), coarsest first,
    up to ``top``."""
    from . import tornado as tz
    out = []
    for d in LADDER[:LADDER.index(top) + 1 if top in LADDER else len(LADDER)]:
        if tz.plan(base_grid.dx, d):
            out.append(d)
    return out


# ---------------------------------------------------------------- the governor
class SpeedGovernor:
    def __init__(self, sim, target: float, max_detail: str = "ultra"):
        self.sim = sim
        self.target = float(target)
        self.max_detail = max_detail if max_detail in LADDER else "ultra"
        self.dev = device_name()
        kb, kn = known_k(self.dev)
        self.k, self.k_nest = kb, kn
        self.detail = None                 # the zooms' detail it runs them at
        self.allowed = 1                   # storms the auto zoom may be on
        self.bad = self.good = 0
        self.last_change = -math.inf
        self.started = time.perf_counter()
        self.status = "starting"
        self.warned_base = False
        self.saved = time.perf_counter()
        eng = sim.engine
        self.dx0 = float(eng.env.grid.dx) if eng is not None else 0.0     # never refined back finer than this
        self.allow_regrid = bool((sim.settings.get("speed_target") or {}).get("regrid", True))
        self.last_regrid = -math.inf
        self.zcount, self.zcount_t = 0, time.perf_counter()     # zooms running, and since when (their cost measured)
        self.hold_up, self.last_up, self.flap_hold = {}, {}, {}    # (zoom id -> wall time: _hold, _held)
        self.limit, self.limit_best, self.limit_note = False, 0.0, ""   # at its fastest and short of the target
        self.speed_now = 0.0               # the run's own speed at the last look (sleeps left out)
        self.span = []                     # real-time chase: the last looks' (steps, model s, base, zooms, rest s)
        self.host_page, self.host_share = False, 1.0   # this PC's chase page given room at the last look (tick)
        self.set_realtime(False, quiet=True)
        self._reset()

    def set_realtime(self, on: bool, quiet: bool = False) -> None:
        """Real-time chase (dynamic time scaling): the target 1x, the governor looking every RT_EVERY s with a tight
        band round it, and the radar fields' refresh trimmed at each look; off: the usual speed target."""
        self.rt = bool(on)
        if self.rt:
            self.every, self.warmup, self.cooldown = RT_EVERY, RT_WARMUP, RT_COOLDOWN
            self.down, self.up, self.fit = RT_DOWN, RT_UP, RT_FIT
            if abs(self.target - 1.0) > 1e-9:
                self.target = 1.0
                self.sim.settings.setdefault("speed_target", {})["speed"] = 1.0
        else:
            self.every, self.warmup, self.cooldown = GOV_EVERY, GOV_WARMUP, COOLDOWN
            self.down, self.up, self.fit = DOWN, UP, FIT
            self.sim._fields_every = _fields_usual()
        self.bad = self.good = 0
        self.last_change = -math.inf
        if not quiet and self.sim.engine is not None:
            self.sim.engine.note("speed", "real-time chase on: the run held as close to 1x real time as the card allows "
                                          "(the zooms, the patches, the grid and the radar refresh follow it)"
                                 if self.rt else "real-time chase off: the usual speed target")

    def _trim(self, total: float, other_s: float, need: float) -> None:
        """Real-time chase, every look: the radar fields refreshed less often while the run is short of its band
        (when the rest of a step is a real share of its time), back towards the usual as soon as there is room."""
        usual = _fields_usual()
        fe = float(getattr(self.sim, "_fields_every", usual) or usual)
        if total > self.down * need and other_s > 0.05 * need and fe < RT_FIELDS_MAX:
            self.sim._fields_every = min(fe * RT_TRIM, RT_FIELDS_MAX)
        elif total < 0.9 * need and fe > usual:
            self.sim._fields_every = max(fe / RT_TRIM, usual)

    def _reset(self) -> None:
        self.w0 = time.perf_counter()
        self.n = 0
        self.model = 0.0
        self.step_wall = 0.0
        self.nest_wall = 0.0
        self.slept = 0.0
        self.cells = 0.0
        eng = self.sim.engine
        if eng is not None:
            eng._nest_wall_acc = 0.0

    # ---- what the run loop tells it
    def outside_change(self, steps: int = 2) -> None:
        """A zoom put on, swapped or refined by the auto zoom (not by the speed target or by hand): the next ``steps``
        steps -- the new levels built and first stepped -- left out of what it measures, which went on from before
        (a rebuild's second or two counted as the run's new speed, and it coarsened something for it)."""
        self._skip_steps = max(int(getattr(self, "_skip_steps", 0)), int(steps))
        self._reset()

    def on_step(self, eng) -> None:
        if getattr(self, "_skip_steps", 0) > 0:
            self._skip_steps -= 1
            self._reset()
            return
        self.n += 1
        self.model += float(eng.dt)
        self.step_wall += float(eng.step_seconds)
        nz = len(eng.env.z_h)
        self.cells += sum(p.rect.nx * p.rect.ny for p in eng.patches) * nz

    def on_sleep(self, s: float) -> None:
        self.slept += s

    # ---- a look
    def tick(self) -> None:
        sim, eng = self.sim, self.sim.engine
        now = time.perf_counter()
        if eng is None or now - self.w0 < self.every:
            return
        if sim._pause.is_set():
            self._reset()
            return
        if self.n < 3:                    # (a slow run: keep measuring until it has 3 steps -- it used to start
            return                        # again, and with steps over ~7 s of wall time it never judged at all)
        wall = now - self.w0 - self.slept
        self.nest_wall = float(getattr(eng, "_nest_wall_acc", 0.0))
        n, dt = self.n, self.model / self.n
        base_s = max(self.step_wall - self.nest_wall, 0.0) / n
        nest_s = self.nest_wall / n
        other_s = max(wall - self.step_wall, 0.0) / n
        need = dt / self.target
        # learn this card's costs
        if self.cells > 0 and base_s > 0:
            k = base_s * n / self.cells
            self.k = k if self.k is None else math.exp(0.7 * math.log(self.k) + 0.3 * math.log(k))
        zc = self._zoom_cost_now()
        if zc > 0 and nest_s > 0:
            kn = nest_s / zc
            self.k_nest = kn if self.k_nest is None else math.exp(0.7 * math.log(self.k_nest) + 0.3 * math.log(kn))
        nz_now = len(getattr(eng, "zooms", []) or [])
        if nz_now != self.zcount:
            self.zcount, self.zcount_t = nz_now, now
        if now - self.saved >= SAVE_EVERY:
            self.saved = now
            save_k(self.k, self.k_nest, self.dev)
        if self.rt:
            # over the last RT_SPAN looks (the same zooms, grid and patches: _changed starts it again)
            self.span = (self.span + [(n, self.model, base_s * n, nest_s * n, other_s * n)])[-RT_SPAN:]
            sn = sum(q[0] for q in self.span)
            dt = sum(q[1] for q in self.span) / sn
            base_s, nest_s, other_s = (sum(q[i] for q in self.span) / sn for i in (2, 3, 4))
            need = dt / self.target
        # the run-ahead buffer (runahead.py): while chase mode's buffer is short, aim RA_FILL_SPEEDUP over the target so
        # it fills (held exactly at the target, nothing was ever left over for it: empty 88 % of the time)
        fill = None
        try:
            fill = sim.ra_fill() if hasattr(sim, "ra_fill") else None
        except Exception:                         # noqa: BLE001
            fill = None
        if fill is None:
            self.filling = False
        elif fill < RA_FILL_ON:
            self.filling = True
        elif fill > RA_FILL_OFF:
            self.filling = False
        need0 = need                              # (the target's own allowance, for the host page's share below)
        if getattr(self, "filling", False):
            need /= RA_FILL_SPEEDUP
        # this PC's chase page open (HOST_PAGE_SHARE): plan for only ``share`` of the step's time, the rest left to the
        # page's WebGL as the pacer's sleep.  It goes into need, so the looks' bad/good, _down/_up, real-time chase's
        # trim and affordable (through self.meas) all see the smaller allowance.  The page turning up makes the next
        # looks slow by 1/share and the governor coarsens after GOV_TICKS of them (sooner only if that is SEVERE): the
        # point; gone, it is GOV_TICKS looks with room to spare and the cooldown before anything is refined back, and
        # the page's own signal is held HOST_PAGE_STALE s (sim.py) past its last poll, so a tab flicked away for a
        # moment changes nothing.  With the buffer filling as well the stricter of the two holds (they do not compound:
        # 0.85 / 1.15 would be ~0.74 x the target's time, coarsening the zooms for room neither needs).
        self.host_page, self.host_share = False, 1.0
        try:
            if hasattr(sim, "host_page_on") and sim.host_page_on():
                share = float((sim.settings.get("host_page") or {}).get("share", HOST_PAGE_SHARE) or HOST_PAGE_SHARE)
                share = min(max(share, 0.6), 1.0)
                need = min(need, need0 * share)
                self.host_page, self.host_share = True, share
        except Exception:                         # noqa: BLE001
            self.host_page, self.host_share = False, 1.0
        total = base_s + nest_s + other_s
        speed = dt / max(total, 1e-9)
        self.speed_now = speed
        self.meas = (base_s, nest_s, other_s, need, zc)       # (for affordable: what a new zoom would have room for)
        self.status = (f"{speed:.2f}x of {self.target:g}x: base {base_s * 1000:.0f} ms, zooms {nest_s * 1000:.0f} ms, "
                       f"rest {other_s * 1000:.0f} ms a step (a step may take {need * 1000:.0f} ms)")
        if getattr(self, "filling", False):
            self.status += f"; filling chase mode's buffer (aiming {RA_FILL_SPEEDUP:g}x the target)"
        if self.host_page:
            self.status += f"; leaving room for this PC's chase page (planning {self.host_share:.0%} of each step)"
        if self.rt:
            self.status += f"; radar fields every {float(getattr(sim, '_fields_every', 0) or _fields_usual()):.0f} s"
        self._reset()
        if now - self.started < self.warmup:
            return
        if self.rt:
            self._trim(total, other_s, need)
        self.bad = self.bad + 1 if total > self.down * need else 0
        self.good = self.good + 1 if total < self.up * need else 0
        if total <= self.down * need and self.limit:
            self.limit, self.limit_note = False, ""   # (keeping up again)
        # far too slow (under SEVERE of the target): act on the first look and look again one look after a change
        severe = total * SEVERE > need
        if now - self.last_change < (self.every if severe and not self.limit else self.cooldown):
            return
        if self.bad >= (1 if severe else GOV_TICKS):
            self._down(base_s, other_s, need, nest_s, zc)
        elif self.good >= GOV_TICKS and now - self.zcount_t >= 2 * self.every:   # (the zooms' cost measured first)
            self._up(base_s, nest_s, other_s, need, zc)

    def affordable(self, exclude=None):
        """The finest detail (between the floor and the ceiling) a zoom of its usual box would have room for beside
        what runs now, by the last look's measured costs; None before the first look.  ``exclude``: a zoom whose own
        cost is set aside (one being refined: its new detail replaces it)."""
        m = getattr(self, "meas", None)
        if m is None:
            return None
        base_s, nest_s, other_s, need, zc = m
        eng = self.sim.engine
        g = eng.env.grid
        unit = nest_s / zc if zc > 0 and nest_s > 0 else (self.k_nest or self.k or K_DEFAULT)
        if exclude is not None and zc > 0:
            nest_s = max(nest_s - unit * zoom_cost(g, exclude.detail, exclude.size_km, getattr(exclude, "out", None)),
                         0.0)
        rungs = self._floor(ladder_for(g, self.max_detail)) or [self.max_detail]
        best = rungs[0]
        for d in rungs:
            if base_s + other_s + nest_s + unit * zoom_cost(g, d) <= self.fit * need:
                best = d
        return best

    def _zoom_cost_now(self) -> float:
        eng = self.sim.engine
        zs = list(getattr(eng, "zooms", []) or [])
        if not zs:
            return 0.0
        return sum(zoom_cost(eng.env.grid, z.detail, z.size_km, getattr(z, "out", None)) for z in zs)      # (each its own detail and box)

    def _importance(self, zs) -> dict:
        """zoom id -> how much it matters (sim.Simulation.zoom_importance), 0 for all without one."""
        f = getattr(self.sim, "zoom_importance", None)
        out = {}
        for z in zs:
            try:
                out[z.id] = float(f(z.id)) if f is not None else 0.0
            except Exception:                  # noqa: BLE001
                out[z.id] = 0.0
        return out

    def _floor(self, rungs: list) -> list:
        """The rungs no coarser than the speed target's floor (min_detail)."""
        lo = (self.sim.settings.get("speed_target") or {}).get("min_detail") or MIN_DETAIL
        if lo not in LADDER:
            return rungs
        kept = [d for d in rungs if LADDER.index(d) >= LADDER.index(lo)]
        return kept or rungs[-1:]

    def _ceiling(self, z) -> str:
        """The finest zoom ``z`` may be refined to: its own ceiling (a detail picked for it by hand) and the speed
        target's (zooms up to), the coarser of the two."""
        own = getattr(z, "max_detail", None)
        # (and an auto zoom building up: where it has got to -- sim._az_build refines it as the tornado comes)
        cands = [d for d in (own, self.max_detail, getattr(z, "build_cap", None)) if d in LADDER]
        return min(cands, key=LADDER.index) if cands else self.max_detail

    def _changed(self, msg: str) -> None:
        if getattr(self, "_batch", None) is not None:   # (_up's changes of one look: said and measured once)
            self._batch.append(msg)
            return
        self.span = []
        self._reset()                         # (the next look measures after the change only, not its rebuild)
        self.last_change = time.perf_counter()
        self.bad = self.good = 0
        self.started = min(self.started, self.last_change)
        self.sim.engine.note("speed", f"speed target {self.target:g}x: {msg}")
        self.sim._frame_now = True
        self._apply_auto()

    def _apply_auto(self) -> None:
        """The auto zoom: on, at the governor's detail, on at most ``allowed`` storms."""
        az = dict(self.sim.settings.get("auto_zoom") or {})
        az["on"] = True
        az["max"] = max(1, self.allowed)
        az["hold"] = self.allowed <= 0
        if self.detail:
            az["detail"] = self.detail
        self.sim.settings["auto_zoom"] = az

    def start(self) -> None:
        """At the run's start: the detail its zooms begin at -- the finest the time left after the base grid's
        holds by the cost predicted for it -- and the auto zoom on."""
        eng = self.sim.engine
        g = eng.env.grid
        k = self.k or K_DEFAULT
        kn = self.k_nest or k
        area = plan_area(self.sim.settings)[0]          # (the storms' patches it planned for: none yet at the start)
        base_s = k * base_rate(g, area) * g.dt          # predicted real time of a base step
        need = g.dt / self.target                       # what the target allows a step
        room = self.fit * need - base_s - OTHER_SHARE * need  # left for the zooms
        pick = None
        rungs = self._floor(ladder_for(g, self.max_detail)) or [self.max_detail]
        for d in rungs:
            if kn * zoom_cost(g, d) <= room:
                pick = d
        self.detail = pick or rungs[0]
        self.allowed = 1 if pick else 0
        self._apply_auto()
        eng.note("speed", f"speed target {self.target:g}x: the zooms start at {self.detail}"
                          f"{'' if pick else ' (none predicted to fit beside the base grid yet: waiting for the measurements)'}, "
                          f"on {max(self.allowed, 0)} storm at a time to begin with; the run is capped at {self.target:g}x")
        if not pick:
            self.allowed = 1                 # (let the measurements decide: it comes off again if too slow)
            self._apply_auto()

    def _down(self, base_s: float, other_s: float, need: float, nest_s: float = 0.0, zc: float = 0.0) -> bool:
        """Too slow: as many changes at once as the measured costs predict will bring a step under FIT x what the
        target allows (it made one small change a look and waited a minute between them: from 0.5x it took many
        minutes) -- each zoom's box straight to the size predicted to fit (never under its floor), then details,
        then the least important auto zoom off (never one with a tornado in it), then the patches and the grid, one
        of those at a time.  Nothing left to give: the run is at its fastest (_at_limit), said once.  True if it
        changed something."""
        eng = self.sim.engine
        g = eng.env.grid
        kn = nest_s / zc if zc > 0 and nest_s > 0 else (self.k_nest or self.k or K_DEFAULT)
        goal = self.fit * need
        pred = base_s + other_s + nest_s
        done = []
        # (the details planned rung by rung, as before, but each zoom rebuilt once, at the rung it ends on: one rung a
        # change rebuilt its nests at each of Ultra -> 62 -> 83 -> 100 m -> Medium within a single look)
        self._pending = {}
        try:
            for _ in range(MAX_ACTIONS):
                if pred <= goal:
                    break
                got = self._down_one(g, pred - goal, kn, base_s, other_s, need, pred)
                if got is None:
                    break
                msg, save, heavy = got
                done.append(msg)
                pred -= max(save, 0.0)
                if heavy:                          # (the patches or the grid: measured before anything else)
                    break
        finally:
            self._flush_pending()
        if done:
            sp = need / max(pred, 1e-9) * self.target
            self._changed("too slow: " + "; ".join(done) + f" (predicted {min(sp, 99):.2f}x)")
            return True
        self._at_limit(base_s, other_s, nest_s, need)
        return False

    def _flush_pending(self) -> None:
        """The detail changes _down planned (self._pending: zoom id -> (detail, box, box_max as they were, the detail
        planned)) made: each zoom put back as it was and changed once, to where the plan took it."""
        pend, self._pending = getattr(self, "_pending", None) or {}, None
        eng = self.sim.engine
        for zid, (d0, s0, b0, final) in pend.items():
            z = next((q for q in getattr(eng, "zooms", []) or [] if q.id == zid), None)
            if z is None:
                continue
            z.detail, z.size_km = d0, s0
            if b0 is not None:
                z.box_max = b0
            if final and final != d0:
                try:
                    eng.tornado_detail(final, zid)
                except ValueError as exc:
                    eng.note("speed", f"could not coarsen zoom #{zid}: {exc}")

    def _held(self, zid) -> bool:
        """Zoom ``zid`` not to be refined or grown yet (it was made cheaper soon after being refined: _hold)."""
        return time.perf_counter() < self.hold_up.get(zid, -math.inf)

    def _hold(self, zid) -> None:
        """Zoom ``zid`` made cheaper: if it had been refined or grown within FLAP_WINDOW, not again for a while,
        doubling each time (FLAP_HOLD up to FLAP_HOLD_MAX) -- the target sits between two of its sizes."""
        now = time.perf_counter()
        if now - self.last_up.get(zid, -math.inf) <= FLAP_WINDOW:
            self.flap_hold[zid] = min(FLAP_HOLD_MAX, 2.0 * self.flap_hold.get(zid, FLAP_HOLD / 2.0))
            self.hold_up[zid] = now + self.flap_hold[zid]

    def _down_one(self, g, short: float, kn: float, base_s: float, other_s: float, need: float, pred: float = 0.0):
        """One change toward ``short`` s less a step: (what it did, the s it is predicted to save, whether it was the
        patches or the grid), or None if there is nothing left to give.  In this order, so the zooms that matter keep
        their detail while anything else can give: the other zooms (imp < 3: box, detail, off), the radar refresh,
        the patches' margins, the run's grid, then the zooms with a tornado in them (box, detail; never off).  A zoom
        set by hand (pinned) is never changed: short of the target with it, the run says so (_at_limit)."""
        eng = self.sim.engine
        zs_all = list(getattr(eng, "zooms", []) or [])
        imp = self._importance(zs_all)
        free = [z for z in zs_all if not getattr(z, "pinned", False)]
        others = [z for z in free if imp.get(z.id, 0.0) < IMMINENT]
        got = self._down_zooms(g, others, imp, short, kn, remove=True)
        if got is not None:
            return got
        got = self._down_fields(other_s, need)
        if got is not None:
            return got
        got = self._down_domain(base_s, other_s, need, max(pred - base_s - other_s, 0.0) if pred else 0.0)
        if got is not None:
            return got
        # the zooms on storms whose tornado looks minutes away (sim.zoom_importance 2-3): after the radar refresh, the
        # patches and the grid -- one went 4 minutes before its tornado formed, with the zooms on storms doing nothing
        got = self._down_zooms(g, [z for z in free if IMMINENT <= imp.get(z.id, 0.0) < 3.0], imp, short, kn,
                               remove=True)
        if got is not None:
            return got
        # the zooms that matter only down to the target itself (DESIRED_GOAL), not the margin the others are taken to:
        # they give no more than they must (a 10 km Ultra box went to 6 km and then to High, 2.3x for a 1x target)
        short_b = pred - DESIRED_GOAL * need if pred else short
        if short_b <= 0.0:
            return None
        got = self._down_zooms(g, [z for z in free if imp.get(z.id, 0.0) >= 3.0], imp, short_b, kn, remove=False)
        if got is not None:
            return got
        # last, a zoom set by hand: its box only, toward its detail's usual (its detail is kept as you set it)
        return self._down_zooms(g, [z for z in zs_all if getattr(z, "pinned", False)], imp, short_b, kn,
                                remove=False, boxes_only=True)

    def _down_fields(self, other_s: float, need: float):
        """The radar fields (and the auto zoom's looks) refreshed less often, up to RT_FIELDS_MAX s of model time,
        while the rest of a step is a real share of it -- before any zoom that matters gives anything."""
        usual = _fields_usual()
        fe = float(getattr(self.sim, "_fields_every", usual) or usual)
        if other_s <= 0.05 * need or fe >= RT_FIELDS_MAX - 1e-6:
            return None
        new = min(fe * 1.5, RT_FIELDS_MAX)
        self.sim._fields_every = new
        return f"the radar fields every {new:.0f} s of model time", other_s * 0.5 * (1.0 - fe / new), False

    def _down_zooms(self, g, zs: list, imp: dict, short: float, kn: float, remove: bool, boxes_only: bool = False):
        """The zooms ``zs`` made cheaper (_down_one's order inside a tier): a box bigger than its floor straight to
        the size predicted to fit, then a detail one rung coarser, the least important zoom's first; ``remove``:
        then the least important auto zoom of them off."""
        from . import tornado as tz
        eng = self.sim.engine
        zs_all = zs
        if zs and hasattr(eng, "tornado_outer"):
            # first the outer boxes drawn in toward the finest (OUT -> OUT_MIN x the next one in): what the zoom
            # resolves where the tornado is stays as it is, only the ring around it that feeds it gets narrower
            outs = []
            for z in zs:
                if z.id in (getattr(self, "_pending", None) or {}):
                    continue
                o = float(getattr(z, "out", 0.0) or 0.0)
                if o > tz.OUT_MIN + 0.01:
                    c_old = zoom_cost(g, z.detail, z.size_km, o)
                    c_goal = max(c_old - short / max(kn, 1e-15), 0.0)
                    new = o
                    while new > tz.OUT_MIN + 0.01 and zoom_cost(g, z.detail, z.size_km, new) > c_goal:
                        new = max(round(new - OUT_STEP, 3), tz.OUT_MIN)
                    save = c_old - zoom_cost(g, z.detail, z.size_km, new)
                    if save > 0.0:
                        outs.append(((-imp.get(z.id, 0.0), save), z, new, save))
            for _, z, new, save in sorted(outs, key=lambda q: q[0], reverse=True):
                old = z.out
                try:
                    if eng.tornado_outer(new, z.id):
                        self._hold(z.id)
                        return (f"zoom #{z.id}'s outer boxes x{old:.2f} -> x{z.out:.2f} (its finest box and detail "
                                f"kept)", kn * save, False)
                except (ValueError, AttributeError) as exc:
                    eng.note("speed", f"could not draw in zoom #{z.id}'s outer boxes: {exc}")
        if zs:
            # a box bigger than its floor, the least important zoom's first: straight to the size predicted to fit
            boxes = []
            for z in zs:
                if z.id in (getattr(self, "_pending", None) or {}):
                    continue
                lo = z.box_floor() if hasattr(z, "box_floor") else z.size_km
                if z.size_km > lo * 1.02:
                    c_old = zoom_cost(g, z.detail, z.size_km, getattr(z, "out", None))
                    c_goal = max(c_old - short / max(kn, 1e-15), 0.0)
                    new = z.size_km * math.sqrt(c_goal / c_old) if c_old > 0 else lo
                    new = min(max(new, lo), z.size_km * 0.95)
                    boxes.append(((-imp.get(z.id, 0.0), c_old - zoom_cost(g, z.detail, new, getattr(z, "out", None))), z, new, c_old))
            for _, z, new, c_old in sorted(boxes, key=lambda q: q[0], reverse=True):
                old = z.size_km
                try:
                    if eng.tornado_resize(new, z.id):
                        self._hold(z.id)
                        return (f"zoom #{z.id}'s box {old:.3g} -> {z.size_km:.3g} km (still {z.detail})",
                                kn * (c_old - zoom_cost(g, z.detail, z.size_km, getattr(z, "out", None))), False)
                except (ValueError, AttributeError) as exc:
                    eng.note("speed", f"could not shrink zoom #{z.id}'s box: {exc}")
            if boxes_only:
                return None
            # a detail one rung coarser, the least important zoom's first (the most saved on a tie)
            rungs = self._floor(ladder_for(g))
            best = None
            for z in sorted(zs, key=lambda q: -q.id):
                cur = z.detail
                c_cur = zoom_cost(g, cur, z.size_km, getattr(z, "out", None))
                below = rungs[:rungs.index(cur)] if cur in rungs else rungs
                new = next((d for d in reversed(below)
                            if zoom_cost(g, d, z.size_km * tz_size_ratio(cur, d), getattr(z, "out", None)) < 0.8 * c_cur), None)
                if new is not None:
                    save = c_cur - zoom_cost(g, new, z.size_km * tz_size_ratio(cur, new), getattr(z, "out", None))
                    key = (-imp.get(z.id, 0.0), save)
                    if best is None or key > best[0]:
                        best = (key, z, new, save)
            if best is not None:
                _, z, new, save = best
                old = z.detail
                pend = getattr(self, "_pending", None)
                if pend is not None:              # (planned: made once the look's plan is done, _flush_pending)
                    first = pend.get(z.id) or (z.detail, z.size_km, getattr(z, "box_max", None), None)
                    r = tz_size_ratio(old, new)
                    z.detail, z.size_km = new, z.size_km * r
                    if getattr(z, "box_max", None) is not None:
                        z.box_max = max(z.size_km, z.box_max * r)
                    pend[z.id] = first[:3] + (new,)
                    self._hold(z.id)
                    return f"zoom #{z.id} coarsened {old} -> {new}", kn * save, False
                try:
                    eng.tornado_detail(new, z.id)
                    self._hold(z.id)
                    return f"zoom #{z.id} coarsened {old} -> {new}", kn * save, False
                except ValueError as exc:
                    eng.note("speed", f"could not coarsen zoom #{z.id}: {exc}")
            # the least important auto zoom off -- never one with a tornado in it (sim.zoom_importance 3)
            ids = {z.id for z in zs}
            mine = [q for q in (getattr(self.sim, "_az_zooms", {}) or {}) if q in ids and imp.get(q, 0.0) < 3.0]
            if remove and mine:
                zid = min(mine, key=lambda q: (imp.get(q, 0.0), -q))
                z = next((q for q in zs if q.id == zid), None)
                save = kn * zoom_cost(g, z.detail, z.size_km, getattr(z, "out", None)) if z is not None else 0.0
                self.allowed = max(0, len(getattr(self.sim, "_az_zooms", {}) or {}) - 1)
                (getattr(self, "_pending", None) or {}).pop(zid, None)
                self.sim._handle("tornado_clear", {"id": zid, "by": "speed"})
                return f"zoom #{zid} off at the coarsest it may go ({self.allowed} auto zoom(s) left)", save, False
        return None

    def _regrid_pred(self, factor: int, base_s: float, other_s: float, nest_s: float) -> float:
        """A step's real time predicted on the grid ``factor`` (2: twice coarser, -2: twice finer), in the time of a
        step now: the patches' (a quarter / 4x the cells, steps twice / half as long) and the zooms' on their levels
        under the new grid (tornado.plan: coarser grids get more of them), at their measured costs."""
        import dataclasses
        eng = self.sim.engine
        g = eng.env.grid
        k = 2.0 if factor == 2 else 0.5
        g2 = dataclasses.replace(g, dx=g.dx * k, dt=g.dt * k)
        zs = list(getattr(eng, "zooms", []) or [])
        zc = sum(zoom_cost(g, z.detail, z.size_km, getattr(z, "out", None)) for z in zs)
        zc2 = sum(zoom_cost(g2, z.detail, z.size_km, getattr(z, "out", None)) for z in zs) / k      # (per this grid's step of model time)
        nest2 = nest_s * zc2 / zc if zc > 0 else 0.0
        return base_s / (k ** 3) + other_s + nest2

    def _down_domain(self, base_s: float, other_s: float, need: float, nest_s: float = 0.0):
        """The patches fit their storms closer, then the run's grid coarsens (if it may, and it is predicted to save
        REGRID_SAVE of a step with the zooms on their new levels -- it waited for the patches alone to be too slow,
        which with zooms on never happened): one at a time."""
        eng = self.sim.engine
        if getattr(self, "_pending", None):
            self._flush_pending()
            self._pending = {}
        s = float(getattr(eng, "domain_scale", 1.0))
        lower = [d for d in DOMAIN_STEPS if d < s - 1e-6]
        if lower:
            s = eng.set_domain_scale(lower[-1])
            return f"the patches fit their storms closer (margins x{s:.2f})", 0.15 * base_s, True
        now = time.perf_counter()
        if (self.allow_regrid and now - self.last_regrid >= REGRID_COOLDOWN
                and eng.env.grid.dx * 2.0 <= _regrid_max() + 1e-6
                and self._regrid_pred(2, base_s, other_s, nest_s) < (1.0 - REGRID_SAVE) * (base_s + other_s + nest_s)):
            old = eng.env.grid.dx
            try:
                self.sim._regrid(2)
            except Exception as exc:              # noqa: BLE001 - the run stays as it was (Engine.regrid)
                eng.note("speed", f"could not coarsen the run's grid: {exc}")
                self.allow_regrid = False
                return None
            self.last_regrid = now
            self.started = now                    # (the storms re-settle on it before the next look counts)
            return (f"the run's grid coarsened {old:g} m -> {eng.env.grid.dx:g} m",
                    base_s + other_s + nest_s - self._regrid_pred(2, base_s, other_s, nest_s), True)
        return None

    def _at_limit(self, base_s: float, other_s: float, nest_s: float, need: float) -> None:
        """Too slow and nothing left to give: the run holds the fastest it can, and says so (the Log once, the status
        line, chase mode's HUD) with what holds it back."""
        eng = self.sim.engine
        total = base_s + other_s + nest_s
        best = need / max(total, 1e-9) * self.target
        why = []
        if base_s + other_s > self.down * need:
            why.append(f"the run's grid and patches alone take {1000 * (base_s + other_s):.0f} of the "
                       f"{1000 * need:.0f} ms a step may take"
                       + ("" if self.allow_regrid else " (tick ...and the grid to let it coarsen the grid)"))
        zs = list(getattr(eng, "zooms", []) or [])
        imp = self._importance(zs)
        kept = [f"#{z.id} ({'set by hand' if getattr(z, 'pinned', False) else 'put on by hand' if imp.get(z.id, 0.0) >= 4.0 else 'a tornado in it'}, "
                f"{z.detail} {z.size_km:.3g} km)" for z in zs if imp.get(z.id, 0.0) >= 3.0 or getattr(z, "pinned", False)]
        if kept:
            why.append("zooms kept: " + ", ".join(kept) + f": {1000 * nest_s:.0f} ms a step")
        floor = (self.sim.settings.get("speed_target") or {}).get("min_detail") or MIN_DETAIL
        if zs and not kept:
            why.append(f"the zooms at their floor ({floor}, their boxes at their detail's usual)")
        note = f"can't reach {self.target:g}x: at its fastest, {best:.2f}x" + (" -- " + "; ".join(why) if why else "")
        if not self.limit or abs(best - self.limit_best) > 0.05 * max(self.limit_best, 0.1):
            eng.note("speed", f"speed target {self.target:g}x: {note}")
        self.limit, self.limit_best, self.limit_note = True, best, note
        self.allowed = min(self.allowed, len(getattr(self.sim, "_az_zooms", {}) or {}))   # (no more storms)
        self.last_change = time.perf_counter()     # (looked at again after a cooldown, not every look)
        self.bad = 0
        self._apply_auto()

    def _up(self, base_s: float, nest_s: float, other_s: float, need: float, zc: float) -> None:
        """Room to spare: as many changes back up in one look as the measured costs predict will fit (UP_ACTIONS; it
        made one a look -- a zoom's outer boxes, then its detail one rung at a time, a minute apart: five minutes to use
        room it had at once, sleeping a third of each step meanwhile), each zoom rebuilt once at the detail it ends
        on, said in one line.  A change to the patches, the grid, the radar refresh or the auto zoom's storms ends
        the look (measured before anything more)."""
        unit = nest_s / zc if zc > 0 and nest_s > 0 else None
        self._batch, self._pending = [], {}
        try:
            for _ in range(UP_ACTIONS):
                n0 = len(self._batch)
                self._up_one(base_s, nest_s, other_s, need, zc)
                if len(self._batch) == n0 or "zoom #" not in self._batch[-1]:
                    break
                zc2 = self._zoom_cost_now()      # (the planned details' costs: z.detail as planned)
                nest_s = unit * zc2 if unit is not None else nest_s
                zc = zc2
        finally:
            msgs, self._batch = self._batch, None
            self._flush_pending()
        if msgs:
            self._changed("room to spare: " + "; ".join(m.replace("room to spare: ", "", 1) for m in msgs))

    def _up_one(self, base_s: float, nest_s: float, other_s: float, need: float, zc: float) -> None:
        """Room to spare: one change back up, in _down_one's order reversed -- the zooms with a tornado in them first
        (what the time was saved for), then the patches' margins, the run's grid and the radar refresh, then the
        other zooms, then another storm for the auto zoom.  A zoom set by hand (pinned) is left as it is."""
        eng = self.sim.engine
        zs = list(getattr(eng, "zooms", []) or [])
        g = eng.env.grid
        kn = self.k_nest or self.k or K_DEFAULT
        fits = lambda nest: base_s + other_s + nest <= self.fit * need
        imp = self._importance(zs)
        free = [z for z in zs if not getattr(z, "pinned", False)]
        # a zoom set by hand first: its box back toward the one you set (its detail is as you set it)
        if self._up_zooms(g, [z for z in zs if getattr(z, "pinned", False)], zs, imp, nest_s, zc, kn, fits,
                          boxes_only=True):
            return
        if self._up_zooms(g, [z for z in free if imp.get(z.id, 0.0) >= 3.0], zs, imp, nest_s, zc, kn, fits):
            return
        if getattr(self, "_pending", None):     # (the zooms' planned details made before the patches or the grid)
            self._flush_pending()
            self._pending = {}
        # the domain back to its margins (storms near their patches' edges feel them), then the grid back
        s = float(getattr(eng, "domain_scale", 1.0))
        higher = [d for d in DOMAIN_STEPS if d > s + 1e-6]
        if higher:
            pred = base_s * higher[0] / s
            if pred + other_s + nest_s <= self.fit * need:
                s = eng.set_domain_scale(higher[0])
                self._changed(f"room to spare: the patches' margins back to x{s:.2f}")
                return
        now = time.perf_counter()
        if self.allow_regrid and g.dx > self.dx0 * 1.01 and now - self.last_regrid >= REGRID_COOLDOWN:
            pred = self._regrid_pred(-2, base_s, other_s, nest_s)
            if pred <= REGRID_UP_FIT * need:
                old = g.dx
                try:
                    self.sim._regrid(-2)
                except Exception as exc:          # noqa: BLE001
                    eng.note("speed", f"could not refine the run's grid: {exc}")
                    self.allow_regrid = False
                    return
                self.last_regrid = now
                self.started = now
                self._changed(f"room to spare: the run's grid refined back {old:g} m -> {eng.env.grid.dx:g} m "
                              f"(predicted {pred * 1000:.0f} ms a step)")
                return
        usual = _fields_usual()
        fe = float(getattr(self.sim, "_fields_every", usual) or usual)
        if fe > usual + 1e-6 and not self.rt:      # (real-time chase trims it at every look itself)
            new = max(fe / 1.5, usual)
            self.sim._fields_every = new
            self._changed(f"room to spare: the radar fields every {new:.0f} s of model time again")
            return
        if self._up_zooms(g, [z for z in free if imp.get(z.id, 0.0) < 3.0], zs, imp, nest_s, zc, kn, fits):
            return
        if zs:
            cur = max((z.detail for z in zs if z.detail in LADDER), key=LADDER.index, default=zs[0].detail)
            cap = int((self.sim.settings.get("speed_target") or {}).get("max_zooms") or 4)
            mine = len(getattr(self.sim, "_az_zooms", {}) or {})
            # detail first: no second storm until the zooms resolve a tornado (High or finer), unless it is as fine as
            # it is allowed to go
            fine_enough = all(z.detail in LADDER and LADDER.index(z.detail) >= min(LADDER.index(DETAIL_FIRST),
                                                                                   LADDER.index(self._ceiling(z)))
                              for z in free) if free else True
            if self.allowed < cap and mine >= self.allowed and fine_enough:   # (its allowance in use: measured)
                # the next storm's zoom at the finest detail the time left holds (priced at the zooms' measured cost)
                unit = nest_s / zc if zc > 0 and nest_s > 0 else kn
                new = None
                for d in self._floor(ladder_for(g, self.max_detail)):
                    if fits(nest_s + unit * zoom_cost(g, d)):
                        new = d
                if new is not None:
                    self.detail = new
                    self.allowed += 1
                    self._changed(f"room to spare: the auto zoom may be on {self.allowed} storms "
                                  f"(the next one at {new})")
        elif self.allowed <= 0:
            if fits(kn * zoom_cost(g, self.detail or LADDER[0])):
                self.allowed = 1
                self._changed("room to spare again: the auto zoom may go on a storm")

    def _up_zooms(self, g, zs: list, all_zs: list, imp: dict, nest_s: float, zc: float, kn: float, fits,
                  boxes_only: bool = False) -> bool:
        """One of the zooms ``zs`` one step back up, the most important first: a detail (to its own ceiling, never
        finer than a more important zoom that could still be refined itself -- the time saved for it), else a box
        made smaller grown back toward the one it was put on with.  True if one changed."""
        eng = self.sim.engine
        for z in ([] if boxes_only else sorted(zs, key=lambda q: (-imp.get(q.id, 0.0), q.id))):
            if self._held(z.id):
                continue
            cur = z.detail
            rungs = ladder_for(g, self._ceiling(z))
            above = rungs[rungs.index(cur) + 1:] if cur in rungs else []
            if not above:
                continue
            new = above[0]
            if any(imp.get(q.id, 0.0) > imp.get(z.id, 0.0) and not getattr(q, "pinned", False)
                   and q.detail in LADDER and new in LADDER and LADDER.index(new) > LADDER.index(q.detail)
                   and q.detail in ladder_for(g, self._ceiling(q))[:-1] for q in all_zs):
                continue
            c_old = zoom_cost(g, cur, z.size_km, getattr(z, "out", None))
            c_new = zoom_cost(g, new, z.size_km * tz_size_ratio(cur, new), getattr(z, "out", None))
            pred = nest_s * (zc - c_old + c_new) / zc if zc > 0 and nest_s > 0 else kn * (zc - c_old + c_new)
            if fits(pred):
                pend = getattr(self, "_pending", None)
                if pend is not None:              # (planned: made once the look's plan is done, _flush_pending)
                    first = pend.get(z.id) or (z.detail, z.size_km, getattr(z, "box_max", None), None)
                    r = tz_size_ratio(cur, new)
                    z.detail, z.size_km = new, z.size_km * r
                    if getattr(z, "box_max", None) is not None:
                        z.box_max = max(z.size_km, z.box_max * r)
                    pend[z.id] = first[:3] + (new,)
                else:
                    try:
                        eng.tornado_detail(new, z.id)
                    except ValueError as exc:
                        eng.note("speed", f"could not refine zoom #{z.id}: {exc}")
                        return False
                self.last_up[z.id] = time.perf_counter()
                self._changed(f"room to spare: zoom #{z.id} refined {cur} -> {new} "
                              f"(predicted {pred * 1000:.0f} ms a step)")
                return True
        for z in sorted(zs, key=lambda q: (-imp.get(q.id, 0.0), q.id)):
            hi = getattr(z, "box_max", z.size_km)
            if z.size_km >= hi * 0.98 or self._held(z.id) or z.id in (getattr(self, "_pending", None) or {}):
                continue
            new = min(hi, z.size_km / BOX_STEP)
            c_old = zoom_cost(g, z.detail, z.size_km, getattr(z, "out", None))
            c_new = zoom_cost(g, z.detail, new, getattr(z, "out", None))
            pred = nest_s * (zc - c_old + c_new) / zc if zc > 0 and nest_s > 0 else kn * (zc - c_old + c_new)
            if fits(pred):
                old = z.size_km
                try:
                    done = eng.tornado_resize(new, z.id)
                except (ValueError, AttributeError):
                    done = False
                if done:
                    self.last_up[z.id] = time.perf_counter()
                    self._changed(f"room to spare: zoom #{z.id}'s box {old:.3g} -> {z.size_km:.3g} km "
                                  f"(predicted {pred * 1000:.0f} ms a step)")
                    return True
        # last, outer boxes drawn in let back out toward OUT x the next one in
        from . import tornado as tz
        for z in sorted(zs, key=lambda q: (-imp.get(q.id, 0.0), q.id)):
            o = float(getattr(z, "out", 0.0) or 0.0)
            top = float(getattr(z, "out_max", tz.OUT) or tz.OUT)
            if not o or o >= top - 0.01 or self._held(z.id) or not hasattr(eng, "tornado_outer") \
                    or z.id in (getattr(self, "_pending", None) or {}):
                continue
            new = min(round(o + OUT_STEP, 3), top)
            c_old = zoom_cost(g, z.detail, z.size_km, o)
            c_new = zoom_cost(g, z.detail, z.size_km, new)
            pred = nest_s * (zc - c_old + c_new) / zc if zc > 0 and nest_s > 0 else kn * (zc - c_old + c_new)
            if fits(pred):
                try:
                    done = eng.tornado_outer(new, z.id)
                except (ValueError, AttributeError):
                    done = False
                if done:
                    self.last_up[z.id] = time.perf_counter()
                    self._changed(f"room to spare: zoom #{z.id}'s outer boxes x{o:.2f} -> x{z.out:.2f} "
                                  f"(predicted {pred * 1000:.0f} ms a step)")
                    return True
        return False

    def retarget(self, speed: float) -> None:
        """The speed cap changed while the speed target is on: it is the target now (one control, not two) -- the
        zooms, the domain and the grid follow it at the next looks."""
        speed = float(speed)
        if speed <= 0.0 or abs(speed - self.target) < 1e-9:
            return
        if self.rt:                               # another speed than real time: real-time chase off
            self.sim.settings.setdefault("realtime_chase", {})["on"] = False
            self.set_realtime(False)
        old, self.target = self.target, speed
        self.sim.settings.setdefault("speed_target", {})["speed"] = speed
        self.bad = self.good = 0
        self.last_change = -math.inf              # (free to act at once on the new target)
        self._reset()
        self.sim.engine.note("speed", f"speed target {old:g}x -> {speed:g}x (the speed cap): the zooms, the patches "
                                      "and the grid follow it")

    def user_box(self, zid: int, size_km: float) -> None:
        """Zoom ``zid``'s box picked by hand: the zoom held as set (pinned), measured afresh."""
        for z in self.sim.engine.zooms:
            if z.id == zid:
                z.pinned = True
        self._fresh()
        self.sim.engine.note("speed", f"zoom #{zid}: a {size_km:.3g} km box picked by hand -- its detail kept; the speed "
                                      "target makes everything else give first, then this box if it must (never past "
                                      f"{size_km:.3g} km)")

    def user_auto(self, zid: int) -> None:
        """Zoom ``zid`` back to the speed target (its menu's Auto): no longer held, its ceilings the speed target's."""
        for z in self.sim.engine.zooms:
            if z.id == zid:
                z.pinned = False
                z.max_detail = None
        self._fresh()
        self.sim.engine.note("speed", f"zoom #{zid}: the speed target manages it again")

    def user_grid(self, dx: float) -> None:
        """The run's grid changed by hand: kept (the speed target's own regrids off until "...and the grid" is ticked
        again), measured afresh."""
        self.allow_regrid = False
        self.dx0 = float(dx)
        self.sim.settings.setdefault("speed_target", {})["regrid"] = False
        self._fresh()
        self.sim.engine.note("speed", f"the run's grid set by hand ({dx:g} m): the speed target leaves it (tick "
                                      "...and the grid to let it change it again)")

    def _fresh(self) -> None:
        """A change by hand: its effect measured from now, the 'at its fastest' warning looked at again."""
        self.limit, self.limit_note = False, ""
        self.bad = self.good = 0
        self.span = []
        self._reset()
        self.last_change = time.perf_counter()

    def user_detail(self, detail: str, zid: int | None = None) -> None:
        """A detail picked by hand -- for zoom ``zid``, or (None) for every zoom -- is the most the speed target refines
        it to from now on (it may still go coarser when the run falls behind)."""
        eng = self.sim.engine
        zs = [z for z in eng.zooms if zid is None or z.id == zid]
        for z in zs:
            z.max_detail = detail if detail in LADDER else None
            if zid is not None:
                z.pinned = True                   # (its own detail by hand: held as set, _down_one / _up)
        if zid is None:
            if detail in LADDER:
                self.max_detail = detail
                self.sim.settings.setdefault("speed_target", {})["max_detail"] = self.max_detail
            self.detail = detail
            self._apply_auto()
        self._fresh()
        if zid is not None:
            eng.note("speed", f"zoom #{zid}: {detail} picked by hand, kept -- the speed target makes everything else give "
                              "first, then only this zoom's box (back toward its detail's usual, never past the one you "
                              "set), and says so if that is not enough (its menu's Auto: the speed target manages it again)")
        else:
            eng.note("speed", f"the zooms: {detail} picked by hand, the speed target will not refine them past it"
                              + ("" if detail in LADDER else " (the PC explosion grids are beyond what it manages)"))

    def to_json(self) -> dict:
        eng = self.sim.engine
        return {"target": self.target, "detail": self.detail, "allowed": self.allowed, "status": self.status,
                "max_detail": self.max_detail,
                "k": self.k, "k_nest": self.k_nest, "device": self.dev,
                "dx": float(eng.env.grid.dx) if eng is not None else None, "dx0": self.dx0,
                "domain_scale": float(getattr(eng, "domain_scale", 1.0)) if eng is not None else 1.0,
                "realtime": self.rt, "speed_now": self.speed_now,
                "at_limit": self.limit, "limit_best": round(self.limit_best, 3), "limit_note": self.limit_note,
                "fields_every": float(getattr(self.sim, "_fields_every", 0.0) or 0.0) or None,
                "host_page": bool(getattr(self, "host_page", False)),
                "host_share": float(getattr(self, "host_share", 1.0))}


def _fields_usual() -> float:
    """sim.RADAR_FIELDS_EVERY (20 s when the run's module is not loaded: the offline tests)."""
    import sys
    return float(getattr(sys.modules.get(__package__ + ".sim"), "RADAR_FIELDS_EVERY", 20.0))


def _regrid_max() -> float:
    from .engine import REGRID_MAX_DX
    return REGRID_MAX_DX


def tz_size_ratio(old: str, new: str) -> float:
    """The box a zoom keeps going from detail old to new (tornado.TornadoZoom.change_detail: against the usual)."""
    from . import tornado as tz
    return tz.DETAIL[new][2] / tz.DETAIL[old][2] if old in tz.DETAIL and new in tz.DETAIL else 1.0
