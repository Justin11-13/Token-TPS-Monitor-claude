"""API contract and loopback security boundary."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from ai_usage_monitor.api.app import create_app
from ai_usage_monitor.api.events import EventHub
from ai_usage_monitor.collectors.file_collector import FileCollector
from ai_usage_monitor.config import AppConfig
from ai_usage_monitor.repositories.db import connect
from ai_usage_monitor.services.intelligence_suite import QUESTIONS
from ai_usage_monitor.services.runtime import Runtime
from ai_usage_monitor.services.speedtest import CliInfo, SpeedTestError

from .conftest import SECRET, copy_golden, make_roots

PORT = 8799


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    logs = copy_golden(tmp_path / "logs")
    cfg = AppConfig(
        data_dir=tmp_path / "data",
        port=PORT,
        roots=make_roots(logs),
        collect=False,
        dev_origins=("http://127.0.0.1:5710",),
    )
    runtime = Runtime(cfg)
    FileCollector(runtime._writer, cfg.roots).scan_all()
    app = create_app(runtime, EventHub(), extra_hosts=("testserver",))
    with TestClient(app) as c:
        yield c
    runtime.stop()


def test_health(client: TestClient) -> None:
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    body = r.json()
    assert body["app"] == "ai-usage-monitor" and body["schema_version"] == 1 and body["revision"] > 0


def test_rejects_foreign_host_and_origin(client: TestClient) -> None:
    assert client.get("/api/v1/health", headers={"host": "evil.example"}).status_code == 403
    assert client.get("/api/v1/health", headers={"origin": "https://evil.example"}).status_code == 403
    assert client.get("/api/v1/health", headers={"origin": "http://127.0.0.1:5710"}).status_code == 200


def test_mutations_require_client_header_and_size_limit(client: TestClient) -> None:
    assert client.post("/api/v1/collector/pause").status_code == 403
    ok = client.patch("/api/v1/settings", json={"live_window_minutes": 20}, headers={"x-aium-client": "dashboard"})
    assert ok.status_code == 200 and ok.json()["values"]["live_window_minutes"] == 20
    bad = client.patch("/api/v1/settings", json={"live_window_minutes": 0}, headers={"x-aium-client": "dashboard"})
    assert bad.status_code == 422
    unknown = client.patch("/api/v1/settings", json={"api_key": "x"}, headers={"x-aium-client": "dashboard"})
    assert unknown.status_code == 422
    big = client.patch(
        "/api/v1/settings",
        content=b"{" + b" " * 70_000 + b"}",
        headers={"x-aium-client": "dashboard", "content-type": "application/json"},
    )
    assert big.status_code == 413


def test_usage_series_matches_golden(client: TestClient, expected: dict) -> None:
    r = client.get("/api/v1/analytics/usage", params={"granularity": "day", "start": "2026-10-01", "end": "2026-10-01"})
    assert r.status_code == 200
    body = r.json()
    assert body["total"]["processed_total"] == expected["all"]["processed_total"]
    assert body["totals"]["codex"]["output"] == expected["codex"]["output"]
    assert body["timezone"] == "Asia/Kuala_Lumpur"


def test_benchmark_groups_by_method(client: TestClient) -> None:
    body = client.get("/api/v1/benchmarks", params={"grouping": "model"}).json()
    methods = {g["method"] for g in body["groups"]}
    assert methods == {"codex.task_duration", "claude.turn_timestamps"}
    sol = next(g for g in body["groups"] if g["model"] == "gpt-test-sol")
    # turn-c1 is Partial and therefore excluded by default; only turn-a1 remains.
    assert sol["samples"] == 1 and sol["tps"]["median"] == pytest.approx(20.0)
    assert sol["output_tokens_median"] == 200  # turn-a1 output (turn-c1 is excluded as Partial)
    assert sol["excluded"] == {"quality_Partial": 1}
    assert sol["low_sample"] is True
    assert body["availability"]["claude"]["generation"]["quality"] == "Unavailable"


def _store_speed_test(client: TestClient, run_id: str, provider: str, status: str = "done", **values: object) -> None:
    row = {
        "run_id": run_id,
        "provider": provider,
        "model": f"{provider}-model",
        "trigger": "manual",
        "started_at": 1000.0,
        "status": status,
        **values,
    }
    conn = connect(client.app.state.runtime.cfg.db_path)  # type: ignore[attr-defined]
    conn.execute(
        f"INSERT INTO speed_tests ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})", tuple(row.values())
    )
    conn.close()


def test_speed_tests_fill_the_metrics_claude_logs_cannot(client: TestClient) -> None:
    timing = {"output_tokens": 600, "ttft_ms": 800, "generation_quality": "Estimated"}
    slow = {"generation_tps": 60.0, "generation_ms": 10_000, "end_to_end_tps": 50.0, "total_ms": 12_000}
    fast = {"generation_tps": 100.0, "generation_ms": 6_000, "end_to_end_tps": 75.0, "total_ms": 8_000}
    _store_speed_test(client, "s1", "claude", **timing, **slow)
    _store_speed_test(client, "s2", "claude", **timing, **fast)
    _store_speed_test(client, "s3", "claude", status="error")
    _store_speed_test(client, "s4", "claude", generation_quality="Unavailable", end_to_end_tps=40.0, total_ms=1000)
    _store_speed_test(client, "s5", "codex", **timing, **fast)

    def groups(**params: str) -> list[dict]:
        return client.get("/api/v1/benchmarks", params={"grouping": "model", **params}).json()["groups"]

    (generation,) = groups(metric="generation", provider="claude")
    assert generation["method"] == "claude.speedtest" and generation["model"] == "claude-model"
    assert generation["samples"] == 2 and generation["excluded"] == {"unavailable": 1}
    assert generation["tps"]["median"] == pytest.approx(80.0)
    assert generation["tps"]["weighted"] == pytest.approx(1200 / 16)
    assert generation["quality"] == {"Estimated": 2} and generation["ttft_ms"]["median"] == 800
    (request,) = groups(metric="request", provider="claude")
    assert request["samples"] == 3 and request["quality"] == {"Measured": 3}
    # Codex has request-level data of its own; the speed test stays a separate method.
    codex = {g["method"]: g["samples"] for g in groups(metric="generation", provider="codex")}
    assert codex.pop("codex.speedtest") == 1 and sum(codex.values()) > 0
    # End-to-End compares whole tasks: a speed test is none, and it belongs to no project either.
    assert not [g for g in groups(metric="end_to_end") if "speedtest" in g["method"]]
    assert groups(metric="generation", provider="claude", project="beta") == []
    assert groups(metric="generation", provider="claude", model="other") == []
    assert groups(metric="generation", provider="claude", start="2026-10-01") == []


@pytest.mark.parametrize("prefix", ["", "\\\\?\\"])
def test_own_tests_are_not_real_tasks(client: TestClient, prefix: str) -> None:
    runtime = client.app.state.runtime  # type: ignore[attr-defined]
    conn = connect(runtime.cfg.db_path)
    before = client.get("/api/v1/benchmarks", params={"grouping": "model"}).json()["groups"]
    path = prefix + str(runtime.intelligence.workdir).upper()
    conn.execute(
        "UPDATE sessions SET project_path = ? WHERE session_key IN"
        " (SELECT session_key FROM tps_measurements WHERE model = 'gpt-test-sol')",
        (path,),
    )
    conn.close()
    after = client.get("/api/v1/benchmarks", params={"grouping": "model", "min_samples": 1}).json()["groups"]
    assert "gpt-test-sol" in {g["model"] for g in before}
    assert "gpt-test-sol" not in {g["model"] for g in after} and after


def test_question_library(client: TestClient) -> None:
    items = client.get("/api/v1/library").json()
    assert len(items) == len({q["id"] for q in items}) == 360
    assert all(set(q) == {"id", "title", "category", "body", "suites"} and q["body"] for q in items)
    for name, count in (("standard", 24), ("advanced", 60), ("professional", 120), ("full", 300)):
        assert sum(name in q["suites"] for q in items) == count
    assert all(("full" in q["suites"]) == q["id"].startswith("aa-") for q in items)


def test_intelligence_api(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    service = client.app.state.runtime.intelligence  # type: ignore[attr-defined]
    header = {"x-aium-client": "dashboard"}
    fake = str(Path(__file__).with_name("fake_cli.py"))
    monkeypatch.setattr(service, "discover", lambda p: CliInfo(p, (sys.executable, fake, p, "quiz"), "test"))
    login = client.app.state.runtime.cli_login  # type: ignore[attr-defined]
    login.discover = service.discover
    login.checks = {"codex": lambda _: (True, "plan")}
    login.entry("codex", True)
    for name, count, version in (
        ("standard", 24, 8), ("advanced", 60, 10), ("professional", 120, 11), ("full", 300, 12),
        ("combined", 24, 8), ("knowledge", 12, 9), ("reasoning", 12, 7),
    ):
        data = client.get("/api/v1/intelligence/status", params={"suite": name}).json()
        assert data["suite_version"] == version and len(data["questions"]) == count
        assert "expected" not in str(data)
    assert client.get("/api/v1/intelligence/status?suite=other").status_code == 422
    assert client.post("/api/v1/intelligence/runs?suite=other", headers=header).status_code == 422
    monkeypatch.setattr(service, "questions", QUESTIONS[:2])

    assert client.get("/api/v1/intelligence").json() == {"suite_version": 10, "min_baseline_runs": 2, "rows": []}
    idle = client.get("/api/v1/intelligence/status").json()
    assert idle["running"] is False and idle["run"] is None
    assert idle["questions"][0] == {
        "id": "modular-power",
        "title": "Modular power",
        "category": "Calculation",
    }

    assert client.post("/api/v1/intelligence/runs", json={"provider": "codex"}).status_code == 403
    for body in ({"provider": "other"}, {"provider": "codex", "model": "a b"}, {"provider": "codex", "effort": "X1"}):
        assert client.post("/api/v1/intelligence/runs", json=body, headers=header).status_code == 422

    body = {"provider": "codex", "model": "gpt-x", "effort": "high"}
    started = client.post("/api/v1/intelligence/runs", json=body, headers=header)
    assert started.status_code == 200 and started.json()["answers"] == []
    run = service._run
    assert run is not None and run.finished.wait(30)
    done = client.get("/api/v1/intelligence/status").json()["run"]
    assert done["status"] == "done"
    assert [a["outcome"] for a in done["answers"]] == ["wrong", "wrong"]  # the fake repeats the question
    (row,) = client.get("/api/v1/intelligence", params={"provider": "codex"}).json()["rows"]
    assert (row["model"], row["effort"], row["score"], row["rank"]) == ("gpt-x", "high", 0.0, 1)
    assert client.get("/api/v1/intelligence", params={"provider": "claude"}).json()["rows"] == []
    assert client.get("/api/v1/intelligence", params={"end": "2020-01-01"}).json()["rows"] == []

    assert client.get("/api/v1/intelligence?suite=reasoning").json()["rows"] == []
    assert client.get("/api/v1/intelligence?suite=knowledge").json()["rows"] == []
    run_id = started.json()["run_id"]
    assert client.post(f"/api/v1/intelligence/runs/{run_id}/cancel", headers=header).json() == {"cancelled": False}
    assert client.post("/api/v1/intelligence/runs/nonsense/cancel", headers=header).status_code == 404


def test_simultaneous_starts_reserve_only_one_slot(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    runtime = client.app.state.runtime  # type: ignore[attr-defined]
    ready = Barrier(2, timeout=5)

    def discover(provider: str) -> CliInfo:
        ready.wait()
        return CliInfo(provider, ("stub",), "test")

    def start(name: str) -> str:
        try:
            getattr(runtime, name).start("codex", None, None)
        except SpeedTestError as exc:
            return exc.category
        return "started"

    for service in (runtime.speedtest, runtime.intelligence):
        monkeypatch.setattr(service, "discover", discover)
        monkeypatch.setattr(service, "login_ready", lambda *_: True)
        monkeypatch.setattr(service, "_execute", lambda *_: None)
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(start, ("speedtest", "intelligence"))) == ["busy", "started"]
    assert runtime.speedtest.running != runtime.intelligence.running


def test_the_two_tests_do_not_run_together(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    runtime = client.app.state.runtime  # type: ignore[attr-defined]
    fake = str(Path(__file__).with_name("fake_cli.py"))
    for service in (runtime.intelligence, runtime.speedtest):
        monkeypatch.setattr(service, "discover", lambda p: CliInfo(p, (sys.executable, fake, p, "quiz-hang"), "test"))
    runtime.cli_login.discover = runtime.intelligence.discover
    runtime.cli_login.checks = {"codex": lambda _: (True, "plan")}
    runtime.cli_login.entry("codex", True)
    header = {"x-aium-client": "dashboard"}
    run = client.post("/api/v1/intelligence/runs", json={"provider": "codex"}, headers=header).json()
    blocked = client.post("/api/v1/speedtest/runs", json={"provider": "codex"}, headers=header)
    assert blocked.status_code == 409 and "intelligence test" in blocked.json()["detail"]
    assert client.post(f"/api/v1/intelligence/runs/{run['run_id']}/cancel", headers=header).json()["cancelled"]
    assert runtime.intelligence._run.finished.wait(30)


def test_generation_excludes_windows_shorter_than_timestamp_jitter(client: TestClient) -> None:
    conn = connect(client.app.state.runtime.cfg.db_path)  # type: ignore[attr-defined]
    conn.executemany(
        "INSERT INTO tps_measurements (scope, subject_key, provider, session_key, metric, method, output_tokens,"
        " seconds, tps, quality, formula_version, model, model_mixed, request_count, ts)"
        " VALUES ('request', ?, 'codex', 's', 'generation', 'codex.item_stream', ?, ?, ?, 'Estimated', 1, 'jitter',"
        " 0, 1, 1)",
        [("j1", 129, 0.002, 64500.0), ("j2", 50, 1.0, 50.0), ("j3", 30, 0.3, 100.0)],
    )
    conn.close()
    body = client.get("/api/v1/benchmarks", params={"metric": "generation", "model": "jitter"}).json()
    (group,) = body["groups"]
    assert group["samples"] == 2 and group["tps"]["avg"] == pytest.approx(75.0)
    assert group["excluded"] == {"window_too_short": 1}


def test_capabilities_agree_with_benchmark_data(client: TestClient) -> None:
    items = client.get("/api/v1/diagnostics").json()["capabilities"]
    caps = {c["capability"]: c for c in items if c["provider"] == "codex"}
    responses = client.get("/api/v1/benchmarks", params={"metric": "generation", "grouping": "model"}).json()["groups"]
    n = sum(g["samples"] for g in responses)
    assert n > 0
    assert caps["Request / Generation TPS"]["status"] == "Partial"
    assert caps["Request / Generation TPS"]["evidence"].startswith(f"{n} responses")
    turns = (
        client.app.state.runtime.read_conn()
        .execute(  # type: ignore[attr-defined]
            "SELECT COUNT(*) FROM tps_measurements WHERE provider = 'codex' AND scope = 'turn' AND tps IS NOT NULL"
        )
        .fetchone()[0]
    )
    assert caps["End-to-End TPS"]["evidence"].startswith(f"{turns} turns")


def test_sessions_pagination_is_stable(client: TestClient) -> None:
    p1 = client.get("/api/v1/sessions", params={"page_size": 3, "page": 1}).json()
    p2 = client.get("/api/v1/sessions", params={"page_size": 3, "page": 2}).json()
    p3 = client.get("/api/v1/sessions", params={"page_size": 3, "page": 3}).json()
    keys = [s["session_key"] for s in p1["items"] + p2["items"] + p3["items"]]
    assert p1["total"] == 7 and len(keys) == 7 and len(set(keys)) == 7
    detail = client.get("/api/v1/sessions/detail", params={"key": "claude:51515151-0000-4000-8000-000000000051"}).json()
    assert detail["tokens"]["processed_total"] == 2412
    assert [c["session_key"] for c in detail["children"]] == ["claude:51515151-0000-4000-8000-000000000051/x1"]
    assert client.get("/api/v1/sessions/detail", params={"key": "claude:none"}).status_code == 404


def test_quotas_freeze_stale_values(client: TestClient) -> None:
    body = client.get("/api/v1/quotas").json()
    codex = {q["window_minutes"]: q for q in body["providers"]["codex"]}
    # Observations are from 2026-10-01 and resets have passed: values stay frozen, state Stale, never 0.
    assert codex[300]["used_percent"] == 42.0 and codex[300]["state"] == "Stale"
    assert codex[300]["remaining_percent"] == 58.0
    claude = body["providers"]["claude"][0]
    assert claude["used_percent"] is None and claude["status"] == "rejected"


def test_exports_have_no_content_or_paths(client: TestClient) -> None:
    params = {"granularity": "day", "start": "2026-10-01", "end": "2026-10-01"}
    csv_text = client.get("/api/v1/exports/usage.csv", params=params).text
    json_text = client.get("/api/v1/exports/usage.json", params=params).text
    for text in (csv_text, json_text):
        assert SECRET.decode() not in text
        assert "C:\\work" not in text and "C:\\\\work" not in text
    assert "claude-test-opus" in csv_text


def test_speedtest_prompt_versions_and_hidden_reasoning(client: TestClient) -> None:
    header = {"x-aium-client": "dashboard"}
    invalid = {"provider": "codex", "profile": "other"}
    assert client.post("/api/v1/speedtest/runs", json=invalid, headers=header).status_code == 422
    fields = {"generation_tps": 100, "generation_quality": "Estimated", "generation_ms": 8000, "output_tokens": 800}
    _store_speed_test(client, "old", "codex", **fields, stream_ms=8000, reasoning_tokens=360,
                      ttft_ms=16000, answer_ttft_ms=16000, stream_tps=55)
    _store_speed_test(client, "new", "codex", **fields, reasoning_tokens=0)
    conn = connect(client.app.state.runtime.cfg.db_path)  # type: ignore[attr-defined]
    conn.execute("INSERT INTO meta VALUES ('speedtest_profile:new', 'quick')")
    conn.close()
    rows = {r["run_id"]: r for r in client.get("/api/v1/speedtest/runs").json()["items"]}
    assert rows["old"]["generation_tps"] is None and rows["old"]["stream_tps"] == 55
    assert rows["new"]["profile"] == "quick" and rows["new"]["generation_tps"] == 100
    groups = client.get("/api/v1/benchmarks?metric=generation&provider=codex").json()["groups"]
    counts = {g["method"]: g["samples"] for g in groups}
    assert counts["codex.quick.speedtest"] == 1 and counts["codex.speedtest"] == 0


def test_speed_status_does_not_wait_for_claude(client: TestClient) -> None:
    runtime = client.app.state.runtime  # type: ignore[attr-defined]
    runtime.speedtest.discover = runtime.cli_login.discover = lambda p: CliInfo(p, (p,), "test")
    runtime.speedtest.login_check = lambda _: pytest.fail("duplicate Claude check")
    calls: list[str] = []
    def checked(_: tuple[str, ...]) -> bool:
        calls.append("codex")
        return True

    runtime.cli_login.checks = {"codex": checked}
    for _ in range(2):
        result = client.get("/api/v1/speedtest/status?fast=true").json()
        assert result["codex_login"]["signed_in"] is True
        assert "logged_in" not in result["clis"]["claude"]
    assert calls == ["codex"]


def test_speedtest_over_sse(client: TestClient) -> None:
    import json
    import sys

    from ai_usage_monitor.services.speedtest import CliInfo

    from .test_speedtest import FAKE

    runtime = client.app.state.runtime  # type: ignore[attr-defined]
    runtime.speedtest.discover = lambda p: CliInfo(p, (sys.executable, FAKE, p, "ok"), "test")
    headers = {"x-aium-client": "dashboard"}
    assert client.post("/api/v1/speedtest/runs", json={"provider": "gemini"}, headers=headers).status_code == 422
    assert client.post("/api/v1/speedtest/runs", json={"provider": "codex"}).status_code == 403
    body = {"provider": "codex", "effort": "low", "profile": "standard"}
    retired = {**body, "profile": "quick"}
    assert client.post("/api/v1/speedtest/runs", json=retired, headers=headers).status_code == 422
    runtime.cli_login.discover = runtime.speedtest.discover
    runtime.cli_login.checks = {"codex": lambda _: pytest.fail("start must never probe sign-in")}
    assert client.post("/api/v1/speedtest/runs", json=body, headers=headers).status_code == 422
    for state in (None, False, True):
        runtime.cli_login.checks = {"codex": lambda _, known=state: (known, "plan")}
        runtime.cli_login.entry("codex", True)
        runtime.cli_login.checks = {"codex": lambda _: pytest.fail("start must never probe sign-in")}
        if not state:
            assert client.post("/api/v1/speedtest/runs", json=body, headers=headers).status_code == 422
            assert not runtime.speedtest.running
    run = client.post("/api/v1/speedtest/runs", json=body, headers=headers).json()
    assert run["profile"] == "standard"
    events = []
    with client.stream("GET", f"/api/v1/speedtest/runs/{run['run_id']}/events") as resp:
        assert resp.headers["content-type"].startswith("text/event-stream")
        for line in resp.iter_lines():
            if line.startswith("data: "):
                events.append(json.loads(line[6:]))
    assert events[-1] == {"type": "phase", "phase": "done", "seq": len(events) - 1}
    assert any(e["type"] == "result" and e["answer_tokens"] == 200 for e in events)
    history = client.get("/api/v1/speedtest/runs").json()["items"]
    assert history[0]["run_id"] == run["run_id"] and history[0]["status"] == "done"
    assert client.get("/api/v1/speedtest/runs/notahexid/events").status_code == 404


def test_restart_requires_header_and_lifecycle(client: TestClient) -> None:
    assert client.post("/api/v1/system/restart").status_code == 403
    # The test app is created without a lifecycle (not started via `serve`).
    assert client.post("/api/v1/system/restart", headers={"x-aium-client": "dashboard"}).status_code == 503


def test_restart_and_shutdown_requests(tmp_path: Path) -> None:
    import time as _time

    from ai_usage_monitor.services.lifecycle import Lifecycle, relaunch_command

    class FakeServer:
        should_exit = False

    logs = copy_golden(tmp_path / "logs")
    cfg = AppConfig(data_dir=tmp_path / "data", port=PORT, roots=make_roots(logs), collect=False)
    runtime = Runtime(cfg)
    lifecycle = Lifecycle()
    server = FakeServer()
    lifecycle.attach(server)
    app = create_app(runtime, EventHub(), extra_hosts=("testserver",), lifecycle=lifecycle)
    headers = {"x-aium-client": "dashboard"}
    with TestClient(app) as c:
        r = c.post("/api/v1/system/restart", headers=headers)
        assert r.status_code == 200 and r.json() == {"action": "restart", "instance_id": runtime.instance_id}
        deadline = _time.monotonic() + 3
        while not server.should_exit and _time.monotonic() < deadline:
            _time.sleep(0.05)
        assert server.should_exit and lifecycle.action == "restart"
        assert c.post("/api/v1/system/shutdown", headers=headers).status_code == 409
    runtime.stop()
    cmd = relaunch_command()
    assert cmd[0] and "-m" not in cmd[:1]


def test_last_dashboard_close_and_refresh(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import time
    from types import SimpleNamespace

    from ai_usage_monitor.services.lifecycle import Lifecycle

    monkeypatch.setattr("ai_usage_monitor.api.app.WINDOW_CLOSE_DELAY", 0.15)
    logs = copy_golden(tmp_path / "logs")
    cfg = AppConfig(data_dir=tmp_path / "data", port=PORT, roots=make_roots(logs), collect=False)
    runtime = Runtime(cfg)
    lifecycle = Lifecycle()
    lifecycle.attach(SimpleNamespace(should_exit=False))
    app = create_app(runtime, EventHub(), extra_hosts=("testserver",), lifecycle=lifecycle)
    headers = {"origin": f"http://127.0.0.1:{PORT}"}
    url = "/api/v1/events"
    try:
        with TestClient(app) as c:
            with c.websocket_connect(url) as probe:
                assert probe.receive_json()["type"] == "hello"
            time.sleep(0.25)
            assert lifecycle.action is None
            with c.websocket_connect(url, headers=headers) as first:
                first.receive_json()
                with c.websocket_connect(url, headers=headers) as second:
                    second.receive_json()
                time.sleep(0.25)
                assert lifecycle.action is None
            with c.websocket_connect(url, headers=headers) as refreshed:
                refreshed.receive_json()
                time.sleep(0.25)
                assert lifecycle.action is None
            deadline = time.monotonic() + 2
            while lifecycle.action is None and time.monotonic() < deadline:
                time.sleep(0.02)
            assert lifecycle.action == "shutdown"
    finally:
        runtime.stop()


def test_invalid_query_parameters(client: TestClient) -> None:
    assert client.get("/api/v1/analytics/usage", params={"granularity": "year"}).status_code == 422
    assert client.get("/api/v1/analytics/usage", params={"start": "2026-13-01"}).status_code == 422
    assert client.get("/api/v1/overview", params={"provider": "gemini"}).status_code == 422


def test_analytics_cache_follows_revision_settings_and_scope(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ai_usage_monitor.analytics import usage
    from ai_usage_monitor.repositories.store import bump_revision

    original = usage.models
    calls = 0

    def tracked(*args: object, **kwargs: object) -> list[dict]:
        nonlocal calls
        calls += 1
        return original(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(usage, "models", tracked)
    first = client.get("/api/v1/analytics/models").json()
    assert client.get("/api/v1/analytics/models").json() == first
    assert calls == 1
    runtime = client.app.state.runtime  # type: ignore[attr-defined]
    bump_revision(runtime._writer)
    stale = client.get("/api/v1/analytics/models")
    assert stale.json() == first and stale.headers["X-AIUM-Stale"] == "1"
    import time

    deadline = time.monotonic() + 5
    while calls < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert calls == 2
    runtime.settings.update({"benchmark_min_samples": 30})
    assert client.get("/api/v1/analytics/models").json() == first
    assert calls == 3
    assert client.get("/api/v1/analytics/models?provider=claude").status_code == 200
    assert calls == 4


def test_session_sort_and_recent_page_totals_match(client: TestClient) -> None:
    recent = client.get("/api/v1/sessions", params={"page_size": 200}).json()
    expected = {item["session_key"]: item for item in recent["items"]}
    for sort, field in (("tokens", "processed_total"), ("output", "output")):
        result = client.get("/api/v1/sessions", params={"sort": sort, "page_size": 200}).json()
        assert {item["session_key"]: item for item in result["items"]} == expected
        values = [item["tokens"][field] or 0 for item in result["items"]]
        assert values == sorted(values, reverse=True)
    filtered = client.get("/api/v1/sessions?provider=claude&page_size=2&page=2").json()
    assert all(item["provider"] == "claude" and item == expected[item["session_key"]] for item in filtered["items"])


@pytest.mark.parametrize("plan", ["inactive", "unknown"])
def test_signed_in_without_subscription_cannot_test(client: TestClient, plan: str) -> None:
    runtime = client.app.state.runtime  # type: ignore[attr-defined]
    for service in (runtime.cli_login, runtime.speedtest, runtime.intelligence):
        service.discover = lambda p: CliInfo(p, ("stub",), "test")
    runtime.cli_login.checks = {"claude": lambda _: (True, plan)}
    assert runtime.cli_login.entry("claude", True)["signed_in"]
    for route in ("speedtest", "intelligence"):
        response = client.post(f"/api/v1/{route}/runs", json={"provider": "claude"},
                               headers={"x-aium-client": "dashboard"})
        assert response.status_code == 422 and "subscription" in response.json()["detail"]
    assert not runtime.speedtest.running and not runtime.intelligence.running
    assert not runtime.cli_login.ready("claude", ("stub",), True)
