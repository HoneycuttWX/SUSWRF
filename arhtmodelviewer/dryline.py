"""The dryline's day worked out from the run's sounding (a dynamic dryline: Boundary.dynamic).

A drawn dryline used to move on a fixed clock (boundaries.DIURNAL_*: an 8 m/s mix-out pulse at 16 LST, a 5 m/s
retreat at 22:30) with a fixed dry air mass (2 K warmer, 70 % drier, 10 m/s from 250 deg, 2 km deep), whatever the
sounding.  Here the same things come out of a mixed-layer model of the boundary layer on both sides of the line
(Schaefer 1974; Sun & Ogura 1979; Ziegler & Hane 1993; Jones & Bannon 2002):

* Each side is heated from sunrise (SUNRISE .. SUNSET local solar time, a raised sine): the dry, bare High Plains
  hard (FLUX_DRY), the green moist side less (FLUX_MOIST, most of its sun goes into evaporation).  Each side's
  mixed layer grows into its own morning profile by encroachment (the heat put in fills the profile up to the
  mixed layer's temperature, plus ENTRAIN of it entrained at the top): the moist side's is the sounding with a
  nocturnal inversion at the ground; the dry side's is the sounding's elevated mixed layer (the air the moist layer
  lies under, which reaches the ground west of the line) cooled at the ground overnight.
* Mix-out: ahead of the line the moist layer deepens eastward (MOIST_SLOPE: the High Plains slope down to the east,
  and the moisture deepens toward the Gulf).  Where the moist side's mixing has put in enough heat to erase the
  moist layer's own inversion and its cap (the EML base) through its whole depth, the layer mixes into the dry air
  above and the dew point crashes: the line is where the moist layer is just that deep.  A strong cap or deep
  moisture holds the line back; a weak cap and a hot day let it surge east.  The heat put in varies along the line
  (HEAT_VARIATION: soil moisture, the morning's cloud), so it mixes out unevenly and bulges.
* The dry side's air is the sounding's: its temperature is its mixed layer's (so it is hottest when that layer is
  deepest), its moisture the elevated mixed layer's, its wind the sounding's wind mixed down over its depth (the
  afternoon's gusty southwesterlies are the winds aloft brought down).  After sunset the mixing stops: the dry
  side's winds die off, it cools faster than the moist side (slightly colder before dawn), and the moist air pushes
  back west on the low-level flow and the evening's low-level jet (the retreat, RETREAT_*).

Everything is tabulated once per minute of model time (DrylineDay), so the run reads it at no cost.
"""
from __future__ import annotations

import math

import numpy as np

SUNRISE, SUNSET = 6.3, 19.7       # local solar hours (a Plains day in May)
FLUX_DRY = 430.0                  # W/m2: the dry side's peak surface sensible heat flux (bare, dry High Plains)
FLUX_MOIST = 240.0                # W/m2: the moist side's (green wheat and grass: most of the sun evaporates water)
ENTRAIN = 0.2                     # the heat entrained at the mixed layer's top, x the surface's (encroachment x (1 + 2A))
RHO_CP = 1.16 * 1005.0            # J/m3/K
NIGHT_COOL = 5.0                  # K: the moist layer's nocturnal inversion at the ground (an afternoon sounding's)
NIGHT_DEPTH = 450.0               # m: ... and its depth
NIGHT_COOL_DRY = 9.0              # K: the dry side's (clear, dry air cools more), NIGHT_DEPTH_DRY deep
NIGHT_DEPTH_DRY = 350.0
MOIST_SLOPE = 0.012               # m/m: how fast the moist layer deepens east of the line (~1.2 km per 100 km)
LINE_DEPTH = 300.0                # m: the moist layer's depth at the line itself before the day's mixing reaches it
HEAT_VARIATION = 0.15             # +- of the heat put in along the line (x the boundary's variation)
HEAT_WAVES = (220e3, 90e3)        # m: the wavelengths of that variation along the line
DRY_WIND = 0.85                   # the dry side's surface wind: this x the sounding's mean wind over its mixed layer
DTV_MAX = 2.5                     # K: the most the dry side's virtual warmth exceeds the moist side's (Ziegler & Hane
                                  # 1993: 1-3 K; the flat model has no High Plains under it, so more would make it a
                                  # density current the moist air would undercut)
