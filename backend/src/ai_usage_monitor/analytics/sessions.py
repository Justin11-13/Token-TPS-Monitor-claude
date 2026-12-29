"""Session / turn / request drill-down with stable ordering and pagination.

A parent session's totals contain only its own requests; subagent usage is reported separately
so project totals never add a parent summary on top of child requests.
"""

from __future__ import annotations

import sqlite3
from typing import Any

from ai_usage_monitor.analytics.timebuckets import iso
from ai_usage_monitor.analytics.usage import AGG_SQL, PROVIDERS, UNKNOWN_MODEL, TokenAgg

SORTS = {
    "recent": "COALESCE(s.last_event_at, 0) DESC, s.session_key ASC",
    "tokens": "COALESCE(a.processed_total, 0) DESC, s.session_key ASC",
    "output": "COALESCE(a.output_tokens, 0) DESC, s.session_key ASC",
}


def _agg(row: sqlite3.Row | None) -> dict[str, Any]:
    agg = TokenAgg()
    if row is not None and row["facts"] is not None:
        agg.add_row(row)
    return agg.to_dict()


def list_sessions(
    conn: sqlite3.Connection,
    *,
    provider: str = "all",
    project: str | None = None,
    model: str | None = None,
    include_subagents: bool = True,
    sort: str = "recent",
    page: int = 1,
    page_size: int = 50,
) -> dict[str, Any]:
    if sort not in SORTS:
        raise ValueError("unknown sort")
    clauses = ["1 = 1"]
    params: list[Any] = []
    if provider in PROVIDERS:
        clauses.append("s.provider = ?")
        params.append(provider)
    if project:
        clauses.append("s.project_name = ?")
        params.append(project)
    if not include_subagents:
        clauses.append("s.is_subagent = 0")
    has_model = (
        "EXISTS (SELECT 1 FROM token_usage m WHERE m.session_key = s.session_key AND m.status = 'active' AND {})"
    )
    if model == UNKNOWN_MODEL:
        clauses.append(has_model.format("m.model IS NULL"))
    elif model:
        clauses.append(has_model.format("m.model = ?"))
        params.append(model)
    where = " AND ".join(clauses)
    total = conn.execute(f"SELECT COUNT(*) FROM sessions s WHERE {where}", params).fetchone()[0]
    # Recent pagination can choose its sessions first; token/output sorting still needs all aggregates.
    selected = f"SELECT s.* FROM sessions s WHERE {where}"
    selected_params = params
    aggregate_scope = ""
    if sort == "recent":
        selected += f" ORDER BY {SORTS[sort]} LIMIT ? OFFSET ?"
        selected_params = [*params, page_size, (page - 1) * page_size]
        aggregate_scope = " AND u.session_key IN (SELECT session_key FROM selected)"
    rows = conn.execute(
        f"""
        WITH selected AS ({selected}), a AS (
            SELECT u.session_key, {AGG_SQL}, GROUP_CONCAT(DISTINCT u.model) AS models
            FROM token_usage u WHERE u.status = 'active' {aggregate_scope} GROUP BY u.session_key
        ),
        kids AS (
            SELECT c.parent_session_key AS parent, COUNT(*) AS n FROM sessions c
            WHERE c.parent_session_key IS NOT NULL GROUP BY 1
        )
        SELECT s.*, a.*, s.session_key AS session_key, kids.n AS children,
               (SELECT COUNT(*) FROM turns t WHERE t.session_key = s.session_key) AS turn_count,
               (SELECT COUNT(*) FROM token_usage p WHERE p.session_key = s.session_key AND p.status = 'pending')
                   AS pending_facts
        FROM selected s
        LEFT JOIN a ON a.session_key = s.session_key
        LEFT JOIN kids ON kids.parent = s.session_key
        ORDER BY {SORTS[sort]}
        LIMIT ? OFFSET ?
        """,
        [*selected_params, page_size, 0 if sort == "recent" else (page - 1) * page_size],
    ).fetchall()
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "sort": sort,
        "items": [_session_summary(r) for r in rows],
    }


def _session_summary(r: sqlite3.Row) -> dict[str, Any]:
    return {
        "session_key": r["session_key"],
        "provider": r["provider"],
        "project_name": r["project_name"],
        "originator": r["originator"],
        "client_version": r["client_version"],
        "is_subagent": bool(r["is_subagent"]),
        "agent_role": r["agent_role"],
        "parent_session_key": r["parent_session_key"],
        "forked_from": r["forked_from"],
        "started_at": iso(r["started_at"]),
        "last_event_at": iso(r["last_event_at"]),
        "models": sorted(m for m in (r["models"] or "").split(",") if m),
        "turns": r["turn_count"],
        "children": r["children"] or 0,
        "pending_facts": r["pending_facts"],
        "tokens": _agg(r),
    }


