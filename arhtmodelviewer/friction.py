"""The roughness of the ground under each grid cell from ESA WorldCover's 10 m land cover (landscape.py reads it).

The MODIS map (landcover.py) has ~1 km pixels and each cell took the nearest: a 62 m nest saw flat blocks 12-15 cells wide,
the drag jumping from one cell to the next at their edges.  Here every cell has the mean DRAG of what is in it, so one half
lake and half wood drags as half of each, and a nest sees what is under its own cells, not its parent's blocks.

  - Averaged is the neutral 10 m drag coefficient; what a cell gets is the roughness length that gives the mean.  (A mean of
    roughness lengths, or the commonest class, is not the mean drag.)  One number a place, whatever the grid's lowest layer.
  - Kept on the ground, in tiles of pixels a quarter of a cell wide for each grid spacing, and summed over each cell with its
    edges where they are: a grid may move by any fraction of a cell.
  - The model never waits for the network.  A few threads fetch and work out tiles; a cell whose tile is not there yet has the
    ~640 m overview's drag, which a run has from its start or else it keeps the 1 km map throughout (open).  So its reference
    column's drag (region_cd) and its cells' come from one map.
"""
from __future__ import annotations

import logging
import math
import threading
import time
from collections import OrderedDict

import numpy as np

log = logging.getLogger(__name__)

# roughness length (m) by WorldCover class: as landcover.Z0 (WRF's LANDUSE.TBL, summer) has for the same ground
Z0 = np.full(256, 0.1, np.float32)
for _c, _z in {10: 0.5, 20: 0.08, 30: 0.12, 40: 0.15, 50: 0.8, 60: 0.01, 70: 0.001, 80: 0.0001, 90: 0.3, 95: 0.5, 100: 0.1}.items():
    Z0[_c] = _z
Z_REF = 10.0                     # m: the height whose drag coefficient is averaged
KARMAN = 0.4
CD = ((KARMAN / np.log(Z_REF / Z0)) ** 2).astype(np.float32)
TILE = 128                       # pixels a side of a tile kept here
SUB = 4                          # of them across a grid cell
PIXEL = 10.0                     # m: WorldCover's
COARSE = 6                       # its ~640 m overview
KEEP = 900                       # tiles kept (64 kB each)
THREADS = 6
RETRY = 60.0                     # s before a tile that could not be fetched is asked for again
OPEN_WAIT = 8.0                  # s a run's start waits for the overview of its region
AHEAD_KM = 100.0                 # a grid no wider than this has the finest tiles under it fetched too, for the nests to come


def z0_of(cd):
    """The roughness length (m) whose 10 m drag coefficient is ``cd``."""
    return Z_REF * np.exp(-KARMAN / np.sqrt(np.maximum(cd, 1e-5)))


def _classes(lat, lon, lv):
    from .landscape import classes
    return classes(lat, lon, lv)


