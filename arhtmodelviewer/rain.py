"""The rain fallen since the run began ("rain"), on tiles fixed to the ground.

gpuwm keeps each grid's rain with the grid, and the map showed each place's finest grid's.  Grids over the same ground do
not agree, so a place's total changed with the grid that was there: where a zoom moved on, it could drop to nothing
(2026-12-31: 10.3 mm to 0.1 as a 125 m grid took the place of a 250 m one), and what a domain that followed its storms
left behind was gone.  Here what falls in each grid's own step is added up
where it falls.  Every place counts one grid at a time, the finest there (boxes), so the layers of tiles, one per grid
spacing, ADD UP to the total: unlike the run-maximum swaths (okubo.MinSwath), where a place seen twice does no harm.
Winter mode's snow depth is kept the same way (winter.SnowDepth).

What came after the engine's last checkpoint waits in ``recent``, and is dropped if the run goes back to it.
"""
from __future__ import annotations

import math

import numpy as np

from . import okubo

TILE = okubo.TILE
COMP_M = 16000.0             # m a side of the map product's tiles (world-fixed)
MIN_PIXEL = 50.0             # m: they are no finer than this
MAX_SIDE = 2048              # pixels a side of several joined into one (_join)
_KERNEL = None


def _kernel():
    global _KERNEL
    if _KERNEL is None:
        import cupy as cp
        _KERNEL = cp.ElementwiseKernel(
            "raw float32 fell, raw float32 total, int32 cu, int32 first, raw bool own, int32 masked, int32 ny, int32 nx, "
            "raw int32 mine, raw int32 holes, int32 nh", "raw float32 before, raw float32 sum", """
            const int ii = (int)(i % nx), jj = (int)(i / nx);
            bool counts = ii >= mine[0] && jj >= mine[1] && ii < mine[2] && jj < mine[3];
            for (int h = 0; h < nh; ++h)
                if (ii >= holes[4 * h] && jj >= holes[4 * h + 1] && ii < holes[4 * h + 2] && jj < holes[4 * h + 3]) counts = false;
            if (masked && !own[i]) counts = false;
            float r = fell[i];
            if (cu) {
                if (!first) r += fmaxf(total[i] - before[i], 0.0f);
                before[i] = total[i];
            }
            if (counts && isfinite(r) && r > 0.0f) sum[i] += r;
            """, "arht_rain_total")
    return _KERNEL


def slot(st, name):
    """A surface array of the state's physics, or None."""
    a = (getattr(st, "_scratch", None) or {}).get(name)
    return a if a is not None and a.shape == st.w.shape[1:] and a.dtype == np.float32 else None


def boxes(root) -> list:
    """[(dx, patch id, (x0, y0, x1, y1))]: the ground each nest counts the rain of, finest first (the first that has a
    place counts it).  Its cells clear of its boundary zone, in whole cells of the grid round it, inside that one's own
    box: so what one grid leaves out is just what the other takes, and no strip between them counts twice or never."""
    from .nest import iter_levels
    out, of = [], {}
    for lv in iter_levels(root):                            # (outer levels first)
        for n in lv.items:
            p = n.patch
            if p is None or p.state is None:
                continue
            dx, dy = okubo._spacing(p.env)
            ny, nx = p.state.w.shape[1:]
            pr, r = n.parent_rect(), n.ratio
            m = -(-okubo.EDGE // r) * r
            x0, y0 = p.world_x0(), p.world_y0()
            b = (x0 + m * dx, y0 + m * dy, x0 + (nx - m) * dx, y0 + (ny - m) * dy)
            par = next((q.id for q in lv._parents() if q.rect.contains(pr)), None)
            if par in of:
                a = of[par]
                b = (max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3]))
            of[p.id] = b
            if b[2] > b[0] and b[3] > b[1]:
                out.append((dx, p.id, b))
    return sorted(out, key=lambda q: q[0])                  # (stable: of one spacing, the first stays first)


def _cells(box, x0, y0, dx, dy, nx, ny) -> list:
    """The cells whose middle is in a box: [i0, j0, i1, j1]."""
    f = lambda c, c0, d, n: min(max(math.ceil((c - c0) / d - 0.5 - 1e-3), 0), n)
    return [f(box[0], x0, dx, nx), f(box[1], y0, dy, ny), f(box[2], x0, dx, nx), f(box[3], y0, dy, ny)]


