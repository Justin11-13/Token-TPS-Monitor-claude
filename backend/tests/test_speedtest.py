"""Speed test service against fake CLIs: streaming parse, timing, persistence, errors, schedule."""

from __future__ import annotations

import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from ai_usage_monitor.repositories.db import connect, initialise
from ai_usage_monitor.services.speedtest import CliInfo, Meter, SpeedTestError, SpeedTestService, compute_result

FAKE = str(Path(__file__).with_name("fake_cli.py"))


def _service(tmp_path: Path, mode: str = "ok", settings: dict[str, Any] | None = None) -> SpeedTestService:
    db = tmp_path / "db.sqlite3"
    conn = connect(db)
    initialise(conn)
    conn.close()

    def discover(provider: str) -> CliInfo:
        return CliInfo(provider, (sys.executable, FAKE, provider, mode), "test")

    return SpeedTestService(db, tmp_path, lambda: settings or {}, discover=discover)


def _wait(svc: SpeedTestService, run_id: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        new, finished = svc.wait_events(run_id, len(events), 1.0)
        events += new
        if finished and not new:
            return events
    raise AssertionError("speed test did not finish")


def test_first_answer_skips_progress_throttle() -> None:
    from ai_usage_monitor.services.speedtest import Run, _Progress

    run = Run("test", "codex", None, "low", "manual")
    meter = Meter()
    meter.request_at = meter.t0
    progress = _Progress(run, meter)
    progress.flush(force=True)
    progress.add("reasoning", "think", meter.t0 + 0.001)
    assert run.events[-1]["ttft_ms"] == 1
    progress.add("answer", "hello", meter.t0 + 0.002)
    assert run.events[-1]["text"] == "hello"
    assert run.events[-1]["answer_ttft_ms"] == 2


def test_codex_stream_measured(tmp_path: Path) -> None:
    svc = _service(tmp_path)
    run = svc.start("codex", None, "low")
    events = _wait(svc, run.run_id)
    phases = [e["phase"] for e in events if e["type"] == "phase"]
    assert phases[0] == "starting" and "waiting" in phases and "streaming" in phases and phases[-1] == "done"
    waiting = next(e for e in events if e.get("phase") == "waiting")
    assert waiting["effort"] == "low" and waiting["startup_ms"] >= 0
    progress = [e for e in events if e["type"] == "progress"]
    assert progress and "".join(p["text"] for p in progress).startswith("word0")
    result = next(e for e in events if e["type"] == "result")
    assert result["model"] == "gpt-fake"
    assert (result["output_tokens"], result["reasoning_tokens"], result["answer_tokens"]) == (300, 100, 200)
    assert result["stream_quality"] == "Measured" and result["stream_tps"] > 0
    assert result["generation_quality"] == "Estimated"
    assert result["ttft_ms"] <= result["answer_ttft_ms"]
    assert progress[-1]["answer_ttft_ms"] == result["answer_ttft_ms"]
    stored = svc.history()[0]
    assert stored["status"] == "done" and stored["answer_tokens"] == 200 and stored["model"] == "gpt-fake"
    assert "word0" not in str(stored)  # generated text is never persisted


def test_only_standard_can_run_and_keeps_xhigh(tmp_path: Path) -> None:
    svc = _service(tmp_path)
    assert "quick_prompt" not in svc.status()
    with pytest.raises(SpeedTestError, match="Only Standard"):
        svc.start("codex", None, "xhigh", profile="quick")
    run = svc.start("codex", None, "xhigh")
    assert "TCP congestion" in run.prompt and "350 words" in run.prompt
    assert run.summary()["profile"] == "standard"
    events = _wait(svc, run.run_id)
    assert svc.history()[0]["effort"] == "xhigh"
    pending = next(e for e in events if e.get("reasoning_started_ms") is not None)
    assert pending["ttft_ms"] is None and pending["answer_ttft_ms"] is None
    result = next(e for e in events if e["type"] == "result")
    assert result["reasoning_started_ms"] < result["ttft_ms"] < result["answer_ttft_ms"]
    assert result["answer_chunks"] == 40 and result["answer_words"] == 120


def test_multiple_requests_cannot_supply_one_stream_speed(tmp_path: Path) -> None:
    svc = _service(tmp_path, mode="mixed")
    run = svc.start("codex", None, None)
    _wait(svc, run.run_id)
    row = svc.history()[0]
    assert row["error_category"] == "mixed_sample" and row["stream_tps"] is None


def test_claude_stream_measured(tmp_path: Path) -> None:
    svc = _service(tmp_path)
    run = svc.start("claude", "claude-fake", None)
    events = _wait(svc, run.run_id)
    result = next(e for e in events if e["type"] == "result")
    assert result["output_tokens"] == 120 and result["answer_tokens"] == 120
    assert result["cached_input_tokens"] == 5
    assert result["stream_tps"] > 0


@pytest.mark.parametrize("mode", ["nologin", "expired"])
def test_claude_not_logged_in(tmp_path: Path, mode: str) -> None:
    svc = _service(tmp_path, mode=mode)
    run = svc.start("claude", None, None)
    events = _wait(svc, run.run_id)
    err = next(e for e in events if e["type"] == "error")
    assert err["category"] == "claude_not_logged_in"
    assert svc.history()[0]["status"] == "error"


def test_codex_retry_measures_final_attempt(tmp_path: Path) -> None:
    svc = _service(tmp_path, mode="retry")
    run = svc.start("codex", None, None)
    events = _wait(svc, run.run_id)
    assert any(e["type"] == "retry" and e["attempt"] == 2 for e in events)
    result = next(e for e in events if e["type"] == "result")
    assert result["retries"] == 1 and result["stream_quality"] == "Measured"
    assert result["answer_tokens"] == 200
    assert svc.history()[0]["retries"] == 1
    retry = next(e["seq"] for e in events if e["type"] == "retry")
    text = "".join(e["text"] for e in events[retry + 1 :] if e["type"] == "progress")
    assert text == run.answer and "lost" not in text


def test_retry_without_fresh_usage_cannot_measure_speed(tmp_path: Path) -> None:
    svc = _service(tmp_path, mode="retry-no-usage")
    run = svc.start("codex", None, None)
    _wait(svc, run.run_id)
    row = svc.history()[0]
    assert row["effort"] == "medium"  # resolved CLI default
    assert row["output_tokens"] is None and row["stream_quality"] == "Unavailable"
    assert row["stream_tps"] is row["generation_tps"] is row["end_to_end_tps"] is None


def test_codex_respects_effort_and_reports_served_model(tmp_path: Path) -> None:
    svc = _service(tmp_path, mode="reroute")
    run = svc.start("codex", "gpt-fake", "xhigh")
    events = _wait(svc, run.run_id)
    result = next(e for e in events if e["type"] == "result")
    row = svc.history()[0]
    assert result["model"] == row["model"] == "gpt-other"
    assert row["effort"] == "xhigh"


def test_codex_turn_rejection_is_reported_immediately(tmp_path: Path) -> None:
    svc = _service(tmp_path, mode="reject")
    run = svc.start("codex", None, "low")
    _wait(svc, run.run_id)
    row = svc.history()[0]
    assert row["error_category"] == "codex_request_failed" and row["error_message"] == "unsupported effort"


def test_rate_limit_is_reported_with_message(tmp_path: Path) -> None:
    svc = _service(tmp_path, mode="ratelimit")
    run = svc.start("claude", None, None)
    events = _wait(svc, run.run_id)
    err = next(e for e in events if e["type"] == "error")
    assert err["category"] == "rate_limited"
    stored = svc.history()[0]
    assert stored["error_category"] == "rate_limited" and "session limit" in stored["error_message"]


def test_codex_failed_turn(tmp_path: Path) -> None:
    svc = _service(tmp_path, mode="fail")
    run = svc.start("codex", None, None)
    events = _wait(svc, run.run_id)
    err = next(e for e in events if e["type"] == "error")
    assert err["category"] == "codex_turn_failed" and "overloaded" in err["message"]


def test_cancel_and_busy(tmp_path: Path) -> None:
    svc = _service(tmp_path, mode="hang")
    run = svc.start("codex", None, None)
    with pytest.raises(SpeedTestError) as busy:
        svc.start("claude", None, None)
    assert busy.value.category == "busy"
    time.sleep(0.5)
    assert svc.cancel(run.run_id)
    events = _wait(svc, run.run_id)
    assert events[-1]["phase"] == "cancelled"
    assert run.proc is not None and run.proc.poll() is not None  # child process stopped


def test_hidden_reasoning_cannot_be_timed_by_answer_deltas() -> None:
    meter = Meter(request_at=0, first_any=16, first_answer=16, last_any=24, last_answer=24, end_at=25)
    result = compute_result(meter, {"output_tokens": 800, "reasoning_tokens": 360})
    assert result["generation_tps"] is result["generation_ms"] is None
    assert result["generation_quality"] == "Unavailable"
    assert result["stream_tps"] == 55 and result["end_to_end_tps"] == 32
    assert result["ttft_ms"] == result["answer_ttft_ms"] == 16_000


def test_live_speed_uses_only_visible_text_after_a_valid_window(monkeypatch: pytest.MonkeyPatch) -> None:
    meter = Meter(request_at=1)
    now = 2.0
    monkeypatch.setattr(meter, "now", lambda: now)
    meter.delta("answer", "")
    assert meter.first_any is None
    meter.delta("reasoning", "a" * 400)
    assert meter.live()["live_tps_estimate"] is None
    now = 2.2
    meter.delta("answer", "b" * 40)
    assert meter.live()["live_tps_estimate"] is None
    now = 2.7
    meter.delta("answer", "c" * 40)
    assert meter.live()["live_chars_per_s"] == 160
    assert meter.live()["live_tps_estimate"] == 40
    assert meter.live()["est_tokens"] == 20


def test_late_flush_and_retry_do_not_create_a_live_rate(monkeypatch: pytest.MonkeyPatch) -> None:
    meter = Meter(request_at=1)
    monkeypatch.setattr(meter, "now", lambda: 3.0)
    meter.delta("answer", "x" * 100, 2.0)
    assert meter.live()["live_tps_estimate"] is None
    meter.delta("answer", "y" * 100, 2.05)
    assert meter.live()["live_tps_estimate"] is None
    meter.delta("answer", "z" * 100, 2.9)
    assert meter.live()["live_tps_estimate"] == 75
    meter.retry()
    assert meter.live()["live_tps_estimate"] is None
    meter.delta("answer", "w" * 40, 3.0)
    assert meter.live()["live_tps_estimate"] is None


def test_compute_result_requires_meaningful_window() -> None:
    m = Meter()
    m.request_at = 0.0
    m.first_any = m.first_answer = 1.0
    m.last_any = m.last_answer = 1.1  # 100 ms: too short to call a speed
    m.end_at = 1.2
    r = compute_result(m, {"output_tokens": 50, "reasoning_tokens": 0})
    assert r["stream_tps"] is None and r["stream_quality"] == "Unavailable"
    m.last_any = m.last_answer = 3.0
    backwards = compute_result(m, {"output_tokens": 100, "reasoning_tokens": 20})
    assert backwards["stream_tps"] is backwards["end_to_end_tps"] is None
    m.end_at = 3.2
    r = compute_result(m, {"output_tokens": 100, "reasoning_tokens": 20})
    assert r["answer_tokens"] == 80 and r["stream_tps"] == pytest.approx(40.0)
    assert r["ttft_ms"] == 1000 and r["end_to_end_tps"] == pytest.approx(100 / 3.2)
    assert compute_result(m, {"output_tokens": None})["stream_tps"] is None


def test_unknown_reasoning_and_missing_start_never_fabricate_a_speed() -> None:
    m = Meter(request_at=0, end_at=7)
    m.delta("answer", "hello", 2.5)
    m.delta("answer", "there", 5.0)
    r = compute_result(m, {"output_tokens": 100})
    assert r["answer_tokens"] is r["stream_tps"] is r["generation_tps"] is None
    assert r["end_to_end_tps"] == pytest.approx(100 / 7)
    bad = compute_result(m, {"output_tokens": 100, "reasoning_tokens": 110})
    assert bad["stream_tps"] is bad["end_to_end_tps"] is None
    m.request_at = None
    r = compute_result(m, {"output_tokens": 100, "reasoning_tokens": 0})
    assert r["ttft_ms"] is r["end_to_end_tps"] is None and r["stream_tps"] == 40


def test_daily_schedule_is_opt_in_and_once_per_day(tmp_path: Path) -> None:
    settings = {
        "display_timezone": "UTC",
        "speedtest_daily_enabled": False,
        "speedtest_daily_time": "09:00",
        "speedtest_daily_codex": True,
    }
    svc = _service(tmp_path, settings=settings)
    nine = datetime(2026, 10, 12, 9, 5, tzinfo=UTC).timestamp()
    assert svc.tick(nine) == []
    settings["speedtest_daily_enabled"] = True
    assert svc.tick(datetime(2026, 10, 12, 8, 59, tzinfo=UTC).timestamp()) == []
    assert svc.tick(nine) == ["codex"]
    assert svc.tick(nine + 60) == []  # already ran today
    assert svc.history()[0]["trigger"] == "scheduled"
    assert svc.history()[0]["effort"] == "low"


def test_schedule_waits_for_the_intelligence_test(tmp_path: Path) -> None:
    settings = {"display_timezone": "UTC", "speedtest_daily_enabled": True, "speedtest_daily_codex": True}
    svc = _service(tmp_path, settings=settings)
    other = {"running": True}
    svc.other_test_running = lambda: other["running"]
    nine = datetime(2026, 10, 12, 9, 5, tzinfo=UTC).timestamp()
    assert svc.tick(nine) == []
    other["running"] = False
    assert svc.tick(nine + 60) == ["codex"]  # postponed, not skipped


def test_codex_prefers_npm_and_falls_back_to_desktop(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from ai_usage_monitor.services.speedtest import discover_cli

    monkeypatch.setenv("APPDATA", str(tmp_path))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    desktop = tmp_path / "OpenAI/Codex/bin/build/codex.exe"
    npm = tmp_path / "npm"
    native = npm / "node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/triple/bin/codex.exe"
    for exe in (desktop, native):
        exe.parent.mkdir(parents=True)
        exe.touch()
    assert discover_cli("codex").command == (str(desktop),)
    (npm / "codex.cmd").touch()
    assert discover_cli("codex").command == (str(native),)


def test_codex_from_the_official_installer_is_found_without_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The dashboard shows the installer's command, so the running backend has to notice its result."""
    from ai_usage_monitor.services.speedtest import discover_cli

    monkeypatch.setenv("PATH", str(tmp_path / "empty"))
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    assert discover_cli("codex").command is None
    installed = tmp_path / "local/Programs/OpenAI/Codex/bin/codex.exe"
    installed.parent.mkdir(parents=True)
    installed.touch()
    assert discover_cli("codex").command == (str(installed),)
    assert discover_cli("codex").source == "codex-native"


def test_claude_is_found_without_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A backend started from another program can have a PATH without the CLI's folder."""
    from ai_usage_monitor.services.speedtest import discover_cli

    on_path = tmp_path / "on-path"
    on_path.mkdir()
    monkeypatch.setenv("PATH", str(on_path))
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    assert discover_cli("claude").command is None

    desktop = tmp_path / "roaming/Claude/claude-code/2.1.0/build/claude.exe"
    native = tmp_path / ".local/bin/claude.exe"
    for exe in (desktop, native):
        exe.parent.mkdir(parents=True)
        exe.touch()
        assert discover_cli("claude").command == (str(exe),)
    assert discover_cli("claude").source == "claude-native"

    monkeypatch.setattr("shutil.which", lambda name: str(on_path / f"{name}.exe"))
    assert discover_cli("claude").command == (str(on_path / "claude.exe"),)
