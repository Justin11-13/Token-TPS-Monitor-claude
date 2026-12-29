"""Shared read rules for historical Speed Test samples and model benchmarks."""

# Old rows used the 350-word prompt. The existing metadata store keeps prompt versions
# separate without changing the schema or rewriting the user's history.
SPEED_SOURCE = "speed_tests s LEFT JOIN meta m ON m.key = 'speedtest_profile:' || s.run_id"
PROFILE = "coalesce(m.value, 'standard')"

# Hidden reasoning cannot be timed by the answer-only window. Use the same guard when
# reading pre-fix samples as when measuring new ones. NULL timings are not evidence.
ANSWER_ONLY = (
    "coalesce(reasoning_tokens > 0 AND ttft_ms = answer_ttft_ms AND generation_ms = stream_ms, 0)"
)
