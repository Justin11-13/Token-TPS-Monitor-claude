"""Historical import and incremental collection of provider JSONL files.

Watchdog events are only hints; periodic reconciliation (directory walk + stat comparison) and
persisted checkpoints guarantee correctness. One file failing never stops the others.
"""

from __future__ import annotations

import copy
import json
import logging
import os
import sqlite3
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from ai_usage_monitor.adapters.base import LineAdapter, ParseError
from ai_usage_monitor.adapters.claude import ClaudeAdapter
from ai_usage_monitor.adapters.codex import CodexAdapter
from ai_usage_monitor.collectors.jsonl_reader import (
    FileStat,
    Line,
    OversizedLine,
    head_signature,
    is_compressed,
    is_source_file,
    open_source,
    read_lines,
    stat_file,
)
from ai_usage_monitor.config import SourceRoot
from ai_usage_monitor.domain.models import Provider, SourceLocation
from ai_usage_monitor.normalization.ingest import Batch, ErrorItem, Ingestor
from ai_usage_monitor.repositories import checkpoints as cp_repo
from ai_usage_monitor.repositories import store

log = logging.getLogger(__name__)

ADAPTERS: dict[Provider, LineAdapter] = {Provider.CODEX: CodexAdapter(), Provider.CLAUDE: ClaudeAdapter()}
_RELEVANT_MARKERS = (b"token_usage_record", b"token_count", b'"type":"assistant"', b"turn_context", b"session_meta")
# A final line without newline is accepted only once the writer has been idle this long.
STALE_TAIL_SECONDS = 600


@dataclass(slots=True)
class ScanResult:
    path: str
    lines: int = 0
    records: int = 0
    new_facts: int = 0
    revised: int = 0
    duplicates: int = 0
    errors: int = 0
    reset: str | None = None
    revision: int | None = None


@dataclass(slots=True)
class CollectorStatus:
    state: str = "idle"  # idle | importing | watching | paused | error
    files_total: int = 0
    files_done: int = 0
    bytes_total: int = 0
    bytes_done: int = 0
    last_scan_at: float | None = None
    last_change_at: float | None = None
    last_error: str | None = None
    roots: list[dict[str, object]] = field(default_factory=list)


