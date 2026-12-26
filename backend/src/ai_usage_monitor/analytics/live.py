"""Live monitor: observable activity only.

Local logs contain no per-token stream, so there is no instantaneous output TPS. The live view
shows collection state, recently observed usage and the speed of recently completed turns.
"""

from __future__ import annotations

import sqlite3
from typing import Any

from ai_usage_monitor.analytics.timebuckets import iso
from ai_usage_monitor.analytics.usage import PROVIDERS

REALTIME_NOTE = (
    "Real-time output TPS is unavailable: Codex and Claude local logs only record completed responses, "
    "not incremental token events. Speeds shown are from completed turns."
)


def live(conn: sqlite3.Connection, now: float, *, window_minutes: int = 15, provider: str = "all") -> dict[str, Any]:
    pclause, pparams = ("AND s.provider = ?", [provider]) if provider in PROVIDERS else ("", [])
    since = now - window_minutes * 60
    active = []
    for s in conn.execute(
        f"""
        SELECT s.session_key, s.provider, s.project_name, s.is_subagent, s.agent_role, s.last_event_at,
               (SELECT u.model FROM token_usage u WHERE u.session_key = s.session_key AND u.status = 'active'
                ORDER BY u.ts DESC LIMIT 1) AS last_model,
               (SELECT SUM(u.output_tokens) FROM token_usage u WHERE u.session_key = s.session_key
                AND u.status = 'active' AND u.ts >= ?) AS recent_output,
               (SELECT COUNT(*) FROM token_usage u WHERE u.session_key = s.session_key
                AND u.status = 'active' AND u.ts >= ?) AS recent_requests
        FROM sessions s WHERE s.last_event_at >= ? {pclause}
        ORDER BY s.last_event_at DESC LIMIT 50
        """,
        [since, since, since, *pparams],
    ):
        turn = conn.execute(
            "SELECT turn_key, started_at, model, effort FROM turns WHERE session_key = ? AND status = 'running' "
            "AND started_at >= ? ORDER BY started_at DESC LIMIT 1",
            (s["session_key"], now - 6 * 3600),
        ).fetchone()
        active.append(
            {
                "session_key": s["session_key"],
                "provider": s["provider"],
                "project_name": s["project_name"],
                "is_subagent": bool(s["is_subagent"]),
                "agent_role": s["agent_role"],
                "last_event_at": iso(s["last_event_at"]),
                "last_model": s["last_model"],
                "recent_output": s["recent_output"],
                "recent_requests": s["recent_requests"],
                "running_turn": None
                if turn is None
                else {
                    "turn_key": turn["turn_key"],
                    "started_at": iso(turn["started_at"]),
                    "elapsed_s": max(0.0, now - turn["started_at"]),
                    "model": turn["model"],
                    "effort": turn["effort"],
                },
            }
        )
    uclause, uparams = ("AND u.provider = ?", [provider]) if provider in PROVIDERS else ("", [])
    recent = [
        {
            "ts": iso(r["ts"]),
            "provider": r["provider"],
            "model": r["model"],
            "effort": r["effort"],
            "speed": r["speed"],
            "output": r["output_tokens"],
            "processed_total": r["processed_total"],
            "cache_read": r["cache_read"],
            "reasoning": r["reasoning_tokens"],
            "quality": r["token_quality"],
            "finality": r["finality"],
            "session_key": r["session_key"],
            "project_name": r["project_name"],
            "is_subagent": bool(r["is_subagent"]),
        }
        for r in conn.execute(
            f"""SELECT u.*, s.project_name, s.is_subagent FROM token_usage u
                LEFT JOIN sessions s ON s.session_key = u.session_key
                WHERE u.status = 'active' {uclause} ORDER BY u.ts DESC LIMIT 40""",
            uparams,
        )
    ]
    tclause, tparams = ("AND t.provider = ?", [provider]) if provider in PROVIDERS else ("", [])
    turns = [
        {
            "turn_key": t["subject_key"],
            "provider": t["provider"],
            "model": t["model"],
            "model_mixed": bool(t["model_mixed"]),
            "effort": t["effort"],
            "tps": t["tps"],
            "quality": t["quality"],
            "method": t["method"],
            "output": t["output_tokens"],
            "seconds": t["seconds"],
            "ttft_ms": t["ttft_ms"],
            "ended_at": iso(t["ts"]),
            "session_key": t["session_key"],
        }
        for t in conn.execute(
            f"""SELECT * FROM tps_measurements t WHERE t.metric = 'end_to_end' AND t.tps IS NOT NULL {tclause}
                ORDER BY t.ts DESC LIMIT 20""",
            tparams,
        )
    ]
    # Observed output per minute for the last hour (completed responses; not a token stream).
    bins: dict[str, dict[int, int]] = {"codex": {}, "claude": {}}
    for r in conn.execute(
        f"""SELECT u.provider AS p, CAST((u.ts - ?) / 60 AS INTEGER) AS m, SUM(u.output_tokens) AS out
            FROM token_usage u WHERE u.status = 'active' AND u.ts >= ? AND u.ts < ? {uclause} GROUP BY 1, 2""",
        [now - 3600, now - 3600, now + 60, *uparams],
    ):
        bins.setdefault(r["p"], {})[r["m"]] = r["out"] or 0
    minutes = [
        {
            "t": iso(now - 3600 + i * 60),
            **{p: bins.get(p, {}).get(i, 0) for p in PROVIDERS},
        }
        for i in range(60)
    ]
    return {
        "now": iso(now),
        "window_minutes": window_minutes,
        "active_sessions": active,
        "recent_requests": recent,
        "recent_turns": turns,
        "output_per_minute": minutes,
        "realtime_tps": {"status": "Unavailable", "note": REALTIME_NOTE},
    }
