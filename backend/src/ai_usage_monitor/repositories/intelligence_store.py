"""Results of the Intelligence Test, in a file of their own next to the usage database.

The usage database can be rebuilt from the CLI logs, these results cannot; a separate file also leaves the
schema of existing usage databases untouched. Only outcomes and token/time metrics are stored, never the
text of an answer.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Sequence
from dataclasses import astuple, dataclass
from pathlib import Path

from ai_usage_monitor.repositories.db import SchemaError, connect, transaction

FILE_NAME = "intelligence.sqlite3"
SCHEMA_VERSION = 1

_DDL = f"""
BEGIN;
CREATE TABLE runs (
    run_id         TEXT PRIMARY KEY,
    suite_version  INTEGER NOT NULL,
    provider       TEXT NOT NULL,
    model          TEXT,
    effort         TEXT,
    client         TEXT,
    client_version TEXT,
    started_at     REAL NOT NULL,
    finished_at    REAL NOT NULL,
    status         TEXT NOT NULL,   -- done | cancelled | error
    error_category TEXT,
    error_message  TEXT
);
CREATE INDEX ix_runs_group ON runs (suite_version, provider, model, effort, started_at);
CREATE TABLE answers (
    run_id           TEXT NOT NULL REFERENCES runs (run_id),
    question_id      TEXT NOT NULL,
    outcome          TEXT NOT NULL,  -- correct | wrong | no_answer | error | tool_used
    error_category   TEXT,
    served_model     TEXT,
    duration_ms      INTEGER,
    output_tokens    INTEGER,
    reasoning_tokens INTEGER,
    PRIMARY KEY (run_id, question_id)
);
PRAGMA user_version={SCHEMA_VERSION};
COMMIT;
"""


@dataclass(frozen=True, slots=True)
class RunRow:
    run_id: str
    suite_version: int
    provider: str
    model: str | None
    effort: str | None
    client: str | None
    client_version: str | None
    started_at: float
    finished_at: float
    status: str
    error_category: str | None = None
    error_message: str | None = None


@dataclass(frozen=True, slots=True)
class AnswerRow:
    run_id: str
    question_id: str
    outcome: str
    error_category: str | None = None
    served_model: str | None = None
    duration_ms: int | None = None
    output_tokens: int | None = None
    reasoning_tokens: int | None = None


StoredRun = tuple[RunRow, list[AnswerRow]]


def store_exists(data_dir: Path) -> bool:
    return (data_dir / FILE_NAME).is_file()


def open_store(data_dir: Path) -> sqlite3.Connection:
    conn = connect(data_dir / FILE_NAME)
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version == 0:
        try:
            conn.executescript(_DDL)
        except sqlite3.OperationalError:
            # Another connection may have created the schema at the same moment.
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version != SCHEMA_VERSION:
                conn.close()
                raise
    elif version != SCHEMA_VERSION:
        conn.close()
        raise SchemaError(f"{FILE_NAME} v{version} is not supported by this build (v{SCHEMA_VERSION})")
    return conn


def save_run(conn: sqlite3.Connection, run: RunRow, answers: Sequence[AnswerRow]) -> None:
    with transaction(conn):
        conn.execute(f"INSERT INTO runs VALUES ({','.join('?' * 12)})", astuple(run))
        conn.executemany(f"INSERT INTO answers VALUES ({','.join('?' * 8)})", [astuple(a) for a in answers])


def recent_durations(
    conn: sqlite3.Connection, suite: int, model: str, effort: str
) -> dict[str, list[int]]:
    """Only timing hints, including finished questions from interrupted runs."""
    rows = conn.execute(
        "WITH recent AS (SELECT run_id FROM runs WHERE suite_version = ? AND provider = 'codex' "
        "AND model = ? AND effort = ? ORDER BY started_at DESC LIMIT 5) "
        "SELECT question_id, duration_ms FROM recent JOIN answers USING(run_id) "
        "WHERE served_model = ? AND outcome IN ('correct', 'wrong', 'no_answer') AND duration_ms > 0",
        (suite, model, effort, model),
    )
    samples: dict[str, list[int]] = {}
    for question_id, ms in rows:
        samples.setdefault(question_id, []).append(ms)
    return samples


def load_runs(
    conn: sqlite3.Connection, suite_version: int, provider: str | None = None, model: str | None = None
) -> list[StoredRun]:
    """Completed runs of one suite version, oldest first."""
    clauses = ["suite_version = ?", "status = 'done'"]
    params: list[int | str] = [suite_version]
    for column, value in (("provider", provider), ("model", model)):
        if value is not None:
            clauses.append(f"{column} = ?")
            params.append(value)
    where = " AND ".join(clauses)
    answers: dict[str, list[AnswerRow]] = {}
    for r in conn.execute(f"SELECT * FROM answers WHERE run_id IN (SELECT run_id FROM runs WHERE {where})", params):
        answers.setdefault(r["run_id"], []).append(AnswerRow(**dict(r)))
    runs = conn.execute(f"SELECT * FROM runs WHERE {where} ORDER BY started_at, run_id", params)
    return [(RunRow(**dict(r)), answers.get(r["run_id"], [])) for r in runs]


def last_run(conn: sqlite3.Connection) -> RunRow | None:
    row = conn.execute("SELECT * FROM runs ORDER BY started_at DESC, run_id LIMIT 1").fetchone()
    return RunRow(**dict(row)) if row else None
