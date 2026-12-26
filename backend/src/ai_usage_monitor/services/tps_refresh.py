"""Materialise per-turn End-to-End TPS rows from canonical facts (inside the ingest transaction).

* Codex: ``task_complete.duration_ms`` is a measured task wall time; TTFT is the turn's first token.
* Claude JSONL: task time is estimated from the prompt line timestamp to the final ``end_turn``
  line timestamp (write times, may include tool and approval waits).

Turns spanning several models are kept as ``model_mixed`` and never split by output share.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable

from ai_usage_monitor.analytics import tps
from ai_usage_monitor.domain.models import Quality, weakest

_METHODS = {"codex": "codex.task_duration", "claude": "claude.turn_timestamps"}


def refresh_turns(conn: sqlite3.Connection, turn_keys: Iterable[str]) -> None:
    keys = list(turn_keys)
    for i in range(0, len(keys), 400):
        _refresh_chunk(conn, keys[i : i + 400])


def _refresh_chunk(conn: sqlite3.Connection, keys: list[str]) -> None:
    marks = ",".join("?" * len(keys))
    usage = {
        r["turn_key"]: r
        for r in conn.execute(
            f"""
            SELECT turn_key,
                   SUM(CASE WHEN status = 'active' THEN output_tokens END) AS out_tokens,
                   SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS n_active,
                   SUM(CASE WHEN status = 'active' AND output_tokens IS NULL THEN 1 ELSE 0 END) AS n_missing,
                   SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS n_pending,
                   SUM(CASE WHEN status = 'active' AND request_key IS NOT NULL THEN 1 ELSE 0 END) AS n_requests,
                   GROUP_CONCAT(DISTINCT CASE WHEN status = 'active' THEN token_quality END) AS qualities,
                   COUNT(DISTINCT CASE WHEN status = 'active' THEN model END) AS n_models,
                   SUM(CASE WHEN status = 'active' AND model IS NULL THEN 1 ELSE 0 END) AS n_null_model,
                   MAX(CASE WHEN status = 'active' THEN model END) AS model,
                   COUNT(DISTINCT CASE WHEN status = 'active' THEN effort END) AS n_efforts,
                   MAX(CASE WHEN status = 'active' THEN effort END) AS effort,
                   COUNT(DISTINCT CASE WHEN status = 'active' THEN speed END) AS n_speeds,
                   MAX(CASE WHEN status = 'active' THEN speed END) AS speed,
                   MAX(ts) AS last_ts
            FROM token_usage WHERE turn_key IN ({marks}) GROUP BY turn_key
            """,
            keys,
        )
    }
    turns = {r["turn_key"]: r for r in conn.execute(f"SELECT * FROM turns WHERE turn_key IN ({marks})", keys)}
    for key in keys:
        u = usage.get(key)
        t = turns.get(key)
        if u is None or not u["n_active"] or t is None:
            conn.execute(
                "DELETE FROM tps_measurements WHERE scope = 'turn' AND subject_key = ? AND metric = 'end_to_end'",
                (key,),
            )
            continue
        provider = t["provider"]
        token_q = weakest(*(Quality(q) for q in (u["qualities"] or "Unavailable").split(",")))
        if u["n_missing"] or u["n_pending"]:
            token_q = weakest(token_q, Quality.PARTIAL)
        output = u["out_tokens"] if not u["n_missing"] else None
        duration, timing_q, reason = _turn_duration(provider, t)
        if reason is not None:
            result = tps.TpsResult(tps.Metric.END_TO_END, None, Quality.UNAVAILABLE, output, None, reason)
        else:
            result = tps.end_to_end(output, duration, token_q, timing_q)
        mixed = u["n_models"] > 1 or (u["n_models"] == 1 and u["n_null_model"] > 0)
        conn.execute(
            """
            INSERT INTO tps_measurements (scope, subject_key, provider, session_key, metric, method, output_tokens,
                seconds, tps, ttft_ms, quality, reason, formula_version, model, model_mixed, effort, speed,
                task_category, request_count, ts)
            VALUES ('turn', ?, ?, ?, 'end_to_end', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(scope, subject_key, metric) DO UPDATE SET
                method = excluded.method, output_tokens = excluded.output_tokens, seconds = excluded.seconds,
                tps = excluded.tps, ttft_ms = excluded.ttft_ms, quality = excluded.quality,
                reason = excluded.reason, formula_version = excluded.formula_version, model = excluded.model,
                model_mixed = excluded.model_mixed, effort = excluded.effort, speed = excluded.speed,
                task_category = excluded.task_category, request_count = excluded.request_count, ts = excluded.ts
            """,
            (
                key,
                provider,
                t["session_key"],
                _METHODS.get(provider, provider),
                result.output_tokens,
                result.seconds,
                result.tps,
                t["ttft_ms"] if provider == "codex" and t["status"] == "completed" else None,
                result.quality.value,
                result.reason,
                tps.FORMULA_VERSION,
                None if mixed else u["model"],
                1 if mixed else 0,
                u["effort"] if u["n_efforts"] == 1 else None,
                u["speed"] if u["n_speeds"] == 1 else None,
                t["task_category"],
                u["n_requests"],
                t["ended_at"] or u["last_ts"],
            ),
        )


def refresh_requests(conn: sqlite3.Connection, request_keys: Iterable[str]) -> None:
    """Request / Generation TPS for requests that carry timing boundaries.

    * Request TPS = output / request duration (request-level effective throughput).
    * Generation TPS = output / (first output -> completion) of the same response; when only TTFT
      and duration are known, ``duration - TTFT`` is used and retries downgrade the quality.
    """
    keys = list(request_keys)
    for i in range(0, len(keys), 400):
        chunk = keys[i : i + 400]
        marks = ",".join("?" * len(chunk))
        rows = conn.execute(
            f"""
            SELECT r.*, u.output_tokens, u.token_quality, u.status AS fact_status, u.model AS fact_model,
                   u.effort AS fact_effort, u.speed AS fact_speed, u.session_key AS fact_session, u.ts AS fact_ts
            FROM requests r
            LEFT JOIN token_usage u ON u.request_key = r.request_key AND u.status = 'active'
            WHERE r.request_key IN ({marks})
            """,
            chunk,
        ).fetchall()
        for r in rows:
            _refresh_request(conn, r)


def _refresh_request(conn: sqlite3.Connection, r: sqlite3.Row) -> None:
    key = r["request_key"]
    if r["fact_status"] is None or r["timing_quality"] == "Unavailable":
        conn.execute("DELETE FROM tps_measurements WHERE scope = 'request' AND subject_key = ?", (key,))
        return
    token_q = Quality(r["token_quality"])
    timing_q = Quality(r["timing_quality"])
    output = r["output_tokens"]
    results: list[tps.TpsResult] = []
    if r["duration_ms"] is not None:
        results.append(tps.request(output, r["duration_ms"], token_q, timing_q))
    if r["generation_ms"] is not None:
        results.append(tps.generation_window(output, r["generation_ms"], token_q, timing_q))
    elif r["duration_ms"] is not None and r["ttft_ms"] is not None:
        attempt = r["attempt"]
        results.append(
            tps.generation(
                output,
                r["duration_ms"],
                r["ttft_ms"],
                token_q,
                timing_q,
                same_attempt=attempt == 1,
                streaming=bool(r["streaming"]),
                includes_retries=bool(r["includes_retries"]) or (attempt is not None and attempt > 1),
            )
        )
    for res in results:
        conn.execute(
            """
            INSERT INTO tps_measurements (scope, subject_key, provider, session_key, metric, method, output_tokens,
                seconds, tps, ttft_ms, quality, reason, formula_version, model, model_mixed, effort, speed,
                task_category, request_count, ts)
            VALUES ('request', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, 1, ?)
            ON CONFLICT(scope, subject_key, metric) DO UPDATE SET
                method = excluded.method, output_tokens = excluded.output_tokens, seconds = excluded.seconds,
                tps = excluded.tps, ttft_ms = excluded.ttft_ms, quality = excluded.quality, reason = excluded.reason,
                formula_version = excluded.formula_version, model = excluded.model, effort = excluded.effort,
                speed = excluded.speed, ts = excluded.ts
            """,
            (
                key,
                r["provider"],
                r["fact_session"],
                res.metric.value,
                r["timing_scope"],
                res.output_tokens,
                res.seconds,
                res.tps,
                r["ttft_ms"],
                res.quality.value,
                res.reason,
                tps.FORMULA_VERSION,
                r["fact_model"],
                r["fact_effort"],
                r["fact_speed"],
                r["ended_at"] or r["fact_ts"],
            ),
        )


def _turn_duration(provider: str, t: sqlite3.Row) -> tuple[int | None, Quality, str | None]:
    status = t["status"]
    if status == "aborted":
        return None, Quality.UNAVAILABLE, "turn_aborted"
    if status == "error":
        return None, Quality.UNAVAILABLE, "turn_error"
    if status == "interrupted":
        return None, Quality.UNAVAILABLE, "turn_interrupted"
    if status != "completed":
        return None, Quality.UNAVAILABLE, "turn_not_completed"
    if provider == "codex":
        if t["duration_ms"] is None:
            return None, Quality.UNAVAILABLE, "duration_unknown"
        return int(t["duration_ms"]), Quality.MEASURED, None
    if t["started_at"] is None or t["ended_at"] is None:
        return None, Quality.UNAVAILABLE, "duration_unknown"
    return round((t["ended_at"] - t["started_at"]) * 1000), Quality.ESTIMATED, None
