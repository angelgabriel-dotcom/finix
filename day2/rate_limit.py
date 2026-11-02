"""Small process-local sliding-window limiter for abuse-prone API routes."""

from __future__ import annotations

import math
import threading
import time
from collections import deque
from collections.abc import Callable


class SlidingWindowRateLimiter:
    def __init__(self, clock: Callable[[], float] = time.monotonic, max_keys: int = 10_000):
        self._clock = clock
        self._max_keys = max_keys
        self._events: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def consume(self, key: str, limit: int, window_seconds: int) -> int | None:
        """Record one request, or return the number of seconds before retrying."""
        if limit < 1 or window_seconds < 1:
            raise ValueError("Rate-limit values must be positive")

        now = self._clock()
        cutoff = now - window_seconds
        with self._lock:
            events = self._events.setdefault(key, deque())
            while events and events[0] <= cutoff:
                events.popleft()
            if len(events) >= limit:
                return max(1, math.ceil(window_seconds - (now - events[0])))

            events.append(now)
            if len(self._events) > self._max_keys:
                self._discard_oldest_keys()
        return None

    def _discard_oldest_keys(self) -> None:
        overflow = len(self._events) - self._max_keys
        if overflow <= 0:
            return
        oldest = sorted(
            self._events,
            key=lambda key: self._events[key][-1] if self._events[key] else float("-inf"),
        )[:overflow]
        for key in oldest:
            self._events.pop(key, None)


limiter = SlidingWindowRateLimiter()
