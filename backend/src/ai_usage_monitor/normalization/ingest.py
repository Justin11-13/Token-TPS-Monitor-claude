"""Normalization: dedup, revision and source-priority decisions, applied atomically.

One ``apply`` call is one SQLite transaction containing the facts, their source mapping,
derived TPS rows and the file checkpoint. Notifications are sent by the caller after commit.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable
from dataclasses import dataclass, field

from ai_usage_monitor.domain.models import (
    FactStatus,
    Provider,
    Quality,
    RateLimitRecord,
    Record,
    RequestTimingRecord,
    SessionRecord,
    SourceLocation,
    TurnRecord,
    UsageRecord,
    weakest,
)
from ai_usage_monitor.repositories import checkpoints as cp_repo
from ai_usage_monitor.repositories import store
from ai_usage_monitor.repositories.db import transaction
from ai_usage_monitor.services.tps_refresh import refresh_requests, refresh_turns


@dataclass(slots=True)
class ErrorItem:
    source: str
    category: str
    location: str


@dataclass(slots=True)
class Batch:
    adapter_version: str
    items: list[tuple[Record, SourceLocation | None]] = field(default_factory=list)
    file_id: int | None = None
    checkpoint: cp_repo.Checkpoint | None = None
    errors: list[ErrorItem] = field(default_factory=list)


@dataclass(slots=True)
class IngestResult:
    new_facts: int = 0
    revised_facts: int = 0
    duplicates: int = 0
    conflicts: int = 0
    revision: int | None = None

    @property
    def changed(self) -> bool:
        return self.revision is not None


class Ingestor:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self.conn = conn
        self._rate_last: dict[tuple[str, str, str, int], tuple[float | None, float | None, str | None]] = {}

    def apply(self, batch: Batch) -> IngestResult:
        result = IngestResult()
        sessions: dict[str, tuple[str, float]] = {}
        turns: set[str] = set()
        timed_requests: set[str] = set()
        codex_sessions: set[str] = set()
        rate_changed = False
        with transaction(self.conn):
            for rec, loc in batch.items:
                if isinstance(rec, RequestTimingRecord):
                    key = self._timing(rec)
                    if key is not None:
                        timed_requests.add(key)
                elif isinstance(rec, UsageRecord):
                    self._usage(rec, loc, batch, result)
                    ts = rec.ts.timestamp()
                    prev = sessions.get(rec.session_key)
                    if prev is None or ts > prev[1]:
                        sessions[rec.session_key] = (rec.provider.value, ts)
                    if rec.turn_key:
                        turns.add(rec.turn_key)
                    if rec.provider is Provider.CODEX:
                        codex_sessions.add(rec.session_key)
                elif isinstance(rec, TurnRecord):
                    store.ensure_session(self.conn, rec.provider.value, rec.session_key, None)
                    store.upsert_turn(self.conn, rec)
                    turns.add(rec.turn_key)
                elif isinstance(rec, SessionRecord):
                    store.upsert_session(self.conn, rec)
                elif isinstance(rec, RateLimitRecord):
                    rate_changed |= self._rate_limit(rec)
            for key, (provider, ts) in sessions.items():
                store.ensure_session(self.conn, provider, key, ts)
            if codex_sessions:
                self._resolve_codex_shadows(codex_sessions)
            if turns:
                self._backfill_models(turns)
                refresh_turns(self.conn, turns)
            if timed_requests:
                refresh_requests(self.conn, timed_requests)
            for err in batch.errors:
                store.record_error(self.conn, err.source, err.category, err.location)
            if batch.checkpoint is not None:
                cp_repo.save(self.conn, batch.checkpoint)
            if result.new_facts or result.revised_facts or turns or rate_changed or sessions or timed_requests:
                result.revision = store.bump_revision(self.conn)
        return result

    def _timing(self, rec: RequestTimingRecord) -> str | None:
        key = rec.request_key
        if key is None and rec.source_request_id:
            key = store.find_request_by_source_id(self.conn, rec.provider.value, rec.source_request_id)
        if key is None:
            return None
        return key if store.apply_request_timing(self.conn, key, rec) else None

    # -- usage ------------------------------------------------------------------------
    def _usage(self, rec: UsageRecord, loc: SourceLocation | None, batch: Batch, result: IngestResult) -> None:
        event_id = None
        if loc is not None and batch.file_id is not None:
            event_id = store.insert_source_event(
                self.conn,
                batch.file_id,
                loc,
                rec.provider.value,
                rec.source_kind,
                rec.ts.timestamp(),
                rec.fact_key,
                batch.adapter_version,
            )
        existing = store.get_fact(self.conn, rec.fact_key)
        identity = "response_id" if rec.provider is Provider.CODEX else "message_id"
        if existing is None:
            store.insert_fact(self.conn, rec)
            store.upsert_request(self.conn, rec, identity)
            result.new_facts += 1
            method, accepted, reason = "new", True, None
        elif rec.revision_rank > existing.rank:
            store.revise_fact(self.conn, rec)
            store.upsert_request(self.conn, rec, identity)
            result.revised_facts += 1
            method, accepted, reason = "revision", True, None
        elif store.counts_of(rec) == existing.counts:
            result.duplicates += 1
            method, accepted, reason = "duplicate", False, "same_fact_already_counted"
        else:
            # Same or lower priority but different numbers: keep the counted value, record the conflict.
            result.conflicts += 1
            method, accepted, reason = "conflict", False, "lower_or_equal_rank_different_counts"
        if event_id is not None:
            store.link_source(self.conn, rec.fact_key, event_id, method, accepted, reason)

    def _resolve_codex_shadows(self, session_keys: Iterable[str]) -> None:
        """Snapshot-delta facts never add to a turn (or turn-less session) that has per-response records."""
        keys = list(session_keys)
        for i in range(0, len(keys), 500):
            chunk = keys[i : i + 500]
            marks = ",".join("?" * len(chunk))
            self.conn.execute(
                f"""
                UPDATE token_usage SET status = CASE
                    WHEN EXISTS (
                        SELECT 1 FROM token_usage r
                        WHERE r.source_kind = 'codex.token_usage_record'
                          AND ((token_usage.turn_key IS NOT NULL AND r.turn_key = token_usage.turn_key)
                               OR (token_usage.turn_key IS NULL AND r.session_key = token_usage.session_key))
                    ) THEN 'superseded'
                    WHEN note = 'cumulative_decrease' THEN 'pending'
                    ELSE 'active' END
                WHERE source_kind = 'codex.token_count' AND session_key IN ({marks})
                """,
                chunk,
            )

    def _backfill_models(self, turn_keys: set[str]) -> None:
        """Attach model/effort from the turn's own turn_context (explicit scope), never from the session."""
        keys = list(turn_keys)
        for i in range(0, len(keys), 500):
            chunk = keys[i : i + 500]
            marks = ",".join("?" * len(chunk))
            for table in ("token_usage", "requests"):
                self.conn.execute(
                    f"""
                    UPDATE {table} SET
                        model = COALESCE(model, (SELECT t.model FROM turns t WHERE t.turn_key = {table}.turn_key)),
                        effort = COALESCE(effort, (SELECT t.effort FROM turns t WHERE t.turn_key = {table}.turn_key))
                    WHERE provider = 'codex' AND (model IS NULL OR effort IS NULL) AND turn_key IN ({marks})
                    """,
                    chunk,
                )

    # -- rate limits ------------------------------------------------------------------
    def _rate_limit(self, rec: RateLimitRecord) -> bool:
        bucket = (rec.provider.value, rec.limit_id, rec.scope, rec.window_minutes or -1)
        value = (rec.used_percent, rec.resets_at.timestamp() if rec.resets_at else None, rec.status)
        changed = self._rate_last.get(bucket) != value
        self._rate_last[bucket] = value
        store.upsert_rate_limit(self.conn, rec, store_snapshot=changed)
        return changed


def merge_quality(values: Iterable[str]) -> Quality:
    qualities = [Quality(v) for v in values]
    return weakest(*qualities) if qualities else Quality.UNAVAILABLE


__all__ = ["Batch", "ErrorItem", "FactStatus", "IngestResult", "Ingestor", "merge_quality"]
