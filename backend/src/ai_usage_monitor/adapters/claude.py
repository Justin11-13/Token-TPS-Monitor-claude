"""Claude Code (CLI and Desktop Code) session JSONL adapter.

Verified against Claude Code 2.1.288 - 2.1.295 (``entrypoint`` ``claude-desktop``):

* Every assistant content block is written as its own line; all lines of one API response share
  ``message.id`` and ``requestId`` and repeat ``message.usage``. Later lines may revise
  ``output_tokens`` upwards. The fact key is ``message.id`` and the best revision wins - lines are
  never added together.
* ``usage``: ``input_tokens`` (fresh, uncached), ``cache_read_input_tokens``,
  ``cache_creation_input_tokens``, ``output_tokens`` and ``output_tokens_details.thinking_tokens``
  (a subset of output).
* Resumed / copied sessions repeat earlier messages in another file; ``message.id`` dedups them.
* Subagent transcripts live in ``<session>/subagents/*.jsonl`` with ``isSidechain`` and ``agentId``.
* ``model == "<synthetic>"`` lines are client-generated (e.g. 429 errors) and are not model calls;
  their ``quotaLimits`` are an observed rate-limit state.
* ``promptId`` is shared by a user prompt and all following tool results of that turn.
"""

from __future__ import annotations

import json
from typing import Any

from ai_usage_monitor.adapters.base import ParseError
from ai_usage_monitor.domain.models import (
    FactStatus,
    Finality,
    Provider,
    Quality,
    RateLimitRecord,
    Record,
    SessionRecord,
    SourceLocation,
    TokenCounts,
    TurnRecord,
    UsageRecord,
)
from ai_usage_monitor.domain.validation import epoch_seconds, iso_timestamp, short_str, token_int

ADAPTER_VERSION = "claude-jsonl/1"

_RATE_LIMIT_WINDOWS = {"five_hour": 300, "seven_day": 10080, "seven_day_opus": 10080, "seven_day_sonnet": 10080}


def session_key(session_id: str, agent_id: str | None = None) -> str:
    return f"claude:{session_id}/{agent_id}" if agent_id else f"claude:{session_id}"


def _counts(usage: dict[str, Any]) -> TokenCounts:
    details = usage.get("output_tokens_details")
    thinking = token_int(details.get("thinking_tokens")) if isinstance(details, dict) else None
    return TokenCounts(
        input_tokens=token_int(usage.get("input_tokens")),
        cache_read=token_int(usage.get("cache_read_input_tokens")),
        cache_write=token_int(usage.get("cache_creation_input_tokens")),
        output_tokens=token_int(usage.get("output_tokens")),
        reasoning_tokens=thinking,
    )


