"""Shared request pacing for local-agent image uploads, submissions and polls."""
from __future__ import annotations

import asyncio
from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar
import threading
import time


class ImageRequestBudget:
    def __init__(self, rpm=500):
        if not isinstance(rpm, int) or isinstance(rpm, bool) or rpm < 1:
            raise ValueError("rpm must be a positive integer")
        self.rpm = rpm
        self.interval = 60.0 / rpm
        self._requests = deque()
        self._next_request = 0.0
        self._lock = threading.Lock()

    async def acquire(self):
        while True:
            with self._lock:
                now = time.monotonic()
                while self._requests and self._requests[0] <= now - 60.0:
                    self._requests.popleft()
                ready_at = self._next_request
                if len(self._requests) >= self.rpm:
                    ready_at = max(ready_at, self._requests[0] + 60.0)
                delay = ready_at - now
                if delay <= 0:
                    self._requests.append(now)
                    self._next_request = now + self.interval
                    return
            # Never reserve future slots: cancellation leaves no queued request.
            await asyncio.sleep(delay)


_SHARED_BUDGET = ImageRequestBudget()
_CURRENT_BUDGET = ContextVar("local_agent_image_request_budget", default=None)
_CURRENT_SUBMISSION = ContextVar("local_agent_image_submission", default=None)


@contextmanager
def image_request_scope(budget=None, on_submission=None):
    token = _CURRENT_BUDGET.set(_SHARED_BUDGET if budget is None else budget)
    submission_token = _CURRENT_SUBMISSION.set(on_submission)
    try:
        yield
    finally:
        _CURRENT_SUBMISSION.reset(submission_token)
        _CURRENT_BUDGET.reset(token)


def image_request_budget_active():
    return _CURRENT_BUDGET.get() is not None


def mark_image_submission():
    callback = _CURRENT_SUBMISSION.get()
    if callback is not None:
        callback()


async def wait_for_request_slot():
    budget = _CURRENT_BUDGET.get()
    if budget is not None:
        await budget.acquire()
