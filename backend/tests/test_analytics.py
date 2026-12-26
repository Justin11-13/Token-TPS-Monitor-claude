"""Formulas: token semantics, TPS, quantiles, time buckets, quota freshness, exports."""

from __future__ import annotations

from datetime import date

import pytest

from ai_usage_monitor.analytics import tps
from ai_usage_monitor.analytics.exports import _cell, to_csv
from ai_usage_monitor.analytics.stats import mean, quantile
from ai_usage_monitor.analytics.timebuckets import BinFolder, Granularity, buckets, zone
from ai_usage_monitor.analytics.tokens import cache_hit_rate, derive
from ai_usage_monitor.domain.models import Provider, Quality, TokenCounts, weakest


def test_codex_semantics_subsets_not_added_twice() -> None:
    d = derive(Provider.CODEX, TokenCounts(1000, 600, 0, 200, 80))
    assert (d.fresh_input, d.processed_input, d.processed_total) == (400, 1000, 1200)


def test_claude_semantics_sum_of_parts() -> None:
    d = derive(Provider.CLAUDE, TokenCounts(300, 1000, 200, 400, None))
    assert (d.fresh_input, d.processed_input, d.processed_total) == (300, 1500, 1900)


def test_unknown_fields_never_become_zero() -> None:
    d = derive(Provider.CLAUDE, TokenCounts(300, None, 200, 400, None))
    assert d.processed_input is None and d.processed_total is None
    assert derive(Provider.CODEX, TokenCounts(None, 0, 0, 5, None)).processed_total is None
    # Unverified non-zero Codex cache write: fresh input is not derived.
    assert derive(Provider.CODEX, TokenCounts(1000, 600, 50, 200, 0)).fresh_input is None


def test_cache_hit_rate_denominator() -> None:
    assert cache_hit_rate(0, 0) is None
    assert cache_hit_rate(None, 10) is None
    assert cache_hit_rate(5, 10) == 0.5


def test_plan_sample_request_and_generation_tps() -> None:
    req = tps.request(2400, 45_000, Quality.MEASURED, Quality.MEASURED)
    assert req.tps == pytest.approx(53.3333333)
    gen = tps.generation(
        2400,
        45_000,
        5_000,
        Quality.MEASURED,
        Quality.MEASURED,
        same_attempt=True,
        streaming=True,
        includes_retries=False,
    )
    assert gen.tps == pytest.approx(60.0)
    assert gen.quality is Quality.MEASURED


def test_generation_with_retries_is_never_measured() -> None:
    gen = tps.generation(
        2400,
        45_000,
        5_000,
        Quality.MEASURED,
        Quality.MEASURED,
        same_attempt=False,
        streaming=True,
        includes_retries=True,
    )
    assert gen.quality is Quality.ESTIMATED


@pytest.mark.parametrize(
    ("duration", "ttft", "streaming", "reason"),
    [
        (45_000, None, True, "ttft_unknown"),
        (45_000, -1, True, "negative_ttft"),
        (5_000, 5_000, True, "ttft_not_before_end"),
        (45_000, 5_000, False, "non_streaming"),
        (None, 5_000, True, "duration_unknown"),
    ],
)
def test_generation_invalid_inputs(duration: int | None, ttft: int | None, streaming: bool, reason: str) -> None:
    r = tps.generation(
        2400,
        duration,
        ttft,
        Quality.MEASURED,
        Quality.MEASURED,
        same_attempt=True,
        streaming=streaming,
        includes_retries=False,
    )
    assert r.tps is None and r.reason == reason and r.quality is Quality.UNAVAILABLE


def test_tps_edge_cases() -> None:
    assert tps.end_to_end(None, 1000, Quality.MEASURED, Quality.MEASURED).reason == "output_unknown"
    assert tps.end_to_end(10, 0, Quality.MEASURED, Quality.MEASURED).reason == "non_positive_duration"
    zero = tps.end_to_end(0, 1000, Quality.MEASURED, Quality.MEASURED)
    assert zero.tps == 0 and zero.quality is Quality.MEASURED
    assert tps.end_to_end(10, 1000, Quality.MEASURED, Quality.ESTIMATED).quality is Quality.ESTIMATED


def test_weakest_quality() -> None:
    assert weakest(Quality.MEASURED, Quality.PARTIAL, Quality.ESTIMATED) is Quality.PARTIAL


def test_quantile_type7() -> None:
    data = [15, 20, 35, 40, 50]
    assert quantile(data, 0.5) == 35
    assert quantile(data, 0.9) == pytest.approx(46.0)  # numpy.quantile(data, 0.9) == 46.0
    assert quantile([1, 2, 3, 4], 0.5) == 2.5
    assert quantile([7], 0.9) == 7
    assert quantile([], 0.5) is None
    assert mean([1, 2, 3]) == 2


def test_local_day_buckets_kuala_lumpur() -> None:
    tz = zone("Asia/Kuala_Lumpur")
    b = buckets(tz, Granularity.DAY, date(2026, 10, 1), date(2026, 10, 2))
    assert [x.label for x in b] == ["2026-10-01", "2026-10-02"]
    assert b[0].start == 1790784000  # 2026-09-30T16:00:00Z
    assert b[0].end - b[0].start == 86400
    assert b[0].end == b[1].start


def test_week_starts_monday_and_month_buckets() -> None:
    tz = zone("UTC")
    w = buckets(tz, Granularity.WEEK, date(2026, 10, 1), date(2026, 10, 11))
    assert w[0].label == "2026-W40" and w[0].start == 1790553600  # Monday 2026-09-28
    m = buckets(tz, Granularity.MONTH, date(2026, 11, 15), date(2027, 1, 3))
    assert [x.label for x in m] == ["2026-11", "2026-12", "2027-01"]


def test_dst_day_lengths() -> None:
    tz = zone("America/New_York")
    spring = buckets(tz, Granularity.DAY, date(2026, 3, 8), date(2026, 3, 8))[0]
    fall = buckets(tz, Granularity.DAY, date(2026, 11, 1), date(2026, 11, 1))[0]
    assert spring.end - spring.start == 23 * 3600
    assert fall.end - fall.start == 25 * 3600


def test_half_hour_offset_bins_are_exact() -> None:
    tz = zone("Asia/Kolkata")
    b = buckets(tz, Granularity.DAY, date(2026, 10, 1), date(2026, 10, 1))
    folder = BinFolder(b)
    start_bin = int(b[0].start // 900)
    assert folder.index(start_bin) == 0
    assert folder.index(start_bin - 1) is None


def test_unknown_timezone_rejected() -> None:
    with pytest.raises(ValueError):
        zone("Mars/Olympus")


def test_csv_neutralises_formulas_and_keeps_unknown_empty() -> None:
    assert _cell("=HYPERLINK(1)") == "'=HYPERLINK(1)"
    assert _cell("@cmd") == "'@cmd"
    assert _cell(None) == ""
    row = {
        c: None
        for c in (
            "bucket",
            "bucket_start_utc",
            "bucket_end_utc",
            "timezone",
            "provider",
            "model",
            "facts",
            "requests",
            "processed_total",
            "processed_input",
            "input",
            "fresh_input",
            "cache_read",
            "cache_write",
            "output",
            "reasoning",
            "cache_hit_rate",
            "missing_fields",
        )
    }
    row["model"] = "=evil"
    text = to_csv([row])
    assert "'=evil" in text
