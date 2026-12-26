"""Codex rollout JSONL adapter.

Verified against Codex Desktop rollouts (cli 0.145 - 0.162):

* ``token_usage_record`` - one record per model response with a unique ``response_id``;
  ``usage`` is the per-response usage, ``turn_token_usage`` / ``thread_token_usage`` are
  cumulative and are never added.
* ``event_msg/token_count`` - cumulative ``total_token_usage`` + ``last_token_usage`` snapshot
  and the observed ``rate_limits``. Used for usage only as a fallback (older versions).
* ``turn_context`` - model / effort for a turn. ``task_started`` / ``task_complete`` -
  turn timing (epoch seconds, ``duration_ms``, ``time_to_first_token_ms``).
* ``compacted.latest_token_usage_record`` is a copy and is ignored.
* ``event_msg/item_completed`` - millisecond ``started_at_ms`` / ``completed_at_ms`` of each item.
  Reasoning / AgentMessage items are streamed model output; every other item (tool runs, user
  message) completes before the next request is sent. Between two usage records of a turn, the
  first model-item start is the first observed output of that response and the usage record is
  written when the response completes, which yields a per-response generation window.

Semantics: ``cached_input_tokens`` is a subset of ``input_tokens``;
``reasoning_output_tokens`` is a subset of ``output_tokens``.
"""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from pathlib import PurePath
from typing import Any

from ai_usage_monitor.adapters.base import ParseError
from ai_usage_monitor.domain.models import (
    FactStatus,
    Finality,
    Provider,
    Quality,
    RateLimitRecord,
    Record,
    RequestTimingRecord,
    SessionRecord,
    SourceLocation,
    TokenCounts,
    TurnRecord,
    UsageRecord,
)
from ai_usage_monitor.domain.validation import (
    duration_ms,
    epoch_seconds,
    iso_timestamp,
    percent,
    short_str,
    token_int,
)

ADAPTER_VERSION = "codex-jsonl/1"

_TOP_TYPES = (b'"type":"session_meta"', b'"type":"turn_context"', b'"type":"token_usage_record"')
_EVENT_TYPES = (
    b'"type":"token_count"',
    b'"type":"task_started"',
    b'"type":"task_complete"',
    b'"type":"turn_aborted"',
    b'"type":"thread_settings_applied"',
)
_HEAD = 200
_ITEM_MARKER = b'"type":"item_completed"'
_ITEM_HEAD = re.compile(rb'"turn_id":"([^"\\]{1,100})","item":\{"type":"([A-Za-z]{1,40})"')
_ITEM_STARTED = re.compile(rb'"started_at_ms":(\d{12,14})')
_ITEM_COMPLETED = re.compile(rb'"completed_at_ms":(\d{12,14})')
_MODEL_ITEMS = frozenset({"Reasoning", "AgentMessage"})
_MAX_GENERATION_MS = 3_600_000
_USAGE_FIELDS = (
    "input_tokens",
    "cached_input_tokens",
    "cache_write_input_tokens",
    "output_tokens",
    "reasoning_output_tokens",
    "total_tokens",
)


def session_key(thread_id: str) -> str:
    return f"codex:{thread_id}"


def turn_key(turn_id: str) -> str:
    return f"codex:{turn_id}"


def _counts(usage: Any) -> TokenCounts | None:
    if not isinstance(usage, dict):
        return None
    return TokenCounts(
        input_tokens=token_int(usage.get("input_tokens")),
        cache_read=token_int(usage.get("cached_input_tokens")),
        cache_write=token_int(usage.get("cache_write_input_tokens")),
        output_tokens=token_int(usage.get("output_tokens")),
        reasoning_tokens=token_int(usage.get("reasoning_output_tokens")),
    )


def _vector(usage: Any) -> list[int] | None:
    if not isinstance(usage, dict):
        return None
    values = [token_int(usage.get(k)) for k in _USAGE_FIELDS]
    if any(v is None for v in values):
        return None
    return [v for v in values if v is not None]


def _epoch_ms_ok(value: int) -> bool:
    return epoch_seconds(value / 1000) is not None


def _ms(value: int) -> datetime:
    return datetime.fromtimestamp(value / 1000, tz=UTC)


def _subset_quality(tc: TokenCounts) -> tuple[Quality, str | None]:
    """Verify the subset relations confirmed for Codex; violations downgrade quality."""
    if tc.input_tokens is None or tc.output_tokens is None:
        return Quality.PARTIAL, "missing_core_field"
    if tc.cache_read is not None and tc.cache_read > tc.input_tokens:
        return Quality.PARTIAL, "cached_exceeds_input"
    if tc.reasoning_tokens is not None and tc.reasoning_tokens > tc.output_tokens:
        return Quality.PARTIAL, "reasoning_exceeds_output"
    if tc.cache_write:
        # Every observed record (cli 0.145 - 0.162) reports 0; a non-zero value has no verified
        # relation to input_tokens yet.
        return Quality.PARTIAL, "cache_write_semantics_unverified"
    return Quality.MEASURED, None


