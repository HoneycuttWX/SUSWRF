"""The storm-relative lowest-level wind (products.storm_relative_speed) against known answers.  Runs on either backend."""
import types
import unittest

import numpy as np

import arhtmodelviewer  # noqa: F401 - chooses the backend
import cupy as cp
from arhtmodelviewer import geo, products, sim


def patch(u, v, motion=(0.0, 0.0)):
    """A stand-in patch whose ground-relative wind is (u, v), on a grid that moves with ``motion``."""
    ny, nx = np.shape(u)
    st = types.SimpleNamespace(u=cp.asarray(np.pad(u, ((0, 0), (0, 1)), "edge")[None] - motion[0], cp.float32),
                               v=cp.asarray(np.pad(v, ((0, 1), (0, 0)), "edge")[None] - motion[1], cp.float32))
    return types.SimpleNamespace(state=st, env=types.SimpleNamespace(motion=motion))


def speed(p, storm):
    _, u0, v0 = products.low_wind(p)
    return cp.asnumpy(products.storm_relative_speed(p, u0, v0, storm))


class StormRelativeWind(unittest.TestCase):
    def test_known_values_on_a_fixed_and_a_moving_grid(self):
        for motion in ((0.0, 0.0), (12.0, -7.0)):
            for wind, storm, want in (((20, 0), (15, 0), 5.0), ((0, 10), (10, 0), 200 ** 0.5), ((8, 6), (8, 6), 0.0)):
                p = patch(np.full((3, 4), float(wind[0])), np.full((3, 4), float(wind[1])), motion)
                np.testing.assert_allclose(speed(p, storm), want, atol=1e-5)

    def test_no_storm_motion_is_the_ground_relative_wind_to_the_bit(self):
        rng = np.random.default_rng(1)
        p = patch(rng.normal(0, 20, (40, 50)), rng.normal(0, 20, (40, 50)), (11.3, 4.7))
        np.testing.assert_array_equal(speed(p, (0.0, 0.0)), cp.asnumpy(products.low_wind(p)[0]))

    def test_the_legends_direction_is_where_the_storm_comes_from_and_from_true_north(self):
        proj = geo.Lambert(35.0, -97.0)
        for lon in (None, -119.0):
            u, v = 15.0, 0.0                                                 # moving east, over the earth
            gu, gv = proj.to_grid(u, v, -97.0 if lon is None else lon)
            run = types.SimpleNamespace(proj=proj, _turn_lon=lon, south=False, env=types.SimpleNamespace(storm_motion=(gu, gv)))
            got = sim.Simulation._storm_motion_json(run)
            self.assertAlmostEqual(got["from"], 270.0, places=5)
            self.assertAlmostEqual(got["speed"], 15.0, places=5)


if __name__ == "__main__":
    unittest.main()