class FileCollector:
    def __init__(
        self,
        conn: sqlite3.Connection,
        roots: list[SourceRoot],
        on_commit: Callable[[int], None] | None = None,
        *,
        batch_records: int = 5000,
        max_bytes: int = 32 * 1024 * 1024,
        max_line_bytes: int = 32 * 1024 * 1024,
    ) -> None:
        self.conn = conn
        self.roots = roots
        self.on_commit = on_commit
        self.ingestor = Ingestor(conn)
        self.batch_records = batch_records
        self.max_bytes = max_bytes
        self.max_line_bytes = max_line_bytes
        self.status = CollectorStatus()
        # Set on restart / exit: scans stop at the next committed batch boundary (checkpoints stay consistent).
        self.stop_requested = threading.Event()

    # -- discovery ----------------------------------------------------------------------
    def discover(self) -> list[tuple[SourceRoot, str]]:
        found: list[tuple[SourceRoot, str]] = []
        root_info: list[dict[str, object]] = []
        for root in self.roots:
            count = 0
            if root.exists:
                try:
                    for p in root.path.rglob("*.jsonl*"):
                        if is_source_file(p.name) and p.is_file():
                            found.append((root, str(p)))
                            count += 1
                except OSError as exc:
                    log.warning("discovery failed for %s: %s", root.kind, type(exc).__name__)
            root_info.append(
                {
                    "provider": root.provider.value,
                    "kind": root.kind,
                    "path": str(root.path),
                    "exists": root.exists,
                    "files": count,
                }
            )
        self.status.roots = root_info
        return found

    def root_for(self, path: str) -> SourceRoot | None:
        p = Path(path)
        for root in self.roots:
            try:
                p.relative_to(root.path)
            except ValueError:
                continue
            return root
        return None

    # -- full / incremental scans --------------------------------------------------------
    def scan_all(self, *, only_changed: bool = True) -> list[ScanResult]:
        files = self.discover()
        known = cp_repo.all_known(self.conn)
        todo: list[tuple[float, SourceRoot, str, int]] = []
        for root, path in files:
            try:
                st = os.stat(path)
            except OSError:
                continue
            prev = known.get(path)
            compressed = is_compressed(path)
            # Unchanged files are skipped unless an earlier scan stopped part-way ("partial").
            unchanged = prev is not None and prev[0] == st.st_size and prev[1] == st.st_mtime_ns
            if only_changed and unchanged and prev is not None and prev[3] in ("ok", "error"):
                continue
            todo.append((st.st_mtime, root, path, st.st_size if compressed else st.st_size - (prev[2] if prev else 0)))
        # Oldest first, so session/turn context precedes later continuations.
        todo.sort(key=lambda t: t[0])
        self.status.files_total = len(todo)
        self.status.files_done = 0
        self.status.bytes_total = sum(max(0, t[3]) for t in todo)
        self.status.bytes_done = 0
        results = []
        for _, root, path, delta in todo:
            if self.stop_requested.is_set():
                break
            results.append(self.scan_file(root, path))
            self.status.files_done += 1
            self.status.bytes_done += max(0, delta)
        self.status.last_scan_at = time.time()
        return results

    def scan_file(self, root: SourceRoot, path: str) -> ScanResult:
        adapter = ADAPTERS[root.provider]
        result = ScanResult(path=path)
        try:
            st = stat_file(path)
        except FileNotFoundError:
            # Removed since it was seen (e.g. Codex replaced the .jsonl with its .jsonl.zst): nothing to read.
            return result
        except OSError as exc:
            self._file_error(path, f"stat_{type(exc).__name__}")
            result.errors += 1
            return result
        compressed = is_compressed(path)
        cp = cp_repo.load(self.conn, path, root.provider.value)
        sig = head_signature(path)
        reset = None
        if cp.identity is not None and cp.identity != st.identity:
            reset = "replaced"
        elif compressed:
            # Offsets count decompressed bytes, so any change to the archive means reading it again.
            if cp.byte_offset > 0 and (cp.size != st.size or cp.mtime_ns != st.mtime_ns):
                reset = "rewritten"
        elif st.size < cp.byte_offset:
            reset = "truncated"
        elif cp.head_sig is not None and sig is not None and cp.head_sig != sig:
            reset = "rewritten"
        if reset is not None:
            # Re-read from the start; business dedup keys prevent double counting.
            cp.generation += 1
            cp.byte_offset = 0
            cp.line_no = 0
            cp.adapter_state = None
            result.reset = reset
        if cp.adapter_state is None:
            cp.adapter_state = adapter.initial_state(path)
        cp.identity = st.identity
        cp.head_sig = sig or cp.head_sig
        # An archive is decoded by one stream that serves every batch: reopening it per batch would
        # decompress everything before the offset again. Plain files are opened briefly per batch.
        stream = (
            read_lines(
                path,
                cp.byte_offset,
                cp.line_no,
                max_bytes=sys.maxsize,
                max_line_bytes=self.max_line_bytes,
                final_line=True,
            )
            if compressed
            else None
        )
        try:
            while not self.stop_requested.is_set():
                state = copy.deepcopy(cp.adapter_state)
                batch = Batch(adapter_version=adapter.adapter_version, file_id=cp.id)
                next_offset, next_line = cp.byte_offset, cp.line_no
                lines = 0
                exhausted = False
                items = (
                    stream
                    if stream is not None
                    else read_lines(
                        path, cp.byte_offset, cp.line_no, max_bytes=self.max_bytes, max_line_bytes=self.max_line_bytes
                    )
                )
                try:
                    for item in items:
                        lines += 1
                        next_offset, next_line = item.end_offset, item.line_no
                        if isinstance(item, OversizedLine):
                            if any(m in item.head for m in _RELEVANT_MARKERS):
                                batch.errors.append(
                                    ErrorItem(f"file:{cp.id}", "oversized_line", f"line:{item.line_no}")
                                )
                        else:
                            self._parse(adapter, item, path, state, batch, cp.id)
                        if len(batch.items) >= self.batch_records or next_offset - cp.byte_offset >= self.max_bytes:
                            break
                    else:
                        exhausted = True
                    if lines == 0 and not compressed:
                        tail_end = self._stale_tail(adapter, path, st, cp, state, batch)
                        if tail_end is not None:
                            lines = 1
                            next_offset, next_line = tail_end, cp.line_no + 1
                except OSError as exc:
                    self._file_error(path, f"read_{type(exc).__name__}")
                    result.errors += 1
                    break
                finally:
                    if stream is None:
                        items.close()
                if lines == 0:
                    # Read to the end: only now is the file marked complete.
                    if cp.size != st.size or cp.mtime_ns != st.mtime_ns or reset is not None or cp.status != "ok":
                        cp.size, cp.mtime_ns, cp.status = st.size, st.mtime_ns, "ok"
                        self._save_only(cp)
                    break
                done = exhausted if compressed else next_offset >= st.size
                cp.byte_offset, cp.line_no = next_offset, next_line
                cp.adapter_state = state
                # "partial" until the end is reached, so an interrupted import resumes instead of being skipped.
                cp.size, cp.mtime_ns, cp.status = st.size, st.mtime_ns, "ok" if done else "partial"
                last_ts = _max_ts(batch)
                if last_ts is not None:
                    cp.last_event_at = max(cp.last_event_at or 0, last_ts)
                batch.checkpoint = cp
                res = self.ingestor.apply(batch)
                result.lines += lines
                result.records += len(batch.items)
                result.new_facts += res.new_facts
                result.revised += res.revised_facts
                result.duplicates += res.duplicates
                result.errors += len(batch.errors)
                if res.changed and res.revision is not None:
                    result.revision = res.revision
                    self.status.last_change_at = time.time()
                    if self.on_commit is not None:
                        self.on_commit(res.revision)
                if done:
                    break
        finally:
            if stream is not None:
                stream.close()
        return result

    # -- helpers ------------------------------------------------------------------------
    def _parse(
        self,
        adapter: LineAdapter,
        item: Line,
        path: str,
        state: dict[str, object],
        batch: Batch,
        file_id: int,
    ) -> None:
        data = item.data
        if not data.strip():
            return
        loc = SourceLocation(path=path, byte_offset=item.offset, line_no=item.line_no)
        try:
            records = adapter.parse_line(data, loc, state)
        except ParseError as exc:
            batch.errors.append(ErrorItem(f"file:{file_id}", exc.category, f"line:{item.line_no}"))
            return
        except Exception as exc:  # adapter bug: isolate the line, never stop the collector
            log.exception("adapter failure")
            batch.errors.append(ErrorItem(f"file:{file_id}", f"adapter_{type(exc).__name__}", f"line:{item.line_no}"))
            return
        for rec in records:
            batch.items.append((rec, loc))

    def _stale_tail(
        self,
        adapter: LineAdapter,
        path: str,
        st: FileStat,
        cp: cp_repo.Checkpoint,
        state: dict[str, object],
        batch: Batch,
    ) -> int | None:
        """Accept a final line without newline only if the file has been idle for a long time and the
        tail is a complete JSON document. Returns the offset just past the accepted line."""
        remaining = st.size - cp.byte_offset
        if remaining <= 0 or remaining > self.max_line_bytes:
            return None
        if time.time() - st.mtime_ns / 1e9 < STALE_TAIL_SECONDS:
            return None
        with open_source(path, cp.byte_offset) as fh:
            tail = fh.read(remaining)
        try:
            json.loads(tail)
        except ValueError:
            return None
        end = cp.byte_offset + len(tail)
        item = Line(offset=cp.byte_offset, end_offset=end, line_no=cp.line_no + 1, data=tail)
        self._parse(adapter, item, path, state, batch, cp.id)
        return end

    def _save_only(self, cp: cp_repo.Checkpoint) -> None:
        self.conn.execute("BEGIN IMMEDIATE")
        try:
            cp_repo.save(self.conn, cp)
        except BaseException:
            self.conn.execute("ROLLBACK")
            raise
        self.conn.execute("COMMIT")

    def _file_error(self, path: str, category: str) -> None:
        self.status.last_error = category
        row = self.conn.execute("SELECT id FROM file_checkpoints WHERE path = ?", (path,)).fetchone()
        source = f"file:{row[0]}" if row else "file:unknown"
        self.conn.execute("BEGIN IMMEDIATE")
        try:
            store.record_error(self.conn, source, category, "file")
            if row:
                self.conn.execute("UPDATE file_checkpoints SET status = 'error' WHERE id = ?", (row[0],))
        except BaseException:
            self.conn.execute("ROLLBACK")
            raise
        self.conn.execute("COMMIT")


def _max_ts(batch: Batch) -> float | None:
    best: float | None = None
    for rec, _ in batch.items:
        ts = getattr(rec, "ts", None)
        if ts is not None:
            v = ts.timestamp()
            if best is None or v > best:
                best = v
    return best
