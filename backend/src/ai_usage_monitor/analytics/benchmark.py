"""Model benchmark over per-turn/per-request TPS rows.

Samples are only compared within the same metric and method; quality composition, sample size,
exclusions and the low-sample threshold are always reported. This is an observational comparison
of mixed real tasks, not a strict performance ranking.
"""

from __future__ import annotations

import sqlite3
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

from ai_usage_monitor.analytics.stats import mean, quantile
from ai_usage_monitor.analytics.tokens import cache_hit_rate
from ai_usage_monitor.analytics.tps import MIN_GENERATION_SECONDS
from ai_usage_monitor.analytics.usage import PROVIDERS, UNKNOWN_MODEL, Filters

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
        "request": ("Unavailable", "requires the optional local OpenTelemetry collector (off by default)"),
        "generation": ("Unavailable", "requires OpenTelemetry traces with TTFT (off by default)"),
        "ttft": ("Unavailable", "session JSONL has no first-token timing"),
    },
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
) -> dict[str, Any]:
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
    fields = (*cols, "tps", "quality", "reason", "output_tokens", "seconds", "ttft_ms", "request_count")
    rows = conn.execute(
        f"SELECT {', '.join(fields)} FROM tps_measurements t WHERE {' AND '.join(clauses)}",
        params,
    )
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
