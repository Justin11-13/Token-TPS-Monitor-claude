"""Windowless launcher helpers: port choice never takes over a busy port; identity needs a live match."""

from __future__ import annotations

import os
import socket
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

from ai_usage_monitor.windows import launcher
from ai_usage_monitor.windows.instance import InstanceInfo


def test_busy_port_is_skipped() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        s.listen(1)
        busy = s.getsockname()[1]
        assert launcher.port_busy(busy)
        assert launcher.choose_port(busy) is None  # an explicit port in use is refused, not taken over


def test_stale_instance_file_is_not_trusted(tmp_path: Path) -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        free = s.getsockname()[1]
    info = InstanceInfo("deadbeef", 1, free, "127.0.0.1", 0.0, sys.executable, str(tmp_path))
    assert launcher.is_ours(info) is False
    assert launcher.is_ours(None) is False


def test_windowless_interpreter_is_preferred() -> None:
    exe = Path(launcher.windowless_python())
    assert exe.is_file()
    if sys.platform == "win32" and Path(sys.executable).with_name("pythonw.exe").is_file():
        assert exe.name.lower() == "pythonw.exe"


def test_auto_prefers_chrome_over_edge(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "is_file", lambda p: str(p).endswith(("chrome.exe", "msedge.exe")))
    monkeypatch.setattr(launcher.shutil, "which", lambda _name: None)
    executable = launcher.browser_executable("auto")
    assert executable is not None and executable.endswith("chrome.exe")
    assert launcher.browser_executable("edge").endswith("msedge.exe")


def test_chrome_on_path_precedes_installed_edge(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "is_file", lambda p: str(p).endswith("msedge.exe"))
    monkeypatch.setattr(launcher.shutil, "which", lambda name: "C:/custom/chrome.exe" if name == "chrome" else None)
    assert launcher.browser_executable("auto") == "C:/custom/chrome.exe"


def test_explicit_chrome_does_not_silently_open_edge(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "is_file", lambda p: str(p).endswith("msedge.exe"))
    monkeypatch.setattr(launcher.shutil, "which", lambda _name: None)
    messages: list[str] = []
    monkeypatch.setattr(launcher, "alert", messages.append)
    assert launcher.open_dashboard(8000, "chrome") is False
    assert len(messages) == 1 and "Google Chrome" in messages[0]


def test_automatic_selection_can_use_default_browser(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(launcher, "browser_executable", lambda _preference: None)
    opened: list[str] = []
    monkeypatch.setattr(launcher.webbrowser, "open", lambda url: opened.append(url) or True)
    assert launcher.open_dashboard(8000) is True
    assert urlsplit(opened[0]).netloc == "127.0.0.1:8000"


def test_dashboard_urls_change_on_open_and_rebuild(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from ai_usage_monitor.services import server

    index = tmp_path / "index.html"
    index.write_text("first build", encoding="utf-8")
    monkeypatch.setattr(server, "default_static_dir", lambda: tmp_path)
    launches = iter((11, 12, 13))
    monkeypatch.setattr(launcher.time, "time_ns", lambda: next(launches))
    first = parse_qs(urlsplit(launcher.dashboard_url(8012)).query)
    second = parse_qs(urlsplit(launcher.dashboard_url(8012)).query)
    assert first["launch"] != second["launch"]
    assert first["build"] == second["build"]

    previous = index.stat().st_mtime_ns
    index.write_text("second build", encoding="utf-8")
    os.utime(index, ns=(previous + 10_000_000, previous + 10_000_000))
    third = parse_qs(urlsplit(launcher.dashboard_url(8012)).query)
    assert third["build"] != first["build"]


def test_missing_build_still_has_fresh_navigation(monkeypatch: pytest.MonkeyPatch) -> None:
    from ai_usage_monitor.services import server

    monkeypatch.setattr(server, "default_static_dir", lambda: None)
    assert "launch" in parse_qs(urlsplit(launcher.dashboard_url(8000)).query)


def test_chrome_receives_current_build_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from ai_usage_monitor.services import server

    (tmp_path / "index.html").write_text("new dashboard", encoding="utf-8")
    monkeypatch.setattr(server, "default_static_dir", lambda: tmp_path)
    monkeypatch.setattr(
        launcher, "browser_executable", lambda preference: "C:/Chrome/chrome.exe" if preference == "chrome" else None
    )
    commands: list[list[str]] = []
    monkeypatch.setattr(launcher, "spawn_detached", lambda cmd: commands.append(cmd) or True)
    assert launcher.open_dashboard(8000, "chrome") is True
    assert commands[0][0] == "C:/Chrome/chrome.exe"
    assert commands[0][1].startswith("--app=http://127.0.0.1:8000/?")
    params = parse_qs(urlsplit(commands[0][1].removeprefix("--app=")).query)
    assert params["build"] == [str((tmp_path / "index.html").stat().st_mtime_ns)]
    assert params["launch"]


@pytest.mark.parametrize("open_browser", [True, False])
def test_verified_backend_is_reused_without_spawning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, open_browser: bool
) -> None:
    info = InstanceInfo("ours", 123, 8000, "127.0.0.1", 0.0, sys.executable, str(tmp_path))
    monkeypatch.setattr(launcher, "read_instance", lambda _path: info)
    monkeypatch.setattr(launcher, "is_ours", lambda _info: True)
    opened: list[tuple[int, str]] = []
    monkeypatch.setattr(launcher, "open_dashboard", lambda port, browser: opened.append((port, browser)) or True)

    def forbidden_spawn(*_args: object, **_kwargs: object) -> bool:
        raise AssertionError("A verified running backend must not be duplicated")

    monkeypatch.setattr(launcher, "spawn_detached", forbidden_spawn)
    assert launcher.launch(tmp_path, browser="chrome", open_browser=open_browser) == 0
    assert opened == ([(8000, "chrome")] if open_browser else [])


def test_browser_failure_is_reported_as_launcher_failure(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    info = InstanceInfo("ours", 123, 8000, "127.0.0.1", 0.0, sys.executable, str(tmp_path))
    monkeypatch.setattr(launcher, "read_instance", lambda _path: info)
    monkeypatch.setattr(launcher, "is_ours", lambda _info: True)
    monkeypatch.setattr(launcher, "open_dashboard", lambda _port, _browser: False)
    assert launcher.launch(tmp_path, browser="chrome") == 1
