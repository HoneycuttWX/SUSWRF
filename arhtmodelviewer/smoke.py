"""The fires' smoke as a field on the GPU: mg/m3 on a box of its own that stands on the ground, carried by the model's 3-D
wind (positive, mass-conserving, second order), so what chase mode draws is what the simulation moved.

Its levels follow the ground and deepen upward by a constant ratio, so a height's level is one logarithm (``level``), in
the page's shader too.  The box is separate from the model's patches and nests: they can move, split or go while the smoke
stays.  Not in it: settling, washing out by rain, and the smoke's own shading of the ground's heating.
"""
from __future__ import annotations

import json
import math
import struct

import numpy as np

N, NZ, DZ0, TOP = 256, 56, 30.0, 15000.0
PM = 0.012                           # kg of smoke particles per kg burnt (roughly grass and brush, flaming)
EXT = 4.5e-3                         # 1/m of extinction per mg/m3 of smoke (4.5 m2/g)
CODE_LO, CODE_K = 0.01, 16.0         # byte = 1 + 16 log2(1 + mg/m3 / 0.01), 0 below 0.005: to 600 mg/m3


def _ratio(n, dz0, top):
    lo, hi = 1.0001, 2.0
    for _ in range(80):
        r = 0.5 * (lo + hi)
        lo, hi = (r, hi) if dz0 * (r ** n - 1) / (r - 1) < top else (lo, r)
    return lo


RATIO = _ratio(NZ, DZ0, TOP)
ZW = DZ0 * (RATIO ** np.arange(NZ + 1) - 1) / (RATIO - 1)
ZH = 0.5 * (ZW[1:] + ZW[:-1])

