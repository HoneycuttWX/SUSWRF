"""Winter mode (experimental, 3.4.13-test): lake-effect bands, blizzards, snow on the ground and visibility.

* Lake effect: Arctic air over a warm lake.  The lake (Lake) uses hurricane mode's sea surface (hurricane.sea_surface:
  bulk drag, sensible and latent heat into the lowest layer) with its own water temperature; the bands are the
  model's own convection, nothing is drawn in.  The lake is the land cover's real water, or an ideal ellipse lying
  along the low-level wind.  Unlike hurricane mode the steady environment's reference column is LAND: a column of
  open water would have its heating taken off every cell again, and no band would form.
* Blizzard: deep, nearly saturated cold air with strong low-level winds.  A run this small does not hold the low that
  makes a blizzard's snow, so its snow is PUT IN: ``snowfall`` mm of water an hour, in passing bands, into the air
  0.8-2.5 km up (Snowfall).  From there it is the model's own: it falls, drifts with the wind and grows or sublimates.
* Visibility: falling snow by Stoelinga & Warner (1999); blowing snow above Li & Pomeroy's (1997) threshold wind for
  dry snow.  How fast the blowing part thickens past the threshold (BLOW_K, BLOW_N) is a tuned curve, not a measured
  one: about 0.4 km at 17 m/s and -10 C with no snow falling.
* Snow on the ground: what the microphysics has let fall (its own accumulation) times a snow-to-liquid ratio by
  temperature, on top of the snowpack the run starts with.  It does not melt, settle or drift.
"""
from __future__ import annotations

import math

import numpy as np

from .hurricane import Ocean
from .sounding import G, KAPPA

RD = 287.04
KT = 0.514444
DEFAULTS = {"on": False, "kind": "lake", "lake": "ideal", "lake_c": 5.0, "length_km": 160.0, "width_km": 60.0,
            "angle": 270.0, "snowpack_cm": 5.0, "snowfall": 2.5}
WATER = (17, 21)                     # landcover categories: water, lake
BLOW_K, BLOW_N = 0.35, 1.5           # 1/km per (m/s past the threshold)^BLOW_N
VIS_MAX = 60.0                       # km


# ------------------------------------------------------------------ soundings
def _es(tc):
    return 6.112 * math.exp(17.67 * tc / (tc + 243.5))


def sharppy(z, tc, rh, wdir, wkt, title, psfc=1000.0) -> str:
    """SHARPpy text from heights (m), T (C), RH (0-1, over water), wind from (deg) and kt; hydrostatic."""
    rows, p, prev = [], psfc, None
    for k in range(len(z)):
        t = float(tc[k])
        e = max(float(rh[k]), 0.01) * _es(t)
        if prev is not None:
            zp, tvp = prev
            tv = (t + 273.15) * (1.0 + 0.61 * 0.622 * e / p)
            p *= math.exp(-G * (z[k] - zp) / (RD * 0.5 * (tv + tvp)))
        tv = (t + 273.15) * (1.0 + 0.61 * 0.622 * e / p)
        prev = (z[k], tv)
        ln = math.log(e / 6.112)
        rows.append((p, z[k], t, 243.5 * ln / (17.67 - ln), wdir[k] % 360.0, wkt[k]))
    f = lambda v, n: f"{v:10.{n}f}"
    body = "\n".join(",".join((f(r[0], 2), f(r[1], 0), f(r[2], 2), f(r[3], 2), f(r[4], 0), f(r[5], 1))) for r in rows)
    return ("%TITLE%\n WILD   000000/0000  " + title + "\n\n"
            "   LEVEL       HGHT       TEMP       DWPT       WDIR       WSPD\n"
            "-------------------------------------------------------------------\n%RAW%\n" + body + "\n%END%")


def _heights():
    return np.concatenate([np.arange(0, 1000, 100), np.arange(1000, 6000, 250), np.arange(6000, 20001, 500)]).astype(float)


