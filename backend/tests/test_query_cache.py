from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest

from ai_usage_monitor.analytics.cache import QueryCache


def test_results_expire_invalidate_and_evict(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [0.0]
    monkeypatch.setattr("ai_usage_monitor.analytics.cache.time.monotonic", lambda: clock[0])
    cache = QueryCache(capacity=2)
    calls = 0

    def calculate() -> dict[str, Any]:
        nonlocal calls
        calls += 1
        return {"value": calls}

    assert cache.get("a", 1, calculate) == {"value": 1}
    assert cache.get("a", 1, calculate) == {"value": 1}
    assert cache.get("a", 2, calculate) == {"value": 2}
    clock[0] = 31
    assert cache.get("a", 2, calculate) == {"value": 3}
    cache.get("b", 2, calculate)
    cache.get("c", 2, calculate)
    assert cache.get("a", 2, calculate) == {"value": 6}


def test_concurrent_duplicate_reads_share_one_calculation() -> None:
    cache = QueryCache()
    started = threading.Event()
    release = threading.Event()
    calls = 0

    def calculate() -> dict[str, Any]:
        nonlocal calls
        calls += 1
        started.set()
        assert release.wait(5)
        return {"value": 42}

    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(cache.get, "same", 1, calculate) for _ in range(8)]
        assert started.wait(5)
        release.set()
        assert [f.result(5) for f in futures] == [{"value": 42}] * 8
    assert calls == 1


def test_distinct_queries_have_bounded_concurrency() -> None:
    cache = QueryCache(workers=2)
    lock = threading.Lock()
    ready = threading.Event()
    release = threading.Event()
    active = maximum = 0

    def calculate() -> dict[str, Any]:
        nonlocal active, maximum
        with lock:
            active += 1
            maximum = max(maximum, active)
            if active == 2:
                ready.set()
        assert release.wait(5)
        with lock:
            active -= 1
        return {}

    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(cache.get, i, 1, calculate) for i in range(8)]
        assert ready.wait(5)
        release.set()
        for future in futures:
            future.result(5)
    assert maximum == 2


def test_failed_calculation_does_not_poison_or_block_retry() -> None:
    cache = QueryCache()

    def fail() -> dict[str, Any]:
        raise ValueError("fixture")

    with pytest.raises(ValueError, match="fixture"):
        cache.get("a", 1, fail)
    assert cache.get("a", 1, lambda: {"ok": True}) == {"ok": True}


def test_queued_calculation_uses_latest_revision() -> None:
    cache = QueryCache(workers=1)
    busy = threading.Event()
    release = threading.Event()
    queued = threading.Event()
    revision = [1]
    calls = 0

    def blocker() -> dict[str, Any]:
        busy.set()
        assert release.wait(5)
        return {}

    def version() -> int:
        queued.set()
        return revision[0]

    def calculate() -> dict[str, Any]:
        nonlocal calls
        calls += 1
        return {"revision": revision[0]}

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(cache.get, "blocker", 0, blocker)
        assert busy.wait(5)
        second = pool.submit(cache.get, "stats", version, calculate)
        assert queued.wait(5)
        revision[0] = 2
        release.set()
        first.result(5)
        assert second.result(5) == {"revision": 2}
    assert cache.get("stats", 2, calculate) == {"revision": 2}
    assert calls == 1


def test_revision_burst_waits_for_refresh_window_without_serving_old_data() -> None:
    cache = QueryCache()
    assert cache.get("stats", 1, lambda: {"value": 1}) == {"value": 1}
    assert cache.get("stats", 2, lambda: {"value": 2}, min_interval=0.02) == {"value": 2}


def test_stale_snapshot_returns_immediately_and_refreshes_once_in_background() -> None:
    cache = QueryCache()
    started = threading.Event()
    release = threading.Event()
    finished = threading.Event()
    calls = 0
    stale_calls = 0

    def calculate() -> dict[str, Any]:
        nonlocal calls
        calls += 1
        started.set()
        assert release.wait(5)
        finished.set()
        return {"value": 2}

    def stale() -> None:
        nonlocal stale_calls
        stale_calls += 1

    try:
        cache.get("stats", 1, lambda: {"value": 1})
        assert cache.get("stats", 2, calculate, on_stale=stale) == {"value": 1}
        assert started.wait(5)
        for _ in range(5):
            assert cache.get("stats", 2, calculate, on_stale=stale) == {"value": 1}
        assert calls == 1 and stale_calls == 6
        release.set()
        assert finished.wait(5)
        # Waiting without stale mode joins the one background calculation.
        assert cache.get("stats", 2, calculate) == {"value": 2}
        assert calls == 1
    finally:
        release.set()
        cache.close()


def test_expired_snapshot_is_not_served_as_stale() -> None:
    cache = QueryCache()
    try:
        cache.get("stats", 1, lambda: {"value": 1})
        assert cache.get("stats", 2, lambda: {"value": 2}, max_age=0, on_stale=lambda: pytest.fail("expired")) == {
            "value": 2
        }
    finally:
        cache.close()


def test_new_page_has_priority_over_background_refreshes() -> None:
    cache = QueryCache()
    release = threading.Event()
    busy = threading.Event()
    order: list[str] = []
    cache.get("old-a", 1, lambda: {})
    cache.get("old-b", 1, lambda: {})

    def blocking_refresh() -> dict[str, Any]:
        busy.set()
        assert release.wait(5)
        return {}

    def record(name: str) -> dict[str, Any]:
        order.append(name)
        return {}

    try:
        cache.get("old-a", 2, blocking_refresh, on_stale=lambda: None)
        assert busy.wait(5)
        cache.get("old-b", 2, lambda: record("background"), on_stale=lambda: None)
        with ThreadPoolExecutor(max_workers=1) as pool:
            fresh = pool.submit(cache.get, "new-page", 2, lambda: record("foreground"))
            with cache._condition:
                assert cache._condition.wait_for(lambda: cache._foreground_waiters == 1, timeout=5)
            release.set()
            fresh.result(5)
        cache.get("old-b", 2, lambda: record("unexpected"))
        assert order == ["foreground", "background"]
    finally:
        release.set()
        cache.close()
