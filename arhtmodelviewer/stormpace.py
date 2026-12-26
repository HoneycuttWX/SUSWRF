"""Storm-paced time (real-time chase, "storm-paced"): the run fast while nothing much is happening, slowing down as the
storms mature, and at 1x real time just before tornadogenesis.

Each look of the warnings at the storms (about every model minute) gives every storm a **readiness** r (0: nothing,
1: a tornado now or imminent) from what it is doing:

* growing        0 - 0.2    a deep updraft building (its strength x its age, against a mature storm's AZ_W, AZ_AGE)
* mature         0.25 - 0.55 a mature storm (the auto zoom's test), its low-level Vrot climbing toward AZ_MIN_FRAC of
                            tornado strength
* tightening     0.6 - 1    Vrot past that: the further of how close Vrot is to tornado strength and how soon the
                            auto zoom's trend (sim.az_genesis_eta) puts tornadogenesis (ETA_FAR: 0.6, its lead: 1)
* tornado        1          Vrot at tornado strength, or a tornado on the ground

With the fast speed at 16x: about 16x before storms, 8x as they mature, 4-5x for a mature storm with a weak
mesocyclone, 3x as its low-level rotation passes 70 % of tornado strength, then down to 1x.

The run's readiness is its readiest storm's.  It goes up at once but comes back down only DECAY a model second (from
a tornado to quiet in ~20 model minutes), so a storm between two looks, or just after its tornado, keeps it slow.
The speed cap is then ``fast ** (1 - r)`` (log-spaced between the fast speed and 1x), rounded down to one of
PACE_STEPS so it does not change at every look.  The speed target (the zooms, the patches, the grid) keeps budgeting
for 1x throughout: the fast part never costs the storms any resolution, it only runs uncapped up to its cap.
"""
from __future__ import annotations

import math

PACE_STEPS = (1.0, 1.25, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0, 12.0, 16.0, 20.0, 25.0, 30.0, 40.0, 60.0)
FAST_DEFAULT = 16.0
ETA_FAR = 900.0           # s to tornadogenesis at which "tightening" starts slowing past 0.7
DECAY = 1.0 / 1200.0      # readiness a model second, going back down
HOLD = 600.0              # s of model time 1x is held once tornadogenesis looks imminent (or a tornado), before
                          # coming back down: the trend's estimate wobbles look to look
GROW_FROM = 0.3           # of a mature storm's updraft: a storm counts as growing from there

STAGES = ((1.0, "tornado"), (0.97, "tornadogenesis imminent"), (0.6, "rotation tightening"),
          (0.25, "storms mature"), (0.03, "storms growing"), (0.0, "no storms yet"))


def stage_of(r: float) -> str:
    return next(name for lim, name in STAGES if r >= lim - 1e-9)


def readiness(s: dict, hist, t: float, k: float, lead: float, tvs: float, age_mature: float, w_mature: float,
              min_frac: float, eta_fn) -> float:
    """One storm's readiness (0..1) from a warnings look ``s`` (age, w, vrot, tornado) and its Vrot history."""
    vrot = float(s.get("vrot") or 0.0)
    if s.get("tornado") or vrot >= tvs:
        return 1.0
    w, age = float(s.get("w") or 0.0), float(s.get("age") or 0.0)
    wm = max(w_mature * k, 1e-6)
    if age >= age_mature and w >= wm:
        if vrot >= min_frac * tvs:
            f = (vrot - min_frac * tvs) / max((1.0 - min_frac) * tvs, 1e-6)       # how close to tornado strength
            eta, _ = eta_fn(hist or (), t, vrot, tvs)
            if eta is not None:                                                  # how soon by its trend
                f = max(f, (ETA_FAR - eta) / max(ETA_FAR - lead, 1.0))
            return min(0.6 + 0.4 * min(max(f, 0.0), 1.0), 0.99)            # (1: a tornado itself)
        return 0.25 + 0.3 * min(max(vrot / (min_frac * tvs), 0.0), 1.0)
    g = min(max((w / wm - GROW_FROM) / (1.0 - GROW_FROM), 0.0), 1.0) * min(max(age / age_mature, 0.0), 1.0)
    return 0.2 * g


def pace_for(r: float, fast: float) -> float:
    """The speed cap for readiness r: log-spaced from ``fast`` (r 0) to 1x (r 1), rounded down to PACE_STEPS."""
    fast = max(float(fast), 1.0)
    v = math.exp((1.0 - min(max(r, 0.0), 1.0)) * math.log(fast))
    if r >= 0.97:
        return 1.0
    return max([p for p in PACE_STEPS if p <= v * 1.0001 and p <= fast] or [1.0])


class StormPace:
    def __init__(self, fast: float = FAST_DEFAULT):
        self.fast = float(fast or FAST_DEFAULT)
        self.r = 0.0                       # the run's readiness (with its slow way back down)
        self.r_now = 0.0                   # its readiest storm's at the last look
        self.t = None
        self.storm = None                  # that storm's id
        self.pace = self.fast
        self.hold_until = -1.0e18          # 1x held until this model time

    def update(self, storms, hists, t: float, scale_fn, lead: float, tvs: float, age_mature: float,
               w_mature: float, min_frac: float, eta_fn) -> float:
        best, sid = 0.0, None
        for s in storms:
            r = readiness(s, hists.get(s["storm"]), t, float(scale_fn(s["x"], s["y"])), lead, tvs, age_mature,
                          w_mature, min_frac, eta_fn)
            if r > best:
                best, sid = r, s["storm"]
        down = 0.0 if self.t is None or t < self.hold_until else max(t - self.t, 0.0) * DECAY
        self.t = t
        self.r_now, self.storm = best, sid
        if best >= 0.97:
            self.hold_until = t + HOLD
        self.r = max(best, self.r - down)
        self.pace = pace_for(self.r, self.fast)
        return self.pace

    def stage(self) -> str:
        if self.r > self.r_now + 0.02 and self.t is not None:
            if self.t < self.hold_until:                 # (1x held a while after it)
                return f"{stage_of(self.r_now)} (holding 1x)"
            return f"{stage_of(self.r_now)}: speeding back up"
        return stage_of(self.r)

    def to_json(self) -> dict:
        return {"fast": self.fast, "r": round(self.r, 3), "r_now": round(self.r_now, 3), "storm": self.storm,
                "pace": self.pace, "stage": self.stage()}