def sounding(kind: str, t_sfc: float | None = None, wind_kt: float | None = None, wind_dir: float | None = None,
             rh: float | None = None, lid_km: float | None = None) -> str:
    """The sounding of a preset: "lake", "blizzard", "fire" or "pyrocu" (what is None takes the preset's own value)."""
    z = _heights()
    pick = lambda v, d: d if v is None else float(v)
    if kind == "lake":
        t0, w0, d0, rl, lid = pick(t_sfc, -9.0), pick(wind_kt, 20.0), pick(wind_dir, 270.0), pick(rh, 0.80), 1000 * pick(lid_km, 2.8)
        T = np.interp(z, [0, lid, lid + 300, 9500, 20000], [t0, t0 - 8.6e-3 * lid, t0 - 8.6e-3 * lid + 4.0,
                                                          t0 - 8.6e-3 * lid + 4.0 - 6.2e-3 * (9200 - lid), t0 - 8.6e-3 * lid + 4.0 - 6.2e-3 * (9200 - lid)])
        R = np.interp(z, [0, lid, lid + 300, 20000], [rl, rl, 0.35, 0.05])
        W = np.interp(z, [0, 1000, 3000, 9000, 20000], [w0, w0 * 1.25, w0 * 1.5, w0 * 2.5, w0])
        D = np.full(len(z), d0)
        name = "Lake-effect: Arctic air"
    elif kind == "blizzard":
        t0, w0, d0, rl = pick(t_sfc, -10.0), pick(wind_kt, 42.0), pick(wind_dir, 330.0), pick(rh, 0.92)
        T = np.interp(z, [0, 1200, 9000, 20000], [t0, t0 - 6.0, t0 - 6.0 - 6.3e-3 * 7800, t0 - 6.0 - 6.3e-3 * 7800])
        R = np.interp(z, [0, 6000, 8000, 20000], [rl, rl, 0.4, 0.05])
        W = np.interp(z, [0, 1000, 3000, 9000, 20000], [w0, w0 * 1.35, w0 * 1.3, w0 * 1.6, w0 * 0.6])
        D = np.interp(z, [0, 3000, 8000], [d0, d0 - 30.0, d0 - 90.0])
        name = "Blizzard"
    elif kind == "fire":
        t0, w0, d0, rl, lid = pick(t_sfc, 33.0), pick(wind_kt, 28.0), pick(wind_dir, 225.0), pick(rh, 0.12), 1000 * pick(lid_km, 3.5)
        T = np.interp(z, [0, lid, 11500, 20000], [t0, t0 - 9.7e-3 * lid, t0 - 9.7e-3 * lid - 6.6e-3 * (11500 - lid),
                                                  t0 - 9.7e-3 * lid - 6.6e-3 * (11500 - lid)])
        # one water vapour amount through the mixed layer, dry above it
        q = rl * _es(t0)
        R = np.array([min(q * math.exp(-zz / 8000.0) / _es(tt), 0.85) for zz, tt in zip(z, T)])
        R = np.where(z > lid, np.interp(z, [lid, lid + 1500, 20000], [0.45, 0.25, 0.03]), R)
        W = np.interp(z, [0, 1500, 3500, 9000, 20000], [w0, w0 * 1.4, w0 * 1.6, w0 * 2.4, w0])
        D = np.interp(z, [0, 4000], [d0, d0 + 20.0])
        name = "Fire weather: hot, dry and windy"
    elif kind == "pyrocu":
        # a deep, hot, dry mixed layer under moist, unstable middle levels (the inverted V of pyrocumulonimbus days)
        t0, w0, d0, rl, lid = pick(t_sfc, 36.0), pick(wind_kt, 16.0), pick(wind_dir, 240.0), pick(rh, 0.17), 1000 * pick(lid_km, 3.8)
        T = np.interp(z, [0, lid, lid + 300, 12000, 20000], [t0, t0 - 9.7e-3 * lid, t0 - 9.7e-3 * lid - 1.2, t0 - 9.7e-3 * lid - 1.2 - 7.4e-3 * (11700 - lid),
                                                            t0 - 9.7e-3 * lid - 1.2 - 7.4e-3 * (11700 - lid)])
        q = rl * _es(t0)
        R = np.array([min(q * math.exp(-zz / 8000.0) / _es(tt), 0.88) for zz, tt in zip(z, T)])
        R = np.where(z > lid, np.interp(z, [lid, lid + 2500, 9000, 13000, 20000], [0.70, 0.60, 0.40, 0.15, 0.03]), R)
        W = np.interp(z, [0, 1500, 4000, 10000, 20000], [w0, w0 * 1.3, w0 * 1.6, w0 * 2.6, w0])
        D = np.interp(z, [0, 4000], [d0, d0 + 20.0])
        name = "Pyrocumulus: hot and dry under moist middle levels"
    else:
        raise ValueError(f"unknown preset sounding {kind!r}")
    return sharppy(z, T, R, D, W, name)


