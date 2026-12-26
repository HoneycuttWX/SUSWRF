"""Chase mode's shared lightning (3.4.9): the host draws the flashes, every page shows the same ones.

The rates are the model's (chase.py lightning, McCaul et al. 2009).  Every SLOT s of the host's clock the feed draws
that slot's flashes from them, once, a few seconds ahead (AHEAD), and hands the same list to every page that asks: when
(the host's clock, which the pages already follow for each other's cars), where, to the ground or in the cloud, and a
seed for the strokes and the channel's shape.  The channels in the air (anvil crawlers, bolts beside the tower) are laid
out here too, from the cloud's top and underside: a page's own cloud covers only the box round its car, so two pages
would have shaped them differently.

A page's settings only leave flashes out or in: each carries ``u`` (shown when under the page's rate factor, 1 at the
default intensity) and an air channel its level (1: Normal and Frequent, 2: Frequent only).
"""
from __future__ import annotations

import bisect
import collections
import math
import random
import threading

import numpy as np

SLOT, AHEAD, KEEP = 2.0, 4.0, 1.0      # s: drawn at a time, how far ahead at least, how long after its time still sent
U_MAX = 0.35 + 0.65 * 3.0              # the rate factor at the highest Lightning intensity (lightning.js)
SLOT_MAX = 400                         # flashes in a slot at most
CG_SHARE = 0.25
NEAR_KM = 80.0                         # channels are sent this near the asker only (lightning.js NEAR_KM)
CRAWL_N, CRAWL_S = 3, 2.6              # crawlers at once within NEAR_KM, about how long each runs
MAX_PTS = 260
HIGH_M, CEIL_M = 5000.0, 17000.0       # the underside of cloud above HIGH_M is an anvil's
CODE_MIN = 53                          # volume.py's cloud code of 0.02 g/kg
SKY_DX = 1000.0                        # m: the cloud maps' spacing at least


def sky(codes, z_h, x0: float, y0: float, dx: float, hgt=None, ztop: float = 20000.0) -> dict:
    """The high cloud over a grid, from its cloud codes (nz, ny, nx): "top" and "under" (int16 m above the datum):
    the top of the highest layer and its underside; under 0: cloud (nearly) down to the ground, the tower; top 0: none."""
    import cupy as cp
    s = max(1, int(round(SKY_DX / dx)))
    zh = np.asarray(z_h, np.float32).ravel()
    n = int(min(len(zh), codes.shape[0], np.searchsorted(zh, CEIL_M) + 1))
    z = cp.asarray(zh[:n])
    c = cp.asarray(codes[:n, ::s, ::s]) >= CODE_MIN
    k = cp.arange(n)[:, None, None]
    kt = cp.where(c, k, -1).max(axis=0)                       # the highest cloudy level
    kc = cp.where(~c & (k < kt[None]), k, -1).max(axis=0)     # the highest clear one under it
    top = cp.where(kt >= 0, z[cp.maximum(kt, 0)], 0.0)
    und = cp.where(kc >= 0, z[cp.minimum(kc + 1, n - 1)], 0.0)
    und = cp.where(und >= HIGH_M, und, 0.0)
    if hgt is not None:                                       # (levels follow the ground, less so with height)
        h = cp.asarray(hgt, cp.float32)[::s, ::s]
        top = cp.where(top > 0, top + h * (1.0 - top / ztop), 0.0)
        und = cp.where(und > 0, und + h * (1.0 - und / ztop), 0.0)
        gnd = cp.asnumpy(cp.rint(h).astype(cp.int16))
    else:
        gnd = None
    m = cp.asnumpy(cp.rint(cp.stack([top, und])).astype(cp.int16))
    return {"x0": x0 + 0.5 * dx, "y0": y0 + 0.5 * dx, "dx": dx * s, "top": m[0], "under": m[1], "gnd": gnd}


class _Sky:
    def __init__(self, maps):
        self.maps = maps or []

    def _at(self, x, y):
        for m in self.maps:
            i, j = int((x - m["x0"]) / m["dx"] + 0.5), int((y - m["y0"]) / m["dx"] + 0.5)
            if x >= m["x0"] - m["dx"] and y >= m["y0"] - m["dx"] and 0 <= i < m["top"].shape[1] and 0 <= j < m["top"].shape[0]:
                return m, j, i
        return None

    def base(self, x, y):
        """The anvil's underside over x, y, or None (clear, or the tower)."""
        a = self._at(x, y)
        if a is None:
            return None
        b = int(a[0]["under"][a[1], a[2]])
        return float(b) if b > 0 else None

    def clear(self, x, y, z) -> bool:
        a = self._at(x, y)
        if a is None:
            return True
        top, und = int(a[0]["top"][a[1], a[2]]), int(a[0]["under"][a[1], a[2]])
        return not (und <= z <= top) if top else True

    def ground(self, x, y) -> float:
        a = self._at(x, y)
        return 0.0 if a is None or a[0].get("gnd") is None else float(a[0]["gnd"][a[1], a[2]])


