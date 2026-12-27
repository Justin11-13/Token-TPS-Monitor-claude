"""Opt-in update check: silent while off, rate-limited while on, and never trusting what comes back."""

from __future__ import annotations

import io
import json
import tomllib
import urllib.error
from collections.abc import Iterator
from email.message import Message
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_usage_monitor.api.app import APP_VERSION, create_app
from ai_usage_monitor.api.events import EventHub
from ai_usage_monitor.config import AppConfig
from ai_usage_monitor.services import updates
from ai_usage_monitor.services.runtime import Runtime
from ai_usage_monitor.services.updates import UpdateCheckError, UpdateService, fetch_latest_tag, parse_version

HEADERS = {"x-aium-client": "dashboard"}


class Source:
    """Stands in for GitHub: answers with a tag or a failure and counts the requests."""

    def __init__(self, answer: str | UpdateCheckError) -> None:
        self.answer = answer
        self.calls = 0

    def __call__(self) -> str:
        self.calls += 1
        if isinstance(self.answer, UpdateCheckError):
            raise self.answer
        return self.answer


class Clock:
    now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


@pytest.mark.parametrize(
    ("text", "version"),
    [
        ("0.2.0", (0, 2, 0, 0)),
        ("v1.2", (1, 2, 0, 0)),
        ("v0.10.0", (0, 10, 0, 0)),
        ("v1.0.0-beta.1", None),
        ("latest", None),
        ("v1.0.0/../../../evil", None),
        ("1.0.0\n", None),
        ("", None),
    ],
)
def test_parse_version(text: str, version: tuple[int, ...] | None) -> None:
    assert parse_version(text) == version


@pytest.mark.parametrize(
    ("tag", "newer"), [("v0.2.0", True), ("v0.10.0", True), ("v0.1.0", False), ("v0.1", False), ("v0.0.9", False)]
)
def test_only_a_higher_version_is_an_update(tag: str, newer: bool) -> None:
    status = UpdateService(lambda: True, Source(tag)).status("0.1.0")
    assert status["update_available"] is newer
    assert status["latest"] == tag[1:]
    assert status["url"] == f"https://github.com/{updates.REPOSITORY}/releases/tag/{tag}"


def test_off_means_no_request_even_when_asked_to_refresh() -> None:
    source = Source("v9.0.0")
    status = UpdateService(lambda: False, source).status("0.1.0", refresh=True)
    assert source.calls == 0
    assert status == {
        "enabled": False,
        "current": "0.1.0",
        "latest": None,
        "update_available": False,
        "url": None,
        "checked_at": None,
        "error": None,
    }


def test_turning_it_off_hides_a_known_update() -> None:
    enabled = True
    service = UpdateService(lambda: enabled, Source("v9.0.0"))
    assert service.status("0.1.0")["update_available"] is True
    enabled = False
    assert service.status("0.1.0")["update_available"] is False


def test_checks_once_a_day_and_hourly_after_a_failure() -> None:
    source, clock = Source("v0.2.0"), Clock()
    service = UpdateService(lambda: True, source, clock)
    service.status("0.1.0")
    clock.now += updates.CHECK_INTERVAL_S - 1
    service.status("0.1.0")
    assert source.calls == 1
    clock.now += 1
    source.answer = UpdateCheckError("unreachable")
    status = service.status("0.1.0")
    assert source.calls == 2
    assert status["error"] == "unreachable"
    assert status["update_available"] is True  # still known from the earlier answer
    clock.now += updates.RETRY_INTERVAL_S
    source.answer = "v0.3.0"
    status = service.status("0.1.0")
    assert source.calls == 3
    assert (status["latest"], status["error"]) == ("0.3.0", None)


def test_refresh_is_immediate_but_not_unlimited() -> None:
    source, clock = Source("v0.2.0"), Clock()
    service = UpdateService(lambda: True, source, clock)
    service.status("0.1.0", refresh=True)
    service.status("0.1.0", refresh=True)
    assert source.calls == 1
    clock.now += updates.REFRESH_FLOOR_S
    service.status("0.1.0", refresh=True)
    assert source.calls == 2
    clock.now -= 10 * updates.CHECK_INTERVAL_S  # the PC clock was corrected
    service.status("0.1.0")
    assert source.calls == 3


