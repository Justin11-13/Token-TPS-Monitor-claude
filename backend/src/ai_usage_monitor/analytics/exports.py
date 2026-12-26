"""CSV / JSON exports with the same filters and facts as the dashboard.

Exports never include prompts, absolute paths or source locations. CSV cells that a spreadsheet
could interpret as a formula are neutralised; unknown values are empty in CSV and ``null`` in JSON.
"""

from __future__ import annotations

import csv
import io
import sqlite3
from datetime import date
from typing import Any

from ai_usage_monitor.analytics.timebuckets import Granularity
from ai_usage_monitor.analytics.usage import Filters, series

COLUMNS = (
    "bucket",
    "bucket_start_utc",
    "bucket_end_utc",
    "timezone",
    "provider",
    "model",
    "facts",
    "requests",
    "processed_total",
    "processed_input",
    "input",
    "fresh_input",
    "cache_read",
    "cache_write",
    "output",
    "reasoning",
    "cache_hit_rate",
    "missing_fields",
)


def rows(
    conn: sqlite3.Connection, f: Filters, tz: str, granularity: Granularity, first: date, last: date
) -> list[dict[str, Any]]:
    data = series(conn, f, tz, granularity, first, last, group="model")
    out = []
    for b in data["buckets"]:
        for key, agg in sorted(b["groups"].items()):
            provider, _, model = key.partition("|")
            out.append(
                {
                    "bucket": b["label"],
                    "bucket_start_utc": b["start"],
                    "bucket_end_utc": b["end"],
                    "timezone": tz,
                    "provider": provider,
                    "model": model or None,
                    "facts": agg["facts"],
                    "requests": agg["requests"],
                    "processed_total": agg["processed_total"],
                    "processed_input": agg["processed_input"],
                    "input": agg["input"],
                    "fresh_input": agg["fresh_input"],
                    "cache_read": agg["cache_read"],
                    "cache_write": agg["cache_write"],
                    "output": agg["output"],
                    "reasoning": agg["reasoning"],
                    "cache_hit_rate": agg["cache_hit_rate"],
                    "missing_fields": agg["missing"],
                }
            )
    return out


def _cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, dict):
        value = ";".join(f"{k}={v}" for k, v in sorted(value.items()))
    text = str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + text
    return text


def to_csv(data: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(COLUMNS)
    for r in data:
        writer.writerow([_cell(r[c]) for c in COLUMNS])
    return buf.getvalue()
