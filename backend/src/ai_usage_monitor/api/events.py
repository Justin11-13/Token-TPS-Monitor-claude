"""Post-commit update notifications for WebSocket clients.

Messages only carry a revision number; clients re-read facts through REST, so a lost, repeated
or reordered message can never double count tokens.
"""

from __future__ import annotations

import asyncio
import contextlib


class EventHub:
    def __init__(self, initial_revision: int = 0) -> None:
        self.revision = initial_revision
        self._loop: asyncio.AbstractEventLoop | None = None
        self._clients: set[asyncio.Queue[int]] = set()

    def bind(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def publish_threadsafe(self, revision: int) -> None:
        loop = self._loop
        if loop is not None and not loop.is_closed():
            loop.call_soon_threadsafe(self._publish, revision)

    def _publish(self, revision: int) -> None:
        if revision <= self.revision:
            return
        self.revision = revision
        for q in list(self._clients):
            if q.full():
                with contextlib.suppress(asyncio.QueueEmpty):
                    q.get_nowait()
            q.put_nowait(revision)

    def subscribe(self) -> asyncio.Queue[int]:
        q: asyncio.Queue[int] = asyncio.Queue(maxsize=1)
        self._clients.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[int]) -> None:
        self._clients.discard(q)

    @property
    def client_count(self) -> int:
        return len(self._clients)
