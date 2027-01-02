"""On Windows the processor's model gives way to the browser (cpu.yield_to_others)."""
import os
import unittest
from unittest import mock

from arhtmodelviewer import cpu


class Priority(unittest.TestCase):
    def call(self, name, kernel32, env=None):
        with mock.patch.object(cpu.os, "name", name), mock.patch.dict(os.environ, env or {}), \
                mock.patch.object(cpu.ctypes, "WinDLL", kernel32, create=True):
            return cpu.yield_to_others()

    def test_below_normal_on_windows(self):
        k = mock.MagicMock()
        k.return_value.SetPriorityClass.return_value = 1
        self.assertTrue(self.call("nt", k))
        self.assertEqual(k.return_value.SetPriorityClass.call_args[0][1], 0x4000)

    def test_left_alone(self):
        k = mock.MagicMock()
        self.assertFalse(self.call("posix", k))
        self.assertFalse(self.call("nt", k, {"ARHT_CPU_PRIORITY": "normal"}))
        k.assert_not_called()

    def test_a_refusal_does_not_stop_the_start(self):
        self.assertFalse(self.call("nt", mock.MagicMock(side_effect=OSError)))


if __name__ == "__main__":
    unittest.main()