class RainTotal:
    def __init__(self):
        self.kept: dict = {}             # dx (m, to 0.001) -> {(ti, tj): float32 (TILE, TILE) mm}
        self.recent: dict = {}
        self.bufs: dict = {}             # patch id -> {"key", "dx", "i0", "j0", "a": mm not on the tiles yet, "before"}
        self.t = -math.inf
        self.checkpoint = None
        self.step_boxes = None           # this model step's (the nests may move at its end, before the run's own grids count)

    def fell(self, patch) -> tuple:
        """(what fell in the grid's last step, float32 (ny, nx) or None; another total that only grows, or None): the
        microphysics' rain and the cumulus scheme's, mm."""
        return slot(patch.state, "mp_rainncv"), slot(patch.state, "cu_rainc")

    def sub_step(self, patch, root, checkpoint=None) -> None:
        """After each of a nest's own steps.  ``checkpoint``: the time of the engine's last one (it is made before the
        step: all that was added until now is in it)."""
        self._commit(checkpoint)
        if self.step_boxes is None:
            self.step_boxes = boxes(root)
        self._add(patch, self.step_boxes, nest=True)

    def step(self, t: float, patches, live, checkpoint=None, owned=None) -> None:
        """After each model step, to ``t``: the run's own grids; those not in ``live`` (ids) put away.  ``owned``: patch
        -> the cells it has where the run's own grids overlap (None: all)."""
        self._commit(checkpoint)
        bx, self.step_boxes = self.step_boxes or [], None
        if t <= self.t:                                     # taken back: that rain never fell
            self.bufs.clear()
            self.recent.clear()
            self.t = t
            return
        self.t = t
        for p in patches:
            self._add(p, bx, own=owned(p) if owned is not None else None)
        for pid in [k for k in self.bufs if k not in live]:
            self._put(self.bufs.pop(pid))

    def _commit(self, checkpoint) -> None:
        if checkpoint == self.checkpoint:
            return
        self.checkpoint = checkpoint
        self.flush()
        for dx, tiles in self.recent.items():
            _add_tiles(self.kept.setdefault(dx, {}), tiles)
        self.recent = {}

    def _add(self, patch, bx, nest=False, own=None) -> None:
        import cupy as cp
        st = patch.state
        if st is None or getattr(st, "w", None) is None:
            return
        fell, cu = self.fell(patch)
        if fell is None and cu is None:
            return
        dx, dy = okubo._spacing(patch.env)
        ny, nx = st.w.shape[1:]
        x0, y0 = patch.world_x0(), patch.world_y0()
        i0, j0 = int(round(x0 / dx)), int(round(y0 / dy))
        mine, over = [0, 0, nx, ny], []
        if nest:
            k = next((k for k, q in enumerate(bx) if q[1] == patch.id), None)
            if k is None:                                   # too small to have any of its own
                return
            mine, bx = _cells(bx[k][2], x0, y0, dx, dy, nx, ny), bx[:k]
        for _, _, box in bx:
            c = _cells(box, x0, y0, dx, dy, nx, ny)
            if c[2] > c[0] and c[3] > c[1]:
                over += c
        key = (i0, j0, nx, ny, dx)
        b = self.bufs.get(patch.id)
        if b is not None and b["key"] != key:
            self._put(self.bufs.pop(patch.id))
            b = None
        if b is None:
            b = self.bufs[patch.id] = {"key": key, "dx": dx, "i0": i0, "j0": j0, "a": cp.zeros((ny, nx), cp.float32),
                                       "before": None}
        first = b["before"] is None                         # (the cumulus total before a grid's first step here: not known)
        if first:
            b["before"] = cp.zeros((ny, nx) if cu is not None else (1, 1), cp.float32)
        if own is not None and own.shape != (ny, nx):
            own = None
        none = cp.zeros((1, 1), cp.float32) if cu is None else None
        _kernel()(cp.zeros((ny, nx), cp.float32) if fell is None else fell, none if cu is None else cu, int(cu is not None),
                  int(first), cp.zeros((1, 1), bool) if own is None else own, int(own is not None), ny, nx,
                  okubo.on_card(mine), okubo.on_card(over), len(over) // 4, b["before"], b["a"], size=ny * nx)

    def flush(self) -> None:
        """Every grid's rain so far onto the tiles (the grids go on from there)."""
        for b in self.bufs.values():
            self._put(b)
            b["a"].fill(0.0)

    def _put(self, b) -> None:
        import cupy as cp
        a = cp.asnumpy(b["a"])
        if not a.any():
            return
        onto_tiles(self.recent.setdefault(round(b["dx"], 3), {}), a, b["i0"], b["j0"])

    def snapshot(self) -> dict:
        """{dx: {(ti, tj): mm}} now, its own copy (made into the map's tiles on another thread: map_tiles)."""
        self.flush()
        out = {dx: {k: a.copy() for k, a in tiles.items()} for dx, tiles in self.kept.items()}
        for dx, tiles in self.recent.items():
            _add_tiles(out.setdefault(dx, {}), tiles)
        return out


def onto_tiles(tiles: dict, a, i0: int, j0: int) -> None:
    """A grid's values ``a`` (ny, nx), its first cell (i0, j0) of its spacing's, added to that spacing's tiles."""
    ny, nx = a.shape
    for tj in range(j0 // TILE, (j0 + ny - 1) // TILE + 1):
        for ti in range(i0 // TILE, (i0 + nx - 1) // TILE + 1):
            a0, a1 = max(ti * TILE, i0), min((ti + 1) * TILE, i0 + nx)
            b0, b1 = max(tj * TILE, j0), min((tj + 1) * TILE, j0 + ny)
            part = a[b0 - j0:b1 - j0, a0 - i0:a1 - i0]
            if not part.any():
                continue
            tile = tiles.get((ti, tj))
            if tile is None:
                tile = tiles[(ti, tj)] = np.zeros((TILE, TILE), np.float32)
            tile[b0 - tj * TILE:b1 - tj * TILE, a0 - ti * TILE:a1 - ti * TILE] += part


def _add_tiles(into: dict, tiles: dict) -> None:
    for k, a in tiles.items():
        if k in into:
            into[k] += a
        else:
            into[k] = a.copy()


def sample(layers: dict, x, y) -> np.ndarray:
    """The rain (mm) at points x (nx), y (ny), world m: (ny, nx).  Every layer's, added up."""
    out = np.zeros((len(y), len(x)), np.float32)
    for dx, tiles in layers.items():
        v = okubo._sample(tiles, dx, x, y)
        out += np.where(np.isfinite(v), v, 0.0)
    return out


def _pixels(dx: float) -> int:
    """Pixels a side of a map tile that shows cells of ``dx`` m as they are."""
    dx = max(dx, MIN_PIXEL)
    for k in (1, 2, 3, 4):                                  # (3 km cells do not divide the tile: 1 km pixels do)
        n = k * COMP_M / dx
        if abs(n - round(n)) < 1e-3 * n:
            return int(round(n))
    return math.ceil(2 * COMP_M / dx)


def map_tiles(layers: dict, also: dict | None = None) -> list:
    """[(meta, mm (ny, nx))] for the map: tiles side by side, each at the spacing of the finest grid that rained in it.
    ``also``: layers of ground to have tiles for, rain or not."""
    fine: dict = {}
    for dx, tiles in [*sorted((also or {}).items(), reverse=True), *sorted(layers.items(), reverse=True)]:     # (the finest last)
        side = TILE * dx
        for (ti, tj), a in tiles.items():
            jj, ii = np.nonzero(a > 0.0)
            if not len(jj):
                continue
            cx = np.floor((ti * side + (np.array([ii.min(), ii.max() + 1]) + (1e-3, -1e-3)) * dx) / COMP_M).astype(int)
            cy = np.floor((tj * side + (np.array([jj.min(), jj.max() + 1]) + (1e-3, -1e-3)) * dx) / COMP_M).astype(int)
            for cj in range(cy[0], cy[1] + 1):
                for ci in range(cx[0], cx[1] + 1):
                    fine[(ci, cj)] = dx
    out = []
    for ci, cj, w, h, n in _join({k: _pixels(dx) for k, dx in fine.items()}):
        x0, y0 = ci * COMP_M, cj * COMP_M
        mid = lambda m: (np.arange(m * n) + 0.5) * COMP_M / n
        a = sample(layers, x0 + mid(w), y0 + mid(h))
        out.append(({"x0": x0, "y0": y0, "x1": x0 + w * COMP_M, "y1": y0 + h * COMP_M, "nx": w * n, "ny": h * n}, a))
    return out


def _join(tiles: dict) -> list:
    """Tiles {(ci, cj): pixels a side} as few rectangles [(ci, cj, wide, high, pixels)]: the page smooths each picture on
    its own and puts its edges between screen pixels, so every seam shows."""
    left, out = dict(tiles), []
    for (ci, cj) in sorted(tiles, key=lambda k: (k[1], k[0])):
        n = left.get((ci, cj))
        if n is None:
            continue
        most, w, h = max(1, MAX_SIDE // n), 1, 1
        while w < most and left.get((ci + w, cj)) == n:
            w += 1
        while h < most and all(left.get((ci + i, cj + h)) == n for i in range(w)):
            h += 1
        for j in range(h):
            for i in range(w):
                del left[(ci + i, cj + j)]
        out.append((ci, cj, w, h, n))
    return out


def pack(t: float, layers: dict) -> bytes | None:
    """The "rain" map product of a snapshot (log2(1 + mm)), or None before any rain."""
    from .products import CODECS, pack_frame_product
    scale, offset = CODECS["rain"][:2]
    lst = []
    for meta, a in map_tiles(layers):
        c = np.where(a > 0.05, np.clip(np.rint(np.log2(1.0 + a) * scale + offset), 1, 255), 0).astype(np.uint8)
        if c.any():
            lst.append((meta, c))
    return pack_frame_product(t, "rain", lst) if lst else None
