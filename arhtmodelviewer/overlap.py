"""Overlapping patches, simulated as one: the cells two patches share are exchanged every step.

Patches are kept apart where they can be (merged, trimmed side by side), but they may overlap: two storms' patches
that meet when one patch for both would be over the size limit (they used to be merged onto the strongest storm,
the other storms dropped), or wasteful with storm-sized patches; a storm start next to patches at their size limit
(it used to be refused); a patch moved by hand onto another; a trim or a regrid rounding a patch out to whole blocks.
Without an exchange the shared air would be simulated twice and drift apart, each patch's edge inside the other
relaxed to the environment (a storm crossing the seam faded into it), and the storm there seen twice.

**Ownership.**  Every shared cell belongs to the patch it is deepest inside, of all the patches covering it (the
farthest from that patch's edges; the older patch on a tie), so the overlap splits along its middle and every patch's own edge zone inside another is
the other's.  Under a refinement nest or a tornado zoom's outer level, the cells belong to the patch the nest is
stepped in (nest.Nests._parent_of: also the deepest), so its feedback is never overwritten.

**Each step** (Engine.step):
1. after the dynamics and the storm forcing, before the edge relaxation (rim, air masses, edge TKE): every shared
   cell of every patch's carried arrays (the prognostic state, the physics' carried fields) is kept (snapshot);
2. after the edge relaxation: each shared cell set, in both patches, to its owner's kept value -- the relaxation
   toward the environment undone on the seam (it is inside the run, not at its edge), and the two patches equal there;
3. after the nests' feedback: each shared cell set again to its owner's value, so a nest's feedback reaches both.
A patch's edge inside another so takes the other's air every step (an overlapping, one-step-lagged boundary).

The storms' tracks and a patch's activity (what it is sized to) count a shared cell only in its owner, so a storm in
an overlap is one storm, held by one patch.  Products (radar, ...) read either patch: they are equal there.
"""
from __future__ import annotations

import numpy as np


def _depth(r, i: np.ndarray, j: np.ndarray) -> np.ndarray:
    """Cells from (world mass cell i, j) to the nearest edge of rect ``r`` (0: the edge row)."""
    return np.minimum(np.minimum(i - r.i0, r.i1 - 1 - i), np.minimum(j - r.j0, r.j1 - 1 - j))


def depth_of(r, i: int, j: int) -> int:
    return int(min(i - r.i0, r.i1 - 1 - i, j - r.j0, r.j1 - 1 - j))


