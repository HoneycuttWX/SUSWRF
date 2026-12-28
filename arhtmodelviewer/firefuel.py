"""What burns, and how fast: Rothermel's (1972) surface fire spread for Anderson's 13 fuel models, with the constants and
equations of WRF-Fire (WRF phys/module_fr_fire_phys.F: set_fire_params, fire_ros, advance_moisture).

``spread`` is the reference, in plain numpy.  The GPU (fire.py) reads ``tables``: the same numbers by fuel and moisture.
"""
from __future__ import annotations

import numpy as np

HEAT_J = 17.433e6                    # J per kg of dry fuel (cmbcnst)
WATER = 0.56                         # kg of water made per kg of dry fuel burnt
ROS_MAX = 6.0                        # m/s (WRF's cap)
WIND_10 = 1.15                       # the wind at 10 m over that at WIND_Z
WIND_Z = 6.096                       # m: the height of the wind that windrf brings down to midflame (fire_wind_height)
NO_FUEL = 0
# Anderson's 13, 0 = nothing to burn
NAMES = ("none", "short grass", "timber grass", "tall grass", "chaparral", "brush", "dormant brush", "southern rough",
         "closed timber litter", "hardwood litter", "timber understory", "light slash", "medium slash", "heavy slash")
LOAD = np.array([0, .166, .896, .674, 3.591, .784, 1.344, 1.091, 1.120, .780, 2.692, 2.582, 7.749, 13.024])      # kg/m2
DEPTH = np.array([.305, .305, .305, .762, 1.829, .61, .762, .762, .061, .061, .305, .305, .701, .914])            # m
SAVR = np.array([3500, 3500, 2784, 1500, 1739, 1683, 1564, 1562, 1889, 2484, 1764, 1182, 1145, 1159], float)      # 1/ft
MCE = np.array([.12, .12, .15, .25, .20, .20, .25, .40, .30, .25, .25, .15, .20, .25])           # moisture of extinction
WINDRF = np.array([0, .36, .36, .44, .55, .42, .44, .44, .36, .36, .36, .36, .43, .46])          # midflame wind share
BURN_S = np.array([7, 7, 7, 7, 180, 100, 100, 100, 900, 900, 900, 900, 900, 900]) / 0.85         # e-folding time, s
CHAPARRAL = 4
GRASS = (1, 2, 3)
N = len(LOAD)
# moisture of the tables' columns: 0 .. 0.6 in steps of 0.005
M_STEP, M_N = 0.005, 121

# the land cover's categories (landcover.py) as fuel models: a rough reading, not a fuel map
COVER = np.zeros(256, np.uint8)
for _c, _f in {0: 1, 1: 10, 2: 8, 3: 8, 4: 9, 5: 10, 6: 6, 7: 5, 8: 2, 9: 2, 10: 1, 11: 8, 12: 1, 14: 2, 18: 8,
               19: 1}.items():
    COVER[_c] = _f

# Tree crowns that can carry fire: 0 none, 1 conifers, 2 a mixed wood.  Crown base height m, needles and twigs per volume
# (bulk density) kg/m3 and per ground kg/m2, their moisture: typical stands, not a map of these ones.
CANOPY_BASE = np.array([0, 3.0, 4.0])
CANOPY_BULK = np.array([0, 0.15, 0.08])
CANOPY_LOAD = np.array([0, 1.2, 0.7])
FOLIAR = 1.0
CROWN_S = 45.0                       # s: e-folding time of a crown's burning (tuned)
CANOPY_COVER = np.zeros(256, np.uint8)
CANOPY_COVER[[1, 3]], CANOPY_COVER[5] = 1, 2                                    # (broadleaves seldom crown)
TIMBER = (8, 9, 10)                  # one fuel everywhere: these stand under conifers


