"""TPS engine (DEVELOPMENT_PLAN §6.2).

* End-to-End TPS = output_tokens / task_duration_seconds
* Request TPS    = output_tokens / request_duration_seconds
* Generation TPS = output_tokens / (request_duration - TTFT) seconds, only for the same successful
  streaming attempt with reliable boundaries.

The result quality is never better than the weakest input quality. Invalid or unknown inputs
return ``tps=None`` with a reason instead of a fabricated number.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

from ai_usage_monitor.domain.models import Quality, weakest

FORMULA_VERSION = 1

# Item and record timestamps have millisecond jitter: a shorter first-output -> completion window says
# nothing about generation speed (a 2 ms window would yield tens of thousands of tok/s).
MIN_GENERATION_SECONDS = 0.3


class Metric(StrEnum):
    END_TO_END = "end_to_end"
    REQUEST = "request"
    GENERATION = "generation"


@dataclass(frozen=True, slots=True)
class TpsResult:
    metric: Metric
    tps: float | None
    quality: Quality
    output_tokens: int | None
    seconds: float | None
    reason: str | None = None


def _unavailable(metric: Metric, output: int | None, reason: str) -> TpsResult:
    return TpsResult(metric, None, Quality.UNAVAILABLE, output, None, reason)


def _rate(
    metric: Metric,
    output_tokens: int | None,
    seconds: float | None,
    token_quality: Quality,
    timing_quality: Quality,
) -> TpsResult:
    if output_tokens is None or output_tokens < 0:
        return _unavailable(metric, None, "output_unknown")
    if seconds is None:
        return _unavailable(metric, output_tokens, "duration_unknown")
    if seconds <= 0:
        return _unavailable(metric, output_tokens, "non_positive_duration")
    quality = weakest(token_quality, timing_quality)
    if quality is Quality.UNAVAILABLE:
        return _unavailable(metric, output_tokens, "input_unavailable")
    return TpsResult(metric, output_tokens / seconds, quality, output_tokens, seconds)


def end_to_end(
    output_tokens: int | None, task_duration_ms: int | None, token_quality: Quality, timing_quality: Quality
) -> TpsResult:
    seconds = task_duration_ms / 1000 if task_duration_ms is not None else None
    return _rate(Metric.END_TO_END, output_tokens, seconds, token_quality, timing_quality)


def request(
    output_tokens: int | None, request_duration_ms: int | None, token_quality: Quality, timing_quality: Quality
) -> TpsResult:
    seconds = request_duration_ms / 1000 if request_duration_ms is not None else None
    return _rate(Metric.REQUEST, output_tokens, seconds, token_quality, timing_quality)


def generation_window(
    output_tokens: int | None, generation_ms: int | None, token_quality: Quality, timing_quality: Quality
) -> TpsResult:
    """Generation TPS from a directly observed first-output -> completion window of one response."""
    seconds = generation_ms / 1000 if generation_ms is not None else None
    return _rate(Metric.GENERATION, output_tokens, seconds, token_quality, timing_quality)


def generation(
    output_tokens: int | None,
    request_duration_ms: int | None,
    ttft_ms: int | None,
    token_quality: Quality,
    timing_quality: Quality,
    *,
    same_attempt: bool,
    streaming: bool,
    includes_retries: bool,
) -> TpsResult:
    metric = Metric.GENERATION
    if request_duration_ms is None:
        return _unavailable(metric, output_tokens, "duration_unknown")
    if ttft_ms is None:
        return _unavailable(metric, output_tokens, "ttft_unknown")
    if ttft_ms < 0:
        return _unavailable(metric, output_tokens, "negative_ttft")
    if ttft_ms >= request_duration_ms:
        return _unavailable(metric, output_tokens, "ttft_not_before_end")
    if not streaming:
        return _unavailable(metric, output_tokens, "non_streaming")
    if includes_retries or not same_attempt:
        # Timing boundaries are not from one attempt: never label it as measured generation speed.
        timing_quality = weakest(timing_quality, Quality.ESTIMATED)
    result = _rate(metric, output_tokens, (request_duration_ms - ttft_ms) / 1000, token_quality, timing_quality)
    return result
