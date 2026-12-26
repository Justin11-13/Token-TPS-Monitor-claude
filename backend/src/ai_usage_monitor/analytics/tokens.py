"""Cross-provider token accounting contract (DEVELOPMENT_PLAN §6.1).

| Item            | Codex                                   | Claude                                      |
| Processed Input | input (already includes cache read)     | fresh input + cache read + cache creation   |
| Processed Total | input + output                          | processed input + output                    |
| Fresh Input     | input - cache read                      | input (already excludes cache)              |
| Reasoning       | subset of output, never added again     | subset of output (thinking), never added    |
"""

from __future__ import annotations

from dataclasses import dataclass

from ai_usage_monitor.domain.models import Provider, TokenCounts


@dataclass(frozen=True, slots=True)
class DerivedTokens:
    fresh_input: int | None
    processed_input: int | None
    processed_total: int | None


def derive(provider: Provider, tc: TokenCounts) -> DerivedTokens:
    if provider is Provider.CODEX:
        fresh = None
        if (
            tc.input_tokens is not None
            and tc.cache_read is not None
            and tc.cache_read <= tc.input_tokens
            and not tc.cache_write  # relation of a non-zero cache write to input is unverified
        ):
            fresh = tc.input_tokens - tc.cache_read
        processed_input = tc.input_tokens
    else:
        fresh = tc.input_tokens
        parts = (tc.input_tokens, tc.cache_read, tc.cache_write)
        processed_input = sum(p for p in parts if p is not None) if all(p is not None for p in parts) else None
    total = None
    if processed_input is not None and tc.output_tokens is not None:
        total = processed_input + tc.output_tokens
    return DerivedTokens(fresh_input=fresh, processed_input=processed_input, processed_total=total)


def cache_hit_rate(cache_read: int | None, processed_input: int | None) -> float | None:
    """Aggregate Cache Read / aggregate Processed Input; N/A when the denominator is 0 or unknown."""
    if cache_read is None or processed_input is None or processed_input <= 0:
        return None
    return cache_read / processed_input
