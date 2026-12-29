"""The numbers under the skew-T before launch are the run's own (server._sounding_payload, sounding.diagnostics)."""
import unittest

import numpy as np

from arhtmodelviewer import server, sounding as snd
from arhtmodelviewer.sim import DEFAULT_SETTINGS, load_sounding


class SoundingPanel(unittest.TestCase):
    def test_southern_hemisphere(self):
        s = load_sounding(DEFAULT_SETTINGS["sounding"])
        north = server._sounding_payload(s)["diag"]
        s.v = -np.asarray(s.v)                             # the same day, mirrored across the equator
        south = server._sounding_payload(s, south=True)
        self.assertTrue(south["south"])
        self.assertGreater(north["stp"], 0.5)
        for k in ("srh1", "srh3", "stp", "scp"):
            self.assertAlmostEqual(south["diag"][k], north[k], places=6, msg=k)

    def test_no_cin_without_a_buoyant_layer(self):
        for kind in ("blizzard", "lake"):
            d = snd.diagnostics(load_sounding({"wild": {"kind": kind}}))
            self.assertEqual(d["mlcape"], 0.0)
            self.assertIsNone(d["mlcin"], kind)
            self.assertEqual(d["sbcin"] is None, d["sbcape"] == 0.0, kind)    # (the lake's surface air is buoyant)
            self.assertEqual(d["stp"], 0.0)

    def test_cin_of_a_capped_sounding_stays(self):
        s = load_sounding({**DEFAULT_SETTINGS["sounding"], "cap": {"cin": 80}})
        self.assertAlmostEqual(snd.diagnostics(s)["mlcin"], -80.0, delta=8.0)


if __name__ == "__main__":
    unittest.main()
