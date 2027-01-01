"""The run-maximum swaths: storm tracks (2-5 km updraft helicity), wind and vorticity at the lowest level, the strongest
updraft at any height, and the run-minimum one: the lowest-level pressure perturbation.

Kept as the Okubo-Weiss swath is (okubo.MinSwath): every grid, the nests and tornado zooms too, has its own running
maximum on tiles fixed to the ground, one layer of tiles per grid spacing, a coarser grid only where no finer one is at
the time.  The map shows each place at the spacing of the grid that had the highest value there (okubo.map_tiles), so a
nest's track is drawn with the nest's cells and stays so once the nest has moved on.

All but the helicity are added after each of a grid's own steps (a nest's sub-steps too: a tornado crosses several of a
zoom's cells in one step of the run's grid), updraft helicity every sim.SWATH_EVERY s.  The stores hold the values with
their sign turned: the lowest of -x is the highest x.  The pressure's (LOWEST) are as they are.
"""
from __future__ import annotations

import numpy as np

from . import okubo

NAMES = ("uhtrack", "windtrack", "vorttrack", "wtrack", "ptrack")
LOWEST = ("ptrack",)
EVERY_STEP = NAMES[1:]                # (sim._step_swaths)

_KERNELS = {}


def _kernel(name):
    import cupy as cp
    if name not in _KERNELS:
        if name == "field":
            _KERNELS[name] = cp.ElementwiseKernel(
                "raw float32 x, int32 ny, int32 nx, int32 edge, raw int32 holes, int32 nh", "raw float32 low", """
                const int ii = (int)(i % nx), jj = (int)(i / nx);""" + okubo._COUNTS + """
                if (counts && isfinite(x[i]) && -x[i] < low[i])
                    low[i] = -x[i];
                """, "arht_swath_field")
        elif name == "wtrack":
            _KERNELS[name] = cp.ElementwiseKernel(
                "raw float32 w, int32 nz, int32 ny, int32 nx, int32 edge, raw int32 holes, int32 nh", "raw float32 low", """
                const int ii = (int)(i % nx), jj = (int)(i / nx);""" + okubo._COUNTS + """
                if (counts) {
                    float x = 0.0f;
                    for (int k = 0; k < nz; ++k) {
                        const float a = w[k * (ptrdiff_t)ny * nx + i];
                        if (isfinite(a) && a > x) x = a;
                    }
                    if (-x < low[i]) low[i] = -x;
                }
                """, "arht_swath_w")
        elif name == "ptrack":
            # (p, pb: the lowest level's, Pa; flat: the base state's one value, else pb has each column's)
            _KERNELS[name] = cp.ElementwiseKernel(
                "raw float32 p, raw float32 pb, int32 flat, int32 ny, int32 nx, int32 edge, raw int32 holes, int32 nh",
                "raw float32 low", """
                const int ii = (int)(i % nx), jj = (int)(i / nx);""" + okubo._COUNTS + """
                const float x = (p[i] - pb[flat ? 0 : i]) * 0.01f;
                if (counts && isfinite(x) && x < low[i]) low[i] = x;
                """, "arht_swath_p")
        else:
            what = {"windtrack": """
                    const float a = UM(0, jj, ii) + p, b = VM(0, jj, ii) + q;
                    const float x = sqrtf(a * a + b * b);""",
                    "vorttrack": """
                    GRAD(0, ux, uy, vx, vy)
                    const float x = p * (vx - uy);"""}[name]
            _KERNELS[name] = cp.ElementwiseKernel(
                "raw float32 u, raw float32 v, float32 dx, float32 dy, float32 p, float32 q, int32 ny, int32 nx, "
                "int32 edge, raw int32 holes, int32 nh", "raw float32 low", okubo._PLACE + okubo._COUNTS + """
                if (counts) {""" + what + """
                    if (isfinite(x) && -x < low[i]) low[i] = -x;
                }
                """, "arht_swath_" + name, preamble=okubo._NAN + okubo._OW_AT)
    return _KERNELS[name]