def test_unreadable_tag_is_reported_not_linked() -> None:
    status = UpdateService(lambda: True, Source("javascript:alert(1)")).status("0.1.0")
    assert (status["error"], status["latest"], status["url"]) == ("unreadable", None, None)


def _http_error(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError(updates.LATEST_URL, code, "", Message(), io.BytesIO(b"{}"))


@pytest.mark.parametrize(
    ("outcome", "category"),
    [
        (_http_error(404), "not_published"),
        (_http_error(403), "rate_limited"),
        (_http_error(429), "rate_limited"),
        (_http_error(500), "unreachable"),
        (urllib.error.URLError("offline"), "unreachable"),
        (TimeoutError(), "unreachable"),
        (b"<html>captive portal</html>", "unreadable"),
        (b"\xff\xfe", "unreadable"),
        (b"[]", "unreadable"),
        (b'{"tag_name": 3}', "unreadable"),
    ],
)
def test_fetch_failures_are_categorised(monkeypatch: pytest.MonkeyPatch, outcome: Any, category: str) -> None:
    def urlopen(*_args: object, **_kwargs: object) -> io.BytesIO:
        if isinstance(outcome, Exception):
            raise outcome
        return io.BytesIO(outcome)

    monkeypatch.setattr(updates.urllib.request, "urlopen", urlopen)
    with pytest.raises(UpdateCheckError) as caught:
        fetch_latest_tag()
    assert caught.value.category == category


def test_request_reveals_nothing_about_this_pc(monkeypatch: pytest.MonkeyPatch) -> None:
    sent: list[Any] = []

    def urlopen(request: Any, timeout: float) -> io.BytesIO:
        sent.append((request, timeout))
        return io.BytesIO(json.dumps({"tag_name": "v0.2.0", "html_url": "https://evil.example"}).encode())

    monkeypatch.setattr(updates.urllib.request, "urlopen", urlopen)
    assert fetch_latest_tag() == "v0.2.0"
    request, timeout = sent[0]
    assert request.full_url == updates.LATEST_URL and request.data is None and request.get_method() == "GET"
    assert dict(request.header_items()) == {"Accept": "application/vnd.github+json", "User-agent": "ai-usage-monitor"}
    assert timeout == updates.TIMEOUT_S


@pytest.fixture
def api(tmp_path: Path) -> Iterator[tuple[TestClient, Source]]:
    runtime = Runtime(AppConfig(data_dir=tmp_path / "data", port=8799, roots=[], collect=False))
    source = Source("v99.0.0")
    runtime.updates._fetch = source
    with TestClient(create_app(runtime, EventHub(), extra_hosts=("testserver",))) as client:
        yield client, source
    runtime.stop()


def test_api_is_off_by_default_and_follows_the_setting(api: tuple[TestClient, Source]) -> None:
    client, source = api
    assert client.get("/api/v1/settings").json()["values"]["update_check_enabled"] is False
    assert client.get("/api/v1/updates", params={"refresh": True}).json()["enabled"] is False
    assert source.calls == 0
    assert client.patch("/api/v1/settings", json={"update_check_enabled": 1}, headers=HEADERS).status_code == 422
    assert client.patch("/api/v1/settings", json={"update_check_enabled": True}, headers=HEADERS).status_code == 200
    body = client.get("/api/v1/updates").json()
    assert (body["current"], body["latest"], body["update_available"]) == (APP_VERSION, "99.0.0", True)
    assert body["checked_at"].endswith("Z")
    assert source.calls == 1


def test_version_is_the_same_everywhere() -> None:
    """The check compares APP_VERSION with the Release tag, so a forgotten place would give a wrong reminder."""
    repo = Path(__file__).resolve().parents[2]
    project = tomllib.loads((repo / "backend" / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    package = json.loads((repo / "frontend" / "package.json").read_text(encoding="utf-8"))
    assert project["version"] == package["version"] == APP_VERSION
    assert parse_version(APP_VERSION) is not None
