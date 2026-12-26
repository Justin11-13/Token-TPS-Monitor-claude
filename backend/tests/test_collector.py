"""Incremental reading: partial lines, invalid lines, truncation, replacement, oversized lines."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
import zstandard

from ai_usage_monitor.collectors import jsonl_reader
from ai_usage_monitor.collectors.file_collector import FileCollector
from ai_usage_monitor.collectors.jsonl_reader import Line, OversizedLine, read_lines
from ai_usage_monitor.config import SourceRoot
from ai_usage_monitor.domain.models import Provider
from ai_usage_monitor.normalization.ingest import Batch, IngestResult
from ai_usage_monitor.repositories.db import connect, initialise


def _usage_line(resp: str, out: int, ts: str = "2026-10-01T01:00:10.000Z") -> bytes:
    obj = {
        "timestamp": ts,
        "ordinal": 1,
        "type": "token_usage_record",
        "payload": {
            "response_id": resp,
            "session_id": "s1",
            "thread_id": "s1",
            "turn_id": "t1",
            "usage": {
                "input_tokens": 100,
                "cached_input_tokens": 0,
                "cache_write_input_tokens": 0,
                "output_tokens": out,
                "reasoning_output_tokens": 0,
                "total_tokens": 100 + out,
            },
        },
    }
    return json.dumps(obj, separators=(",", ":")).encode()


def _env(tmp_path: Path) -> tuple[FileCollector, Path, SourceRoot]:
    sessions = tmp_path / "codex" / "sessions"
    sessions.mkdir(parents=True)
    conn = connect(tmp_path / "db.sqlite3")
    initialise(conn)
    root = SourceRoot(Provider.CODEX, "codex.sessions", sessions)
    return FileCollector(conn, [root]), sessions / "rollout-x-s1.jsonl", root


def _total(c: FileCollector) -> int:
    return c.conn.execute("SELECT COALESCE(SUM(output_tokens), 0) FROM token_usage WHERE status = 'active'").fetchone()[
        0
    ]


def test_partial_line_is_not_consumed_until_complete(tmp_path: Path) -> None:
    c, path, root = _env(tmp_path)
    line = _usage_line("r1", 10)
    path.write_bytes(line[:40])  # writer is mid-line
    c.scan_file(root, str(path))
    assert _total(c) == 0
    assert c.conn.execute("SELECT byte_offset FROM file_checkpoints").fetchone()[0] == 0
    path.write_bytes(line + b"\n")
    c.scan_file(root, str(path))
    assert _total(c) == 10
    c.scan_file(root, str(path))
    assert _total(c) == 10


def test_invalid_line_is_skipped_and_recorded(tmp_path: Path) -> None:
    c, path, root = _env(tmp_path)
    path.write_bytes(b'{"timestamp":"x","type":"token_usage_record",broken\n' + _usage_line("r2", 7) + b"\n")
    res = c.scan_file(root, str(path))
    assert _total(c) == 7
    assert res.errors == 1
    err = c.conn.execute("SELECT category, location FROM collector_errors").fetchone()
    assert err["category"] == "invalid_json"
    assert err["location"] == "line:1"


def test_crlf_and_utf8_lines(tmp_path: Path) -> None:
    c, path, root = _env(tmp_path)
    path.write_bytes(_usage_line("r3", 5) + b"\r\n" + '{"note":"中文"}'.encode() + b"\r\n")
    c.scan_file(root, str(path))
    assert _total(c) == 5


def test_truncation_resets_without_double_counting(tmp_path: Path) -> None:
    c, path, root = _env(tmp_path)
    path.write_bytes(_usage_line("r4", 3) + b"\n" + _usage_line("r5", 4) + b"\n")
    c.scan_file(root, str(path))
    assert _total(c) == 7
    path.write_bytes(_usage_line("r4", 3) + b"\n")  # truncated rewrite
    res = c.scan_file(root, str(path))
    assert res.reset in ("truncated", "rewritten", "replaced")
    assert _total(c) == 7


def test_same_path_replacement_detected(tmp_path: Path) -> None:
    c, path, root = _env(tmp_path)
    path.write_bytes(_usage_line("r6", 2) + b"\n" + b" " * 300 + b"\n")
    c.scan_file(root, str(path))
    replacement = tmp_path / "new.jsonl"
    replacement.write_bytes(_usage_line("r7", 9) + b"\n" + b" " * 300 + b"\n" + _usage_line("r8", 1) + b"\n")
    os.replace(replacement, path)
    res = c.scan_file(root, str(path))
    assert res.reset is not None
    assert _total(c) == 2 + 9 + 1


def test_oversized_line_is_skipped_in_bounded_memory(tmp_path: Path) -> None:
    path = tmp_path / "big.jsonl"
    path.write_bytes(b'{"type":"response_item","x":"' + b"a" * 200_000 + b'"}\n' + b'{"ok":1}\n')
    items = list(read_lines(str(path), 0, 0, max_bytes=10**9, max_line_bytes=50_000))
    assert isinstance(items[0], OversizedLine)
    assert isinstance(items[1], Line)
    assert items[1].data == b'{"ok":1}'
    assert items[1].end_offset == path.stat().st_size


def test_stop_request_halts_between_batches(tmp_path: Path) -> None:
    c, path, root = _env(tmp_path)
    path.write_bytes(b"".join(_usage_line(f"s{i}", 1) + b"\n" for i in range(10)))
    c.batch_records = 3
    c.stop_requested.set()
    c.scan_file(root, str(path))
    assert _total(c) == 0
    assert c.conn.execute("SELECT byte_offset FROM file_checkpoints").fetchone()[0] == 0
    c.stop_requested.clear()
    c.scan_file(root, str(path))
    assert _total(c) == 10


def test_removed_file_is_not_an_error(tmp_path: Path) -> None:
    # Codex replaces closed sessions with .jsonl.zst archives; Claude prunes old sessions.
    c, path, root = _env(tmp_path)
    res = c.scan_file(root, str(path))
    assert res.errors == 0
    assert c.conn.execute("SELECT COUNT(*) FROM collector_errors").fetchone()[0] == 0


def _zst(path: Path, data: bytes) -> Path:
    target = path.with_name(path.name + ".zst")
    target.write_bytes(zstandard.ZstdCompressor().compress(data))
    return target


def test_compressed_file_resumes_after_interrupted_import(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    c, path, _root = _env(tmp_path)
    archive = _zst(path, b"".join(_usage_line(f"z{i}", 1) + b"\n" for i in range(10)))
    c.batch_records = 3
    original = c.ingestor.apply

    def stop_after_first_batch(batch: Batch) -> IngestResult:
        res = original(batch)
        c.stop_requested.set()  # restart requested while the archive is half imported
        return res

    monkeypatch.setattr(c.ingestor, "apply", stop_after_first_batch)
    c.scan_all()
    assert _total(c) == 3
    status, offset = c.conn.execute("SELECT status, byte_offset FROM file_checkpoints").fetchone()
    assert status == "partial" and offset > archive.stat().st_size  # offsets count decompressed bytes
    monkeypatch.setattr(c.ingestor, "apply", original)
    c.stop_requested.clear()
    c.scan_all()  # unchanged on disk, but not finished: it must not be skipped
    assert _total(c) == 10
    assert c.conn.execute("SELECT status FROM file_checkpoints").fetchone()[0] == "ok"


def test_archive_is_decompressed_once_across_batches(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    c, path, root = _env(tmp_path)
    body = b"".join(_usage_line(f"b{i}", 1) + b"\n" for i in range(9)) + _usage_line("b9", 1)
    archive = _zst(path, body)
    c.batch_records = 2
    opened: list[int] = []
    real_open = jsonl_reader.open_source

    def counting_open(p: str, offset: int = 0):  # type: ignore[no-untyped-def]
        opened.append(offset)
        return real_open(p, offset)

    monkeypatch.setattr(jsonl_reader, "open_source", counting_open)
    res = c.scan_file(root, str(archive))
    assert _total(c) == 10 and res.records == 10
    assert opened == [0]  # five batches, one decoding pass (no re-decompression up to each offset)
    status, offset = c.conn.execute("SELECT status, byte_offset FROM file_checkpoints").fetchone()
    assert status == "ok" and offset == len(body)


def test_compressed_final_line_without_newline_is_complete(tmp_path: Path) -> None:
    c, path, root = _env(tmp_path)
    archive = _zst(path, _usage_line("z1", 4) + b"\n" + _usage_line("z2", 5))
    c.scan_file(root, str(archive))
    assert _total(c) == 9  # an archive is never appended to, so no idle wait is needed


def test_changed_archive_is_reread_without_double_counting(tmp_path: Path) -> None:
    c, path, root = _env(tmp_path)
    archive = _zst(path, _usage_line("z1", 4) + b"\n")
    c.scan_file(root, str(archive))
    _zst(path, _usage_line("z1", 4) + b"\n" + _usage_line("z2", 6) + b"\n")
    os.utime(archive, ns=(archive.stat().st_atime_ns, archive.stat().st_mtime_ns + 10**9))
    res = c.scan_file(root, str(archive))
    assert res.reset == "rewritten"
    assert _total(c) == 10


def test_corrupt_archive_records_error_without_stopping(tmp_path: Path) -> None:
    c, path, _root = _env(tmp_path)
    bad = path.with_name(path.name + ".zst")
    bad.write_bytes(b"\x28\xb5\x2f\xfd" + b"not really zstd" * 20)
    other = path.with_name("rollout-y-s2.jsonl")
    other.write_bytes(_usage_line("ok1", 7) + b"\n")
    results = c.scan_all()
    assert sum(r.errors for r in results) == 1
    assert _total(c) == 7