class MaxSwath(okubo.MinSwath):
    """One of the run-maximum swaths (NAMES)."""
    # the run's own patches count to their edge for wind and helicity, as these swaths always did; a difference across
    # the edge is no vorticity
    def __init__(self, name: str):
        super().__init__()
        self.name = name
        self.fields: dict = {}            # patch id -> its helicity as last added (sim._update_swaths reads and clears it)
        self.quiet = None                 # () -> [(x0, y0, x1, y1) m] of ground left out now (sim._bubble_pulses)
        self.base: dict = {}              # the base state's lowest-level pressure on the device, by value (_low)
        self.own_edge = okubo.EDGE if name == "vorttrack" else 0

    def _left_out(self, patch, nests) -> tuple:
        boxes = self.quiet() if self.quiet is not None else ()
        if not boxes:
            return super()._left_out(patch, nests)
        out = okubo.under(patch, nests)
        dx, dy = okubo._spacing(patch.env)
        ny, nx = patch.state.w.shape[1:]
        px, py = patch.world_x0(), patch.world_y0()
        for x0, y0, x1, y1 in boxes:
            i0, i1 = max(int(np.floor((x0 - px) / dx)), 0), min(int(np.ceil((x1 - px) / dx)), nx)
            j0, j1 = max(int(np.floor((y0 - py) / dy)), 0), min(int(np.ceil((y1 - py) / dy)), ny)
            if i1 > i0 and j1 > j0:
                out += [i0, j0, i1, j1]
        return okubo.on_card(out), len(out) // 4

    def _low(self, patch, a, edge, holes, nh) -> None:
        env, st = patch.env, patch.state
        ny, nx = a.shape
        if self.name == "uhtrack":
            from . import products
            uh = self.fields[patch.id] = products.swath_uh(patch)
            _kernel("field")(uh, ny, nx, edge, holes, nh, a, size=ny * nx)
            return
        import cupy as cp
        if self.name == "wtrack":
            w = cp.ascontiguousarray(st.w, dtype=cp.float32)
            _kernel("wtrack")(w, w.shape[0], ny, nx, edge, holes, nh, a, size=ny * nx)
            return
        if self.name == "ptrack":                 # products.pressure_perturbation
            flat = getattr(env, "terrain", None) is None
            pb = self._base(env) if flat else cp.ascontiguousarray(st.pb[0], dtype=cp.float32)
            _kernel("ptrack")(cp.ascontiguousarray(st.p[0], dtype=cp.float32), pb, int(flat), ny, nx, edge, holes, nh, a,
                              size=ny * nx)
            return
        u, v = okubo._winds(st, 1)
        dx, dy = okubo._spacing(env)
        p, q = env.motion if self.name == "windtrack" else (getattr(env, "cyc", 1.0), 0.0)
        _kernel(self.name)(u, v, dx, dy, float(p), float(q), ny, nx, edge, holes, nh, a, size=ny * nx)

    def _base(self, env):
        import cupy as cp
        pb = float(np.asarray(env.base.pb, dtype=np.float64).reshape(-1)[0])
        if pb not in self.base:
            if len(self.base) > 32:
                self.base.clear()
            a = cp.asarray([pb], dtype=cp.float32)
            cp.cuda.get_current_stream().synchronize()         # (as okubo.on_card)
            self.base[pb] = a
        return self.base[pb]


PULSE_S, PULSE_MS = 60.0, 350.0      # a bubble's pressure pulse: for how long it is left out, how fast it spreads


def pulses(starts, t: float, dt: float) -> list:
    """The ground a warm bubble's pressure pulse may have reached by the end of this step, [(x0, y0, x1, y1)] m.  The heat is
    put in at once: the pressure under it swings by some 10 hPa within a step or two, as a tornado's would, and is back in
    half a minute."""
    out = []
    for s in starts:
        age = t - s.applied_t
        if s.kind == "bubble" and s.applied and 0.0 <= age < PULSE_S:
            h = 1.5 * s.radius + PULSE_MS * (age + dt)
            out.append((s.x - h, s.y - h, s.x + h, s.y + h))
    return out


def encode(a, name: str) -> np.ndarray:
    """A store's values (sign turned but for LOWEST) as the product's codes; none: 0."""
    from .products import ASINH, CODECS
    scale, offset = CODECS[name][:2]
    ok = np.isfinite(a)
    x = np.where(ok, a, 0.0).astype(np.float64) * (1.0 if name in LOWEST else -1.0)
    if name in ASINH:
        x = np.arcsinh(x / ASINH[name])
    return np.where(ok, np.clip(np.rint(x * scale + offset), 1, 255), 0).astype(np.uint8)


def map_tiles(layers: dict, name: str) -> list:
    """[(meta, codes)] of a snapshot, coarse grids first (what the map and the placefiles draw)."""
    return [(meta, encode(a, name)) for meta, a in okubo.map_tiles(layers)]