def _path(pts, tb, w):
    return {"p": [[round(v) for v in q] for q in pts], "t": [round(t) for t in tb], "w": w}


def crawler(sk: _Sky, x: float, y: float, rnd: random.Random):
    """An anvil crawler from the storm at x, y (lightning.js crawler, on the maps): the way the anvil reaches furthest,
    forking as it goes, each branch along the underside until the anvil ends.  None where there is no anvil."""
    best, h0, a0 = 0.0, 0.0, rnd.random() * math.tau
    for k in range(10):
        h, run = a0 + k * math.tau / 10, 0
        c, s = math.cos(h), math.sin(h)
        for d in range(2000, 40001, 2000):
            if sk.base(x + c * d, y + s * d) is not None:
                run += 1
            elif run:
                break
        v = run * (0.5 + rnd.random())
        if v > best:
            best, h0 = v, h
    if not best:
        return None
    for d in range(0, 40001, 500):
        sx, sy = x + math.cos(h0) * d, y + math.sin(h0) * d
        z0 = sk.base(sx, sy)
        if z0 is not None:
            break
    else:
        return None
    speed = 14 + rnd.random() * 14                            # m/ms
    todo = collections.deque([((sx, sy, z0 - 120), h0, 15000 + rnd.random() * 25000, 0.0, 0)])
    paths, total, ms = [], 0, 0.0
    while todo and total < MAX_PTS:
        p, h, left, t, gen = todo.popleft()
        pts, tb, turn = [p], [t], 0.0
        px, py, pz = p
        while left > 0 and total + len(pts) < MAX_PTS:
            ds = 180 + rnd.random() * 320
            turn = turn * 0.6 + (rnd.random() - 0.5) * 0.5
            a = h + turn + (rnd.random() - 0.5) * 0.9
            nx, ny = px + math.cos(a) * ds, py + math.sin(a) * ds
            zb = sk.base(nx, ny)
            if zb is None:
                break
            pz += max(-150.0, min(150.0, zb - 120 - pz)) + (rnd.random() - 0.5) * 70
            px, py = nx, ny
            left -= ds
            t += ds / speed
            pts.append((px, py, pz))
            tb.append(t)
            if gen < 3 and left > 1500 and rnd.random() < 0.13:
                todo.append(((px, py, pz), h + rnd.choice((-1, 1)) * (0.4 + rnd.random() * 0.7),
                             left * (0.3 + rnd.random() * 0.4), t, gen + 1))
        if len(pts) < 3:
            continue
        paths.append(_path(pts, tb, (1, 0.75, 0.6, 0.5)[gen]))
        total += len(pts)
        ms = max(ms, t)
    if not paths or math.dist(paths[0]["p"][0][:2], paths[0]["p"][-1][:2]) < 3000:
        return None
    return {"crawl": 1, "ms": round(ms), "paths": paths}


def _bolt(x, y, z, rnd):
    h, ln = rnd.random() * math.tau, 9000 + rnd.random() * 15000
    n = math.ceil(ln / 420)
    ds, turn, up = ln / n, 0.0, (rnd.random() - 0.4) * 0.7
    pts, tb, br = [(x, y, z)], [0.0], []
    px, py, pz = x, y, z
    for k in range(1, n + 1):
        turn = turn * 0.7 + (rnd.random() - 0.5) * 0.5
        up *= 0.94
        a = h + turn + (rnd.random() - 0.5) * 0.8
        px += math.cos(a) * ds
        py += math.sin(a) * ds
        pz = max(2500.0, pz + up * ds + (rnd.random() - 0.5) * 260)
        pts.append((px, py, pz))
        tb.append(k * ds / 200)
        if 3 < k < n - 2 and rnd.random() < 0.14:
            b, bt, ha = [(px, py, pz)], [tb[k]], a + rnd.choice((-1, 1)) * (0.5 + rnd.random() * 0.6)
            for _ in range(4 + int(rnd.random() * 7)):
                c = ha + (rnd.random() - 0.5) * 0.9
                q = b[-1]
                b.append((q[0] + math.cos(c) * 380, q[1] + math.sin(c) * 380, q[2] + (rnd.random() - 0.5) * 280))
                bt.append(bt[-1] + 1.5)
            br.append(_path(b, bt, 0.6))
    return pts, tb, br, ln / 200


