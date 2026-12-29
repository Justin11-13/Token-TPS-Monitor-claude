"""Model benchmark over per-turn/per-request TPS rows.

Samples are only compared within the same metric and method; quality composition, sample size,
exclusions and the low-sample threshold are always reported. This is an observational comparison
of mixed real tasks, not a strict performance ranking.
"""

from __future__ import annotations

import sqlite3
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from ai_usage_monitor.analytics.stats import mean, quantile
from ai_usage_monitor.analytics.tokens import cache_hit_rate
from ai_usage_monitor.analytics.tps import MIN_GENERATION_SECONDS
from ai_usage_monitor.analytics.usage import PROVIDERS, UNKNOWN_MODEL, Filters
from ai_usage_monitor.repositories.speed_samples import ANSWER_ONLY, PROFILE, SPEED_SOURCE

GROUPINGS = {
    "model": ("provider", "model", "model_mixed", "method"),
    "model_effort": ("provider", "model", "model_mixed", "method", "effort"),
    "model_effort_speed": ("provider", "model", "model_mixed", "method", "effort", "speed"),
}

METRIC_AVAILABILITY = {
    "codex": {
        "end_to_end": ("Measured", "task_complete.duration_ms (task wall time, includes tools)"),
        "request": ("Estimated", "previous tool/user boundary -> usage record of the response (item ms timestamps)"),
        "generation": ("Estimated", "first streamed reasoning/message item -> usage record of the same response"),
        "ttft": ("Estimated", "per response: request boundary -> first streamed item; turn-level value is measured"),
    },
    "claude": {
        "end_to_end": ("Estimated", "prompt -> end_turn line timestamps (includes tools and approvals)"),
        "request": ("Unavailable", "session JSONL has no request timing; only Speed Test runs provide it"),
        "generation": ("Unavailable", "session JSONL has no first-token timing; only Speed Test runs provide it"),
        "ttft": ("Unavailable", "session JSONL has no first-token timing"),
    },
}

# Speed Test runs time the stream themselves, so they give request-level samples even where the CLI's own
# logs have none. One fixed prompt is not the same as real work: they are always a method of their own.
# metric -> (tokens per second, quality, milliseconds)
SPEED_TEST_COLUMNS = {
    "generation": ("generation_tps", "generation_quality", "generation_ms"),
    "request": ("end_to_end_tps", "iif(end_to_end_tps IS NULL, 'Unavailable', 'Measured')", "total_ms"),
}


@dataclass(slots=True)
class _Group:
    key: dict[str, Any]
    tps: list[float] = field(default_factory=list)
    ttft: list[float] = field(default_factory=list)
    seconds: list[float] = field(default_factory=list)
    outputs: list[float] = field(default_factory=list)
    output: int = 0
    seconds_total: float = 0.0
    requests: int = 0
    quality: Counter[str] = field(default_factory=Counter)
    excluded: Counter[str] = field(default_factory=Counter)


