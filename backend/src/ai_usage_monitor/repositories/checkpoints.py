"""File checkpoint persistence. Byte offsets always point just past the last complete line."""

from __future__ import annotations

import json
import sqlite3
import time
from dataclasses import dataclass, field
from typing import Any


@dataclass(slots=True)
class Checkpoint:
    id: int
    path: str
    provider: str
    identity: str | None
    head_sig: str | None
    generation: int
    byte_offset: int
    line_no: int
    size: int | None
    mtime_ns: int | None
    adapter_state: dict[str, Any] | None
    last_event_at: float | None
    status: str
    dirty: bool = field(default=False)


def load(conn: sqlite3.Connection, path: str, provider: str) -> Checkpoint:
    row = conn.execute("SELECT * FROM file_checkpoints WHERE path = ?", (path,)).fetchone()
    if row is None:
        cur = conn.execute(
            "INSERT INTO file_checkpoints (path, provider, status) VALUES (?, ?, 'pending') RETURNING id",
            (path, provider),
        )
        new_id = int(cur.fetchone()[0])
        return Checkpoint(new_id, path, provider, None, None, 0, 0, 0, None, None, None, None, "pending")
    return Checkpoint(
        id=row["id"],
        path=row["path"],
        provider=row["provider"],
        identity=row["identity"],
        head_sig=row["head_sig"],
        generation=row["generation"],
        byte_offset=row["byte_offset"],
        line_no=row["line_no"],
        size=row["size"],
        mtime_ns=row["mtime_ns"],
        adapter_state=json.loads(row["adapter_state"]) if row["adapter_state"] else None,
        last_event_at=row["last_event_at"],
        status=row["status"],
    )


def save(conn: sqlite3.Connection, cp: Checkpoint) -> None:
    conn.execute(
        """
        UPDATE file_checkpoints SET identity = ?, head_sig = ?, generation = ?, byte_offset = ?, line_no = ?,
            size = ?, mtime_ns = ?, adapter_state = ?, last_event_at = ?, scanned_at = ?, status = ?
        WHERE id = ?
        """,
        (
            cp.identity,
            cp.head_sig,
            cp.generation,
            cp.byte_offset,
            cp.line_no,
            cp.size,
            cp.mtime_ns,
            json.dumps(cp.adapter_state, separators=(",", ":")) if cp.adapter_state is not None else None,
            cp.last_event_at,
            time.time(),
            cp.status,
            cp.id,
        ),
    )


def all_known(conn: sqlite3.Connection) -> dict[str, tuple[int | None, int | None, int, str]]:
    """path -> (size, mtime_ns, byte_offset, status) for cheap change detection."""
    return {
        r["path"]: (r["size"], r["mtime_ns"], r["byte_offset"], r["status"])
        for r in conn.execute("SELECT path, size, mtime_ns, byte_offset, status FROM file_checkpoints")
    }
