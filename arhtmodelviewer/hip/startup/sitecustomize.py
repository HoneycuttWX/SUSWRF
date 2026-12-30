"""Python runs this at the start of every process that has this folder on PYTHONPATH: the ones ArWen starts from a run on
a Radeon (hip.activate).  ArWen makes its Thompson tables in one, for example.  They get AMD's library folders at once and
arwen_windows.py's changes as soon as ArWen's AMD backend is imported."""
import importlib.util
import os
import sys

BACKEND = "gpuwm.hip_backend"


class AfterBackend:
    """An import finder that lets the usual ones find ArWen's AMD backend and applies the changes after it has loaded."""

    def find_spec(self, name, path=None, target=None):
        if name != BACKEND:
            return None
        sys.meta_path.remove(self)
        spec = importlib.util.find_spec(name)
        if spec is None:
            return None
        load = spec.loader.exec_module

        def exec_module(module):
            load(module)
            import arwen_windows
            arwen_windows.apply()

        spec.loader.exec_module = exec_module
        return spec


if os.name == "nt" and os.environ.get("ARHT_HIP_FOLDERS"):
    for folder in os.environ["ARHT_HIP_FOLDERS"].split(os.pathsep):
        if os.path.isdir(folder):
            os.add_dll_directory(folder)
    sys.meta_path.insert(0, AfterBackend())