def session_detail(conn: sqlite3.Connection, session_key: str, turn_limit: int = 300) -> dict[str, Any] | None:
    s = conn.execute("SELECT * FROM sessions WHERE session_key = ?", (session_key,)).fetchone()
    if s is None:
        return None
    own = conn.execute(
        f"SELECT {AGG_SQL} FROM token_usage u WHERE u.status = 'active' AND u.session_key = ?", (session_key,)
    ).fetchone()
    children = []
    for c in conn.execute(
        f"""
        SELECT c.session_key, c.agent_role, c.started_at, c.last_event_at, {AGG_SQL}
        FROM sessions c LEFT JOIN token_usage u ON u.session_key = c.session_key AND u.status = 'active'
        WHERE c.parent_session_key = ? GROUP BY c.session_key ORDER BY c.started_at
        """,
        (session_key,),
    ):
        children.append(
            {
                "session_key": c["session_key"],
                "agent_role": c["agent_role"],
                "started_at": iso(c["started_at"]),
                "last_event_at": iso(c["last_event_at"]),
                "tokens": _agg(c),
            }
        )
    by_model = []
    for m in conn.execute(
        f"""SELECT u.model AS model, u.effort AS effort, u.speed AS speed, {AGG_SQL} FROM token_usage u
            WHERE u.status = 'active' AND u.session_key = ? GROUP BY 1, 2, 3 ORDER BY processed_total DESC""",
        (session_key,),
    ):
        by_model.append({"model": m["model"], "effort": m["effort"], "speed": m["speed"], "tokens": _agg(m)})
    turns = []
    for t in conn.execute(
        f"""
        SELECT t.*, x.tps, x.quality AS tps_quality, x.reason AS tps_reason, x.method AS tps_method,
               x.seconds AS tps_seconds, x.model_mixed, {AGG_SQL}, GROUP_CONCAT(DISTINCT u.model) AS models
        FROM turns t
        LEFT JOIN token_usage u ON u.turn_key = t.turn_key AND u.status = 'active'
        LEFT JOIN tps_measurements x ON x.scope = 'turn' AND x.subject_key = t.turn_key AND x.metric = 'end_to_end'
        WHERE t.session_key = ?
        GROUP BY t.turn_key
        ORDER BY COALESCE(t.started_at, t.ended_at, 0) DESC, t.turn_key
        LIMIT ?
        """,
        (session_key, turn_limit),
    ):
        turns.append(
            {
                "turn_key": t["turn_key"],
                "started_at": iso(t["started_at"]),
                "ended_at": iso(t["ended_at"]),
                "duration_ms": t["duration_ms"],
                "ttft_ms": t["ttft_ms"],
                "status": t["status"],
                "model": t["model"],
                "models": sorted(m for m in (t["models"] or "").split(",") if m),
                "effort": t["effort"],
                "timing_source": t["timing_source"],
                "tokens": _agg(t),
                "tps": {
                    "value": t["tps"],
                    "quality": t["tps_quality"] or "Unavailable",
                    "reason": t["tps_reason"],
                    "method": t["tps_method"],
                    "seconds": t["tps_seconds"],
                    "mixed_models": bool(t["model_mixed"]),
                },
            }
        )
    parent = None
    if s["parent_session_key"]:
        p = conn.execute(
            "SELECT session_key, project_name FROM sessions WHERE session_key = ?", (s["parent_session_key"],)
        ).fetchone()
        parent = {"session_key": s["parent_session_key"], "known": p is not None}
    return {
        "session": {
            "session_key": s["session_key"],
            "provider": s["provider"],
            "project_name": s["project_name"],
            "originator": s["originator"],
            "client_version": s["client_version"],
            "is_subagent": bool(s["is_subagent"]),
            "agent_role": s["agent_role"],
            "forked_from": s["forked_from"],
            "coverage": s["coverage"],
            "started_at": iso(s["started_at"]),
            "last_event_at": iso(s["last_event_at"]),
        },
        "parent": parent,
        "tokens": _agg(own),
        "children": children,
        "by_model": by_model,
        "turns": turns,
        "pending": [
            {"fact_key": p["fact_key"], "ts": iso(p["ts"]), "output": p["output_tokens"], "note": p["note"]}
            for p in conn.execute(
                "SELECT fact_key, ts, output_tokens, note FROM token_usage "
                "WHERE session_key = ? AND status = 'pending' ORDER BY ts",
                (session_key,),
            )
        ],
    }


def turn_requests(conn: sqlite3.Connection, turn_key: str, limit: int = 500) -> list[dict[str, Any]]:
    return [
        {
            "request_start": iso(r["request_start"]),
            "first_output": iso(r["first_output"]),
            "timing_quality": r["timing_quality"],
            "attempt": r["attempt"],
            "includes_retries": r["includes_retries"],
            "fact_key": r["fact_key"],
            "request_key": r["request_key"],
            "ts": iso(r["ts"]),
            "model": r["model"],
            "effort": r["effort"],
            "speed": r["speed"],
            "input": r["input_tokens"],
            "fresh_input": r["fresh_input"],
            "cache_read": r["cache_read"],
            "cache_write": r["cache_write"],
            "output": r["output_tokens"],
            "reasoning": r["reasoning_tokens"],
            "processed_total": r["processed_total"],
            "quality": r["token_quality"],
            "finality": r["finality"],
            "status": r["status"],
            "source_kind": r["source_kind"],
            "note": r["note"],
        }
        for r in conn.execute(
            """SELECT u.*, r.started_at AS request_start, r.first_output_at AS first_output,
                      r.timing_quality, r.attempt, r.includes_retries
               FROM token_usage u LEFT JOIN requests r ON r.request_key=u.request_key
               WHERE u.turn_key = ? ORDER BY u.ts, u.id LIMIT ?""", (turn_key, limit)
        )
    ]
