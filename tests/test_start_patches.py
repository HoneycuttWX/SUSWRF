"""Timed storm starts (80 min of tendency nudging) on a grid fixed to the ground, where they travel further than one
patch may be wide: they share a patch, and it follows them (Engine._start_rect)."""
import math
import sys
import unittest
from types import SimpleNamespace as N
from unittest.mock import patch

import numpy as np

from arhtmodelviewer import engine as E
from arhtmodelviewer.forcing import StormStart

DX = 650.0


class FakePatch:
    n = 0

    def __init__(self, env, rect, dt):
        FakePatch.n += 1
        self.id, self.env, self.rect = FakePatch.n, env, rect
        self.state = N(elapsed_seconds=0.0, w=np.zeros((9, 2, 2)))          # still air
        self.quiet_seconds = self.moved_at = self.created_at = self.oversize_seconds = 0.0
        self.storm_velocity, self.storm_center = (0.0, 0.0), None

    def free(self):
        pass

    def replace(self, rect, on_device=False):
        self.rect = rect
        return ""

    @classmethod
    def merged(cls, env, members, rect, dt, on_device=False):
        return cls(env, rect, dt)


class StartPatches(unittest.TestCase):
    def setUp(self):
        quiet = lambda p: np.zeros((p.rect.ny, p.rect.nx), bool)            # no storm yet: only the starts hold space
        for p in (patch.object(E, "Patch", FakePatch), patch.object(E, "release_freed", lambda: None),
                  patch.object(E.forcing, "activity_map", quiet),
                  patch.object(E.interactions, "updraft_peaks", lambda *a, **k: []),
                  patch.dict(sys.modules, cupy=N(pad=np.pad, asnumpy=np.asarray))):
            p.start()
            self.addCleanup(p.stop)

    def engine(self, motion=(0.0, 0.0), domain_motion=None, **opt):
        e = E.Engine.__new__(E.Engine)
        env = N(grid=N(nz=60, dx=DX), offset=(0.0, 0.0), motion=motion, storm_motion=(25.0, 12.0), z_w=np.arange(9) * 1000.0,
                offset_at=lambda t: (motion[0] * t, motion[1] * t))
        e.__dict__.update(env=env, opt=E.EngineOptions(max_cells=10 ** 12, **opt), t=0.0, dt=3.9, starts=[], patches=[],
                          nests=None, hold_point=None, domain_motion=domain_motion, tracks=N(live=[], update=lambda *a: None),
                          nudgers=[], track_w=None, _next_start_id=1, _last_manage=None, _placing_hand=False, _retrying=False,
                          _auto_budget=False, hand_max=False, _mem_full_until=0.0, gpu_room=lambda *a: 0,
                          _refresh_budget=lambda: None, note=lambda *a, **k: None)
        e._size_from_grid()
        return e

    def place(self, e, points, v=(25.0, 12.0), **kw):
        kw = {"kind": "tendency", "radius": 5000.0, "duration": 4800.0, "hand": True, **kw}
        return [e.add_start(StormStart(x=x, y=y, t0=e.t, vx=v[0], vy=v[1], **kw)) for x, y in points]

    FIVE = [(i * 400.0, -i * 4200.0) for i in range(5)]

    def holds(self, e, s):
        """A patch with the whole push in it, off its edge relaxation zone."""
        x, y = s.position(min(e.t, s.t1))
        ox, oy = e.env.offset_at(e.t)
        i0, i1 = (x - ox - s.radius) / DX, (x - ox + s.radius) / DX
        j0, j1 = (y - oy - s.radius) / DX, (y - oy + s.radius) / DX
        m = e.rim
        return any(p.rect.i0 + m <= i0 and i1 <= p.rect.i1 - m and p.rect.j0 + m <= j0 and j1 <= p.rect.j1 - m
                   for p in e.patches)

    def follow(self, e, starts, minutes=80):
        for _ in range(minutes):
            e.t += 60.0
            e.manage()
            self.assertEqual(len(e.patches), 1, f"at {e.t / 60:.0f} min")
            self.assertEqual([s.id for s in starts if not self.holds(e, s)], [], f"at {e.t / 60:.0f} min")

    def test_five_starts_share_one_patch_that_follows_them(self):
        for name, opt in {"100 km limit": dict(max_km=100.0),
                          "100 km limit, asked motion": dict(max_km=100.0, domain_motion=(25.0, 12.0)),
                          "100 km limit, one patch for all": dict(max_km=100.0, storm_patches=False),
                          "fixed domain": dict(fixed_km=100.0, storm_patches=False),
                          "fixed domain, asked motion": dict(fixed_km=100.0, storm_patches=False, domain_motion=(25.0, 12.0)),
                          "fixed domain, storm-sized patches": dict(fixed_km=100.0)}.items():
            with self.subTest(name):
                e = self.engine(**opt)
                starts = self.place(e, self.FIVE)
                self.assertNotIn(None, starts, "refused")
                self.assertEqual(len(e.patches), 1)
                self.assertEqual([s.id for s in starts if not self.holds(e, s)], [])
                self.follow(e, starts)

    def test_an_asked_motion_unlike_theirs_does_not_leave_them_behind(self):
        for opt in (dict(max_km=100.0), dict(fixed_km=100.0, storm_patches=False), dict(fixed_km=100.0)):
            with self.subTest(**opt):
                e = self.engine(domain_motion=(10.0, -12.0), **opt)
                self.follow(e, self.place(e, self.FIVE))

    def test_a_fast_start_stays_inside_a_small_limit(self):
        # 50 m/s for the whole lookahead is wider than these by itself: less of it is covered, never its place now
        for opt in (dict(max_km=48.0), dict(max_km=48.0, domain_motion=(-5.0, -12.0)), dict(fixed_km=48.0, storm_patches=False),
                    dict(fixed_km=48.0), dict(fixed_km=80.0, storm_patches=False, domain_shape=((0.5, 0.0), (1.0, 0.5),
                                                                                               (0.5, 1.0), (0.0, 0.5)))):
            with self.subTest(**opt):
                e = self.engine(**opt)
                e.rim = 0.0                                                  # (half as wide as such a domain)
                s, = starts = self.place(e, [(0.0, 0.0)], v=(50.0, 0.0))
                self.assertIsNotNone(s)
                self.assertTrue(self.holds(e, s))
                self.follow(e, starts)

    def test_a_start_still_to_come_waits_in_its_patch_and_keeps_it_after(self):
        e = self.engine(max_km=100.0)
        s = e.add_start(StormStart(x=0.0, y=0.0, t0=1800.0, kind="tendency", radius=5000.0, duration=4800.0, vx=25.0, vy=12.0))
        while e.t < s.t1 + 600.0:
            e.t += 60.0
            e.manage()
            x, y = s.position(min(max(e.t, s.t0), s.t1))
            self.assertTrue(any(p.rect.contains(E.Rect(int(x // DX), int(y // DX), 1, 1)) for p in e.patches), e.t)
        self.assertEqual(len(e.patches), 1)

    def test_starts_that_part_each_keep_a_patch(self):
        for name, others in {"one stands still": [((0.0, 0.0), (0.0, 0.0))],
                             "one goes the other way": [((0.0, 0.0), (-20.0, 0.0))]}.items():
            with self.subTest(name):
                e = self.engine(max_km=100.0)
                starts = [self.place(e, [xy], v=v)[0] for xy, v in others + [((10e3, 0.0), (25.0, 0.0))]]
                for _ in range(80):
                    e.t += 60.0
                    e.manage()
                    for s in starts:
                        x, y = s.position(min(e.t, s.t1 - 1.0))
                        here = E.Rect(int(x // DX), int(y // DX), 1, 1)
                        self.assertTrue(any(p.rect.contains(here) for p in e.patches), f"#{s.id} at {e.t / 60:.0f} min")
                    self.assertLessEqual(len(e.patches), 2, f"at {e.t / 60:.0f} min")

    def test_starts_too_far_apart_for_one_patch_do_not_pile_patches_up(self):
        for kind in ("tendency", "nudge"):
            with self.subTest(kind):
                e = self.engine(max_km=80.0)
                self.place(e, [(0.0, 0.0), (-58e3, 0.0)], v=(30.0, 0.0), kind=kind)
                for _ in range(80):
                    e.t += 60.0
                    e.manage()
                    self.assertLessEqual(len(e.patches), 2, f"at {e.t / 60:.0f} min")

    def parting(self):
        """Two starts at a 48 km limit; a deep updraft rides with the first from minute 15: every patch over it goes
        after it, and the second start is left behind at minute 17."""
        e = self.engine(max_km=48.0)
        first, second = self.place(e, [(0.0, 0.0), (32e3, 0.0)], v=(30.0, 0.0))

        def core(p, *a):
            x, y = first.position(e.t)
            i, j = int(x // DX), int(y // DX)
            return (25.0, E.Rect(i - 5, j - 5, 11, 11)) if e.t >= 900.0 and p.rect.contains(E.Rect(i, j, 1, 1)) else None
        e._updraft_core = core
        return e, second

    def to(self, e, minute):
        while e.t < minute * 60.0:
            e.t += 60.0
            e.manage()

    def inside(self, e, s):
        x, y = s.position(e.t)
        return any(p.rect.contains(E.Rect(int(x // DX), int(y // DX), 1, 1)) for p in e.patches)

    def left_behind(self, e, s):
        """Steps to the minute ``s`` gets its other patch."""
        while math.isinf(s.left_at):
            self.assertLess(e.t, s.t1, "never left behind")
            self.to(e, e.t / 60.0 + 1)

    def test_patches_that_follow_the_same_storm_do_not_pile_up(self):
        e, _ = self.parting()
        for m in range(1, 81):
            self.to(e, m)
            self.assertLessEqual(len(e.patches), 4, f"at {m} min")

    def test_a_start_left_behind_gets_its_other_patch_again_after_a_rollback(self):
        e, s = self.parting()
        e.__dict__.update(nstep=0, zooms=[], ls=None, _ref=None, _checkpoint=None, _ledger=None, _set_offset=lambda t: None,
                          _next_manage=0.0, _next_follow=0.0)
        e.env.truncate_motion = lambda t: None
        with patch.object(E, "HostCopy", lambda p: N(rect=p.rect, put=lambda *a, **k: None)):
            probe, left = self.parting()
            self.left_behind(probe, left)
            self.to(e, probe.t / 60.0 - 1)
            e._save_checkpoint()
            self.to(e, probe.t / 60.0)
            self.assertTrue(self.inside(e, s))
            self.assertTrue(e._restore_checkpoint())
            self.to(e, probe.t / 60.0)
        self.assertTrue(self.inside(e, s))

    def test_a_start_left_behind_without_memory_for_a_patch_goes_on_where_it_is(self):
        e, s = self.parting()
        x, t0, fits = s.x, s.t0, e._fits_budget
        e._fits_budget = lambda rect, members: bool(members) and fits(rect, members)
        self.left_behind(e, s)
        e._fits_budget = fits
        self.to(e, e.t / 60.0 + 3)
        self.assertEqual((s.x, s.t0, s.waiting), (x, t0, False))

    def test_a_path_that_fits_is_covered_whole(self):
        # 15 min at 25 m/s: 22.5 km and a radius each side.  Without a limit any path fits, and so does one that the
        # grid moves along with.
        for opt, kw, width in ((dict(max_km=100.0), dict(duration=900.0), 32500.0),
                               (dict(), dict(), 130000.0),
                               (dict(max_km=100.0, motion=(25.0, 12.0)), dict(), 10000.0)):
            with self.subTest(**opt, **kw):
                e = self.engine(**opt)
                s, = self.place(e, [(0.0, 0.0)], **kw)
                for e.t in (0.0, 600.0, 6000.0):
                    r = e._start_rect(s)
                    self.assertEqual((r.i0, r.i1), (int(-5000 // DX), int(-(-(width - 5000) // DX))))

    def test_starts_far_apart_get_their_own_patches(self):
        e = self.engine(max_km=100.0)
        starts = self.place(e, [(0.0, 0.0), (0.0, 250e3)])
        self.assertEqual(len(e.patches), 2)
        self.assertTrue(all(self.holds(e, s) for s in starts))


if __name__ == "__main__":
    unittest.main()
