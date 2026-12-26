"""Redacted diagnostics: data sources, adapter capabilities backed by stored evidence, coverage."""

from __future__ import annotations

import os
import sqlite3
from typing import Any

from ai_usage_monitor.adapters.claude import ADAPTER_VERSION as CLAUDE_ADAPTER
from ai_usage_monitor.adapters.codex import ADAPTER_VERSION as CODEX_ADAPTER
from ai_usage_monitor.analytics.timebuckets import iso
from ai_usage_monitor.repositories.db import SCHEMA_VERSION

COVERAGE = [
    {
        "surface": "Codex Desktop / CLI (this PC)",
        "provider": "codex",
        "status": "covered",
        "note": "Local rollout JSONL under the Codex home directory.",
    },
    {
        "surface": "Claude Code CLI / Claude Desktop Code (this PC)",
        "provider": "claude",
        "status": "covered",
        "note": "Local session JSONL under ~/.claude/projects, including discoverable subagents.",
    },
    {
        "surface": "Claude Chat (claude.ai / desktop chat)",
        "provider": "claude",
        "status": "not_covered",
        "note": "No supported local usage record; not counted and not shown as zero.",
    },
    {
        "surface": "Claude Cowork / Cloud / Remote sessions",
        "provider": "claude",
        "status": "not_covered",
        "note": "Runs elsewhere without local usage records.",
    },
    {
        "surface": "Codex cloud tasks / other devices",
        "provider": "codex",
        "status": "not_covered",
        "note": "No local rollout on this PC.",
    },
]


def _count(conn: sqlite3.Connection, sql: str, params: tuple[Any, ...] = ()) -> int:
    return int(conn.execute(sql, params).fetchone()[0] or 0)