def bolt(sk: _Sky, x, y, z, rnd):
    """A bolt out through the air beside the storm: of six, the one most in clear air (None: all in cloud)."""
    best, bs = None, 0.08
    for _ in range(6):
        b = _bolt(x, y, z, rnd)
        s = sum(sk.clear(*q) for q in b[0]) / len(b[0])
        if s > bs:
            best, bs = b, s
    if best is None:
        return None
    pts, tb, br, ms = best
    return {"crawl": 0, "ms": round(ms), "paths": [_path(pts, tb, 1)] + br}


class Feed:
    """The flashes of one run (or one stretch of a replay) as they come, the same for every page."""

    def __init__(self, seed=None):
        self.lock = threading.Lock()
        self.rnd = random.Random(seed)
        self.key, self.ep, self.until, self.n = None, 0, 0.0, 0
        self.events: collections.deque = collections.deque()

    def poll(self, key, now: float, source, box) -> dict:
        """The page's answer: {"now", "ep", "total", "flashes": [...]} for its box (x0, y0, x1, y1 km).  ``source()``
        -> {"t", "cells": (n, 5) array x km, y km, flashes/s, z of -15 C m, top m, "sky": [maps]}."""
        src = source()
        with self.lock:
            if key != self.key:                               # another run, or a replay sent elsewhere: nothing stays due
                self.key, self.until = key, 0.0
                self.ep += 1
                self.events.clear()
            if self.until < now:                              # (nobody asked for a while)
                self.until = now + 0.25
            while self.until < now + AHEAD:
                self._draw(src, self.until)
                self.until += SLOT
            while self.events and self.events[0]["ts"] < now - KEEP - SLOT:
                self.events.popleft()
            x0, y0, x1, y1 = box
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            out = []
            for e in self.events:
                if e["ts"] < now - KEEP or not (x0 <= e["x"] / 1000 <= x1 and y0 <= e["y"] / 1000 <= y1):
                    continue
                a = None
                if e["air"] and math.hypot(e["x"] / 1000 - cx, e["y"] / 1000 - cy) < NEAR_KM + 10:
                    a = self._shape(e)
                out.append([e["id"], round(e["ts"], 3), round(e["x"]), round(e["y"]), round(e["z"]), round(e["top"]),
                            e["cg"], round(e["u"], 3), e["seed"], e["air"] if a else 0, a])
            c = src["cells"]
            tot = float(c[(c[:, 0] >= x0) & (c[:, 0] <= x1) & (c[:, 1] >= y0) & (c[:, 1] <= y1), 2].sum()) if len(c) else 0.0
            return {"t": src["t"], "now": now, "ep": self.ep, "total": round(tot, 4), "flashes": out}

    def _draw(self, src, t0: float) -> None:
        c, r = src["cells"], self.rnd
        if not len(c):
            return
        cum = np.cumsum(c[:, 2]).tolist()
        rate = cum[-1] * U_MAX
        new, t = [], 0.0
        while rate > 0 and len(new) < SLOT_MAX:
            t += -math.log(1.0 - r.random()) / rate
            if t >= SLOT:
                break
            q = c[min(bisect.bisect_left(cum, r.random() * cum[-1]), len(cum) - 1)]
            x, y = float(q[0]) * 1000 + 900 * (r.random() - 0.5), float(q[1]) * 1000 + 900 * (r.random() - 0.5)
            cg, v = int(r.random() < CG_SHARE), r.random()
            self.n += 1
            e = {"id": self.n, "ts": t0 + t, "x": x, "y": y, "z": float(q[3]), "top": float(q[4]), "cg": cg,
                 "u": r.random() * U_MAX, "seed": r.getrandbits(32), "air": 0, "crawl": False, "sky": None, "shape": 0}
            # crawlers 12 % of the in-cloud flashes and bolts 30 % (Normal), 30 % and 45 % (Frequent)
            if not cg and v < 0.75:
                e["air"], e["sky"] = 1 if v < 0.12 or 0.30 <= v < 0.60 else 2, src["sky"]
                if v < 0.30:
                    near = sum(1 for o in list(self.events)[-60:] + new if o["crawl"] and e["ts"] - o["ts"] < CRAWL_S
                               and math.hypot(o["x"] - x, o["y"] - y) < NEAR_KM * 1000)
                    e["crawl"] = near < CRAWL_N and e["u"] <= 1.0
            new.append(e)
        self.events.extend(new)

    @staticmethod
    def _shape(e):
        """The flash's channel in the air: laid out when first asked for, from its own seed."""
        if e["shape"] == 0:
            sk, r = _Sky(e["sky"]), random.Random(e["seed"])
            a = crawler(sk, e["x"], e["y"], r) if e["crawl"] else None
            e["shape"] = a or bolt(sk, e["x"], e["y"], e["z"] + sk.ground(e["x"], e["y"]), r)
            e["sky"] = None
        return e["shape"]


FEED = Feed()