def benchmark(
    conn: sqlite3.Connection,
    f: Filters,
    start: float | None,
    end: float | None,
    *,
    metric: str = "end_to_end",
    qualities: tuple[str, ...] = ("Measured", "Estimated"),
    grouping: str = "model_effort_speed",
    min_samples: int = 20,
    own_dirs: Sequence[str] = (),
) -> dict[str, Any]:
    """``own_dirs``: working directories of this application's tests. Their sessions are not real tasks."""
    if grouping not in GROUPINGS:
        raise ValueError("unknown grouping")
    cols = GROUPINGS[grouping]
    clauses = ["t.metric = ?"]
    params: list[Any] = [metric]
    if start is not None:
        clauses.append("t.ts >= ?")
        params.append(start)
    if end is not None:
        clauses.append("t.ts < ?")
        params.append(end)
    if f.provider in PROVIDERS:
        clauses.append("t.provider = ?")
        params.append(f.provider)
    if f.model == UNKNOWN_MODEL:
        clauses.append("t.model IS NULL")
    elif f.model:
        clauses.append("t.model = ?")
        params.append(f.model)
    if f.project:
        clauses.append("t.session_key IN (SELECT session_key FROM sessions WHERE project_name = ?)")
        params.append(f.project)
    if own_dirs:
        path = "lower(replace(replace(project_path, '/', '\\'), '\\\\?\\', ''))"
        clauses.append(
            "t.session_key NOT IN (SELECT session_key FROM sessions WHERE project_path IS NOT NULL"
            f" AND {path} IN ({', '.join('?' * len(own_dirs))}))"
        )
        params.extend(d.replace("/", "\\").lower() for d in own_dirs)
    fields = (*cols, "tps", "quality", "reason", "output_tokens", "seconds", "ttft_ms", "request_count")
    rows = conn.execute(
        f"SELECT {', '.join(fields)} FROM tps_measurements t WHERE {' AND '.join(clauses)}",
        params,
    ).fetchall()
    rows += _speed_test_rows(conn, f, start, end, metric)
    groups: dict[tuple[Any, ...], _Group] = {}
    for r in rows:
        gk = tuple(r[c] for c in cols)
        g = groups.get(gk)
        if g is None:
            g = groups[gk] = _Group(key={c: r[c] for c in cols})
        if r["tps"] is None:
            g.excluded[r["reason"] or "unavailable"] += 1
            continue
        if metric == "generation" and r["seconds"] is not None and r["seconds"] < MIN_GENERATION_SECONDS:
            g.excluded["window_too_short"] += 1
            continue
        if r["quality"] not in qualities:
            g.excluded[f"quality_{r['quality']}"] += 1
            continue
        g.tps.append(r["tps"])
        g.quality[r["quality"]] += 1
        g.output += r["output_tokens"] or 0
        if r["output_tokens"] is not None:
            g.outputs.append(r["output_tokens"])
        if r["seconds"] is not None:
            g.seconds.append(r["seconds"])
            g.seconds_total += r["seconds"]
        if r["ttft_ms"] is not None:
            g.ttft.append(r["ttft_ms"])
        g.requests += r["request_count"] or 0
    cache = _cache_rates(conn, f, start, end)
    out_groups = []
    for g in groups.values():
        n = len(g.tps)
        provider = g.key["provider"]
        model = g.key.get("model")
        out_groups.append(
            {
                **{k: (bool(v) if k == "model_mixed" else v) for k, v in g.key.items()},
                "samples": n,
                "excluded": dict(g.excluded),
                "quality": dict(g.quality),
                "tps": {
                    "avg": mean(g.tps),
                    "median": quantile(g.tps, 0.5),
                    "p90": quantile(g.tps, 0.9),
                    "weighted": (g.output / g.seconds_total) if g.seconds_total > 0 else None,
                },
                "ttft_ms": {"avg": mean(g.ttft), "median": quantile(g.ttft, 0.5), "samples": len(g.ttft)},
                "avg_duration_s": mean(g.seconds),
                "output_tokens": g.output,
                # Typical sample size (per turn / request) for the size-vs-speed comparison chart.
                "output_tokens_median": quantile(g.outputs, 0.5),
                "requests": g.requests,
                "cache_hit_rate": None if g.key.get("model_mixed") else cache.get((provider, model)),
                "low_sample": n < min_samples,
            }
        )
    out_groups.sort(key=_rank)
    return {
        "metric": metric,
        "grouping": grouping,
        "qualities": list(qualities),
        "min_samples": min_samples,
        "quantile_method": "type7_linear",
        "groups": out_groups,
        "availability": {
            p: {k: {"quality": q, "note": n} for k, (q, n) in v.items()} for p, v in METRIC_AVAILABILITY.items()
        },
        "caveat": "Observed real tasks of mixed size and kind; compare only same method and similar tasks.",
    }


def _speed_test_rows(
    conn: sqlite3.Connection, f: Filters, start: float | None, end: float | None, metric: str
) -> list[sqlite3.Row]:
    """Completed Speed Tests in the shape of ``tps_measurements`` rows."""
    if metric not in SPEED_TEST_COLUMNS or f.project:  # a speed test belongs to no project
        return []
    tps, quality, ms = SPEED_TEST_COLUMNS[metric]
    if metric == "generation":
        tps = f"CASE WHEN {ANSWER_ONLY} THEN NULL ELSE generation_tps END"
    clauses = ["status = 'done'"]
    params: list[float | str] = []
    for clause, value in (("started_at >= ?", start), ("started_at < ?", end)):
        if value is not None:
            clauses.append(clause)
            params.append(value)
    if f.provider in PROVIDERS:
        clauses.append("provider = ?")
        params.append(f.provider)
    if f.model == UNKNOWN_MODEL:
        clauses.append("model IS NULL")
    elif f.model:
        clauses.append("model = ?")
        params.append(f.model)
    return conn.execute(
        "SELECT provider, model, 0 AS model_mixed, provider || "
        f"CASE WHEN {PROFILE} = 'quick' THEN '.quick.speedtest' ELSE '.speedtest' END AS method, effort, NULL AS speed,"
        f" {tps} AS tps, {quality} AS quality, NULL AS reason, output_tokens, {ms} / 1000.0 AS seconds, ttft_ms,"
        f" 1 AS request_count FROM {SPEED_SOURCE} WHERE {' AND '.join(clauses)}",
        params,
    ).fetchall()


def _rank(group: dict[str, Any]) -> tuple[bool, float]:
    median = group["tps"]["median"]
    return group["samples"] == 0, -(median or 0.0)


def _cache_rates(
    conn: sqlite3.Connection, f: Filters, start: float | None, end: float | None
) -> dict[tuple[str, str | None], float | None]:
    where, params = f.where(start, end)
    out: dict[tuple[str, str | None], float | None] = {}
    for r in conn.execute(
        "SELECT u.provider AS p, u.model AS m,"
        " SUM(CASE WHEN u.cache_read IS NOT NULL AND u.processed_input IS NOT NULL THEN u.cache_read END) AS num,"
        " SUM(CASE WHEN u.cache_read IS NOT NULL AND u.processed_input IS NOT NULL THEN u.processed_input END) AS den"
        f" FROM token_usage u WHERE {where} GROUP BY 1, 2",
        params,
    ):
        out[(r["p"], r["m"])] = cache_hit_rate(r["num"], r["den"])
    return out