# Anderson's (1982) own rates (chains/h) and flames (ft) of the 13 at 8 % moisture and 5 mph of midflame wind.  WRF-Fire puts
# a fuel's sticks and logs in with its fine fuel: brush and timber then run at 3-5 x these rates with 2-4 x the heat (grass is
# right).  The spread here is WRF-Fire's all the same; what lights the crowns is put right by ``published``.
ANDERSON = np.array([(0, 0), (78, 4), (35, 6), (104, 12), (75, 19), (18, 4), (32, 6), (20, 5), (1.6, 1), (7.5, 2.6), (7.9, 4.8),
                     (6, 3.5), (13, 8), (13.5, 10.5)], float) * (20.1168 / 3600.0, 0.3048)


def published():
    """By fuel, Anderson's over these equations' (front heat, front heat x rate) in his table's weather."""
    k = np.arange(1, N)
    hpa, r = base(k, 0.08)[4], spread(k, 0.08, 2.235 / WINDRF[k])
    I = (ANDERSON[1:, 1] / 0.0775) ** (1 / 0.46)                                # Byram: kW/m
    one = np.ones(1)
    return np.concatenate([one, I / ANDERSON[1:, 0] / hpa]), np.concatenate([one, I / (hpa * r)])


def canopy_table():
    """float32 (3, 4) by canopy: the surface fire's intensity that sets it alight (kW/m) and the rate a fire must keep
    to go from crown to crown (m/s) (Van Wagner 1977), its load (kg/m2), and its factor in ``crown_rate``."""
    C = np.zeros((3, 4), np.float32)
    C[:, 0] = (0.010 * CANOPY_BASE * (460.0 + 25.9 * 100.0 * FOLIAR)) ** 1.5
    C[1:, 1] = 3.0 / CANOPY_BULK[1:] / 60.0
    C[:, 2] = CANOPY_LOAD
    C[:, 3] = 11.02 * (WIND_10 * 3.6) ** 0.9 * CANOPY_BULK ** 0.19 / 60.0
    return C


def crown_rate(m, wind, canopy=1):
    """m/s of a fire running from crown to crown: Cruz, Alexander & Wakimoto (2005), from observed crown fires."""
    return min(float(canopy_table()[canopy, 3]) * wind ** 0.9 * float(np.exp(-17.0 * m)), ROS_MAX)


def crown(fuel, m, wind, canopy=1):
    """(rate m/s, share of the crowns burnt) at the head of a fire on level ground under ``canopy``: the reference for the
    GPU.  Put together as in FARSITE (Finney 1998): the share from how far the surface fire is over its threshold (Van
    Wagner 1993), the crowns' rate only where it is enough to go from crown to crown; else trees torch and the rate stays."""
    I0, RA = (float(q) for q in canopy_table()[canopy, :2])
    Rs, E = float(spread(fuel, m, wind)), float(base(fuel, m)[4] * published()[1][fuel])
    if canopy == 0 or Rs * E <= I0:
        return Rs, 0.0
    share = lambda r: 1.0 - float(np.exp(np.log(0.1) * (r - I0 / E) / (0.9 * max(RA - I0 / E, 0.01))))
    R = Rs + share(Rs) * max(crown_rate(m, wind, canopy) - Rs, 0.0)
    R = R if R >= RA else Rs
    return R, share(R)