_SRC = r"""
#define AT(k,j,i) ((size_t)(k)*ny*nx + (size_t)(j)*nx + (i))
#define CELL size_t n = (size_t)blockIdx.x * blockDim.x + threadIdx.x; if (n >= (size_t)nz*ny*nx) return; \
    int i = n % nx, j = (n / nx) % ny, k = n / ((size_t)nx * ny);
__device__ inline float lerp1(float a, float b, float t) { return a + (b - a) * t; }

// the wind of one patch (staggered, on its own levels) at the box's cells it holds; w relative to the ground's slope
extern "C" __global__ void wind(float* W, const float* u, const float* v, const float* w, const float* ht,
    const int* kh, const float* fh, const int* kw, const float* fw, const float* damp, int nz, int ny, int nx,
    int py, int px, float x0, float y0, float dx, float pdx, float mx, float my, int hasT) {
    CELL
    float gi = (x0 + (i + 0.5f) * dx) / pdx, gj = (y0 + (j + 0.5f) * dx) / pdx;      // in cells from the patch's edge
    if (gi < 1.0f || gj < 1.0f || gi > px - 1.0f || gj > py - 1.0f) return;
    size_t L = (size_t)py * px, Lu = (size_t)py * (px + 1), Lv = (size_t)(py + 1) * px;
    float ci = gi - 0.5f, cj = gj - 0.5f;
    int a = (int)ci, b = (int)cj, q = (int)gi, r = (int)gj;
    float s = ci - a, t = cj - b, su = gi - q, tv = gj - r;
    int a1 = min(a + 1, px - 1), b1 = min(b + 1, py - 1);
    float V[3];
    for (int m = 0; m < 2; m++) {
        int K = kh[k] + m;
        const float* U = u + K * Lu; const float* Y = v + K * Lv;
        float p = lerp1(lerp1(U[(size_t)b*(px+1)+q], U[(size_t)b*(px+1)+q+1], su), lerp1(U[(size_t)b1*(px+1)+q], U[(size_t)b1*(px+1)+q+1], su), t);
        float o = lerp1(lerp1(Y[(size_t)r*px+a], Y[(size_t)r*px+a1], s), lerp1(Y[(size_t)(r+1)*px+a], Y[(size_t)(r+1)*px+a1], s), tv);
        if (m == 0) { V[0] = p; V[1] = o; } else { V[0] = lerp1(V[0], p, fh[k]); V[1] = lerp1(V[1], o, fh[k]); }
    }
    for (int m = 0; m < 2; m++) {
        const float* Z = w + (kw[k] + m) * L;
        float p = lerp1(lerp1(Z[(size_t)b*px+a], Z[(size_t)b*px+a1], s), lerp1(Z[(size_t)b1*px+a], Z[(size_t)b1*px+a1], s), t);
        V[2] = m == 0 ? p : lerp1(V[2], p, fw[k]);
    }
    V[0] += mx; V[1] += my;
    if (hasT) {
        int c = min(max((int)gi, 1), px - 2), d = min(max((int)gj, 1), py - 2);
        V[2] -= damp[k] * (V[0] * (ht[(size_t)d*px+c+1] - ht[(size_t)d*px+c-1]) + V[1] * (ht[(size_t)(d+1)*px+c] - ht[(size_t)(d-1)*px+c])) / (2.0f * pdx);
    }
    size_t M = (size_t)nz * ny * nx;
    W[n] = V[0]; W[n + M] = V[1]; W[n + 2 * M] = V[2];
}
__device__ inline float lim(float a, float b) { return a * b > 0.0f ? 2.0f * a * b / (a + b) : 0.0f; }     // van Leer
// one direction's step: the flux through each face from the cell upwind of it, never more than that cell holds.
// ax: 0 x, 1 y, 2 z (k0..: the cells' depths; no flux through the ground, out only through the sides and the top)
extern "C" __global__ void sweep(const float* q, float* o, const float* W, const float* dz, int nz, int ny, int nx, float dt, float dx, int ax) {
    CELL
    size_t M = (size_t)nz * ny * nx, st = ax == 0 ? 1 : ax == 1 ? nx : (size_t)nx * ny;
    int c = ax == 0 ? i : ax == 1 ? j : k, m = ax == 0 ? nx : ax == 1 ? ny : nz;
    const float* w = W + ax * M;
    #define Q(p) ((p) < 0 || (p) >= m ? 0.0f : q[n + ((long long)(p) - c) * (long long)st])
    #define D(p) (ax == 2 ? dz[min(max(p, 0), nz - 1)] : dx)
    float F[2];
    for (int s = 0; s < 2; s++) {
        int f = c + s;                                             // the face below cell f
        if (ax == 2 && f == 0) { F[s] = 0.0f; continue; }
        float wl = w[n + ((long long)max(f - 1, 0) - c) * (long long)st], wr = w[n + ((long long)min(f, m - 1) - c) * (long long)st];
        float a = 0.5f * (wl + wr) * dt;                           // m carried through the face
        int up = a > 0.0f ? f - 1 : f;
        if (up < 0 || up >= m) { F[s] = 0.0f; continue; }
        float h = D(up), C = fminf(fabsf(a) / h, 0.5f), q0 = Q(up);
        float g = lim(q0 - Q(up - 1), Q(up + 1) - q0) * 0.5f;
        float v = q0 + (a > 0.0f ? 1.0f : -1.0f) * g * (1.0f - C);
        F[s] = (a > 0.0f ? 1.0f : -1.0f) * C * h * v;
    }
    o[n] = fmaxf(0.0f, q[n] + (F[0] - F[1]) / D(c));
}
// the bytes the page gets: every ``sk``-th cell's box mean
extern "C" __global__ void code(const float* q, unsigned char* o, int nz, int ny, int nx, int gy, int gx, int j0, int i0, int sk, float lo, float K) {
    CELL
    float s = 0.0f;
    for (int b = 0; b < sk; b++) for (int a = 0; a < sk; a++) s += q[(size_t)k*gy*gx + (size_t)min(j0 + j*sk + b, gy-1)*gx + min(i0 + i*sk + a, gx-1)];
    s /= sk * sk;
    o[n] = s < 0.5f * lo ? 0 : (unsigned char)fminf(255.0f, 1.0f + K * log2f(1.0f + s / lo));
}
"""
_MOD: dict = {}


