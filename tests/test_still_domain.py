"""A fixed-size domain kept still (EngineOptions.still): placed on its centre, never shifted, starts outside refused."""
import unittest
from types import SimpleNamespace as N

from arhtmodelviewer import engine as E
from arhtmodelviewer.forcing import StormStart


class StillDomain(unittest.TestCase):
    def engine(self, still=True, at=(0.0, 0.0), km=160.0, dx=1000.0):
        e = E.Engine.__new__(E.Engine)
        e.env = N(grid=N(nz=50, dx=dx), offset=(0.0, 0.0), offset_at=lambda t: (0.0, 0.0))
        e.opt = E.EngineOptions(fixed_km=km, still=still, still_at=at)
        e.patches, e.starts, e.events, e.t = [], [], [], 0.0
        e._next_start_id, e._placing_hand, e._retrying = 1, False, False
        e.note = lambda kind, text: e.events.append((kind, text))
        e._size_from_grid()

        def commit(rect, members, reason):
            e.patches = [N(id=1, rect=rect)]
            return e.patches[0]
        e._commit = commit
        return e

    def start(self, e, x, y):
        return e.add_start(StormStart(x=x, y=y, t0=0.0))

    def centre(self, e):
        r = e.patches[0].rect
        return (r.i0 + r.nx / 2, r.j0 + r.ny / 2)

    def test_it_sits_on_its_centre_not_on_the_storm(self):
        e = self.engine()
        self.assertFalse(e.window_mode)               # one patch, no window that moves
        self.assertIsNotNone(self.start(e, -30e3, 20e3))
        self.assertEqual(self.centre(e), (0, 0))

    def test_it_can_be_centred_where_its_shape_was_drawn(self):
        e = self.engine(at=(320e3, -160e3))
        self.assertIsNotNone(self.start(e, 320e3, -160e3))
        self.assertEqual(self.centre(e), (320, -160))

    def test_a_start_outside_is_refused_and_does_not_move_it(self):
        e = self.engine()
        self.assertIsNone(self.start(e, 300e3, 0.0))   # also before the domain is there
        self.assertEqual((e.patches, e.starts), ([], []))
        self.start(e, 0.0, 0.0)
        before = e.patches[0].rect
        self.assertIsNone(self.start(e, 78e3, 0.0))
        self.assertEqual(e.patches[0].rect, before)
        self.assertEqual(e.events[-1][0], "domain")

    def test_a_storm_that_will_ride_out_of_it_is_taken(self):
        e = self.engine(km=96.0)                       # a start's path over its first half hour is wider than this
        ride = StormStart(x=0.0, y=0.0, t0=0.0, radius=12.6e3, vx=17.0, vy=6.0, duration=1670.0)
        self.assertIsNotNone(e.add_start(ride))

    def test_every_size_takes_a_storm_at_its_centre_and_is_centred(self):
        for dx in (500.0, 1000.0, 2000.0, 3000.0):
            for km in (48.0, 80.0, 112.0, 200.0, 240.0):
                with self.subTest(dx=dx, km=km):
                    e = self.engine(km=km, dx=dx)
                    self.assertIsNotNone(e.add_start(StormStart(x=0.0, y=0.0, t0=0.0, radius=12.6e3, vx=17.0, vy=6.0)))
                    self.assertEqual(self.centre(e), (0, 0))

    def test_the_patch_is_made_where_and_as_big_as_the_domain(self):
        class Asked(Exception):
            pass

        def over_cap(rect):
            raise Asked(rect)
        e = self.engine(km=144.0, at=(110e3, 15e3))    # no whole block on either edge
        e._over_cap = over_cap                         # the first thing the real _commit asks about its patch
        want = e._still_rect()
        with self.assertRaises(Asked) as got:
            E.Engine._commit(e, want, [], "test")
        self.assertEqual(got.exception.args[0], want)

    def test_the_start_area_is_known_before_the_first_storm(self):
        x0, y0, x1, y1 = self.engine().start_area()
        self.assertTrue(-80e3 < x0 < 0 < x1 < 80e3 and -80e3 < y0 < 0 < y1 < 80e3)
        self.assertIsNone(self.engine(still=False).start_area())


if __name__ == "__main__":
    unittest.main()
