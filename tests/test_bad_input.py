"""One bad value must not take the run or the page with it."""
import json
import math
import types
import unittest

import numpy as np

import arhtmodelviewer  # noqa: F401  (sets up ArWen's path)
from arhtmodelviewer import geo, server
from arhtmodelviewer.boundaries import boundary_from_json


class BadInput(unittest.TestCase):
    def test_a_map_on_the_equator_goes_there_and_back(self):
        p = geo.Lambert(0.0, -40.0)
        x, y = p.fwd(np.array([0.0, 3.0, -4.0]), np.array([-40.0, -37.0, -45.0]))
        lat, lon = p.inv(x, y)
        np.testing.assert_allclose(lat, [0.0, 3.0, -4.0], atol=1e-6)
        np.testing.assert_allclose(lon, [-40.0, -37.0, -45.0], atol=1e-6)
        self.assertAlmostEqual(float(x[1]), 3 * math.pi / 180 * geo.R_EARTH, delta=3000.0)

    def test_a_boundary_without_a_line_is_refused(self):
        for pts in ([], [[0, 0]], [[0, 0], [float("nan"), 1]], [[0, 0], [1]]):
            with self.assertRaises(ValueError):
                boundary_from_json({"kind": "cold", "points": pts})
        self.assertEqual(len(boundary_from_json({"kind": "cold", "points": [[0, 0], [1e5, 0]]}).points), 2)

    def test_a_reply_with_nan_is_still_json(self):
        sent = {}
        page = types.SimpleNamespace(headers={}, _send=lambda code, body, **k: sent.update(body=body))
        server.Handler._json(page, {"t": 1.5, "bad": [float("nan"), np.float32("inf")], "ok": np.arange(2)})

        def refuse(name):
            raise AssertionError(name)
        self.assertEqual(json.loads(sent["body"], parse_constant=refuse), {"t": 1.5, "bad": [None, None], "ok": [0, 1]})


if __name__ == "__main__":
    unittest.main()
