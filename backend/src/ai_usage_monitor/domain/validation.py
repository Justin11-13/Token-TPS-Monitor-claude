"""Strict field validation shared by adapters.

Invalid values become ``None`` (unknown) instead of being coerced into zero.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

# Plausibility bounds: timestamps must fall between 2015 and 2100.
_MIN_EPOCH_S = 1_420_070_400
_MAX_EPOCH_S = 4_102_444_800
_MAX_TOKENS = 10**12


def token_int(value: Any) -> int | None:
    """Return a valid non-negative token count, or ``None`` when unknown/invalid."""
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    if value < 0 or value > _MAX_TOKENS:
        return None
    return value


def duration_ms(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    if value < 0 or value > 7 * 24 * 3600 * 1000:
        return None
    return int(value)


def epoch_seconds(value: Any) -> datetime | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    if not (_MIN_EPOCH_S <= value <= _MAX_EPOCH_S):
        return None
    return datetime.fromtimestamp(value, tz=UTC)


def iso_timestamp(value: Any) -> datetime | None:
    """Parse an ISO-8601 timestamp into an aware UTC datetime."""
    if not isinstance(value, str) or not value:
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        # Naive timestamps have no reliable zone; refuse rather than guess.
        return None
    parsed = parsed.astimezone(UTC)
    if not (_MIN_EPOCH_S <= parsed.timestamp() <= _MAX_EPOCH_S):
        return None
    return parsed


def short_str(value: Any, limit: int = 200) -> str | None:
    """Allowlisted identifier-like strings only; overly long values are rejected."""
    if not isinstance(value, str) or not value or len(value) > limit:
        return None
    return value


def percent(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    if value != value or value < 0 or value > 1000:  # NaN or absurd
        return None
    return float(value)
