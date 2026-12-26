"""SQLite connection management and schema initialisation (WAL, explicit transactions)."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from importlib import resources
from pathlib import Path

SCHEMA_VERSION = 1


class SchemaError(RuntimeError):
    """The database schema is newer than or incompatible with this build."""


def connect(path: Path | str) -> sqlite3.Connection:
    conn = sqlite3.connect(str(path), timeout=10, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=10000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def initialise(conn: sqlite3.Connection) -> None:
    """Create the schema on an empty database. Existing databases are never migrated
    destructively; a version mismatch is reported instead."""
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version == SCHEMA_VERSION:
        return
    if version != 0:
        raise SchemaError(f"database schema v{version} is not supported by this build (v{SCHEMA_VERSION})")
    existing = conn.execute("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'").fetchone()[0]
    if existing:
        # Never adopt or alter a database this application did not create.
        raise SchemaError("database file contains unknown tables; refusing to modify it")
    ddl = resources.files("ai_usage_monitor.repositories").joinpath("schema.sql").read_text(encoding="utf-8")
    conn.executescript("BEGIN;" + ddl + f"PRAGMA user_version={SCHEMA_VERSION}; COMMIT;")


@contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")
