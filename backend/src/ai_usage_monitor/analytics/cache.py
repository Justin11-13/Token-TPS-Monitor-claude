"""Bounded analytics results, shared calculations and background revalidation of committed snapshots."""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Hashable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

log = logging.getLogger(__name__)


class QueryCache:
    def __init__(self, capacity: int = 48, workers: int = 1) -> None:
        if capacity < 1 or workers < 1:
            raise ValueError("capacity and workers must be positive")
        self._capacity = capacity
        self._entries: OrderedDict[Hashable, tuple[Hashable, float, dict[str, Any]]] = OrderedDict()
        self._pending: set[Hashable] = set()
        self._condition = threading.Condition()
        self._workers = workers
        self._active = 0
        self._foreground_waiters = 0
        self._background = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="analytics")
        self._stop = threading.Event()

    def close(self) -> None:
        self._stop.set()
        with self._condition:
            self._condition.notify_all()
        self._background.shutdown(wait=True, cancel_futures=True)

    def _calculate(
        self,
        key: Hashable,
        version: Callable[[], Hashable],
        calculate: Callable[[], dict[str, Any]],
        *,
        background: bool = False,
    ) -> dict[str, Any]:
        acquired = False
        try:
            with self._condition:
                if not background:
                    self._foreground_waiters += 1
                    self._condition.notify_all()
                try:
                    # A new page takes priority over refreshing a page that already has valid data.
                    while self._active >= self._workers or (background and self._foreground_waiters):
                        if self._stop.is_set():
                            raise RuntimeError("analytics cache is closed")
                        self._condition.wait()
                    self._active += 1
                    acquired = True
                finally:
                    if not background:
                        self._foreground_waiters -= 1
            latest = version()
            result = calculate()
            with self._condition:
                self._entries[key] = (latest, time.monotonic(), result)
                self._entries.move_to_end(key)
                while len(self._entries) > self._capacity:
                    self._entries.popitem(last=False)
            return result
        finally:
            with self._condition:
                self._pending.discard(key)
                if acquired:
                    self._active -= 1
                self._condition.notify_all()

    def _revalidate(
        self, key: Hashable, version: Callable[[], Hashable], calculate: Callable[[], dict[str, Any]], not_before: float
    ) -> None:
        if self._stop.wait(max(0, not_before - time.monotonic())):
            return
        try:
            self._calculate(key, version, calculate, background=True)
        except Exception as exc:
            # Retain the last valid snapshot only until max_age, then a foreground retry reports the error.
            log.warning("analytics refresh failed: %s", type(exc).__name__)

    def get(
        self,
        key: Hashable,
        version: Hashable | Callable[[], Hashable],
        calculate: Callable[[], dict[str, Any]],
        *,
        max_age: float = 30,
        min_interval: float = 0,
        on_stale: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        def current_version() -> Hashable:
            return version() if callable(version) else version

        with self._condition:
            while not self._stop.is_set():
                latest = current_version()
                entry = self._entries.get(key)
                age = time.monotonic() - entry[1] if entry is not None else max_age
                if entry is not None and age < max_age:
                    self._entries.move_to_end(key)
                    if entry[0] == latest:
                        return entry[2]
                    if on_stale is not None:
                        if key not in self._pending:
                            self._pending.add(key)
                            self._background.submit(
                                self._revalidate,
                                key,
                                current_version,
                                calculate,
                                time.monotonic() + max(0, min_interval - age),
                            )
                        on_stale()
                        return entry[2]
                if key in self._pending:
                    self._condition.wait()
                elif entry is not None and age < min_interval:
                    self._condition.wait(min_interval - age)
                else:
                    self._pending.add(key)
                    break
            else:
                raise RuntimeError("analytics cache is closed")
        return self._calculate(key, current_version, calculate)