class Overlaps:
    """The run's patch overlaps: their ownership (refreshed when the patches or the nests move) and the exchange."""

    def __init__(self):
        self.key = None
        self.pairs = []          # (a, b, R, a owns, b owns: host (R.ny, R.nx) bool; neither: a third patch's)
        self.owned = {}          # patch id -> (device bool (ny, nx): the cells it owns), only patches in an overlap
        self.kept = []

    # ---------------------------------------------------------------- ownership
    def refresh(self, patches, nest_hosts=()) -> bool:
        """Ownership for this layout (``nest_hosts``: (parent cells rect, host patch) of the outer nests).  True if
        any patches overlap."""
        key = (tuple((p.id, p.rect) for p in patches), tuple((r, h.id) for r, h in nest_hosts))
        if key == self.key:
            return bool(self.pairs)
        self.key = key
        self.pairs, self.owned = [], {}
        ps = sorted(patches, key=lambda q: q.id)
        for n, a in enumerate(ps):
            for b in ps[n + 1:]:
                if not a.rect.intersects(b.rect):
                    continue
                ra, rb = a.rect, b.rect
                R = type(ra)(max(ra.i0, rb.i0), max(ra.j0, rb.j0), 0, 0)
                R = type(ra)(R.i0, R.j0, min(ra.i1, rb.i1) - R.i0, min(ra.j1, rb.j1) - R.j0)
                jj, ii = np.mgrid[R.j0:R.j1, R.i0:R.i1]
                cover = [q for q in ps if q.rect.intersects(R)]      # (a, b and any third patch there)
                depth = np.stack([np.where((ii >= q.rect.i0) & (ii < q.rect.i1) & (jj >= q.rect.j0) & (jj < q.rect.j1),
                                           _depth(q.rect, ii, jj), -1) for q in cover])
                owner = np.argmax(depth, axis=0)                     # (the older one on a tie: cover is by id)
                for nr, host in nest_hosts:                          # a nest's cells: its host patch's
                    if host in cover:
                        sj = slice(max(nr.j0, R.j0) - R.j0, max(min(nr.j1, R.j1) - R.j0, 0))
                        si = slice(max(nr.i0, R.i0) - R.i0, max(min(nr.i1, R.i1) - R.i0, 0))
                        owner[sj, si] = cover.index(host)
                self.pairs.append((a, b, R, owner == cover.index(a), owner == cover.index(b)))
        if self.pairs:
            import cupy as cp
            own = {}
            for a, b, R, ma, mb in self.pairs:
                for p, m in ((a, ma), (b, mb)):
                    o = own.setdefault(p.id, np.ones((p.rect.ny, p.rect.nx), bool))
                    o[R.j0 - p.rect.j0:R.j1 - p.rect.j0, R.i0 - p.rect.i0:R.i1 - p.rect.i0] &= m
            self.owned = {k: cp.asarray(v) for k, v in own.items()}
            self._dev = [(a, b, R, cp.asarray(ma), cp.asarray(mb)) for a, b, R, ma, mb in self.pairs]
        return bool(self.pairs)

    def owner_of(self, patches, i: int, j: int):
        """The patch that owns world mass cell (i, j) (nests aside), or None outside every patch."""
        best = None
        for p in sorted(patches, key=lambda q: q.id):
            r = p.rect
            if r.i0 <= i < r.i1 and r.j0 <= j < r.j1:
                d = depth_of(r, i, j)
                if best is None or d > best[0]:
                    best = (d, p)
        return best[1] if best else None

    def owned_mask(self, p):
        """Device bool (ny, nx): the cells patch ``p`` owns (None: all of them)."""
        return self.owned.get(p.id)

    # ---------------------------------------------------------------- the exchange
    @staticmethod
    def _arrays(p):
        from .patch import _carried_arrays, _horizontal_kind
        out = {}
        for kind, name, arr in _carried_arrays(p.state):
            hk = _horizontal_kind(arr.shape, p.rect.nx, p.rect.ny)
            if hk is not None:
                out[(kind, name)] = (arr, hk)
        return out

    @staticmethod
    def _slices(p, R, hk):
        xs, ys = hk
        return (Ellipsis, slice(R.j0 - p.rect.j0, R.j1 - p.rect.j0 + (1 if ys else 0)),
                slice(R.i0 - p.rect.i0, R.i1 - p.rect.i0 + (1 if xs else 0)))

    @staticmethod
    def _mask(m, hk):
        import cupy as cp
        xs, ys = hk
        if xs or ys:
            m = cp.pad(m, ((0, 1 if ys else 0), (0, 1 if xs else 0)), mode="edge")
        return m

    def snapshot(self) -> None:
        """Step 1: every shared cell of both patches' carried arrays, as they are now."""
        self.kept = []
        if not self.pairs:
            return
        for a, b, R, ma, mb in self._dev:
            A, B = self._arrays(a), self._arrays(b)
            items = []
            for key, (arr_a, hk) in A.items():
                got = B.get(key)
                if got is None or got[1] != hk or got[0].shape[:-2] != arr_a.shape[:-2] or got[0].dtype != arr_a.dtype:
                    continue
                arr_b = got[0]
                sa, sb = self._slices(a, R, hk), self._slices(b, R, hk)
                items.append((arr_a, sa, arr_b, sb, hk, arr_a[sa].copy(), arr_b[sb].copy()))
            self.kept.append((ma, mb, items))

    def restore(self) -> None:
        """Step 2: each shared cell, in both patches, its owner's kept value (a third patch's: from its own pairs)."""
        import cupy as cp
        for ma, mb, items in self.kept:
            for arr_a, sa, arr_b, sb, hk, ka, kb in items:
                xa, xb = self._mask(ma, hk), self._mask(mb, hk)
                arr_a[sa] = cp.where(xa, ka, cp.where(xb, kb, arr_a[sa]))
                arr_b[sb] = cp.where(xa, ka, cp.where(xb, kb, arr_b[sb]))
        self.kept = []

    def sync(self) -> None:
        """Step 3: each shared cell, in both patches, its owner's value now (after the nests' feedback)."""
        import cupy as cp
        if not self.pairs:
            return
        for a, b, R, ma, mb in self._dev:
            A, B = self._arrays(a), self._arrays(b)
            for key, (arr_a, hk) in A.items():
                got = B.get(key)
                if got is None or got[1] != hk or got[0].shape[:-2] != arr_a.shape[:-2] or got[0].dtype != arr_a.dtype:
                    continue
                arr_b = got[0]
                sa, sb = self._slices(a, R, hk), self._slices(b, R, hk)
                xa, xb = self._mask(ma, hk), self._mask(mb, hk)
                va, vb = arr_a[sa], arr_b[sb]
                arr_a[sa] = cp.where(xb, vb, va)
                arr_b[sb] = cp.where(xa, va, vb)
