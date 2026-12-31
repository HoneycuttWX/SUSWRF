"""The aerosols at a run's edges (Thompson's aerosol-aware schemes, mp_physics 28 and 38, and TEMPO).

gpuwm lets nothing but the driving fields in through a specified edge.  Rain is right to start at none there; aerosol is not: an hour's storm
lost 99 % of it at mid levels behind its inflow edges, and its clouds formed too few drops.  So the outermost cells keep what they started with.
"""
from __future__ import annotations

FIELDS = ("nwfa", "nifa")
RING = 3                    # cells: as far as the advection scheme reads


def _sides(ny: int, nx: int):
    r = min(RING, ny // 2, nx // 2)
    return ((slice(0, r), slice(None)), (slice(ny - r, ny), slice(None)), (slice(None), slice(0, r)), (slice(None), slice(nx - r, nx)))


def keep_edges(st, names=FIELDS) -> None:
    """Note a new state's edge cells, for :func:`hold_edges`."""
    st._aerosol_edges = [(n, s, getattr(st, n)[(slice(None), *s)].copy()) for n in names if getattr(st, n, None) is not None
                         for s in _sides(*getattr(st, n).shape[1:])]


def hold_edges(st) -> None:
    for n, s, was in getattr(st, "_aerosol_edges", ()):
        getattr(st, n)[(slice(None), *s)] = was
