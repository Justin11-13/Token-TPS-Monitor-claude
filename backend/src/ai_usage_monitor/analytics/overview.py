"""Overview page composition (all numbers come from the shared aggregate functions)."""

from __future__ import annotations

import sqlite3
from datetime import timedelta
from typing import Any

from ai_usage_monitor.analytics.stats import mean, quantile
from ai_usage_monitor.analytics.timebuckets import Granularity, iso, local_today, zone
from ai_usage_monitor.analytics.usage import PROVIDERS, Filters, aggregate, models, pending, period_bounds, series

TPS_METHOD_LABELS = {
    "codex.task_duration": "End-to-End (task duration, measured)",
    "claude.turn_timestamps": "End-to-End (turn timestamps, estimated)",
}


def tps_summary(conn: sqlite3.Connection, f: Filters, start: float, end: float) -> dict[str, Any]:
    clauses = ["metric = 'end_to_end'", "ts >= ?", "ts < ?"]
    params: list[Any] = [start, end]
    if f.provider in PROVIDERS:
        clauses.append("provider = ?")
        params.append(f.provider)
    if f.model:
        clauses.append("model = ?")
        params.append(f.model)
    if f.project:
        clauses.append("session_key IN (SELECT session_key FROM sessions WHERE project_name = ?)")
        params.append(f.project)
    by: dict[tuple[str, str], dict[str, Any]] = {}
    for r in conn.execute(
        f"SELECT provider, method, quality, tps, output_tokens, seconds, ttft_ms FROM tps_measurements "
        f"WHERE {' AND '.join(clauses)}",
        params,
    ):
        g = by.setdefault(
            (r["provider"], r["method"]),
            {"tps": [], "out": 0, "sec": 0.0, "quality": {}, "excluded": 0, "ttft": []},
        )
        if r["tps"] is None:
            g["excluded"] += 1
            continue
        g["tps"].append(r["tps"])
        g["out"] += r["output_tokens"] or 0
        g["sec"] += r["seconds"] or 0
        g["quality"][r["quality"]] = g["quality"].get(r["quality"], 0) + 1
        if r["ttft_ms"] is not None:
            g["ttft"].append(r["ttft_ms"])
    out = []
    for (provider, method), g in sorted(by.items()):
        out.append(
            {
                "provider": provider,
                "method": method,
                "label": TPS_METHOD_LABELS.get(method, method),
                "samples": len(g["tps"]),
                "excluded": g["excluded"],
                "quality": g["quality"],
                "median": quantile(g["tps"], 0.5),
                "avg": mean(g["tps"]),
                "p90": quantile(g["tps"], 0.9),
                "weighted": g["out"] / g["sec"] if g["sec"] > 0 else None,
                "ttft_median_ms": quantile(g["ttft"], 0.5),
            }
        )
    return {"metric": "end_to_end", "groups": out}


def overview(conn: sqlite3.Connection, f: Filters, tz_name: str, now: float) -> dict[str, Any]:
    bounds = period_bounds(tz_name, now)
    periods = {}
    for name, (start, end) in bounds.items():
        aggs = aggregate(conn, f, start, end)
        periods[name] = {
            "start": iso(start),
            "end": iso(end),
            **{k: v.to_dict() for k, v in aggs.items()},
            "pending": pending(conn, f, start, end),
        }
    tz = zone(tz_name)
    today = local_today(tz, now)
    trend = series(conn, f, tz_name, Granularity.DAY, today - timedelta(days=13), today, group="provider")
    hourly = series(conn, f, tz_name, Granularity.HOUR, today, today, group="provider")
    start7, end7 = bounds["7d"]
    return {
        "now": iso(now),
        "timezone": tz_name,
        "filters": {"provider": f.provider, "model": f.model, "project": f.project},
        "periods": periods,
        "tps": {
            "today": tps_summary(conn, f, *bounds["today"]),
            "7d": tps_summary(conn, f, start7, end7),
        },
        "trend": trend,
        "today_hourly": hourly,
        "top_models": models(conn, f, start7, end7)[:8],
    }
