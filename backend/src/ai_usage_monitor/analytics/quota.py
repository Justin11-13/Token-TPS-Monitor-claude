"""Observed quota state (DEVELOPMENT_PLAN §9.1).

Quota is never inferred from token totals. Values are frozen when stale, and reaching
``resets_at`` does not reset anything: only a newer observation changes the state.
"""

from __future__ import annotations

import sqlite3
from math import inf, nextafter
from statistics import median
from typing import Any

from ai_usage_monitor.analytics.timebuckets import iso
from ai_usage_monitor.analytics.usage import Filters, aggregate

OBSERVED = "Official/Observed"
STALE = "Stale"
UNAVAILABLE = "Unavailable"

_WINDOW_LABELS = {300: "5h", 1440: "24h", 10080: "7d", 43200: "30d"}

CLAUDE_UNAVAILABLE_NOTE = (
    "Claude Code does not persist plan usage percentages in local session logs. Only rate-limit "
    "rejections (HTTP 429 quotaLimits) are observable; a Status Line bridge is not configured."
)


def window_label(minutes: int | None) -> str | None:
    if minutes is None or minutes < 0:
        return None
    return _WINDOW_LABELS.get(minutes, f"{minutes}m")


def assess(row: sqlite3.Row, now: float, freshness_s: float) -> dict[str, Any]:
    used = row["used_percent"]
    resets_at = row["resets_at"]
    observed_at = row["observed_at"]
    issues: list[str] = []
    if used is not None and not (0 <= used <= 100):
        issues.append("used_percent_out_of_range")
    state = OBSERVED
    stale_reason = None
    if now - observed_at > freshness_s:
        state, stale_reason = STALE, "no_recent_observation"
    if resets_at is not None and resets_at <= now:
        # The window reset after the last observation; the current value is unknown until observed.
        state, stale_reason = STALE, "reset_time_passed_without_new_observation"
    remaining = None
    if used is not None and not issues:
        remaining = max(0.0, 100.0 - used)
    window = row["window_minutes"] if row["window_minutes"] != -1 else None
    return {
        "provider": row["provider"],
        "limit_id": row["limit_id"],
        "scope": row["scope"],
        "plan_type": row["plan_type"],
        "window_minutes": window,
        "window_label": window_label(window),
        "used_percent": used,
        "remaining_percent": remaining,
        "resets_at": iso(resets_at),
        "observed_at": iso(observed_at),
        "status": row["status"],
        "state": state,
        "stale_reason": stale_reason,
        "issues": issues,
        "source": row["source"],
    }


def forecast(conn: sqlite3.Connection, row: sqlite3.Row, now: float, fresh: bool) -> dict[str, Any] | None:
    """Project local processed tokens from observed quota consumption, never the reverse."""
    used, at, reset = row["used_percent"], row["observed_at"], row["resets_at"]
    if used is None or not 0 <= used <= 100:
        return None
    # Group by observed resets. Concurrent clients can publish slightly different reset seconds
    # or repeat a full reading after work has begun. Never move the baseline for that jitter.
    snapshots = conn.execute(
        """SELECT observed_at, used_percent, resets_at FROM rate_limit_snapshots
           WHERE provider=? AND limit_id=? AND scope=? AND window_minutes=300
           AND observed_at BETWEEN ? AND ? AND used_percent BETWEEN 0 AND 100
           ORDER BY observed_at""",
        (row["provider"], row["limit_id"], row["scope"], at - 30 * 86400, at),
    )
    cycles: list[list[tuple[float, float]]] = []
    boundary = None
    for ts, pct, expiry in [*snapshots, (at, used, reset)]:
        changed = boundary is not None and (ts >= boundary or (expiry is not None and expiry > boundary + 120))
        if not cycles or changed or (boundary is None and pct == 0 and cycles[-1][-1][1] > 0):
            cycles.append([])
            boundary = expiry
        if expiry is not None and (boundary is None or abs(expiry - boundary) <= 120):
            boundary = max(boundary or expiry, expiry)
        if cycles[-1] and ts == cycles[-1][-1][0]:
            cycles[-1].pop()
        cycles[-1].append((ts, pct))

    def observed(left: float, right: float) -> dict[str, Any]:
        provider = row["provider"]
        return aggregate(conn, Filters(provider=provider), left, nextafter(right, inf))[provider].to_dict()

    current = cycles[-1]
    start, initial = current[0]
    tokens = observed(start, at)
    delta = used - initial
    actual = tokens["processed_total"]
    history = []
    for cycle in cycles[-9:-1]:
        if cycle[0][1] != 0 or cycle[-1][1] != 100:
            continue
        sample = observed(cycle[0][0], cycle[-1][0])
        if sample["processed_total"] and not sample["missing"].get("processed_total"):
            history.append(sample["processed_total"])
    historical = round(median(history)) if history else None
    enough = delta >= 5 and actual and not tokens["missing"].get("processed_total")
    capacity = round(actual * 100 / delta) if enough else historical
    remaining = 100 - used
    left_tokens = round(capacity * remaining / 100) if capacity is not None else None
    # Recent pace uses percentage points, independent of token composition.
    recent = next((p for p in current if p[0] >= at - 900), current[0])
    if at - recent[0] < 60 or used - recent[1] < 3:
        recent = current[0]
    elapsed, spent = at - recent[0], used - recent[1]
    seconds = round(elapsed * remaining / spent) if elapsed >= 60 and spent >= 3 else None
    if remaining == 0:
        seconds, left_tokens = 0, 0
    valid = fresh and at <= now and (reset is None or now < reset)
    until_reset = reset is not None and seconds is not None and now + seconds >= reset
    return dict(
        start=iso(start),
        initial_remaining=100 - initial,
        tokens=tokens if tokens["facts"] else None,
        capacity=capacity,
        historical=historical,
        samples=len(history),
        basis="current" if enough else "history",
        remaining=left_tokens if valid else None,
        seconds=seconds if valid else None,
        until_reset=valid and until_reset,
        pace_seconds=elapsed,
        points=spent,
        fresh=valid,
    )


def quotas(conn: sqlite3.Connection, now: float, freshness_minutes: int, history_hours: int = 48) -> dict[str, Any]:
    freshness_s = freshness_minutes * 60
    providers: dict[str, list[dict[str, Any]]] = {"codex": [], "claude": []}
    rows = conn.execute(
        "SELECT * FROM rate_limit_current ORDER BY provider, observed_at DESC, window_minutes"
    ).fetchall()
    for row in rows:
        item = assess(row, now, freshness_s)
        if row["window_minutes"] == 300:
            item["forecast"] = forecast(conn, row, now, item["state"] == OBSERVED)
        item["history"] = [
            {"observed_at": iso(h["observed_at"]), "used_percent": h["used_percent"]}
            for h in conn.execute(
                "SELECT observed_at, used_percent FROM rate_limit_snapshots WHERE provider = ? AND limit_id = ? "
                "AND scope = ? AND window_minutes = ? AND observed_at >= ? ORDER BY observed_at",
                (row["provider"], row["limit_id"], row["scope"], row["window_minutes"], now - history_hours * 3600),
            )
        ]
        providers.setdefault(row["provider"], []).append(item)
    return {
        "now": iso(now),
        "freshness_minutes": freshness_minutes,
        "providers": providers,
        "notes": {
            "codex": None if providers["codex"] else "No rate-limit snapshot observed in Codex logs yet.",
            "claude": CLAUDE_UNAVAILABLE_NOTE,
        },
    }