# ------------------------------------------------------------------ the lake
class Lake(Ocean):
    """A lake under the run, in hurricane.Ocean's place (engine._sea_surface).  ``ref_land``: the steady
    environment's reference column stands on land."""
    ref_land = True

    def __init__(self, env, cfg: dict, latlon, landcover=None):
        c = {**DEFAULTS, **cfg}
        super().__init__(env, None, latlon, None, wake=False, ref_sst_c=float(c["lake_c"]))
        self.lake_c = min(max(float(c["lake_c"]), 0.0), 25.0)
        self.real = c["lake"] == "real" and landcover is not None
        self.landcover = landcover
        self.a = 500.0 * min(max(float(c["length_km"]), 10.0), 600.0)
        self.b = 500.0 * min(max(float(c["width_km"]), 5.0), 400.0)
        self.angle = math.radians(float(c["angle"]))       # the wind it lies along (from, deg)

    def sst_c(self, X, Y):
        return np.full(np.shape(X), self.lake_c)

    def water(self, X, Y):
        X, Y = np.asarray(X, float), np.asarray(Y, float)
        if self.real:
            lat, lon = self.latlon(X, Y)
            return np.isin(self.landcover.category(lat, lon), WATER)
        s, c = math.sin(self.angle), math.cos(self.angle)
        # its centre a quarter of its length upwind of the map's, so its snowy shore is well inside the domain
        along, across = X * s + Y * c - 0.5 * self.a, X * c - Y * s
        return (along / self.a) ** 2 + (across / self.b) ** 2 <= 1.0


# ------------------------------------------------------------------ snow and visibility
def blow_threshold(tc):
    """10 m wind (m/s) that moves dry snow at tc C: Li & Pomeroy (1997)."""
    return 9.43 + 0.18 * tc + 0.0033 * tc * tc


def snow_ratio(tc):
    """Depth of fresh snow per depth of its water, by the air's temperature (C) at the ground."""
    xp = _xp(tc)
    return xp.interp(tc, xp.asarray([-25.0, -15.0, -8.0, -2.0, 1.0, 3.0]), xp.asarray([14.0, 20.0, 15.0, 10.0, 5.0, 0.0]))


def _xp(a):
    try:
        import cupy as cp
        return cp.get_array_module(a)
    except Exception:                                # noqa: BLE001 - no cupy: plain numpy
        return np


def visibility_km(qsnow, qrain, qcloud, rho, u10, tc, snow_cm):
    """(visibility km, the blowing snow's extinction 1/km) from g/m3-able mixing ratios (kg/kg), density, 10 m wind."""
    xp = _xp(u10)
    g = lambda q: xp.maximum(q, 0.0) * rho * 1000.0
    beta = 10.36 * g(qsnow) ** 0.7776 + 1.1 * g(qrain) ** 0.75 + 144.7 * g(qcloud) ** 0.88
    past = xp.maximum(u10 - blow_threshold(xp.clip(tc, -40.0, 0.0)), 0.0)
    blow = xp.where((snow_cm > 1.0) & (tc < 0.5), BLOW_K * past ** BLOW_N, 0.0)
    return xp.minimum(3.912 / xp.maximum(beta + blow, 1e-3), VIS_MAX), blow


def fields(p, cfg: dict):
    """Winter's fields of patch ``p`` on the GPU: {"vis" km, "blow" 1/km, "snow" cm on the ground, "q" falling snow
    kg/kg, "u10" m/s, "t" C}, each (ny, nx)."""
    import cupy as cp
    env, st = p.env, p.state
    mx, my = env.motion
    u = 0.5 * (st.u[0, :, 1:] + st.u[0, :, :-1]) + mx
    v = 0.5 * (st.v[0, 1:, :] + st.v[0, :-1, :]) + my
    z1 = float(env.z_h[0])
    z0 = max(float(env.physics.z0), 1e-3)
    fac = 1.0 if z1 <= 10.0 else min(max(math.log(10.0 / z0) / math.log(z1 / z0), 0.4), 1.0)
    u10 = cp.sqrt(u * u + v * v) * fac
    thb = getattr(st, "thb", None)
    th = st.thp[0] + (thb[0] if thb is not None and thb.ndim == 3 else float(env.base.thb[0]))
    pr = st.p[0]
    tk = th * (pr / 1e5) ** KAPPA
    rho = pr / (RD * tk)
    tc = tk - 273.15
    zero = cp.zeros_like(u10)
    q = lambda n: getattr(st, n)[0] if getattr(st, n, None) is not None else zero
    fall = q("qs") + q("qg") + q("qi")
    slot = getattr(st, "_scratch", {}).get("mp_snownc")
    swe = slot if slot is not None and slot.shape == u10.shape else zero          # mm of water
    snow = float({**DEFAULTS, **cfg}["snowpack_cm"]) + 0.1 * swe * snow_ratio(tc)
    lake = getattr(env, "ocean", None)
    if lake is not None:
        snow = cp.where(lake.maps(p, env.clock)[1], 0.0, snow)
    vis, blow = visibility_km(fall, q("qr"), q("qc"), rho, u10, tc, snow)
    return {"vis": vis, "blow": blow, "snow": snow, "q": fall, "u10": u10, "t": tc}