class Ground:
    def __init__(self, inv):
        self.inv = inv                       # (X, Y) m -> lat, lon
        self.version = 0                     # up by one with every tile that comes
        self.tiles: OrderedDict = OrderedDict()      # (pixel m, i, j) -> float32 (TILE, TILE) of drag coefficients
        self.failed: dict = {}               # key -> when
        self.overview: dict = {}             # (lat, lon) of a 3 degree square -> its ~640 m drag coefficients
        self.on_disk: set = set()            # WorldCover's own tiles fetched ahead
        self.queue: OrderedDict = OrderedDict()
        self.lock = threading.Lock()
        self.busy = 0
        self.closed = False

    # ------------------------------------------------------------ the pixels
    def _points(self, key):
        """Where tile ``key`` looks: ``m`` x ``m`` spots in each pixel, and the WorldCover overview to read."""
        h, i, j = key
        m = int(np.clip(math.ceil(h / PIXEL), 1, 4))
        s = (np.arange(TILE * m) + 0.5) * (h / m)
        lv = int(np.clip(math.floor(math.log2(max(h / m, PIXEL) / PIXEL)), 0, COARSE))
        return np.meshgrid(i * TILE * h + s, j * TILE * h + s), m, lv

    def _make(self, key, lv=None):
        (X, Y), m, own = self._points(key)
        lat, lon = self.inv(X, Y)
        cd = CD[_classes(lat, lon, own if lv is None else lv)]
        return cd.reshape(TILE, m, TILE, m).mean((1, 3), dtype=np.float64).astype(np.float32)

    def _coarse(self, key):
        """Tile ``key`` from the overview held since the start; None where it is not (a domain gone beyond it)."""
        h, i, j = key
        s = (np.arange(TILE) + 0.5) * h
        X, Y = np.meshgrid(i * TILE * h + s, j * TILE * h + s)
        lat, lon = self.inv(X, Y)
        out = np.empty(lat.shape, np.float32)
        a, b = (np.floor(v / 3.0).astype(int) * 3 for v in (lat, lon))
        for la, lo in set(zip(a.ravel().tolist(), b.ravel().tolist())):
            c = self.overview.get((la, lo))
            if c is None:
                return None
            at = (a == la) & (b == lo)
            n = c.shape[0]
            out[at] = c[np.clip(((la + 3 - lat[at]) / 3.0 * n).astype(int), 0, n - 1), np.clip(((lon[at] - lo) / 3.0 * n).astype(int), 0, n - 1)]
        return out

    def _overview(self, la: int, lo: int):
        """The ~640 m overview of one 3 degree square, as drag coefficients."""
        n = 562
        s = (np.arange(n) + 0.5) * 3.0 / n
        lon, lat = np.meshgrid(lo + s, la + 3 - s)
        return CD[_classes(lat, lon, COARSE)]

    # ------------------------------------------------------------ the threads
    def _ask(self, keys, first: bool = True) -> None:
        """Tiles to fetch; ``first``: before those only wanted ahead."""
        now = time.monotonic()
        with self.lock:
            for k in keys:
                if k in self.tiles or k in self.queue or now - self.failed.get(k, -1e9) < RETRY:
                    continue
                self.queue[k] = True
                if first:
                    self.queue.move_to_end(k, last=False)
            start = 0 if self.closed else min(THREADS, len(self.queue)) - self.busy
            self.busy += max(start, 0)
        for _ in range(max(start, 0)):
            threading.Thread(target=self._work, name="ground", daemon=True).start()

    def _work(self) -> None:
        while True:
            with self.lock:
                if self.closed or not self.queue:
                    self.busy -= 1
                    return
                key, _ = self.queue.popitem(last=False)
            try:
                if key[0] == "overview":
                    self.overview[key[1:]] = self._overview(*key[1:])
                elif key[0] == "file":
                    from .landscape import _cog
                    c = _cog(*key[1:3])
                    if c is not None:
                        c.tile(0, *key[3:])
                    self.on_disk.add(key)
                    continue
                else:
                    t = self._make(key)
                    with self.lock:
                        self.tiles[key] = t
                        while len(self.tiles) > KEEP:
                            self.tiles.popitem(last=False)
                with self.lock:
                    self.failed.pop(key, None)
                    self.version += 1
            except Exception as exc:          # noqa: BLE001 - the overview's drag stays there
                log.info("land cover %s not here yet: %s", key, exc)
                with self.lock:
                    self.failed[key] = time.monotonic()

    def close(self) -> None:
        with self.lock:
            self.closed = True
            self.queue.clear()

    # ------------------------------------------------------------ what the model asks
    def open(self, x: float = 0.0, y: float = 0.0, half: float = 100e3, wait: float = OPEN_WAIT) -> bool:
        """The overview of the ground within ``half`` m of (x, y); False where it did not come within ``wait`` s."""
        self.overview = {}
        g = np.linspace(-half, half, 9)
        lat, lon = self.inv(*np.meshgrid(x + g, y + g))
        need = sorted(set(zip((np.floor(lat / 3.0).astype(int) * 3).ravel().tolist(), (np.floor(lon / 3.0).astype(int) * 3).ravel().tolist())))
        self._ask([("overview", *k) for k in need])
        end = time.monotonic() + wait
        while not all(k in self.overview for k in need):
            if time.monotonic() > end or any(("overview", *k) in self.failed for k in need):
                self.close()
                return False
            time.sleep(0.02)
        return True

    def region_cd(self, x: float = 0.0, y: float = 0.0, half: float = 100e3, drag=None) -> float:
        """The mean over the region of ``drag``(roughness) on 1 km cells: the reference column's."""
        n = int(round(half / 500.0))
        g = (np.arange(n) - (n - 1) / 2) * 1000.0
        X, Y = np.meshgrid(x + g, y + g)
        lat, lon = self.inv(X, Y)
        cd = np.empty(lat.shape, np.float32)
        a, b = (np.floor(v / 3.0).astype(int) * 3 for v in (lat, lon))
        for k, c in self.overview.items():
            at = (a == k[0]) & (b == k[1])
            m = c.shape[0]
            cd[at] = c[np.clip(((k[0] + 3 - lat[at]) / 3.0 * m).astype(int), 0, m - 1), np.clip(((lon[at] - k[1]) / 3.0 * m).astype(int), 0, m - 1)]
        return float(np.mean(drag(z0_of(cd.astype(np.float64)))))

    def cells(self, x0: float, y0: float, dx: float, nx: int, ny: int, ask: bool = True) -> tuple:
        """(each cell's roughness length (m), (ny, nx); how many tiles under them are still to come) for cells ``dx`` m wide
        from the ground point (x0, y0)."""
        h = max(PIXEL, round(float(dx), 3) / SUB)
        ex, ey = (x0 + np.arange(nx + 1) * dx) / h, (y0 + np.arange(ny + 1) * dx) / h       # the cells' edges, in pixels
        i0, i1 = int(math.floor(ex[0] / TILE)), int(math.floor((ex[-1] - 1e-9) / TILE))
        j0, j1 = int(math.floor(ey[0] / TILE)), int(math.floor((ey[-1] - 1e-9) / TILE))
        a = np.empty(((j1 - j0 + 1) * TILE, (i1 - i0 + 1) * TILE), np.float32)
        want = []
        for j in range(j0, j1 + 1):
            for i in range(i0, i1 + 1):
                key = (h, i, j)
                with self.lock:
                    t = self.tiles.get(key)
                    if t is not None:
                        self.tiles.move_to_end(key)
                if t is None:
                    want.append(key)
                    t = self._coarse(key)
                    if t is None:
                        want += self._squares(key)
                        t = CD[30]                        # (beyond the overview, for the moment: grass)
                a[(j - j0) * TILE:(j - j0 + 1) * TILE, (i - i0) * TILE:(i - i0 + 1) * TILE] = t
        if ask and want:
            self._ask(want)
        for axis, e, k0 in ((0, ey, j0), (1, ex, i0)):
            c = np.concatenate([np.zeros_like(a[:1] if axis == 0 else a[:, :1], np.float64), np.cumsum(a, axis, np.float64)], axis)
            p = np.clip(e - k0 * TILE, 0.0, a.shape[axis])
            k = np.minimum(p.astype(int), a.shape[axis] - 1)
            f = (p - k).reshape((-1, 1) if axis == 0 else (1, -1))
            a = np.diff(np.take(c, k, axis) * (1 - f) + np.take(c, k + 1, axis) * f, axis=axis) * (h / dx)
        return z0_of(a), len(want)

    def _squares(self, key) -> list:
        h, i, j = key
        s = np.array([0.0, 0.5, 1.0]) * TILE * h
        lat, lon = self.inv(*np.meshgrid(i * TILE * h + s, j * TILE * h + s))
        return [("overview", la, lo) for la, lo in set(zip((np.floor(lat / 3.0).astype(int) * 3).ravel().tolist(),
                                                            (np.floor(lon / 3.0).astype(int) * 3).ravel().tolist()))
                if (la, lo) not in self.overview]

    def ahead(self, x0: float, y0: float, x1: float, y1: float) -> None:
        """WorldCover's own 10 m tiles under a box put on the disk, so a nest to come there finds them."""
        if max(x1 - x0, y1 - y0) > 1000.0 * AHEAD_KM:
            return
        n = 36000                                 # its pixels across 3 degrees, in tiles of 1024
        X, Y = np.meshgrid(np.linspace(x0, x1, 2 + int((x1 - x0) / 4000)), np.linspace(y0, y1, 2 + int((y1 - y0) / 4000)))
        lat, lon = (v.ravel() for v in self.inv(X, Y))
        la, lo = (np.floor(v / 3.0).astype(int) * 3 for v in (lat, lon))
        tx, ty = (np.clip((v / 3.0 * n).astype(int), 0, n - 1) // 1024 for v in (lon - lo, la + 3 - lat))
        self._ask([k for k in {("file", *map(int, t)) for t in zip(la, lo, tx, ty)} if k not in self.on_disk], first=False)

    def __call__(self, X, Y) -> np.ndarray:
        """The roughness length (m) at points: a regular grid's cells as they are, other points the 100 m round each."""
        X, Y = np.asarray(X, np.float64), np.asarray(Y, np.float64)
        if X.ndim == 2 and min(X.shape) > 1:
            dx, dy = X[0, 1] - X[0, 0], Y[1, 0] - Y[0, 0]
            if dx > 0 and abs(dx - dy) < 1e-3 * dx and abs(X[-1, 0] - X[0, 0]) < 1e-3 * dx:
                return self.cells(X[0, 0] - dx / 2, Y[0, 0] - dx / 2, dx, X.shape[1], X.shape[0])[0]
        return np.array([self.cells(x - 50.0, y - 50.0, 100.0, 1, 1)[0][0, 0] for x, y in zip(X.ravel(), Y.ravel())]).reshape(X.shape)
