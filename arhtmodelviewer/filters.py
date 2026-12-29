"""Gaussian, maximum and minimum filters whose width is an argument of one GPU kernel.

cupyx.scipy.ndimage writes a filter's width into its kernel's source, so every new width is compiled the first time a
PC meets it: ~2.4 s each.  The radar's widths follow the grid spacing, so new ones came up in the middle of a run, just
when a storm matured or a tornado zoom changed its detail, and held the model for seconds.  These give the same values
(mode "reflect", ndimage's default) from a kernel compiled once.  Anything but a float32 array on the GPU goes to
ndimage as before, and so does everything in processor mode.
"""
from __future__ import annotations

import functools

import cupy as cp
import numpy as np
from cupyx.scipy import ndimage

# x, y: outer * n * inner values, filtered along n; the window reaches lo cells back and hi ahead
_SRC = """
extern "C" __global__ void arht_line_filter(const float* x, float* y, const float* w, int outer, int n, int inner, int lo, int hi, int op) {
  const long long id = (long long)blockIdx.x * blockDim.x + threadIdx.x;
  if (id >= (long long)outer * n * inner) return;
  const int i = id % inner, p = (id / inner) % n;
  const long long base = id - (long long)p * inner;
  float v = 0.f;
  for (int k = -lo; k <= hi; k++) {
    int q = (p + k) % (2 * n);
    if (q < 0) q += 2 * n;
    if (q >= n) q = 2 * n - 1 - q;
    const float a = x[base + (long long)q * inner];
    if (op == 0) v += w[k + lo] * a;
    else if (k == -lo) v = a;
    else if (op == 1 ? a > v : a < v) v = a;
  }
  y[id] = v;
}
"""


@functools.lru_cache(maxsize=1)
def _kernel():
    return cp.RawKernel(_SRC, "arht_line_filter")


@functools.lru_cache(maxsize=1)
def _on_gpu() -> bool:
    from . import backend
    return not backend.is_cpu()


def _mine(a) -> bool:
    return _on_gpu() and a.dtype == cp.float32 and a.size > 0


def _line(a, axis: int, lo: int, hi: int, op: int, w):
    a = cp.ascontiguousarray(a)
    out = cp.empty_like(a)
    outer, inner = int(np.prod(a.shape[:axis], dtype=np.int64)), int(np.prod(a.shape[axis + 1:], dtype=np.int64))
    i = np.int32
    _kernel()(((a.size + 255) // 256,), (256,),          # (the grid is in blocks of 256 threads)
              (a, out, w, i(outer), i(a.shape[axis]), i(inner), i(lo), i(hi), i(op)))
    return out


def _per_axis(v, ndim: int):
    return tuple(v) if isinstance(v, (tuple, list)) else (v,) * ndim


def _extreme(a, size, op: int, fallback):
    if not _mine(a):
        return fallback(a, size=size)
    w = cp.zeros(1, cp.float32)
    for axis, n in enumerate(int(s) for s in _per_axis(size, a.ndim)):
        if n > 1:
            a = _line(a, axis, n // 2, n - n // 2 - 1, op, w)
    return a


def maximum_filter(a, size):
    return _extreme(a, size, 1, ndimage.maximum_filter)


def minimum_filter(a, size):
    return _extreme(a, size, 2, ndimage.minimum_filter)


def gaussian_filter(a, sigma):
    if not _mine(a):
        return ndimage.gaussian_filter(a, sigma=sigma)
    for axis, s in enumerate(float(s) for s in _per_axis(sigma, a.ndim)):
        if s > 1e-15:
            r = int(4.0 * s + 0.5)
            g = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2)
            a = _line(a, axis, r, r, 0, cp.asarray(g / g.sum(), cp.float32))
    return a
