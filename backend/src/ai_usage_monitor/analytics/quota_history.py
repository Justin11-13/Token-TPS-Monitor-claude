"""Quota checkpoints paired with confirmed local usage, read on demand."""

from __future__ import annotations

import sqlite3
from math import inf, nextafter
from typing import Any

from ai_usage_monitor.analytics.timebuckets import iso
from ai_usage_monitor.analytics.usage import Filters


def history(conn: sqlite3.Connection, provider: str, limit_id: str, scope: str, minutes: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        """SELECT observed_at, used_percent, resets_at, plan_type
           FROM rate_limit_snapshots
           WHERE provider=? AND limit_id=? AND scope=? AND window_minutes=?
             AND used_percent BETWEEN 0 AND 100
           ORDER BY observed_at""",
        (provider, limit_id, scope, minutes),
    )
    # Reset timestamps can wobble between clients. Never split on a repeated 0% alone.
    cycles: list[tuple[float | None, str | None, list[tuple[float, float]]]] = []
    for ts, used, reset, plan in rows:
        if reset is not None and ts >= reset:
            continue
        matched = False
        for boundary, previous_plan, readings in reversed(cycles):
            if ts - readings[0][0] > minutes * 60 + 120:
                break
            same = (boundary is not None and reset is not None and ts < boundary and abs(reset - boundary) <= 120) or (
                boundary is None and reset is None and ts - readings[0][0] < minutes * 60 and used >= readings[-1][1]
            )
            if same and previous_plan == plan:
                matched = True
                readings.append((ts, used))
                break
        if not matched:
            cycles.append((reset, plan, [(ts, used)]))

    result = []
    for boundary, plan, readings in reversed(cycles):
        start, initial = readings[0]
        # Stop at the first observed exhaustion. Later retries are not another full quota.
        end = next((ts for ts, used in readings if used == 100), readings[-1][0])
        where, params = Filters(provider=provider).where(start, nextafter(end, inf))
        facts = iter(
            conn.execute(f"SELECT u.ts, u.processed_total FROM token_usage u WHERE {where} ORDER BY u.ts", params)
        )
        fact = next(facts, None)
        total: int | None = None
        missing = False
        points: list[dict[str, Any]] = []
        seen: set[float] = set()
        for ts, used in readings:
            if ts > end:
                break
            while fact is not None and fact[0] <= ts:
                if fact[1] is None:
                    missing = True
                else:
                    total = (total or 0) + fact[1]
                fact = next(facts, None)
            point = dict(at=iso(ts), used=used, tokens=total, missing=missing)
            if used not in seen or ts == end:
                points.append(point)
                seen.add(used)
        result.append(dict(reset=iso(boundary), plan=plan, partial=initial != 0 or boundary is None, points=points))
    return result
