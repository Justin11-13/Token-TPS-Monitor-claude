"""SQL persistence primitives. Callers own the surrounding transaction."""

from __future__ import annotations

import json
import sqlite3
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import PureWindowsPath
from typing import Any

from ai_usage_monitor.analytics.tokens import derive
from ai_usage_monitor.domain.models import (
    RateLimitRecord,
    RequestTimingRecord,
    SessionRecord,
    SourceLocation,
    TurnRecord,
    UsageRecord,
)


def epoch(dt: datetime | None) -> float | None:
    return dt.timestamp() if dt is not None else None


def project_name(path: str | None) -> str | None:
    if not path:
        return None
    name = PureWindowsPath(path).name or path
    return name[:120]


# -- sessions / turns ------------------------------------------------------------------


def upsert_session(conn: sqlite3.Connection, rec: SessionRecord) -> None:
    started = epoch(rec.started_at)
    conn.execute(
        """
        INSERT INTO sessions (session_key, provider, root_session_key, parent_session_key, forked_from,
            project_path, project_name, originator, client_version, is_subagent, agent_role,
            started_at, last_event_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(session_key) DO UPDATE SET
            root_session_key   = COALESCE(sessions.root_session_key, excluded.root_session_key),
            parent_session_key = COALESCE(sessions.parent_session_key, excluded.parent_session_key),
            forked_from        = COALESCE(sessions.forked_from, excluded.forked_from),
            project_path       = COALESCE(sessions.project_path, excluded.project_path),
            project_name       = COALESCE(sessions.project_name, excluded.project_name),
            originator         = COALESCE(sessions.originator, excluded.originator),
            client_version     = COALESCE(excluded.client_version, sessions.client_version),
            is_subagent        = MAX(sessions.is_subagent, excluded.is_subagent),
            agent_role         = COALESCE(sessions.agent_role, excluded.agent_role),
            started_at         = MIN(COALESCE(sessions.started_at, excluded.started_at),
                                     COALESCE(excluded.started_at, sessions.started_at)),
            last_event_at      = MAX(COALESCE(sessions.last_event_at, 0), COALESCE(excluded.last_event_at, 0))
        """,
        (
            rec.session_key,
            rec.provider.value,
            rec.root_session_id,
            rec.parent_session_key,
            rec.forked_from,
            rec.project_path,
            project_name(rec.project_path),
            rec.originator,
            rec.client_version,
            1 if rec.is_subagent else 0,
            rec.agent_role,
            started,
            started,
        ),
    )


def ensure_session(conn: sqlite3.Connection, provider: str, session_key: str, ts: float | None) -> None:
    conn.execute(
        """
        INSERT INTO sessions (session_key, provider, started_at, last_event_at) VALUES (?,?,?,?)
        ON CONFLICT(session_key) DO UPDATE SET
            started_at    = MIN(COALESCE(sessions.started_at, excluded.started_at),
                                COALESCE(excluded.started_at, sessions.started_at)),
            last_event_at = MAX(COALESCE(sessions.last_event_at, 0), COALESCE(excluded.last_event_at, 0))
        """,
        (session_key, provider, ts, ts),
    )


def upsert_turn(conn: sqlite3.Connection, rec: TurnRecord) -> None:
    """Merge a partial turn update; ``None`` never overwrites a known value."""
    conn.execute(
        """
        INSERT INTO turns (turn_key, provider, session_key, started_at, ended_at, duration_ms, ttft_ms,
            status, model, effort, timing_source)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(turn_key) DO UPDATE SET
            started_at    = COALESCE(turns.started_at, excluded.started_at),
            ended_at      = CASE WHEN excluded.ended_at IS NULL THEN turns.ended_at
                                 WHEN turns.ended_at IS NULL THEN excluded.ended_at
                                 ELSE MAX(turns.ended_at, excluded.ended_at) END,
            duration_ms   = COALESCE(excluded.duration_ms, turns.duration_ms),
            ttft_ms       = COALESCE(excluded.ttft_ms, turns.ttft_ms),
            status        = CASE WHEN excluded.status IS NULL THEN turns.status
                                 WHEN excluded.status = 'running' AND turns.status IS NOT NULL
                                      THEN turns.status
                                 ELSE excluded.status END,
            model         = COALESCE(turns.model, excluded.model),
            effort        = COALESCE(turns.effort, excluded.effort),
            timing_source = COALESCE(excluded.timing_source, turns.timing_source)
        """,
        (
            rec.turn_key,
            rec.provider.value,
            rec.session_key,
            epoch(rec.started_at),
            epoch(rec.ended_at),
            rec.duration_ms,
            rec.ttft_ms,
            rec.status,
            rec.model,
            rec.effort,
            rec.timing_source,
        ),
    )


# -- usage facts -------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ExistingFact:
    id: int
    rank: tuple[int, ...]
    counts: tuple[int | None, ...]
    status: str