def capabilities(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    tur = _count(conn, "SELECT COUNT(*) FROM token_usage WHERE source_kind = 'codex.token_usage_record'")
    tc_active = _count(
        conn, "SELECT COUNT(*) FROM token_usage WHERE source_kind = 'codex.token_count' AND status = 'active'"
    )
    tc_pending = _count(
        conn, "SELECT COUNT(*) FROM token_usage WHERE source_kind = 'codex.token_count' AND status = 'pending'"
    )
    codex_unknown_model = _count(
        conn, "SELECT COUNT(*) FROM token_usage WHERE provider = 'codex' AND status = 'active' AND model IS NULL"
    )
    # One row per (subject, metric): count a single metric so turns and responses are never mixed or doubled.
    measured = "SELECT COUNT(*) FROM tps_measurements WHERE provider = ? AND metric = ? AND tps IS NOT NULL"
    with_ttft = "SELECT COUNT(*) FROM tps_measurements WHERE provider = ? AND metric = ? AND ttft_ms IS NOT NULL"
    codex_e2e = _count(conn, measured, ("codex", "end_to_end"))
    codex_generation = _count(conn, measured, ("codex", "generation"))
    codex_ttft = _count(conn, with_ttft, ("codex", "end_to_end"))
    codex_response_ttft = _count(conn, with_ttft, ("codex", "generation"))
    codex_rl = _count(conn, "SELECT COUNT(*) FROM rate_limit_snapshots WHERE provider = 'codex'")
    claude_msgs = _count(conn, "SELECT COUNT(*) FROM token_usage WHERE provider = 'claude'")
    claude_prov = _count(
        conn, "SELECT COUNT(*) FROM token_usage WHERE provider = 'claude' AND finality = 'provisional'"
    )
    claude_sub = _count(conn, "SELECT COUNT(*) FROM sessions WHERE provider = 'claude' AND is_subagent = 1")
    claude_e2e = _count(conn, measured, ("claude", "end_to_end"))
    claude_reason = _count(
        conn, "SELECT COUNT(*) FROM token_usage WHERE provider = 'claude' AND reasoning_tokens IS NOT NULL"
    )
    claude_rl = _count(conn, "SELECT COUNT(*) FROM rate_limit_snapshots WHERE provider = 'claude'")

    def cap(provider: str, name: str, status: str, evidence: str) -> dict[str, Any]:
        return {"provider": provider, "capability": name, "status": status, "evidence": evidence}

    return [
        cap(
            "codex",
            "Per-response token usage",
            "Supported" if tur else "Unverified",
            f"{tur:,} token_usage_record facts keyed by response_id",
        ),
        cap(
            "codex",
            "Snapshot fallback (older versions)",
            "Partial" if tc_active else "Unverified",
            f"{tc_active:,} cumulative-delta facts counted; {tc_pending:,} pending (counter decreased)",
        ),
        cap(
            "codex",
            "Model / effort attribution",
            "Supported" if tur else "Unverified",
            f"turn_context per turn; {codex_unknown_model:,} facts without a model are Unknown",
        ),
        cap(
            "codex",
            "End-to-End TPS",
            "Supported" if codex_e2e else "Unverified",
            f"{codex_e2e:,} turns with task_complete.duration_ms (measured)",
        ),
        cap(
            "codex",
            "TTFT",
            "Partial" if codex_ttft else "Unverified",
            f"{codex_ttft:,} measured turn-level values; {codex_response_ttft:,} estimated per response",
        ),
        cap(
            "codex",
            "Request / Generation TPS",
            "Partial" if codex_generation else "Unverified",
            f"{codex_generation:,} responses estimated from item stream timestamps",
        ),
        cap(
            "codex",
            "Rate limits (5h / 7d / 30d)",
            "Supported" if codex_rl else "Unverified",
            f"{codex_rl:,} observed snapshot changes from token_count.rate_limits",
        ),
        cap(
            "claude",
            "Per-message token usage",
            "Supported" if claude_msgs else "Unverified",
            f"{claude_msgs:,} facts keyed by message.id; {claude_prov:,} provisional (no stop_reason)",
        ),
        cap(
            "claude",
            "Reasoning (thinking) tokens",
            "Supported" if claude_reason else "Unverified",
            f"{claude_reason:,} facts with output_tokens_details.thinking_tokens (subset of output)",
        ),
        cap(
            "claude",
            "Subagents",
            "Supported" if claude_sub else "Unverified",
            f"{claude_sub:,} subagent transcripts tracked separately from parents",
        ),
        cap(
            "claude",
            "End-to-End TPS",
            "Partial" if claude_e2e else "Unverified",
            f"{claude_e2e:,} turns estimated from prompt -> end_turn timestamps",
        ),
        cap(
            "claude",
            "Request / Generation TPS / TTFT",
            "Unavailable",
            "requires the optional local OpenTelemetry collector (disabled by default)",
        ),
        cap(
            "claude",
            "Quota windows",
            "Partial" if claude_rl else "Unavailable",
            f"{claude_rl:,} rate-limit rejections observed; usage percentages are not logged locally",
        ),
    ]


def diagnostics(
    conn: sqlite3.Connection, collector_status: dict[str, Any], db_path: str, data_dir: str
) -> dict[str, Any]:
    files = {
        r["status"]: r["n"] for r in conn.execute("SELECT status, COUNT(*) AS n FROM file_checkpoints GROUP BY status")
    }
    per_provider = {
        r["provider"]: {"files": r["n"], "bytes_read": r["bytes"], "last_event_at": iso(r["last"])}
        for r in conn.execute(
            "SELECT provider, COUNT(*) AS n, SUM(byte_offset) AS bytes, MAX(last_event_at) AS last "
            "FROM file_checkpoints GROUP BY provider"
        )
    }
    errors = [
        {"category": r["category"], "count": r["c"], "last_at": iso(r["last"])}
        for r in conn.execute(
            "SELECT category, SUM(count) AS c, MAX(last_at) AS last FROM collector_errors GROUP BY 1 ORDER BY 2 DESC"
        )
    ]
    versions = [
        {"provider": r["provider"], "client_version": r["client_version"], "sessions": r["n"]}
        for r in conn.execute(
            "SELECT provider, client_version, COUNT(*) AS n FROM sessions WHERE client_version IS NOT NULL "
            "GROUP BY 1, 2 ORDER BY 1, 3 DESC"
        )
    ]
    try:
        db_size = os.path.getsize(db_path)
    except OSError:
        db_size = None
    return {
        "schema_version": SCHEMA_VERSION,
        "adapters": [
            {"provider": "codex", "version": CODEX_ADAPTER},
            {"provider": "claude", "version": CLAUDE_ADAPTER},
        ],
        "roots": collector_status.get("roots", []),
        "files": files,
        "per_provider": per_provider,
        "client_versions": versions[:30],
        "errors": errors,
        "capabilities": capabilities(conn),
        "coverage": COVERAGE,
        "storage": {"data_dir": data_dir, "db_path": db_path, "db_bytes": db_size},
        "privacy": {
            "stored": "allowlisted metadata: ids, timestamps, model/effort/speed, token counts, working-directory "
            "path (local only; exports use the folder name)",
            "not_stored": "prompts, chat text, code, tool arguments/output, credentials, raw JSONL payloads",
        },
    }
