"""Per-image wall-clock phases; concurrent images keep independent measurements."""
from contextlib import contextmanager
from contextvars import ContextVar
import time


_CURRENT = ContextVar("image_generation_timing", default=None)


@contextmanager
def image_timing_scope():
    timings = {}
    token = _CURRENT.set(timings)
    started = time.monotonic()
    try:
        yield timings
    except Exception as exc:
        exc.image_timings = timings
        raise
    finally:
        timings["total_ms"] = round((time.monotonic() - started) * 1000)
        _CURRENT.reset(token)


@contextmanager
def image_phase(name):
    started = time.monotonic()
    try:
        yield
    except Exception as exc:
        if not getattr(exc, "image_phase", None):
            exc.image_phase = name
        raise
    finally:
        timings = _CURRENT.get()
        if timings is not None:
            timings[name] = timings.get(name, 0) + round((time.monotonic() - started) * 1000)