MIX_FLOOR = 0.2                   # its winds and the line's convergence outside the day's mixing (decoupled at night)
DRY_COOL_NIGHT = 1.2              # K the dry side ends up colder than the moist side before dawn ...
DRY_COOL_TAU = 2.5                # ... relaxing to it over this many hours after sunset
RETREAT_PULSE = (22.5, 3.5)       # the evening retreat's centre and half-width (local solar hours)
RETREAT_BASE = 2.0                # m/s: the retreat at its fastest with no flow toward the dry side ...
RETREAT_FLOW = 0.35               # ... plus this x the 0-1.5 km wind toward the dry side
RETREAT_MAX = 9.0
STEP = 60.0                       # s: the tables' step
HOURS = 40.0                      # how long they cover (beyond it the last day repeats)
LINE_LIFT = 1500.0                # m: how far above the moist side's mixed layer the line's convergence lifts its
LINE_LIFT_W = 6000.0              # moist plume (Ziegler & Rasmussen 1998), fading out over this far ahead of it
F_LEVELS = (0.7, 0.85, 1.0, 1.15, 1.3)   # heating factors the line's position is tabulated for

P0 = 100000.0
KAPPA = 0.2857


def _smooth(a, b, x):
    t = np.clip((np.asarray(x, dtype=np.float64) - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def heating(h) -> np.ndarray:
    """0..1: the sun's share of its midday heating at local solar hour h (a raised sine from SUNRISE to SUNSET)."""
    h = np.asarray(h, dtype=np.float64) % 24.0
    x = (h - SUNRISE) / (SUNSET - SUNRISE)
    return np.where((x > 0) & (x < 1), np.sin(np.pi * np.clip(x, 0, 1)) ** 1.3, 0.0)


def _pulse(h, c, w):
    x = (np.asarray(h, dtype=np.float64) - c + 12.0) % 24.0 - 12.0
    return np.where(np.abs(x) < w, 0.5 * (1.0 + np.cos(np.pi * x / w)), 0.0)


class _Encroach:
    """A mixed layer growing into profile th(z) (m above ground, K) by encroachment: Q (K m) of heat fills the
    profile up to the mixed layer's temperature.  depth(Q), theta(Q)."""

    def __init__(self, z, th):
        self.z = np.asarray(z, dtype=np.float64)
        self.th = np.maximum.accumulate(np.asarray(th, dtype=np.float64))     # (a superadiabatic bit mixes at once)
        dz = np.diff(self.z, prepend=self.z[0])
        cum = np.cumsum(self.th * dz)
        self.I = np.maximum.accumulate(self.z * self.th - cum)               # heat to mix up to each height
        self.I[0] = 0.0

    def depth(self, Q):
        return np.interp(np.asarray(Q, dtype=np.float64), self.I, self.z)

    def theta(self, h):
        return np.interp(np.asarray(h, dtype=np.float64), self.z, self.th)


def _td(p, q):
    e = np.maximum(q, 1e-7) * p / (0.622 + np.maximum(q, 1e-7)) / 100.0
    le = np.log(e / 6.112)
    return 243.5 * le / (17.67 - le)


def _lcl(theta, q, p):
    """Height (m) of the lifted condensation level of surface air theta (K), q (kg/kg) at pressure p (Pa)."""
    T = theta * (p / P0) ** KAPPA - 273.15
    return np.maximum(125.0 * (T - _td(p, q)), 0.0)


class DrylineDay:
    """A dynamic dryline's day from the run's sounding (env.sounding, env's winds), for boundary b (its heading: the
    way it mixes out; its hour0: the local solar hour at model time 0)."""

    def __init__(self, b, env):
        self.key = _key(b)
        s = env.sounding
        z = np.asarray(s.z, float) - float(s.z[0])
        th = np.asarray(s.theta, float)
        q = np.asarray(s.qv, float)
        p = np.asarray(s.p, float)
        self.psfc = float(p[0])
        zf = np.arange(0.0, 9000.0, 20.0)
        thf, qf = np.interp(zf, z, th), np.interp(zf, z, q)
        self.zf, self.qf = zf, qf
        # the moist layer: up to where the moisture falls below 60 % of the lowest 300 m's
        self.q_sfc = float(qf[zf <= 300.0].mean())
        dry = np.nonzero((zf > 150.0) & (qf < 0.6 * self.q_sfc))[0]
        self.h_moist = float(np.clip(zf[dry[0]] if len(dry) else 1500.0, 400.0, 3500.0))
        hm = self.h_moist
        self.theta_ml = float(thf[zf <= hm].mean())
        # the cap: the air just above the moist layer (the elevated mixed layer's base), what the moist layer must
        # be heated to before it mixes into the dry air above it
        self.theta_cap = max(float(np.interp(hm + 200.0, zf, thf)), self.theta_ml + 0.5)
        eml = (zf >= hm + 200.0) & (zf <= hm + 1500.0)
        self.q_eml = float(qf[eml].mean()) if eml.any() else 0.3 * self.q_sfc
        # morning profiles: the moist side the sounding (with a nocturnal inversion if it is a well-mixed afternoon
        # one); the dry side its elevated mixed layer down to the ground, cooled there overnight
        stable = float(np.interp(300.0, zf, thf) - thf[0]) > 1.5
        th_m = thf.copy()
        if not stable:
            th_m -= NIGHT_COOL * np.clip(1.0 - zf / NIGHT_DEPTH, 0.0, 1.0) ** 1.5
        th_d = np.where(zf >= hm + 200.0, thf, self.theta_cap)
        th_d = th_d - NIGHT_COOL_DRY * np.clip(1.0 - zf / NIGHT_DEPTH_DRY, 0.0, 1.0) ** 1.5
        self.moist, self.dry = _Encroach(zf, th_m), _Encroach(zf, th_d)
        # mixing the moist layer out down to depth h takes the heat that brings it all to the cap's temperature
        top = np.minimum(th_m, self.theta_cap)
        need = np.cumsum((self.theta_cap - top) * np.diff(zf, prepend=0.0))
        self.need_z, self.need_Q = zf[zf <= hm], np.maximum.accumulate(need[zf <= hm])
        # the winds (ground-relative, on the run's grid)
        self.wz = np.asarray(env.z_h, float)
        self.wu, self.wv = np.asarray(env.u_ground, float), np.asarray(env.v_ground, float)
        self.u0, self.v0 = float(self.wu[0]), float(self.wv[0])
        hd = math.radians(float(b.heading))
        self.e = np.array([math.sin(hd), math.cos(hd)])                  # the way it mixes out (toward the moist air)
        low = self.wz <= 1500.0
        low[0] = True
        lu, lv = float(self.wu[low].mean()), float(self.wv[low].mean())
        toward_dry = -(lu * self.e[0] + lv * self.e[1])
        along = abs(lu * self.e[1] - lv * self.e[0])
        self.retreat = float(np.clip(RETREAT_BASE + RETREAT_FLOW * max(toward_dry, 0.0) + 0.1 * along, 1.5, RETREAT_MAX))
        self.hour0 = float(b.hour0)
        self.var = float(b.variation)
        self.seed = int(b.seed)
        self.ready: list = []             # the physics trigger's last test: [(x, y, readiness 0..1)] (sim)
        self.towers: list = []            # towers about to go up: [(x, y, t_fire, strength 0..1)] (sim)
        self.last_round = -1e9
        self.rounds = 0
        self.day_rounds: dict = {}        # local day -> its rounds so far
        self._tables()

    # ------------------------------------------------------------ the tables
    def _tables(self):
        h0 = self.hour0
        pre = ((h0 - SUNRISE) % 24.0) * 3600.0               # from the sunrise before the run's start
        T = np.arange(-pre, HOURS * 3600.0 + STEP, STEP)
        H = h0 + T / 3600.0
        day = np.floor((H - SUNRISE) / 24.0)
        sun = heating(H)
        k = (1.0 + 2.0 * ENTRAIN) * STEP / RHO_CP
        # the heat put in since each day's sunrise (K m)
        Q1 = np.zeros_like(T)
        acc, d0 = 0.0, day[0]
        for i in range(len(T)):
            if day[i] != d0:
                acc, d0 = 0.0, day[i]
            acc += sun[i] * k
            Q1[i] = acc
        Qd, Qm = FLUX_DRY * Q1, FLUX_MOIST * Q1
        hd = self.dry.depth(Qd)
        hm = self.moist.depth(Qm)
        th_d, th_m = self.dry.theta(hd), self.moist.theta(hm)
        # after sunset: the dry side cools faster, ending a little colder than the moist side before dawn
        since = np.where(sun > 0, 0.0, (H - SUNSET) % 24.0)
        night = np.where((sun <= 0) & (since < 24.0 - (SUNSET - SUNRISE)), np.exp(-since / DRY_COOL_TAU), 1.0)
        # the dry side's moisture: its elevated mixed layer's, mixed over its depth
        hd_eff = np.maximum(hd, self.h_moist + 500.0)
        cq = np.cumsum(self.qf * 20.0)
        def qmean(h):
            a = np.interp(self.h_moist + 200.0, self.zf, cq)
            return (np.interp(h, self.zf, cq) - a) / np.maximum(h - self.h_moist - 200.0, 1.0)
        q_dry = np.where(hd > self.h_moist + 400.0, qmean(hd_eff), self.q_eml)
        dq = np.clip(1.0 - q_dry / self.q_sfc, 0.3, 0.9)
        # the dry side's warmth: its mixed layer's over the moist side's, at most DTV_MAX warmer in virtual temperature
        q_m = self.q_sfc * (1.0 - 0.1 * np.clip(hm / self.h_moist, 0.0, 1.0))
        dT = np.minimum(th_d - th_m, DTV_MAX + 0.61 * th_m * np.maximum(q_m - q_dry, 0.0))
        dT = dT * night - DRY_COOL_NIGHT * (1.0 - night)
        # the dry side's wind: the sounding's mixed down over its mixed layer
        hw = np.maximum(hd, 300.0)
        cu, cv = np.cumsum(self.wu * np.gradient(self.wz)), np.cumsum(self.wv * np.gradient(self.wz))
        um = np.interp(hw, self.wz, cu) / np.maximum(np.interp(hw, self.wz, np.cumsum(np.gradient(self.wz))), 1.0)
        vm = np.interp(hw, self.wz, cv) / np.maximum(np.interp(hw, self.wz, np.cumsum(np.gradient(self.wz))), 1.0)
        mix = MIX_FLOOR + (1.0 - MIX_FLOOR) * _smooth(0.05, 0.4, sun)
        # the line: where the moist layer is as deep as the moist side's heat has mixed out, for each heating factor
        ret = self.retreat * _pulse(H, *RETREAT_PULSE)
        i0 = int(np.argmin(np.abs(T)))
        pos = []
        for f in F_LEVELS:
            hl = np.maximum(np.interp(f * Qm, self.need_Q, self.need_z), LINE_DEPTH)
            adv = np.maximum(np.diff(hl, prepend=hl[0]), 0.0) / MOIST_SLOPE      # (each sunrise starts afresh)
            x = np.cumsum(adv - ret * STEP)
            pos.append(x - x[i0])
        self.T = T[i0:]
        sl = slice(i0, None)
        self.pos = np.array([p[sl] for p in pos])
        self.t_dT, self.t_dq, self.t_depth = dT[sl], dq[sl], np.clip(np.maximum(hd, 1500.0), 1200.0, 4500.0)[sl]
        self.t_du, self.t_dv = (DRY_WIND * um - self.u0)[sl], (DRY_WIND * vm - self.v0)[sl]
        self.t_mix, self.t_sun = mix[sl], sun[sl]
        self.t_hm, self.t_hd = np.maximum(hm, 250.0)[sl], hd[sl]
        self.t_thm, self.t_thd = th_m[sl], th_d[sl]
        self.t_qdry = q_dry[sl]
        self.t_line = np.maximum(np.interp(Qm, self.need_Q, self.need_z), LINE_DEPTH)[sl]
        # the moist side's surface air: its mixed layer's warmth, a little drier as it entrains the air above
        self.t_qm = q_m[sl]

    def _at(self, arr, t):
        n = len(self.T)
        x = max(float(t), 0.0) / STEP
        if x >= n - 1:                                    # past the tables: the last full day again
            per = 24 * 3600.0 / STEP
            x = (n - 1 - per) + (x - (n - 1)) % per
        i = int(x)
        f = x - i
        return arr[..., i] * (1.0 - f) + arr[..., min(i + 1, n - 1)] * f

    def _past_end(self, t) -> float:
        """How far past the tables' end the line has gone, in whole days' net motion (the tables repeat their last day)."""
        n = len(self.T)
        x = max(float(t), 0.0) / STEP
        if x < n - 1:
            return 0.0
        per = 24 * 3600.0 / STEP
        days = math.floor((x - (n - 1)) / per) + 1
        i1, i0 = n - 1, int(n - 1 - per)
        return days * float(self.pos[F_LEVELS.index(1.0), i1] - self.pos[F_LEVELS.index(1.0), i0])

    # ------------------------------------------------------------ what the boundary reads
    def advance(self, t: float) -> float:
        """How far (m) the line has moved toward its heading since model time 0 (heating factor 1)."""
        return float(self._at(self.pos[F_LEVELS.index(1.0)], t)) + self._past_end(t)

    def speed(self, t: float) -> float:
        return (self.advance(t + 60.0) - self.advance(max(t - 60.0, 0.0))) / (120.0 if t >= 60.0 else 60.0 + t)

    def heat_factor(self, s):
        """1 +- HEAT_VARIATION: the heat put in along the line at arc lengths s (fixed: the soil, the land)."""
        s = np.asarray(s, dtype=np.float64)
        if self.var <= 0:
            return np.ones(s.shape)
        r = np.random.default_rng(self.seed * 31 + 7)
        ph = r.uniform(0, 2 * np.pi, 2)
        v = 0.65 * np.sin(2 * np.pi * s / HEAT_WAVES[0] + ph[0]) + 0.35 * np.sin(2 * np.pi * s / HEAT_WAVES[1] + ph[1])
        return 1.0 + HEAT_VARIATION * self.var * v

    def bulge(self, s, t: float):
        """How much further (m) the line has mixed out at arc lengths s than its mean, from the uneven heating."""
        f = self.heat_factor(s)
        P = np.array([self._at(p, t) for p in self.pos])
        return np.interp(f, F_LEVELS, P) - P[F_LEVELS.index(1.0)]

    def state(self, t: float) -> dict:
        """The dry air mass at model time t: dT (K, vs the moist side), dq (fractional drying), depth (m), du, dv
        (its wind minus the sounding's surface wind, m/s, at full mixing), mix (0..1: the day's mixing)."""
        g = lambda a: float(self._at(a, t))
        return {"dT": g(self.t_dT), "dq": g(self.t_dq), "depth": g(self.t_depth), "du": g(self.t_du),
                "dv": g(self.t_dv), "mix": g(self.t_mix)}

    def zi(self, t: float) -> float:
        """The moist side's mixed layer depth (m) at model time t."""
        return float(self._at(self.t_hm, t))

    def mixing(self, t: float) -> float:
        return float(self._at(self.t_mix, t))

    def sky(self, t: float) -> dict:
        """What the sky does at model time t: the moist side's mixed layer top and cloud base (m), the dry side's,
        the line's lift (m) and the sun (0..1)."""
        g = lambda a: float(self._at(a, t))
        zi_m, zi_d = g(self.t_hm), g(self.t_hd)
        lcl_m = float(_lcl(g(self.t_thm), g(self.t_qm), self.psfc))
        lcl_d = float(_lcl(g(self.t_thd), g(self.t_qdry), self.psfc))
        sun = g(self.t_sun)
        return {"zi_m": zi_m, "lcl_m": lcl_m, "zi_d": zi_d, "lcl_d": lcl_d, "sun": sun,
                "lift": LINE_LIFT * float(_smooth(0.1, 0.5, sun)), "line": g(self.t_line)}

    def summary(self, t: float) -> dict:
        """For the page: the two sides' surface air (deg C), the dry side's wind, the line's motion (m/s, + mixing
        out toward its heading), its mixed layers and cloud bases (m)."""
        st, sk = self.state(t), self.sky(t)
        pk = (self.psfc / P0) ** KAPPA
        g = lambda a: float(self._at(a, t))
        tm, td_m = g(self.t_thm) * pk - 273.15, float(_td(self.psfc, g(self.t_qm)))    # (mixed-layer values)
        tdry = tm + st["dT"]
        td_d = float(_td(self.psfc, g(self.t_qdry)))
        mix = st["mix"]
        ud, vd = self.u0 + st["du"] * mix, self.v0 + st["dv"] * mix
        return {"moist": {"t": round(tm, 1), "td": round(td_m, 1), "zi": round(sk["zi_m"]), "lcl": round(sk["lcl_m"])},
                "dry": {"t": round(tdry, 1), "td": round(min(td_d, tdry), 1), "zi": round(sk["zi_d"]),
                        "wdir": round((math.degrees(math.atan2(-ud, -vd)) + 360.0) % 360.0),
                        "wspd": round(math.hypot(ud, vd), 1)},
                "speed": round(self.speed(t), 1), "advance_km": round(self.advance(t) / 1000.0, 1),
                "line_depth": round(sk["line"]), "moist_depth": round(self.h_moist),
                "cap": round(self.theta_cap - self.theta_ml, 1), "mixing": round(mix, 2), "rounds": self.rounds}


def _key(b):
    return (b.hour0, float(b.heading), float(b.variation), int(b.seed))


def attach(boundaries, env) -> None:
    """Give every dynamic dryline with a clock (hour0) its day from env's sounding (b._bl), or take it away."""
    if env is None or getattr(env, "sounding", None) is None:
        return
    for b in boundaries:
        want = b.kind == "dry" and bool(getattr(b, "dynamic", False)) and b.hour0 is not None
        if not want:
            b._bl = None
            continue
        old = getattr(b, "_bl", None)
        if old is not None and old.key == _key(b):
            continue
        try:
            nb = DrylineDay(b, env)
        except Exception:                 # a sounding it cannot read: the clockwork dryline instead
            b._bl = None
            continue
        if old is not None:               # the same line edited: keep its rounds
            nb.last_round, nb.rounds, nb.day_rounds = old.last_round, old.rounds, old.day_rounds
            nb.towers = old.towers
        b._bl = nb


# ---------------------------------------------------------------- the sky (chase mode, the 3-D view)
CU_QC = 0.6                        # g/kg in a cumulus
CU_OVERSHOOT = 400.0               # m: thermals' overshoot above the mixed layer (where cumulus tops are)
CU_FRAC_MOIST = 0.32               # the moist side's cumulus cover, out ahead of the line ...
CU_FRAC_LINE = 0.8                 # ... along the line (its convergence)
CU_FRAC_DRY = 0.12                 # the dry side's high-based cumulus
CU_CELL = (2600.0, 1100.0)         # m: the cells' sizes
CU_LIFE = 1200.0                   # s: a cell's life (they grow and fade, cross-faded)
TOWER_LEAD = 1500.0                # s: a tower grows over this long before its storm start
TOWER_TOP = 8500.0                 # m: how high the strongest gets by then
TOWER_FADE = 900.0                 # s after its start: the model's own cloud has it


def _hash(i, j, seed):
    return np.modf(np.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453)[0] % 1.0


def _vnoise(X, Y, scale, seed):
    gx, gy = X / scale, Y / scale
    i, j = np.floor(gx), np.floor(gy)
    fx, fy = gx - i, gy - j
    fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    a, b = _hash(i, j, seed), _hash(i + 1, j, seed)
    c, d = _hash(i, j + 1, seed), _hash(i + 1, j + 1, seed)
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def sky_cloud(bounds, t: float, X, Y, zv, flow=(0.0, 0.0)):
    """The boundary layer's cumulus round the dynamic drylines ``bounds`` (with b._bl) at model time t, on ground
    points X, Y (m, 2-D) and heights zv (m, 1-D): (len(zv), *X.shape) g/kg, or None where there is none.  A field of
    cells (bases at the lifting condensation level, tops at the mixed layer's top) wherever the mixed layer reaches
    its condensation level; denser and taller along the line, where its convergence lifts the moist plume; a few
    high-based ones over the dry side; and towering cumulus where the physics trigger finds the cap nearly broken,
    growing into the storms it is about to start (DrylineDay.ready, .towers)."""
    from .boundaries import signed_distance, END_FADE
    X = np.asarray(X, dtype=np.float64)
    Y = np.asarray(Y, dtype=np.float64)
    z = np.asarray(zv, dtype=np.float64).reshape((-1,) + (1,) * X.ndim)
    out = None
    for b in bounds:
        bl = getattr(b, "_bl", None)
        if bl is None:
            continue
        sk = bl.sky(t)
        if sk["sun"] <= 0.05 and not bl.towers:
            continue
        P = b.points_at(t)
        if len(P) < 2:
            continue
        d, over, along = signed_distance(P, X, Y)
        ahead = -(d * b.side + b.bulge(along, t))            # + on the moist side
        ends = 1.0 - _smooth(0.0, 0.5 * END_FADE, over)
        line = np.exp(-np.maximum(ahead, 0.0) / LINE_LIFT_W) * _smooth(-3000.0, 0.0, ahead)
        moist = _smooth(-1500.0, 1500.0, ahead)
        on = _smooth(0.05, 0.3, sk["sun"])
        base = moist * sk["lcl_m"] + (1.0 - moist) * sk["lcl_d"]
        # (thermals overshoot the mixed layer's top by a few hundred metres: the cumulus tops)
        top = moist * (sk["zi_m"] + CU_OVERSHOOT + sk["lift"] * line) + (1.0 - moist) * (sk["zi_d"] + CU_OVERSHOOT)
        frac = on * ends * (moist * (CU_FRAC_MOIST + (CU_FRAC_LINE - CU_FRAC_MOIST) * line) + (1.0 - moist) * CU_FRAC_DRY)
        # the cells: drifting with the cloud layer's wind, each living ~CU_LIFE (two generations cross-faded)
        Xs, Ys = X - flow[0] * t, Y - flow[1] * t
        ph = t / CU_LIFE
        gen = math.floor(ph)
        w = ph - gen
        w = w * w * (3 - 2 * w)
        def cells(g):
            return 0.7 * _vnoise(Xs, Ys, CU_CELL[0], b.seed * 13 + g) + 0.3 * _vnoise(Xs, Ys, CU_CELL[1], b.seed * 29 + g)
        c = (1.0 - w) * cells(gen) + w * cells(gen + 1)
        u = 1.0 / (1.0 + np.exp(-(c - 0.5) / 0.075))         # ~even 0..1 (the noise's spread), so frac is the cover
        k = np.clip((u - (1.0 - frac)) / np.maximum(frac, 1e-3), 0.0, 1.0)     # 0..1: how strong a cell is there
        depth = np.maximum(top - base, 0.0) * (0.35 + 0.65 * k)
        # the towers: where the cap is nearly broken, and where storms are about to start
        tw_top, tw_k = np.zeros(X.shape), np.zeros(X.shape)
        for x0, y0, r in bl.ready:
            if r < 0.3:
                continue
            g = np.exp(-((X - x0) ** 2 + (Y - y0) ** 2) / (3500.0 ** 2))
            tw_top = np.maximum(tw_top, g * (sk["zi_m"] + sk["lift"] + 2000.0 * (r - 0.3) / 0.7))
            tw_k = np.maximum(tw_k, g * on)
        for x0, y0, tf, m in bl.towers:
            if t > tf + TOWER_FADE:
                continue
            grow = float(_smooth(-TOWER_LEAD, 0.0, t - tf)) * (1.0 - float(_smooth(0.0, TOWER_FADE, t - tf)))
            R = 2500.0 + 1800.0 * m
            g = np.exp(-((X - x0) ** 2 + (Y - y0) ** 2) / (R * R))
            tw_top = np.maximum(tw_top, g * (sk["zi_m"] + sk["lift"] + grow * (TOWER_TOP * (0.55 + 0.45 * m) - sk["zi_m"])))
            tw_k = np.maximum(tw_k, g * max(grow, 0.3))
        depth = np.maximum(depth, (tw_top - base) * (tw_k > 0.15))
        k = np.maximum(k, tw_k)
        if not np.any(k * depth > 50.0):
            continue
        # domes: each cell narrows with height (wider at the base), the cloud thickest a third of the way up
        rel = (z - base[None]) / np.maximum(depth[None], 1.0)
        inside = (rel >= 0.0) & (rel <= 1.0) & (k[None] > 0.02) & (k[None] >= 0.7 * np.clip(rel, 0, 1) ** 1.6)
        q = np.where(inside, CU_QC * (0.4 + 0.6 * k[None]) * np.clip(rel / 0.15, 0, 1) * (1.0 - 0.6 * np.clip(rel, 0, 1) ** 2), 0.0)
        out = q if out is None else np.maximum(out, q)
    return None if out is None else out.astype(np.float32)