def base(fuel, m):
    """(r0 m/s, wind factor's constant, its power, slope factor's constant, kJ/m2 released at the front) of fuel
    models at dead fuel moisture ``m`` (kg/kg).  r0 is 0 with nothing to burn or past the moisture of extinction."""
    k = np.asarray(fuel, int)
    m = np.asarray(m, float)
    bmst = m / (1.0 + m)
    load = (1.0 - bmst) * np.maximum(LOAD[k], 1e-7) * 0.3048 ** 2 * 2.205          # lb/ft2
    depth, s = DEPTH[k] / 0.3048, SAVR[k]
    beta = load / (depth * 32.0)
    betaop = 3.348 * s ** -0.8189
    qig = 250.0 + 1116.0 * m
    rhob = load / depth
    c = 7.47 * np.exp(-0.133 * s ** 0.55)
    b = 0.02526 * s ** 0.54
    e = 0.715 * np.exp(-3.59e-4 * s)
    ratio = beta / betaop
    gmax = s ** 1.5 / (495.0 + 0.0594 * s ** 1.5)
    a = 1.0 / (4.774 * s ** 0.1 - 7.27)
    gamma = gmax * ratio ** a * np.exp(a * (1.0 - ratio))
    wn = load / (1.0 + 0.0555)
    q = np.minimum(m / MCE[k], 1.0)
    etam = np.where(q >= 1.0, 0.0, np.maximum(1.0 - 2.59 * q + 5.11 * q ** 2 - 3.52 * q ** 3, 0.0))
    ir = gamma * wn * (HEAT_J * 4.30e-4) * etam * 0.174 * 0.010 ** -0.19           # BTU/ft2/min
    xi = np.exp((0.792 + 0.681 * s ** 0.5) * (beta + 0.1)) / (192.0 + 0.2595 * s)
    r0 = ir * xi / (rhob * np.exp(-138.0 / s) * qig) * 0.00508
    none = k == NO_FUEL
    # (the flame stays 384 / s minutes, s in 1/ft: WRF has 12.6, which is for 1/cm, and flames a fifth as long)
    hpa = ir * 1055.0 / (0.3048 ** 2 * 60.0) * 1e-3 * (60.0 * 384.0 / s)
    return (np.where(none, 0.0, r0), c * ratio ** -e, b, 5.275 * beta ** -0.3, np.where(none, 0.0, hpa))


def spread(fuel, m, wind, slope=0.0):
    """Rate of spread (m/s) with ``wind`` (m/s at WIND_Z) and ``slope`` (rise / run) along the spread's direction."""
    k = np.asarray(fuel, int)
    r0, phiw, b, phis, _ = base(k, m)
    u = np.minimum(np.maximum(np.asarray(wind, float), 0.0) * WINDRF[k], 30.0)
    r = r0 * (1.0 + phiw * (u * 196.850) ** b + phis * np.maximum(slope, 0.0) ** 2)
    chap = np.where(r0 > 0.0, r0 + np.maximum(1.2974 * u ** 1.41, 0.03333), 0.0)
    return np.minimum(np.where(k == CHAPARRAL, chap - np.where(r0 > 0, r0, 0), r), ROS_MAX)


def cured(curing):
    """Share of the dead grass's spread left at ``curing`` % (Cheney et al. 1998): the grass models only."""
    return min(1.0, 1.036 / (1.0 + 103.99 * float(np.exp(-0.0996 * (float(curing) - 20.0)))))


def tables(curing=100.0):
    """float32 (5, N, M_N): r0, wind constant, slope constant, front heat, by fuel and moisture; then in the last
    plane each fuel's own numbers: load, burn time, wind share, wind power, 1 for chaparral, ``published``'s two."""
    m = np.arange(M_N) * M_STEP
    T = np.zeros((5, N, M_N), np.float32)
    share = published()
    for k in range(N):
        r0, pw, b, ps, hpa = base(np.full(M_N, k), m)
        T[0, k], T[1, k], T[2, k], T[3, k] = r0 * (cured(curing) if k in GRASS else 1.0), pw, ps, hpa
        T[4, k, 5:7] = share[0][k], share[1][k]
        T[4, k, :5] = LOAD[k], BURN_S[k], WINDRF[k], np.broadcast_to(b, m.shape)[0], float(k == CHAPARRAL)
    return T


def equilibrium(tc, rh):
    """(drying, wetting) equilibrium moisture (kg/kg) of dead fuel at tc (C), rh (%): Van Wagner & Pickett (1985)."""
    T, H = np.asarray(tc, float), np.clip(np.asarray(rh, float), 0.0, 100.0)
    w = 0.18 * (21.1 - T) * (1.0 - np.exp(-0.115 * H))
    d = 0.942 * H ** 0.679 + 0.000499 * np.exp(0.1 * H) + w
    a = 0.618 * H ** 0.753 + 0.000454 * np.exp(0.1 * H) + w
    return np.maximum(np.maximum(d, a), 0.0) * 0.01, np.maximum(np.minimum(d, a), 0.0) * 0.01