def _kernel(name):
    import cupy as cp
    if "m" not in _MOD:
        _MOD["m"] = cp.RawModule(code=_SRC)
    return _MOD["m"].get_function(name)


def _run(name, n, *args):
    _kernel(name)(((n + 255) // 256, 1, 1), (256, 1, 1), args)


def shares(zw, depth):
    """How what a fire gives off is shared out over levels with edges ``zw``: falling off over ``depth`` m, summing to 1."""
    zw = np.asarray(zw, float)
    s = np.exp(-zw[:-1] / depth) - np.exp(-zw[1:] / depth)
    return s / s.sum()


class Smoke:
    """The box: ``x0``, ``y0`` its south-west corner (ground m), ``dx`` m a cell, ``q`` mg/m3 (NZ, N, N)."""

    def __init__(self, x: float, y: float, dx: float, lead=(0.0, 0.0)):
        import cupy as cp
        self.dx, self.n = float(dx), N
        side = N * self.dx
        self.x0, self.y0 = x - side * (0.5 - 0.3 * lead[0]), y - side * (0.5 - 0.3 * lead[1])
        self.q = cp.zeros((NZ, N, N), cp.float32)
        self._o = cp.zeros_like(self.q)
        self.W = cp.zeros((3, NZ, N, N), cp.float32)
        self.dz = cp.asarray(np.diff(ZW), cp.float32)

    def background(self, u, v) -> None:
        """The wind (ground m/s, by height function or arrays at ZH) where no patch holds the box."""
        import cupy as cp
        self.W[0] = cp.asarray(np.asarray(u, np.float32))[:, None, None]
        self.W[1] = cp.asarray(np.asarray(v, np.float32))[:, None, None]
        self.W[2] = 0.0

    def wind_from(self, p) -> None:
        """Patch ``p``'s wind now, where it holds the box."""
        import cupy as cp
        st, dx = p.state, p.env.grid.dx
        zh, zw = np.asarray(p.env.z_h, float), np.asarray(p.env.z_w, float)

        def at(z):
            k = np.clip(np.searchsorted(z, ZH) - 1, 0, len(z) - 2)
            return cp.asarray(k, cp.int32), cp.asarray(np.clip((ZH - z[k]) / (z[k + 1] - z[k]), 0.0, 1.0), cp.float32)
        kh, fh = at(zh)
        kw, fw = at(zw)
        f4 = lambda a: a if a.dtype == cp.float32 and a.flags.c_contiguous else cp.ascontiguousarray(a, cp.float32)
        ht = getattr(st, "ht", None) if getattr(p.env, "terrain", None) is not None else None
        mx, my = p.env.motion
        _run("wind", self.q.size, self.W, f4(st.u), f4(st.v), f4(st.w), f4(ht) if ht is not None else self.dz, kh, fh, kw, fw,
             cp.asarray(np.clip(1.0 - ZH / zw[-1], 0.0, 1.0), cp.float32), np.int32(NZ), np.int32(N), np.int32(N),
             np.int32(p.rect.ny), np.int32(p.rect.nx), np.float32(self.x0 - p.world_x0()), np.float32(self.y0 - p.world_y0()),
             np.float32(self.dx), np.float32(dx), np.float32(mx), np.float32(my), np.int32(ht is not None))

    def emit(self, kg_m2, depth: float) -> None:
        """What burnt since the last step: ``kg_m2`` (N, N) of dry fuel on the box's cells."""
        import cupy as cp
        s = shares(ZW, depth) / np.diff(ZW) * PM * 1e6
        n = max(1, int(np.searchsorted(ZW, 6.0 * depth)))
        self.q[:n] += cp.asarray(s[:n], cp.float32)[:, None, None] * kg_m2[None]

    def step(self, dt: float) -> None:
        """Carried ``dt`` s by the wind last given."""
        import cupy as cp
        top = float(cp.maximum(cp.abs(self.W[:2]).max() / self.dx, (cp.abs(self.W[2]) / self.dz[:, None, None]).max()))
        n = min(24, max(1, int(math.ceil(dt * top / 0.5)))) if math.isfinite(top) else 1
        for _ in range(n):
            for ax in (0, 1, 2):
                _run("sweep", self.q.size, self.q, self._o, self.W, self.dz, np.int32(NZ), np.int32(N), np.int32(N),
                     np.float32(dt / n), np.float32(self.dx), np.int32(ax))
                self.q, self._o = self._o, self.q

    def follow(self, x: float, y: float) -> None:
        """The box moved by whole cells to have (x, y) back in its middle, once that nears its edge."""
        import cupy as cp
        side = self.n * self.dx
        k = [0 if 0.15 * side < c - o < 0.85 * side else max(-self.n, min(self.n, round((c - o - 0.5 * side) / self.dx)))
             for c, o in ((x, self.x0), (y, self.y0))]
        if not any(k):
            return
        (tx, fx), (ty, fy) = ((slice(max(0, -m), self.n - max(0, m)), slice(max(0, m), self.n - max(0, -m))) for m in k)
        q = cp.zeros_like(self.q)
        q[:, ty, tx] = self.q[:, fy, fx]
        self.q = q
        self.x0 += k[0] * self.dx
        self.y0 += k[1] * self.dx

    def mass(self) -> float:
        """kg of smoke in the box."""
        return float((self.q.sum(axis=(1, 2), dtype="f8") * self.dz).sum()) * self.dx ** 2 * 1e-6

    def packet(self, t: float, side: int = N, glow=None) -> bytes | None:
        """The smoke as the page gets it: a JSON header, then a byte a cell (x fastest) of the part of the box with smoke
        in it, then a byte a column of the fire's own light under it (``glow``, 0-1 on the box's cells)."""
        import cupy as cp
        col = self.q.max(axis=0) > 0.5 * CODE_LO
        jj, ii = (cp.asnumpy(col.any(axis=a)) for a in (1, 0))
        k = cp.asnumpy(self.q.max(axis=(1, 2)) > 0.5 * CODE_LO)
        if not jj.any():
            return None
        lo = lambda a: (max(0, int(np.argmax(a)) - 2) // 8) * 8
        hi = lambda a: min(N, -(-(len(a) - int(np.argmax(a[::-1])) + 2) // 8) * 8)
        j0, j1, i0, i1 = lo(jj), hi(jj), lo(ii), hi(ii)
        nz = min(NZ, NZ - int(np.argmax(k[::-1])) + 2)
        sk = 1
        while max(j1 - j0, i1 - i0) / sk > side:
            sk *= 2
        ny, nx = -(-(j1 - j0) // sk), -(-(i1 - i0) // sk)
        out = cp.empty((nz, ny, nx), cp.uint8)
        _run("code", out.size, self.q, out, np.int32(nz), np.int32(ny), np.int32(nx), np.int32(N), np.int32(N), np.int32(j0),
             np.int32(i0), np.int32(sk), np.float32(CODE_LO), np.float32(CODE_K))
        g = cp.zeros((ny, nx), cp.uint8) if glow is None else (255.0 * cp.clip(glow[j0:j0 + ny * sk:sk, i0:i0 + nx * sk:sk], 0, 1)).astype(cp.uint8)
        head = json.dumps({"t": t, "x0": self.x0 + i0 * self.dx, "y0": self.y0 + j0 * self.dx, "dx": self.dx * sk,
                           "nx": nx, "ny": ny, "nz": nz, "dz0": DZ0, "r": RATIO, "lo": CODE_LO, "k": CODE_K, "ext": EXT}).encode()
        head += b" " * (-len(head) % 4)
        return struct.pack("<I", len(head)) + head + cp.asnumpy(out).tobytes() + cp.asnumpy(g).tobytes()
