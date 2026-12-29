"""ArWen's own answers to "which switch is on?", kept between model steps.

For nearly every kernel it launches, gpuwm works out again which of its speed switches are on: environment
variables, its numerics mode, whether an adjoint tape is attached.  One storm asked ~2,700 times a step, and small
patches wait for Python rather than the GPU.  The answers only change when one of those does, so they are kept here
and dropped as soon as one has (``fresh``, before every gpuwm step).  Nothing the model computes changes.
"""
from __future__ import annotations

import functools
import logging
import os
import sys
from pathlib import Path

from .backend import on_nvidia

log = logging.getLogger(__name__)

_answers: list[dict] = []
_seen: tuple | None = None
_installed = False


def _now() -> tuple:
    """Everything the kept answers depend on."""
    env = getattr(os.environ, "_data", None)            # (the plain dict behind it: a copy costs microseconds)
    get = sys.modules.get
    return (dict(env) if env is not None else os.environ.copy(),
            getattr(get("gpuwm.numerics"), "_mode", None),
            getattr(get("gpuwm.wrf_exact"), "ENABLED", None),
            getattr(get("gpuwm.core.launch_observer"), "OBSERVER", None),
            getattr(get("gpuwm.core.ad_seams"), "HANDLER", None))


def _kept(fn):
    """``fn`` with its answers kept by argument.  A call that raises is never kept."""
    answers: dict = {}
    _answers.append(answers)

    @functools.wraps(fn)
    def ask(*args, **named):
        if named:
            return fn(*args, **named)
        try:
            return answers[args]
        except KeyError:
            out = answers[args] = fn(*args)
            return out
    return ask


_located = _kept(lambda path: Path(path).resolve())


class _Located:
    """``Path(path)`` for a caller that only wants ``.resolve()`` of it, kept."""

    def __init__(self, path):
        self._path = path

    def resolve(self) -> Path:
        return _located(self._path)


def _install() -> None:
    from gpuwm import physics_registry
    from gpuwm.core import kernels, regional_speed, thompson_runtime

    regional_speed.requested_by = _kept(regional_speed.requested_by)
    regional_speed._switch_enabled = _kept(regional_speed._switch_enabled)
    physics_registry.consumer_row_for_selector = _kept(physics_registry.consumer_row_for_selector)

    resolve = kernels._resolve_fast_libm
    by_name, captured = _kept(resolve), kernels._CAPTURED_FAST_LIBM

    def resolve_fast_libm(name, fast_libm=None):
        # while a kernel is being compiled the answer is that compile's own
        if fast_libm is not None or captured.get() is not None:
            return resolve(name, fast_libm)
        return by_name(name)

    kernels._resolve_fast_libm = resolve_fast_libm

    # the Thompson tables are already on the GPU; finding them again walked their folder's links on disk every step
    thompson_runtime.Path = _Located


def fresh() -> None:
    """Before a gpuwm step: drop the kept answers if anything they depend on has changed."""
    global _seen, _installed
    if not _installed:
        _installed = True
        try:
            if on_nvidia():
                _install()
        except (ImportError, AttributeError) as exc:     # another gpuwm: it runs as it is, only slower
            log.warning("ArWen's switch answers are not kept between steps: %s", exc)
    now = _now()
    if now != _seen:
        for answers in _answers:
            answers.clear()
        _seen = now
