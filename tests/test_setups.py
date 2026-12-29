"""A saved setup holds every setting of the run (setups.py)."""
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch

from arhtmodelviewer import setups
from arhtmodelviewer.sim import DEFAULT_SETTINGS

OUN = DEFAULT_SETTINGS["sounding"]["file"]


class Setups(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        p = patch.object(setups, "SETUPS", pathlib.Path(tmp.name))
        p.start()
        self.addCleanup(p.stop)

    def round_trip(self, **changes):
        got = setups.save("t", {**DEFAULT_SETTINGS, **changes})
        return setups.load("t")["settings"], got["warnings"]

    def test_every_setting_is_kept_or_named_as_left_out(self):
        self.assertEqual(set(DEFAULT_SETTINGS) - set(setups.KEYS), set(setups.LEFT_OUT))

    def test_modes_come_back(self):
        want = {"hurricane": {"on": True, "sst_offset": 1.5}, "cyclones": [{"x": 1.0, "y": 2.0, "wind_kt": 45}],
                "terrain": {"on": True, "kind": "ridge", "height_m": 900}, "speed_target": {"on": True, "speed": 2.0},
                "realtime_chase": {"on": True, "paced": True, "fast": 8.0}, "auto_zoom": {"on": True, "detail": "high"},
                "run_ahead": {"on": False, "lead": 10.0}, "gpu": {"max": False}, "chase_record": {"on": True, "every": 60.0}}
        got, warnings = self.round_trip(**want)
        self.assertEqual({k: got[k] for k in want}, want)
        self.assertEqual(warnings, [])

    def test_pocket_soundings_travel_as_text(self):
        pocket = {"x_km": 5.0, "y_km": -3.0, "radius_km": 40, "title": "dry", "sounding": {"file": OUN, "wind_scale": 1.2}}
        got, warnings = self.round_trip(sounding_pockets=[pocket])
        out = got["sounding_pockets"][0]
        self.assertEqual((out["x_km"], out["radius_km"], out["title"]), (5.0, 40, "dry"))
        self.assertNotIn("file", out["sounding"])
        self.assertEqual(out["sounding"]["text"], got["sounding"]["text"])
        self.assertEqual(out["sounding"]["wind_scale"], 1.2)
        self.assertEqual(warnings, [])

    def test_an_unreadable_pocket_is_left_out_and_said(self):
        with tempfile.TemporaryDirectory() as d:
            f = pathlib.Path(d) / "private.txt"
            f.write_text("not a sounding of the library")
            got, warnings = self.round_trip(sounding_pockets=[{"x_km": 0, "y_km": 0, "sounding": {"file": str(f)}}, "junk"])
        self.assertEqual(got["sounding_pockets"], [])
        self.assertEqual(len(warnings), 2)
        self.assertNotIn("not a sounding of the library", json.dumps(got))


if __name__ == "__main__":
    unittest.main()
