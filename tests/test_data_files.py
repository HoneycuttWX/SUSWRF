"""Every JSON file the pages load is valid JSON, and the detailed map's landmarks are all there."""
import json
import pathlib
import unittest

WEB = pathlib.Path(__file__).resolve().parents[1] / "web"


class DataFiles(unittest.TestCase):
    def test_json_parses(self):
        files = sorted(WEB.rglob("*.json"))
        self.assertTrue(files)
        for f in files:
            with self.subTest(f.relative_to(WEB)):
                json.loads(f.read_text(encoding="utf-8"))

    def test_landmarks(self):
        marks = json.loads((WEB / "js/chase/world/landmarks.json").read_text(encoding="utf-8"))
        self.assertGreater(len(marks), 1000)
        for m in marks:
            self.assertTrue(-90 <= m["lat"] <= 90 and -180 <= m["lon"] <= 180 and (m.get("parts") or m.get("variants")), m.get("name"))


if __name__ == "__main__":
    unittest.main()