def get_fact(conn: sqlite3.Connection, fact_key: str) -> ExistingFact | None:
    row = conn.execute(
        """SELECT id, revision_rank, input_tokens, cache_read, cache_write, output_tokens,
                  reasoning_tokens, status FROM token_usage WHERE fact_key = ?""",
        (fact_key,),
    ).fetchone()
    if row is None:
        return None
    return ExistingFact(
        id=row["id"],
        rank=tuple(json.loads(row["revision_rank"])),
        counts=(
            row["input_tokens"],
            row["cache_read"],
            row["cache_write"],
            row["output_tokens"],
            row["reasoning_tokens"],
        ),
        status=row["status"],
    )


def counts_of(rec: UsageRecord) -> tuple[int | None, ...]:
    t = rec.tokens
    return (t.input_tokens, t.cache_read, t.cache_write, t.output_tokens, t.reasoning_tokens)


def _usage_values(rec: UsageRecord) -> dict[str, Any]:
    d = derive(rec.provider, rec.tokens)
    t = rec.tokens
    return {
        "fact_key": rec.fact_key,
        "provider": rec.provider.value,
        "request_key": rec.request_key,
        "session_key": rec.session_key,
        "turn_key": rec.turn_key,
        "ts": rec.ts.timestamp(),
        "model": rec.model,
        "effort": rec.effort,
        "speed": rec.speed,
        "input_tokens": t.input_tokens,
        "fresh_input": d.fresh_input,
        "cache_read": t.cache_read,
        "cache_write": t.cache_write,
        "output_tokens": t.output_tokens,
        "reasoning_tokens": t.reasoning_tokens,
        "processed_input": d.processed_input,
        "processed_total": d.processed_total,
        "token_quality": rec.token_quality.value,
        "finality": rec.finality.value,
        "status": rec.status.value,
        "source_kind": rec.source_kind,
        "revision_rank": json.dumps(list(rec.revision_rank)),
        "note": rec.note,
        "updated_at": time.time(),
    }


def insert_fact(conn: sqlite3.Connection, rec: UsageRecord) -> None:
    v = _usage_values(rec)
    cols = ", ".join(v)
    marks = ", ".join(f":{k}" for k in v)
    conn.execute(f"INSERT INTO token_usage ({cols}) VALUES ({marks})", v)


def revise_fact(conn: sqlite3.Connection, rec: UsageRecord) -> None:
    """Replace token values with a strictly better revision. Model/turn are only filled in."""
    v = _usage_values(rec)
    conn.execute(
        """
        UPDATE token_usage SET
            input_tokens = :input_tokens, fresh_input = :fresh_input, cache_read = :cache_read,
            cache_write = :cache_write, output_tokens = :output_tokens, reasoning_tokens = :reasoning_tokens,
            processed_input = :processed_input, processed_total = :processed_total,
            token_quality = :token_quality, finality = :finality, revision_rank = :revision_rank,
            note = :note, updated_at = :updated_at, revision = revision + 1,
            model = COALESCE(model, :model), effort = COALESCE(effort, :effort), speed = COALESCE(speed, :speed),
            turn_key = COALESCE(turn_key, :turn_key),
            status = CASE WHEN status IN ('shadow', 'pending') THEN :status ELSE status END
        WHERE fact_key = :fact_key
        """,
        v,
    )


def upsert_request(conn: sqlite3.Connection, rec: UsageRecord, identity: str) -> None:
    if rec.request_key is None:
        return
    ts = rec.ts.timestamp()
    conn.execute(
        """
        INSERT INTO requests (request_key, provider, identity, source_request_id, session_key, turn_key,
            model, effort, speed, started_at, ended_at, timing_scope, timing_quality, status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(request_key) DO UPDATE SET
            model = COALESCE(requests.model, excluded.model),
            effort = COALESCE(requests.effort, excluded.effort),
            speed = COALESCE(requests.speed, excluded.speed),
            turn_key = COALESCE(requests.turn_key, excluded.turn_key),
            source_request_id = COALESCE(requests.source_request_id, excluded.source_request_id)
        """,
        (
            rec.request_key,
            rec.provider.value,
            identity,
            rec.source_request_id,
            rec.session_key,
            rec.turn_key,
            rec.model,
            rec.effort,
            rec.speed,
            None,
            ts,
            "unavailable",
            "Unavailable",
            "completed" if rec.finality.value == "final" else "provisional",
        ),
    )


_QUALITY_RANK = {"Unavailable": 0, "Partial": 1, "Estimated": 2, "Measured": 3}


def find_request_by_source_id(conn: sqlite3.Connection, provider: str, source_request_id: str) -> str | None:
    row = conn.execute(
        "SELECT request_key FROM requests WHERE provider = ? AND source_request_id = ? ORDER BY request_key LIMIT 1",
        (provider, source_request_id),
    ).fetchone()
    return str(row[0]) if row else None


