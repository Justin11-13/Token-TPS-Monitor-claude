"""Observed quota state (DEVELOPMENT_PLAN §9.1).

Quota is never inferred from token totals. Values are frozen when stale, and reaching
``resets_at`` does not reset anything: only a newer observation changes the state.
"""

from __future__ import annotations

import sqlite3
from typing import Any

from ai_usage_monitor.analytics.timebuckets import iso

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


def quotas(conn: sqlite3.Connection, now: float, freshness_minutes: int, history_hours: int = 48) -> dict[str, Any]:
    freshness_s = freshness_minutes * 60
    providers: dict[str, list[dict[str, Any]]] = {"codex": [], "claude": []}
    rows = conn.execute(
        "SELECT * FROM rate_limit_current ORDER BY provider, observed_at DESC, window_minutes"
    ).fetchall()
    for row in rows:
        item = assess(row, now, freshness_s)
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
