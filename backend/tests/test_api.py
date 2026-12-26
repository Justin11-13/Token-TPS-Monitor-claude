"""API contract and loopback security boundary."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ai_usage_monitor.api.app import create_app
from ai_usage_monitor.api.events import EventHub
from ai_usage_monitor.collectors.file_collector import FileCollector
from ai_usage_monitor.config import AppConfig
from ai_usage_monitor.repositories.db import connect
from ai_usage_monitor.services.runtime import Runtime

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
    run = client.post("/api/v1/speedtest/runs", json={"provider": "codex", "effort": "low"}, headers=headers).json()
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
