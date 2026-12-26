"""Token aggregates and time series over confirmed (``active``) canonical facts.

Unknown values stay unknown: every aggregate reports how many facts lacked each field, and a
field that no fact provided is ``None`` rather than ``0``.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

from ai_usage_monitor.analytics.timebuckets import (
    BIN_SECONDS,
    BinFolder,
    Granularity,
    buckets,
    iso,
    local_midnight,
    local_today,
    zone,
)
from ai_usage_monitor.analytics.tokens import cache_hit_rate

PROVIDERS = ("codex", "claude")
UNKNOWN_MODEL = "__unknown__"

TOKEN_FIELDS = (
    "processed_total",
    "processed_input",
    "input_tokens",
    "fresh_input",
    "cache_read",
    "cache_write",
    "output_tokens",
    "reasoning_tokens",
)
_PUBLIC = {
    "processed_total": "processed_total",
    "processed_input": "processed_input",
    "input_tokens": "input",
    "fresh_input": "fresh_input",
    "cache_read": "cache_read",
    "cache_write": "cache_write",
    "output_tokens": "output",
    "reasoning_tokens": "reasoning",
}

AGG_SQL = (
    "COUNT(*) AS facts, SUM(u.request_key IS NOT NULL) AS requests, "
    + ", ".join(f"SUM(u.{f}) AS {f}, COUNT(u.{f}) AS {f}_n" for f in TOKEN_FIELDS)
    + ", SUM(CASE WHEN u.cache_read IS NOT NULL AND u.processed_input IS NOT NULL THEN u.cache_read END) AS chr_num"
    + ", SUM(CASE WHEN u.cache_read IS NOT NULL AND u.processed_input IS NOT NULL THEN u.processed_input END)"
    + " AS chr_den"
)


@dataclass(slots=True)
class Filters:
    provider: str = "all"
    model: str | None = None
    project: str | None = None

    def where(self, start: float | None, end: float | None, status: str = "active") -> tuple[str, list[Any]]:
        clauses = ["u.status = ?"]
        params: list[Any] = [status]
        if start is not None:
            clauses.append("u.ts >= ?")
            params.append(start)
        if end is not None:
            clauses.append("u.ts < ?")
            params.append(end)
        if self.provider in PROVIDERS:
            clauses.append("u.provider = ?")
            params.append(self.provider)
        if self.model == UNKNOWN_MODEL:
            clauses.append("u.model IS NULL")
        elif self.model:
            clauses.append("u.model = ?")
            params.append(self.model)
        if self.project:
            clauses.append("u.session_key IN (SELECT session_key FROM sessions WHERE project_name = ?)")
            params.append(self.project)
        return " AND ".join(clauses), params


@dataclass(slots=True)
class TokenAgg:
    facts: int = 0
    requests: int = 0
    sums: dict[str, int] = field(default_factory=lambda: dict.fromkeys(TOKEN_FIELDS, 0))
    counts: dict[str, int] = field(default_factory=lambda: dict.fromkeys(TOKEN_FIELDS, 0))
    chr_num: int = 0
    chr_den: int = 0

    def add_row(self, row: sqlite3.Row) -> None:
        self.facts += row["facts"] or 0
        self.requests += row["requests"] or 0
        for f in TOKEN_FIELDS:
            self.sums[f] += row[f] or 0
            self.counts[f] += row[f"{f}_n"] or 0
        self.chr_num += row["chr_num"] or 0
        self.chr_den += row["chr_den"] or 0

    def merge(self, other: TokenAgg) -> None:
        self.facts += other.facts
        self.requests += other.requests
        for f in TOKEN_FIELDS:
            self.sums[f] += other.sums[f]
            self.counts[f] += other.counts[f]
        self.chr_num += other.chr_num
        self.chr_den += other.chr_den

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"facts": self.facts, "requests": self.requests}
        missing: dict[str, int] = {}
        for f in TOKEN_FIELDS:
            key = _PUBLIC[f]
            out[key] = self.sums[f] if self.counts[f] else (None if self.facts else 0)
            gap = self.facts - self.counts[f]
            if gap:
                missing[key] = gap
        out["missing"] = missing
        out["cache_hit_rate"] = cache_hit_rate(self.chr_num if self.chr_den else None, self.chr_den or None)
        return out


def aggregate(conn: sqlite3.Connection, f: Filters, start: float | None, end: float | None) -> dict[str, TokenAgg]:
    """Per-provider aggregates plus the combined ``all``."""
    where, params = f.where(start, end)
    result = {p: TokenAgg() for p in PROVIDERS}
    for row in conn.execute(
        f"SELECT u.provider AS provider, {AGG_SQL} FROM token_usage u WHERE {where} GROUP BY 1", params
    ):
        result.setdefault(row["provider"], TokenAgg()).add_row(row)
    total = TokenAgg()
    for agg in result.values():
        total.merge(agg)
    result["all"] = total
    return result


def pending(conn: sqlite3.Connection, f: Filters, start: float | None, end: float | None) -> dict[str, Any]:
    """待校验 usage: listed separately and never added to confirmed totals."""
    where, params = f.where(start, end, status="pending")
    row = conn.execute(
        f"SELECT COUNT(*) AS n, SUM(u.output_tokens) AS output, SUM(u.processed_total) AS total "
        f"FROM token_usage u WHERE {where}",
        params,
    ).fetchone()
    return {"facts": row["n"], "output": row["output"], "processed_total": row["total"]}


def default_range(granularity: Granularity, today: date) -> tuple[date, date]:
    if granularity is Granularity.HOUR:
        return today, today
    if granularity is Granularity.DAY:
        return today - timedelta(days=29), today
    if granularity is Granularity.WEEK:
        return today - timedelta(weeks=11), today
    first = today.replace(day=1)
    y, m = first.year, first.month - 11
    while m <= 0:
        m += 12
        y -= 1
    return date(y, m, 1), today


def series(
    conn: sqlite3.Connection,
    f: Filters,
    tz_name: str,
    granularity: Granularity,
    first: date,
    last: date,
    group: str = "provider",
) -> dict[str, Any]:
    """Bucketed series. ``group`` is ``provider`` or ``model`` (model keys are ``provider|model``)."""
    tz = zone(tz_name)
    items = buckets(tz, granularity, first, last)
    if len(items) > 2000:
        raise ValueError("range too large for granularity")
    folder = BinFolder(items)
    start, end = items[0].start, items[-1].end
    where, params = f.where(start, end)
    key_sql = "u.provider" if group == "provider" else "u.provider || '|' || COALESCE(u.model, '')"
    rows = conn.execute(
        f"SELECT CAST(u.ts / {BIN_SECONDS} AS INTEGER) AS bin, {key_sql} AS gkey, {AGG_SQL} "
        f"FROM token_usage u WHERE {where} GROUP BY 1, 2",
        params,
    ).fetchall()
    per_bucket: list[dict[str, TokenAgg]] = [{} for _ in items]
    bucket_total = [TokenAgg() for _ in items]
    totals: dict[str, TokenAgg] = {}
    grand = TokenAgg()
    for row in rows:
        idx = folder.index(row["bin"])
        if idx is None:
            continue
        key = row["gkey"]
        per_bucket[idx].setdefault(key, TokenAgg()).add_row(row)
        bucket_total[idx].add_row(row)
        totals.setdefault(key, TokenAgg()).add_row(row)
        grand.add_row(row)
    return {
        "granularity": granularity.value,
        "timezone": tz_name,
        "group": group,
        "range": {"first": first.isoformat(), "last": last.isoformat(), "start": iso(start), "end": iso(end)},
        "keys": sorted(totals, key=lambda k: -(totals[k].sums["processed_total"])),
        "buckets": [
            {
                "label": b.label,
                "start": iso(b.start),
                "end": iso(b.end),
                "groups": {k: v.to_dict() for k, v in per_bucket[i].items()},
                "total": bucket_total[i].to_dict(),
            }
            for i, b in enumerate(items)
        ],
        "totals": {k: v.to_dict() for k, v in totals.items()},
        "total": grand.to_dict(),
    }


def period_bounds(tz_name: str, now: float) -> dict[str, tuple[float, float]]:
    tz = zone(tz_name)
    today = local_today(tz, now)
    tomorrow = today + timedelta(days=1)
    return {
        "today": (local_midnight(today, tz), local_midnight(tomorrow, tz)),
        "7d": (local_midnight(today - timedelta(days=6), tz), local_midnight(tomorrow, tz)),
        "30d": (local_midnight(today - timedelta(days=29), tz), local_midnight(tomorrow, tz)),
        "month": (local_midnight(today.replace(day=1), tz), local_midnight(tomorrow, tz)),
    }


def models(conn: sqlite3.Connection, f: Filters, start: float | None, end: float | None) -> list[dict[str, Any]]:
    where, params = f.where(start, end)
    out = []
    for row in conn.execute(
        f"SELECT u.provider AS provider, u.model AS model, {AGG_SQL}, MAX(u.ts) AS last_ts "
        f"FROM token_usage u WHERE {where} GROUP BY 1, 2 ORDER BY processed_total DESC",
        params,
    ):
        agg = TokenAgg()
        agg.add_row(row)
        out.append(
            {
                "provider": row["provider"],
                "model": row["model"],
                "last_seen": iso(row["last_ts"]),
                "tokens": agg.to_dict(),
            }
        )
    return out


def projects(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    return [
        {"project": r["project_name"], "sessions": r["n"], "last_event_at": iso(r["last"])}
        for r in conn.execute(
            "SELECT project_name, COUNT(*) AS n, MAX(last_event_at) AS last FROM sessions "
            "WHERE project_name IS NOT NULL GROUP BY 1 ORDER BY last DESC"
        )
    ]