class CodexAdapter:
    provider = Provider.CODEX
    adapter_version = ADAPTER_VERSION

    def initial_state(self, path: str) -> dict[str, Any]:
        # The rollout file name ends with the thread id; only used if session_meta is missing.
        stem = PurePath(path).name.removesuffix(".zst").removesuffix(".jsonl")
        fallback = stem[-36:] if len(stem) >= 36 else stem
        return {
            "session": None,
            "fallback_session": fallback,
            "turn": None,
            "turn_model": None,
            "turn_effort": None,
            "tier": None,
            "prev_total": None,
            # Per-response timing of the current turn: first model output and request boundary (ms).
            "timing": {"turn": None, "first": None, "bound": None},
        }

    # -- line dispatch -----------------------------------------------------------------
    def parse_line(self, line: bytes, loc: SourceLocation, state: dict[str, Any]) -> list[Record]:
        head = line[:_HEAD]
        if _ITEM_MARKER in head:
            self._item(line, state)
            return []
        if b'"type":"' in head:
            if b'"type":"event_msg"' in head:
                if not any(t in head for t in _EVENT_TYPES):
                    return []
            elif not any(t in head for t in _TOP_TYPES):
                return []
        # Lines without the compact marker are parsed fully so a format change cannot be skipped
        # silently.
        try:
            obj = json.loads(line)
        except (ValueError, UnicodeDecodeError) as exc:
            raise ParseError("invalid_json") from exc
        if not isinstance(obj, dict):
            raise ParseError("not_an_object")
        payload = obj.get("payload")
        if not isinstance(payload, dict):
            return []
        ts = iso_timestamp(obj.get("timestamp"))
        kind = obj.get("type")
        if kind == "session_meta":
            return self._session_meta(payload, ts, state)
        if kind == "turn_context":
            return self._turn_context(payload, state)
        if kind == "token_usage_record":
            return self._usage_record(payload, ts, state)
        if kind == "event_msg":
            ptype = payload.get("type")
            if ptype == "token_count":
                return self._token_count(payload, ts, state)
            if ptype == "task_started":
                return self._task_started(payload, state)
            if ptype in ("task_complete", "turn_aborted"):
                return self._task_end(payload, ptype, state)
            if ptype == "thread_settings_applied":
                settings = payload.get("thread_settings")
                if isinstance(settings, dict):
                    tier = short_str(settings.get("service_tier"), 40)
                    if tier is not None:
                        state["tier"] = tier
        return []

    def _session(self, state: dict[str, Any]) -> str:
        return state["session"] or session_key(state["fallback_session"])

    # -- handlers ----------------------------------------------------------------------
    def _session_meta(self, p: dict[str, Any], ts: Any, state: dict[str, Any]) -> list[Record]:
        thread_id = short_str(p.get("id"), 100)
        if thread_id is None:
            return []
        if state["session"] is not None and state["session"] != session_key(thread_id):
            # A later session_meta for another thread is inherited context, not this file's identity.
            return []
        state["session"] = session_key(thread_id)
        source = p.get("source")
        parent = short_str(p.get("parent_thread_id"), 100)
        role = None
        is_sub = False
        if isinstance(source, dict) and isinstance(source.get("subagent"), dict):
            is_sub = True
            sub = source["subagent"]
            other = sub.get("other")
            if isinstance(other, str):
                role = short_str(other, 60)
            spawn = sub.get("thread_spawn")
            if isinstance(spawn, dict):
                role = short_str(spawn.get("agent_role"), 60) or "thread_spawn"
                parent = parent or short_str(spawn.get("parent_thread_id"), 100)
        started = iso_timestamp(p.get("timestamp")) or ts
        root = short_str(p.get("session_id"), 100)
        return [
            SessionRecord(
                provider=Provider.CODEX,
                session_key=state["session"],
                root_session_id=session_key(root) if root else None,
                parent_session_key=session_key(parent) if parent else None,
                forked_from=short_str(p.get("forked_from_id"), 100),
                project_path=short_str(p.get("cwd"), 1000),
                originator=short_str(p.get("originator"), 80),
                client_version=short_str(p.get("cli_version"), 60),
                started_at=started,
                is_subagent=is_sub,
                agent_role=role,
            )
        ]

    def _turn_context(self, p: dict[str, Any], state: dict[str, Any]) -> list[Record]:
        tid = short_str(p.get("turn_id"), 100)
        model = short_str(p.get("model"), 120)
        effort = short_str(p.get("effort"), 40)
        if tid is None:
            return []
        state["turn"] = tid
        state["turn_model"] = model
        state["turn_effort"] = effort
        return [
            TurnRecord(
                provider=Provider.CODEX,
                session_key=self._session(state),
                turn_key=turn_key(tid),
                model=model,
                effort=effort,
            )
        ]

    def _task_started(self, p: dict[str, Any], state: dict[str, Any]) -> list[Record]:
        tid = short_str(p.get("turn_id"), 100)
        if tid is None:
            return []
        if state["turn"] != tid:
            state["turn"] = tid
            state["turn_model"] = None
            state["turn_effort"] = None
        started_dt = epoch_seconds(p.get("started_at"))
        bound = int(started_dt.timestamp() * 1000) if started_dt is not None else None
        state["timing"] = {"turn": tid, "first": None, "bound": bound}
        return [
            TurnRecord(
                provider=Provider.CODEX,
                session_key=self._session(state),
                turn_key=turn_key(tid),
                started_at=epoch_seconds(p.get("started_at")),
                status="running",
            )
        ]

    def _task_end(self, p: dict[str, Any], ptype: str, state: dict[str, Any]) -> list[Record]:
        tid = short_str(p.get("turn_id"), 100)
        if tid is None:
            return []
        if ptype == "turn_aborted":
            status = "aborted"
        elif isinstance(p.get("error"), dict):
            status = "error"
        else:
            status = "completed"
        return [
            TurnRecord(
                provider=Provider.CODEX,
                session_key=self._session(state),
                turn_key=turn_key(tid),
                started_at=epoch_seconds(p.get("started_at")),
                ended_at=epoch_seconds(p.get("completed_at")),
                duration_ms=duration_ms(p.get("duration_ms")),
                ttft_ms=duration_ms(p.get("time_to_first_token_ms")),
                status=status,
                timing_source="codex.task_complete",
            )
        ]

    def _usage_record(self, p: dict[str, Any], ts: Any, state: dict[str, Any]) -> list[Record]:
        response_id = short_str(p.get("response_id"), 200)
        tc = _counts(p.get("usage"))
        if response_id is None or tc is None or ts is None:
            raise ParseError("usage_record_missing_fields")
        thread = short_str(p.get("thread_id"), 100)
        tid = short_str(p.get("turn_id"), 100)
        quality, note = _subset_quality(tc)
        same_turn = tid is not None and tid == state["turn"]
        key = f"codex:resp:{response_id}"
        out: list[Record] = [
            UsageRecord(
                provider=Provider.CODEX,
                fact_key=key,
                request_key=key,
                source_request_id=response_id,
                session_key=session_key(thread) if thread else self._session(state),
                turn_key=turn_key(tid) if tid else None,
                ts=ts,
                tokens=tc,
                source_kind="codex.token_usage_record",
                token_quality=quality,
                finality=Finality.FINAL,
                status=FactStatus.ACTIVE,
                model=state["turn_model"] if same_turn else None,
                effort=state["turn_effort"] if same_turn else None,
                speed=state["tier"],
                revision_rank=(2,),
                note=note,
            )
        ]
        timing = self._response_timing(key, response_id, tid, ts, state)
        if timing is not None:
            out.append(timing)
        return out

    # -- per-response timing ---------------------------------------------------------------
    def _item(self, line: bytes, state: dict[str, Any]) -> None:
        """Track item timing without decoding the (often large) item body."""
        m = _ITEM_HEAD.search(line, 0, 600)
        tail = line[-160:]
        started_m = _ITEM_STARTED.search(tail)
        completed_m = _ITEM_COMPLETED.search(tail)
        if m is None:
            try:
                obj = json.loads(line)
                payload = obj["payload"]
                tid = short_str(payload.get("turn_id"), 100)
                kind = short_str((payload.get("item") or {}).get("type"), 40)
                started = payload.get("started_at_ms")
                completed = payload.get("completed_at_ms")
            except (ValueError, KeyError, TypeError, AttributeError, UnicodeDecodeError):
                return
        else:
            tid = m.group(1).decode()
            kind = m.group(2).decode()
            started = int(started_m.group(1)) if started_m else None
            completed = int(completed_m.group(1)) if completed_m else None
        if tid is None or kind is None:
            return
        timing = state.setdefault("timing", {"turn": None, "first": None, "bound": None})
        if timing["turn"] != tid:
            timing.update(turn=tid, first=None, bound=None)
        if kind in _MODEL_ITEMS:
            if isinstance(started, int) and _epoch_ms_ok(started):
                timing["first"] = started if timing["first"] is None else min(timing["first"], started)
        elif isinstance(completed, int) and _epoch_ms_ok(completed) and timing["first"] is None:
            # Tool runs / user input finish before the next request is sent.
            timing["bound"] = completed if timing["bound"] is None else max(timing["bound"], completed)

    def _response_timing(
        self, key: str, response_id: str, tid: str | None, ts: datetime, state: dict[str, Any]
    ) -> RequestTimingRecord | None:
        timing = state.setdefault("timing", {"turn": None, "first": None, "bound": None})
        end_ms = int(ts.timestamp() * 1000)
        first, bound = timing["first"], timing["bound"]
        same_turn = tid is not None and timing["turn"] == tid
        timing.update(turn=tid, first=None, bound=end_ms)
        if not same_turn or first is None:
            return None
        generation = end_ms - first
        if not 0 < generation <= _MAX_GENERATION_MS:
            return None
        if bound is not None and not bound <= first:
            bound = None
        return RequestTimingRecord(
            provider=Provider.CODEX,
            request_key=key,
            source_request_id=response_id,
            source="codex.item_stream",
            timing_quality=Quality.ESTIMATED,
            started_at=_ms(bound) if bound is not None else None,
            first_output_at=_ms(first),
            ended_at=ts,
            duration_ms=end_ms - bound if bound is not None else None,
            ttft_ms=first - bound if bound is not None else None,
            generation_ms=generation,
            streaming=True,
        )

    def _token_count(self, p: dict[str, Any], ts: Any, state: dict[str, Any]) -> list[Record]:
        out: list[Record] = []
        if ts is not None:
            out.extend(self._rate_limits(p.get("rate_limits"), ts))
        info = p.get("info")
        if not isinstance(info, dict) or ts is None:
            return out
        total = _vector(info.get("total_token_usage"))
        last = _vector(info.get("last_token_usage"))
        if total is None or last is None:
            return out
        if total[5] != total[0] + total[3] or last[5] != last[0] + last[3]:
            # e.g. a total-only context estimate (input/output 0, total > 0): not a usage snapshot, and it must
            # not become the baseline for the next difference either.
            return out
        prev: list[int] | None = state["prev_total"]
        if prev is not None and total == prev:
            return out  # repeated snapshot, no new usage
        status = FactStatus.SHADOW
        quality = Quality.MEASURED
        note: str | None = None
        if prev is None:
            vec = last
            if total[5] != last[5]:
                # The cumulative baseline was inherited (fork / continued file); only the last
                # response is attributed to this file.
                quality, note = Quality.PARTIAL, "baseline_inherited"
        elif any(t < q for t, q in zip(total, prev, strict=True)):
            vec = last
            status, quality, note = FactStatus.PENDING, Quality.PARTIAL, "cumulative_decrease"
        else:
            vec = [t - q for t, q in zip(total, prev, strict=True)]
            if vec != last:
                note = "multi_response_delta"
        state["prev_total"] = total
        if not any(vec):
            return out  # an empty counter snapshot is not a model response
        tc = TokenCounts(
            input_tokens=vec[0],
            cache_read=vec[1],
            cache_write=vec[2],
            output_tokens=vec[3],
            reasoning_tokens=vec[4],
        )
        sub_q, sub_note = _subset_quality(tc)
        if sub_q is not Quality.MEASURED:
            quality, note = sub_q, sub_note
        session = self._session(state)
        turn = state["turn"]
        out.append(
            UsageRecord(
                provider=Provider.CODEX,
                fact_key=f"codex:tc:{session}:{total[5]}",
                request_key=None,
                session_key=session,
                turn_key=turn_key(turn) if turn else None,
                ts=ts,
                tokens=tc,
                source_kind="codex.token_count",
                token_quality=quality,
                finality=Finality.SNAPSHOT_DELTA,
                status=status,
                model=state["turn_model"],
                effort=state["turn_effort"],
                speed=state["tier"],
                revision_rank=(1,),
                note=note,
            )
        )
        return out

    def _rate_limits(self, rl: Any, ts: Any) -> list[Record]:
        if not isinstance(rl, dict):
            return []
        limit_id = short_str(rl.get("limit_id"), 60) or "codex"
        plan = short_str(rl.get("plan_type"), 40)
        out: list[Record] = []
        for slot in ("primary", "secondary"):
            w = rl.get(slot)
            if not isinstance(w, dict):
                continue
            window = w.get("window_minutes")
            if isinstance(window, bool) or not isinstance(window, int) or window <= 0:
                continue
            out.append(
                RateLimitRecord(
                    provider=Provider.CODEX,
                    limit_id=limit_id,
                    scope=plan or "unknown",
                    window_minutes=window,
                    observed_at=ts,
                    used_percent=percent(w.get("used_percent")),
                    resets_at=epoch_seconds(w.get("resets_at")),
                    status="limit_reached" if rl.get("rate_limit_reached_type") else None,
                    plan_type=plan,
                    source="codex.token_count.rate_limits",
                )
            )
        return out
