from __future__ import annotations

import json
import os
import shutil
import sqlite3
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest

from ai_usage_monitor.collectors.file_collector import FileCollector
from ai_usage_monitor.config import SourceRoot
from ai_usage_monitor.domain.models import Provider
from ai_usage_monitor.repositories.db import connect, initialise

GOLDEN = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "golden"
SECRET = b"SECRET-PROMPT-SENTINEL"

# Deterministic processing order (the collector processes oldest files first).
ORDER = [
    "codex_home/sessions/2026/10/01/rollout-2026-10-01T09-00-00-aaaaaaaa-0000-4000-8000-00000000000a.jsonl",
    "codex_home/sessions/2026/10/01/rollout-2026-10-01T09-10-00-bbbbbbbb-0000-4000-8000-00000000000b.jsonl",
    "codex_home/sessions/2026/10/01/rollout-2026-10-01T09-20-00-cccccccc-0000-4000-8000-00000000000c.jsonl",
    "codex_home/sessions/2026/10/01/rollout-2026-10-01T09-30-00-dddddddd-0000-4000-8000-00000000000d.jsonl",
    "codex_home/archived_sessions/rollout-2026-10-01T09-00-00-aaaaaaaa-0000-4000-8000-00000000000a.jsonl",
    "claude_home/projects/C--work-beta/51515151-0000-4000-8000-000000000051.jsonl",
    "claude_home/projects/C--work-beta/51515151-0000-4000-8000-000000000051/subagents/agent-x1.jsonl",
    "claude_home/projects/C--work-beta/52525252-0000-4000-8000-000000000052.jsonl",
]


@dataclass
class GoldenEnv:
    root: Path
    roots: list[SourceRoot]
    db_path: Path
    conn: sqlite3.Connection

    def collector(self) -> FileCollector:
        return FileCollector(self.conn, self.roots)


def make_roots(base: Path) -> list[SourceRoot]:
    return [
        SourceRoot(Provider.CODEX, "codex.sessions", base / "codex_home" / "sessions"),
        SourceRoot(Provider.CODEX, "codex.archived", base / "codex_home" / "archived_sessions"),
        SourceRoot(Provider.CLAUDE, "claude.projects", base / "claude_home" / "projects"),
    ]


def copy_golden(dest: Path) -> Path:
    shutil.copytree(GOLDEN / "codex_home", dest / "codex_home")
    shutil.copytree(GOLDEN / "claude_home", dest / "claude_home")
    base = 1_700_000_000
    for i, rel in enumerate(ORDER):
        os.utime(dest / rel, (base + i * 10, base + i * 10))
    return dest


@pytest.fixture
def expected() -> dict:
    return json.loads((GOLDEN / "expected.json").read_text(encoding="utf-8"))


@pytest.fixture
def golden(tmp_path: Path) -> Iterator[GoldenEnv]:
    data = copy_golden(tmp_path / "logs")
    db_path = tmp_path / "db" / "test.sqlite3"
    db_path.parent.mkdir()
    conn = connect(db_path)
    initialise(conn)
    env = GoldenEnv(root=data, roots=make_roots(data), db_path=db_path, conn=conn)
    yield env
    conn.close()


@pytest.fixture
def scanned(golden: GoldenEnv) -> GoldenEnv:
    golden.collector().scan_all()
    return golden
