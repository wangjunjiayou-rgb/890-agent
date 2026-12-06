"""Account for native startup separately from synchronous local preparation."""
from contextlib import contextmanager
import time


class StartupBudget:
    """An internal startup deadline. Numeric deadlines supplied by callers stay absolute."""

    def __init__(self, seconds, *, parent=None):
        self.parent = parent
        self.expires = time.monotonic() + seconds
        if parent is not None:
            self.expires = min(self.expires, parent.expires)


def expiry(deadline):
    return deadline.expires if isinstance(deadline, StartupBudget) else deadline


@contextmanager
def local_preparation(deadline):
    """Exclude Windows process creation or durable publication, never an RPC or lock wait."""
    if not isinstance(deadline, StartupBudget):
        yield
        return
    start = time.monotonic()
    try:
        yield
    finally:
        duration = time.monotonic() - start
        while deadline is not None:
            deadline.expires += duration
            deadline = deadline.parent
