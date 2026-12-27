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


def test_codex_stream_measured(tmp_path: Path) -> None:
    svc = _service(tmp_path)
    run = svc.start("codex", None, "low")
    events = _wait(svc, run.run_id)
    phases = [e["phase"] for e in events if e["type"] == "phase"]
    assert phases[0] == "starting" and "waiting" in phases and "streaming" in phases and phases[-1] == "done"
    progress = [e for e in events if e["type"] == "progress"]
    assert progress and "".join(p["text"] for p in progress).startswith("word0")
    result = next(e for e in events if e["type"] == "result")
    assert result["model"] == "gpt-fake"
    assert (result["output_tokens"], result["reasoning_tokens"], result["answer_tokens"]) == (300, 100, 200)
    assert result["stream_quality"] == "Measured" and result["stream_tps"] > 0
    assert result["generation_quality"] == "Estimated"
    assert result["ttft_ms"] <= result["answer_ttft_ms"]
    stored = svc.history()[0]
    assert stored["status"] == "done" and stored["answer_tokens"] == 200 and stored["model"] == "gpt-fake"
    assert "word0" not in str(stored)  # generated text is never persisted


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


def test_compute_result_requires_meaningful_window() -> None:
    m = Meter()
    m.request_at = 0.0
    m.first_any = m.first_answer = 1.0
    m.last_any = m.last_answer = 1.1  # 100 ms: too short to call a speed
    m.end_at = 1.2
    r = compute_result(m, {"output_tokens": 50, "reasoning_tokens": 0})
    assert r["stream_tps"] is None and r["stream_quality"] == "Unavailable"
    m.last_any = m.last_answer = 3.0
    r = compute_result(m, {"output_tokens": 100, "reasoning_tokens": 20})
    assert r["answer_tokens"] == 80 and r["stream_tps"] == pytest.approx(40.0)
    assert r["ttft_ms"] == 1000 and r["end_to_end_tps"] == pytest.approx(100 / 1.2)
    assert compute_result(m, {"output_tokens": None})["stream_tps"] is None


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