# ------------------------------------------------------------------ on a run
class Snowfall:
    """The snow a distant low sends over the run: ``rate`` mm/h of water into the layer Z0-Z1 of every column, more
    in bands lying along the wind there and moving with it; at the domain's edge the air comes in already snowing."""
    Z0, Z1, FALL, RIM = 800.0, 2500.0, 1.0, 10     # m, m, m/s (snow's fall speed, for the air coming in), cells

    def __init__(self, env, rate: float, seed: int):
        self.env, self.rate = env, min(max(float(rate), 0.0), 15.0) / 3600.0       # kg/m2/s
        z = np.asarray(env.z_h)
        k = int(np.searchsorted(z, 1500.0))
        self.u, self.v = float(env.u_ground[k]), float(env.v_ground[k])
        a = math.atan2(self.v, self.u) + math.pi / 2
        rng = np.random.default_rng([seed, 77])
        self.waves = [(2 * math.pi / L * math.cos(a + d), 2 * math.pi / L * math.sin(a + d), ph)
                      for L, d, ph in zip((38e3, 23e3, 61e3), rng.uniform(-0.45, 0.45, 3), rng.uniform(0, 6.28, 3))]

    def bands(self, X, Y, t):
        """0.2 (between bands) to 1.8 (in one), about 1 over an area."""
        s = sum(np.sin(kx * (X - self.u * t) + ky * (Y - self.v * t) + ph) for kx, ky, ph in self.waves)
        return np.clip(1.0 + 0.55 * s, 0.2, 1.8)

    def add(self, p, t: float, dt: float) -> None:
        import cupy as cp
        st, env = p.state, p.env
        if getattr(st, "qs", None) is None or self.rate <= 0.0:
            return
        X, Y = env.ground_xy(p.rect, t=t)
        b = cp.asarray(self.bands(np.asarray(X), np.asarray(Y), t), dtype=cp.float32)[None]
        z, dz = np.asarray(env.z_h), np.diff(np.asarray(env.z_w))
        inside = (z >= self.Z0) & (z <= self.Z1)
        rho = 1.25 * np.exp(-z / 8500.0)
        col = np.where(inside, 1.0 / (rho * (dz * inside).sum()), 0.0)          # (kg/kg) per kg/m2
        st.qs += (cp.asarray(col * self.rate * dt, dtype=cp.float32)[:, None, None] * b).astype(st.qs.dtype)
        # the air coming in: snowing at the same rate below the layer's top
        ny, nx = st.qs.shape[1:]
        i, j = np.arange(nx), np.arange(ny)
        d = np.minimum(np.minimum(i, nx - 1 - i)[None], np.minimum(j, ny - 1 - j)[:, None])
        w = cp.asarray(np.clip(1.0 - d / self.RIM, 0.0, 1.0), dtype=cp.float32)[None]
        low = np.where(z < self.Z1, np.clip((self.Z1 - z) / (self.Z1 - self.Z0), 0.0, 1.0) / (rho * self.FALL), 0.0)
        want = cp.asarray(low * self.rate, dtype=cp.float32)[:, None, None] * b
        st.qs += (w * cp.maximum(want - st.qs, 0.0)).astype(st.qs.dtype)


