"""Adapter contract: parse one complete JSONL line into canonical records."""

from __future__ import annotations

from typing import Any, Protocol

from ai_usage_monitor.domain.models import Provider, Record, SourceLocation


class ParseError(Exception):
    """A complete line could not be parsed. ``category`` never contains log content."""

    def __init__(self, category: str) -> None:
        super().__init__(category)
        self.category = category


class LineAdapter(Protocol):
    provider: Provider
    adapter_version: str

    def initial_state(self, path: str) -> dict[str, Any]:
        """JSON-serialisable per-file state, persisted with the checkpoint."""
        ...

    def parse_line(self, line: bytes, loc: SourceLocation, state: dict[str, Any]) -> list[Record]:
        """Parse one complete line. Must not raise for irrelevant lines; raise ParseError for
        broken lines that may have carried usage."""
        ...
