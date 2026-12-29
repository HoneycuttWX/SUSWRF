"""A path on another PC (\\\\host\\share) is refused before Windows is asked about it: asking signs in there."""
import os
import unittest
from pathlib import Path
from unittest.mock import patch

from arhtmodelviewer import setups
from arhtmodelviewer.library import LIBRARY, Library

PATHS = [r"\\host.invalid\share\x.txt", "//host.invalid/share/x.txt", r"\\?\UNC\host.invalid\share\x.txt", r"\??\UNC\host.invalid\share\x.txt"]


class NetworkPaths(unittest.TestCase):
    def touched(self, ask):
        seen = []

        def watched(real):
            def call(self, *a, **k):
                if "host.invalid" in str(self):
                    seen.append(str(self))
                    raise OSError("blocked")
                return real(self, *a, **k)
            return call
        with patch.object(Path, "resolve", watched(Path.resolve)), patch.object(Path, "is_file", watched(Path.is_file)), \
                patch.object(Path, "stat", watched(Path.stat)):
            got = ask()
        return got, seen

    def test_refused_untouched(self):
        for p in PATHS:
            for ask in (LIBRARY.allowed, setups._readable_sounding):
                with self.subTest(path=p, ask=ask.__name__):
                    self.assertEqual(self.touched(lambda: ask(Path(p))), (False, []))

    def test_a_library_folder_on_the_network_still_works(self):
        root = r"\\nas.invalid\soundings"
        with patch.object(Library, "roots", lambda self: [{"path": root, "recursive": True}]), \
                patch.object(Path, "resolve", lambda self, *a, **k: Path(os.path.abspath(self))):
            self.assertTrue(LIBRARY.allowed(Path(root + r"\day\x.txt")))
            self.assertFalse(LIBRARY.allowed(Path(r"\\nas.invalid\other\x.txt")))
