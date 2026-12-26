"""Canonical records produced by provider adapters and consumed by normalization.

Adapters only extract allowlisted metadata. No prompt, chat, code or tool payload
is ever represented here.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum


class Provider(StrEnum):
    CODEX = "codex"
    CLAUDE = "claude"


class Quality(StrEnum):
    MEASURED = "Measured"
    ESTIMATED = "Estimated"
    PARTIAL = "Partial"
    UNAVAILABLE = "Unavailable"


_QUALITY_RANK = {
    Quality.MEASURED: 3,
    Quality.ESTIMATED: 2,
    Quality.PARTIAL: 1,
    Quality.UNAVAILABLE: 0,
}


def weakest(*qualities: Quality) -> Quality:
    """A derived metric can never be better than its weakest input."""
    return min(qualities, key=lambda q: _QUALITY_RANK[q])


class FactStatus(StrEnum):
    ACTIVE = "active"  # counted in confirmed totals
    SHADOW = "shadow"  # fallback fact awaiting resolution against a higher-priority source
    SUPERSEDED = "superseded"  # a higher-priority source covers the same usage
    PENDING = "pending"  # 待校验: evidence insufficient, listed separately, never added to totals
    EXCLUDED = "excluded"  # not a billable model call (e.g. synthetic error message)


class Finality(StrEnum):
    FINAL = "final"  # final per-request usage record
    PROVISIONAL = "provisional"  # streaming/preliminary record that may be revised
    SNAPSHOT_DELTA = "snapshot_delta"  # derived from a cumulative counter difference


@dataclass(frozen=True, slots=True)
class TokenCounts:
    """Raw provider counters, before cross-provider semantics are applied.

    ``input_tokens`` keeps the provider meaning: Codex input includes cached reads,
    Claude input is fresh (uncached) input only. ``None`` always means unknown.
    """

    input_tokens: int | None
    cache_read: int | None
    cache_write: int | None
    output_tokens: int | None
    reasoning_tokens: int | None


@dataclass(frozen=True, slots=True)
class SourceLocation:
    path: str
    byte_offset: int
    line_no: int


@dataclass(slots=True)
class SessionRecord:
    provider: Provider
    session_key: str
    root_session_id: str | None = None
    parent_session_key: str | None = None
    forked_from: str | None = None
    project_path: str | None = None
    originator: str | None = None
    client_version: str | None = None
    started_at: datetime | None = None
    is_subagent: bool = False
    agent_role: str | None = None


@dataclass(slots=True)
class TurnRecord:
    """Partial turn update. ``None`` fields carry no information and never overwrite."""

    provider: Provider
    session_key: str
    turn_key: str
    started_at: datetime | None = None
    ended_at: datetime | None = None
    duration_ms: int | None = None
    ttft_ms: int | None = None
    status: str | None = None
    model: str | None = None
    effort: str | None = None
    timing_source: str | None = None  # "codex.task_complete" | "claude.timestamps"


@dataclass(slots=True)
class UsageRecord:
    provider: Provider
    fact_key: str
    request_key: str | None
    session_key: str
    turn_key: str | None
    ts: datetime
    tokens: TokenCounts
    source_kind: str
    token_quality: Quality
    finality: Finality
    status: FactStatus = FactStatus.ACTIVE
    source_request_id: str | None = None
    model: str | None = None
    effort: str | None = None
    speed: str | None = None
    # Revisions of the same fact are only applied when the rank strictly increases.
    revision_rank: tuple[int, ...] = field(default_factory=tuple)
    note: str | None = None


@dataclass(slots=True)
class RequestTimingRecord:
    """Timing boundaries of one model request, attached to its request identity.

    ``request_key`` may be unknown for telemetry that only carries the provider request id; the
    normalizer then resolves ``source_request_id`` to the canonical request.
    """

    provider: Provider
    request_key: str | None
    source_request_id: str | None
    source: str  # "codex.item_stream" | "claude.otel.api_request" | "claude.otel.llm_request"
    timing_quality: Quality
    started_at: datetime | None = None  # request sent (or inferred request boundary)
    first_output_at: datetime | None = None  # first streamed output observed
    ended_at: datetime | None = None
    duration_ms: int | None = None  # whole request, as reported or derived
    ttft_ms: int | None = None
    generation_ms: int | None = None  # first output -> end of the same attempt
    attempt: int | None = None
    success: bool | None = None
    streaming: bool | None = None
    includes_retries: bool | None = None


@dataclass(slots=True)
class RateLimitRecord:
    provider: Provider
    limit_id: str
    scope: str
    window_minutes: int | None
    observed_at: datetime
    used_percent: float | None
    resets_at: datetime | None
    status: str | None = None
    plan_type: str | None = None
    source: str = ""


Record = SessionRecord | TurnRecord | UsageRecord | RequestTimingRecord | RateLimitRecord