class RunWinter:
    """Winter mode on a run (sim._wild_step): the lake, the domain, the small unevenness convection grows from, and
    the snow and visibility kept for chase mode, whose clock may run behind the model's."""
    EVERY, KEEP, KEEP_BYTES = 20.0, 180, 256e6    # s between the pictures kept, how many, and how much of the PC's memory
    STIR_EVERY, STIR = 60.0, 0.1                  # s, K: random warmth in the lowest levels

    def __init__(self, sim, cfg: dict):
        self.sim, self.cfg, self.past = sim, {**DEFAULTS, **cfg}, []
        self._next, self._stir, self._last, self.snowfall = 0.0, 0.0, None, None
        env, note = sim.env, sim.engine.note
        env.winter = self.cfg
        if self.cfg["kind"] == "lake":
            env.ocean = Lake(env, self.cfg, env.latlon, getattr(env, "landcover", None))
            env.ocean.ambient = 0.0
            what = ("the land cover's lakes" if env.ocean.real else
                    f"an ideal lake {env.ocean.a / 500:.0f} x {env.ocean.b / 500:.0f} km")
            note("physics", f"winter mode: {what} at {env.ocean.lake_c:.1f} C under air of "
                            f"{float(env.sounding.T[0]) - 273.15:.0f} C")
            if not sim.settings.get("engine", {}).get("steady_environment"):
                note("physics", "winter mode without the steady environment: the cold air warms and moistens as a whole")
        else:
            self.snowfall = Snowfall(env, self.cfg["snowfall"], int(sim.settings.get("seed") or 1))
            note("physics", f"winter mode: a blizzard, {self.snowfall.rate * 3600:.1f} mm of water an hour as snow put in "
                            "0.8-2.5 km up, in bands")

    def place(self) -> None:
        """The run's one domain, on the map centre."""
        from .forcing import StormStart
        eng = self.sim.engine
        eng.hold_point = (0.0, 0.0, 10000.0)
        eng.add_start(StormStart(x=0.0, y=0.0, t0=0.0, kind="bubble", radius=10000.0, strength=0.0, why="winter"))

    def step(self) -> None:
        import cupy as cp
        eng = self.sim.engine
        t = eng.t
        if t >= self._stir or t < self._stir - 2 * self.STIR_EVERY:
            self._stir = t + self.STIR_EVERY
            n = max(1, int(np.searchsorted(np.asarray(eng.env.z_h), 600.0)))
            rng = np.random.default_rng([int(self.sim.settings.get("seed") or 1), int(t)])
            for p in eng.patches:
                th = p.state.thp
                noise = rng.standard_normal((n,) + th.shape[1:], dtype=np.float32) * self.STIR
                noise[:, :6] = noise[:, -6:] = 0.0
                noise[:, :, :6] = noise[:, :, -6:] = 0.0
                th[:n] += cp.asarray(noise).astype(th.dtype)
        if t < self._next and t >= self._next - 2 * self.EVERY:
            return
        self._next = t + self.EVERY
        if self.snowfall is not None:
            for p in eng.patches:
                self.snowfall.add(p, t, min(max(t - self._last, 0.0), 2 * self.EVERY) if self._last is not None else 900.0)
        self._last = t
        shot = []
        for p in list(eng.patches) + list(eng.nest_patches()):
            f = fields(p, self.cfg)
            a = cp.asnumpy(cp.stack([f["vis"], f["blow"], f["snow"], f["q"] * 1e3, f["u10"], f["t"]]).astype(cp.float32))
            shot.append((p.world_x0(), p.world_y0(), p.env.grid.dx, a))
        self.keep(t, shot)

    def keep(self, t: float, shot: list) -> None:
        room = max(1, int(self.KEEP_BYTES // max(sum(q[3].nbytes for q in shot), 1)))
        self.past = ([q for q in self.past if q[0] < t] + [(t, shot)])[-min(self.KEEP, room):]

    def at(self, x: float, y: float, t: float | None = None) -> dict | None:
        """{"vis" km, "blow" 1/km, "snow" cm, "q" g/kg of falling snow, "wind" m/s, "t" C} at a ground point, or None."""
        shot = next((q[1] for q in reversed(self.past) if t is None or q[0] <= t + 1.0), None)
        got = None
        for x0, y0, dx, a in shot or ():
            i, j = int((x - x0) // dx), int((y - y0) // dx)
            if 0 <= i < a.shape[2] and 0 <= j < a.shape[1]:
                got = a[:, j, i]
        if got is None:
            return {"vis": VIS_MAX, "blow": 0.0, "snow": float(self.cfg["snowpack_cm"]), "q": 0.0, "out": True} if shot else None
        return {k: round(float(v), 3) for k, v in zip(("vis", "blow", "snow", "q", "wind", "t"), got)}