def apply_request_timing(conn: sqlite3.Connection, request_key: str, rec: RequestTimingRecord) -> bool:
    """Attach timing to a request. A weaker source never replaces a stronger one; equal strength
    refreshes. Returns whether the row changed."""
    row = conn.execute("SELECT timing_quality FROM requests WHERE request_key = ?", (request_key,)).fetchone()
    if row is None:
        return False
    if _QUALITY_RANK[rec.timing_quality.value] < _QUALITY_RANK.get(row["timing_quality"], 0):
        return False
    cur = conn.execute(
        """
        UPDATE requests SET started_at = ?, first_output_at = ?, ended_at = COALESCE(?, ended_at), ttft_ms = ?,
            duration_ms = ?, generation_ms = ?, attempt = ?, success = ?, streaming = ?, includes_retries = ?,
            timing_scope = ?, timing_quality = ?
        WHERE request_key = ?
        """,
        (
            epoch(rec.started_at),
            epoch(rec.first_output_at),
            epoch(rec.ended_at),
            rec.ttft_ms,
            rec.duration_ms,
            rec.generation_ms,
            rec.attempt,
            None if rec.success is None else int(rec.success),
            None if rec.streaming is None else int(rec.streaming),
            None if rec.includes_retries is None else int(rec.includes_retries),
            rec.source,
            rec.timing_quality.value,
            request_key,
        ),
    )
    return cur.rowcount > 0


def insert_source_event(
    conn: sqlite3.Connection,
    file_id: int,
    loc: SourceLocation,
    provider: str,
    source_type: str,
    event_ts: float | None,
    dedup_key: str,
    adapter_version: str,
) -> int:
    row = conn.execute(
        """
        INSERT INTO source_events (file_id, byte_offset, line_no, provider, source_type, event_ts, dedup_key,
            adapter_version)
        VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(file_id, byte_offset) DO UPDATE SET
            line_no = excluded.line_no, source_type = excluded.source_type, event_ts = excluded.event_ts,
            dedup_key = excluded.dedup_key, adapter_version = excluded.adapter_version
        RETURNING id
        """,
        (file_id, loc.byte_offset, loc.line_no, provider, source_type, event_ts, dedup_key, adapter_version),
    ).fetchone()
    return int(row[0])


def link_source(
    conn: sqlite3.Connection, fact_key: str, source_event_id: int, method: str, accepted: bool, reason: str | None
) -> None:
    conn.execute(
        """
        INSERT INTO request_sources (fact_key, source_event_id, method, accepted, reason) VALUES (?,?,?,?,?)
        ON CONFLICT(fact_key, source_event_id) DO UPDATE SET
            method = excluded.method, accepted = excluded.accepted, reason = excluded.reason
        """,
        (fact_key, source_event_id, method, 1 if accepted else 0, reason),
    )


# -- rate limits -------------------------------------------------------------------------


def upsert_rate_limit(conn: sqlite3.Connection, rec: RateLimitRecord, *, store_snapshot: bool) -> None:
    observed = rec.observed_at.timestamp()
    resets = epoch(rec.resets_at)
    window = rec.window_minutes if rec.window_minutes is not None else -1
    conn.execute(
        """
        INSERT INTO rate_limit_current (provider, limit_id, scope, window_minutes, used_percent, resets_at,
            status, plan_type, observed_at, source)
        VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(provider, limit_id, scope, window_minutes) DO UPDATE SET
            used_percent = excluded.used_percent, resets_at = excluded.resets_at, status = excluded.status,
            plan_type = excluded.plan_type, observed_at = excluded.observed_at, source = excluded.source
        WHERE excluded.observed_at >= rate_limit_current.observed_at
        """,
        (
            rec.provider.value,
            rec.limit_id,
            rec.scope,
            window,
            rec.used_percent,
            resets,
            rec.status,
            rec.plan_type,
            observed,
            rec.source,
        ),
    )
    if store_snapshot:
        conn.execute(
            """
            INSERT OR IGNORE INTO rate_limit_snapshots (provider, limit_id, scope, window_minutes, used_percent,
                resets_at, status, plan_type, observed_at, source)
            VALUES (?,?,?,?,?,?,?,?,?,?)
            """,
            (
                rec.provider.value,
                rec.limit_id,
                rec.scope,
                window,
                rec.used_percent,
                resets,
                rec.status,
                rec.plan_type,
                observed,
                rec.source,
            ),
        )


# -- errors / meta -----------------------------------------------------------------------


def record_error(conn: sqlite3.Connection, source: str, category: str, location: str) -> None:
    now = time.time()
    conn.execute(
        """
        INSERT INTO collector_errors (source, category, location, count, first_at, last_at)
        VALUES (?,?,?,1,?,?)
        ON CONFLICT(source, category, location) DO UPDATE SET count = count + 1, last_at = excluded.last_at
        """,
        (source, category, location, now, now),
    )


def bump_revision(conn: sqlite3.Connection) -> int:
    row = conn.execute(
        """
        INSERT INTO meta (key, value) VALUES ('revision', '1')
        ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(meta.value AS INTEGER) + 1 AS TEXT)
        RETURNING value
        """
    ).fetchone()
    return int(row[0])


def current_revision(conn: sqlite3.Connection) -> int:
    row = conn.execute("SELECT value FROM meta WHERE key = 'revision'").fetchone()
    return int(row[0]) if row else 0