class ClaudeAdapter:
    provider = Provider.CLAUDE
    adapter_version = ADAPTER_VERSION

    def initial_state(self, path: str) -> dict[str, Any]:
        return {"sessions_seen": [], "prompt": {}, "turn_open": {}}

    def parse_line(self, line: bytes, loc: SourceLocation, state: dict[str, Any]) -> list[Record]:
        # Only user/assistant lines carry usage or turn boundaries. Lines without the compact
        # marker are parsed fully so a serialisation change cannot be skipped silently.
        if b'"type":"assistant"' not in line and b'"type":"user"' not in line and b'"type":"' in line:
            return []
        try:
            obj = json.loads(line)
        except (ValueError, UnicodeDecodeError) as exc:
            raise ParseError("invalid_json") from exc
        if not isinstance(obj, dict):
            raise ParseError("not_an_object")
        kind = obj.get("type")
        if kind not in ("user", "assistant"):
            return []
        session_id = short_str(obj.get("sessionId"), 100)
        ts = iso_timestamp(obj.get("timestamp"))
        if session_id is None or ts is None:
            return []
        agent_id = short_str(obj.get("agentId"), 100) if obj.get("isSidechain") else None
        skey = session_key(session_id, agent_id)
        out: list[Record] = []
        if skey not in state["sessions_seen"]:
            state["sessions_seen"].append(skey)
            out.append(
                SessionRecord(
                    provider=Provider.CLAUDE,
                    session_key=skey,
                    root_session_id=session_key(session_id),
                    parent_session_key=session_key(session_id) if agent_id else None,
                    project_path=short_str(obj.get("cwd"), 1000),
                    originator=short_str(obj.get("entrypoint"), 80),
                    client_version=short_str(obj.get("version"), 60),
                    started_at=ts,
                    is_subagent=agent_id is not None,
                    agent_role="subagent" if agent_id else None,
                )
            )
        if kind == "user":
            out.extend(self._user(obj, skey, ts, state))
        else:
            out.extend(self._assistant(obj, skey, ts, state))
        return out

    def _user(self, obj: dict[str, Any], skey: str, ts: Any, state: dict[str, Any]) -> list[Record]:
        prompt = short_str(obj.get("promptId"), 100)
        previous = state["prompt"].get(skey)
        if prompt is None or previous == prompt:
            return []
        out: list[Record] = []
        if previous is not None and state["turn_open"].get(skey):
            # A new prompt began before the previous turn reached end_turn (cancelled or failed).
            out.append(
                TurnRecord(
                    provider=Provider.CLAUDE,
                    session_key=skey,
                    turn_key=f"{skey}:{previous}",
                    status="interrupted",
                )
            )
        state["prompt"][skey] = prompt
        state["turn_open"][skey] = True
        return [
            *out,
            TurnRecord(
                provider=Provider.CLAUDE,
                session_key=skey,
                turn_key=f"{skey}:{prompt}",
                started_at=ts,
                status="running",
                timing_source="claude.timestamps",
            ),
        ]

    def _assistant(self, obj: dict[str, Any], skey: str, ts: Any, state: dict[str, Any]) -> list[Record]:
        msg = obj.get("message")
        if not isinstance(msg, dict):
            return []
        model = short_str(msg.get("model"), 120)
        if model == "<synthetic>":
            return self._quota(obj, ts)
        message_id = short_str(msg.get("id"), 200)
        usage = msg.get("usage")
        if message_id is None or not isinstance(usage, dict):
            raise ParseError("assistant_missing_usage")
        tc = _counts(usage)
        stop = msg.get("stop_reason")
        final = isinstance(stop, str)
        quality = Quality.MEASURED if final else Quality.PARTIAL
        note = None if final else "no_stop_reason"
        if tc.input_tokens is None or tc.output_tokens is None:
            quality, note = Quality.PARTIAL, "missing_core_field"
        elif tc.reasoning_tokens is not None and tc.reasoning_tokens > tc.output_tokens:
            quality, note = Quality.PARTIAL, "reasoning_exceeds_output"
        prompt = state["prompt"].get(skey)
        tkey = f"{skey}:{prompt}" if prompt else None
        out: list[Record] = [
            UsageRecord(
                provider=Provider.CLAUDE,
                fact_key=f"claude:msg:{message_id}",
                request_key=f"claude:msg:{message_id}",
                source_request_id=short_str(obj.get("requestId"), 200),
                session_key=skey,
                turn_key=tkey,
                ts=ts,
                tokens=tc,
                source_kind="claude.assistant",
                token_quality=quality,
                finality=Finality.FINAL if final else Finality.PROVISIONAL,
                status=FactStatus.ACTIVE,
                model=model,
                effort=short_str(obj.get("effort"), 40),
                speed=short_str(usage.get("speed"), 40),
                revision_rank=(1 if final else 0, tc.output_tokens or 0),
                note=note,
            )
        ]
        if tkey is not None:
            ended = stop == "end_turn"
            if ended:
                state["turn_open"][skey] = False
            out.append(
                TurnRecord(
                    provider=Provider.CLAUDE,
                    session_key=skey,
                    turn_key=tkey,
                    ended_at=ts,
                    status="completed" if ended else None,
                    timing_source="claude.timestamps",
                )
            )
        return out

    def _quota(self, obj: dict[str, Any], ts: Any) -> list[Record]:
        q = obj.get("quotaLimits")
        if not isinstance(q, dict):
            return []
        kind = short_str(q.get("rateLimitType"), 60)
        if kind is None:
            return []
        return [
            RateLimitRecord(
                provider=Provider.CLAUDE,
                limit_id=kind,
                scope="account",
                window_minutes=_RATE_LIMIT_WINDOWS.get(kind),
                observed_at=ts,
                used_percent=None,
                resets_at=epoch_seconds(q.get("resetsAt")),
                status=short_str(q.get("status"), 40),
                source="claude.jsonl.quota_limits",
            )
        ]
