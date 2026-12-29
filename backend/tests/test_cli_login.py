"""Signing in through a visible window: what is started, what is read back, and that nothing else is."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_usage_monitor.api.app import create_app
from ai_usage_monitor.api.events import EventHub
from ai_usage_monitor.config import AppConfig
from ai_usage_monitor.services.cli_login import (
    SCRIPT,
    CliLoginService,
    LoginError,
    codex_logged_in,
    open_window,
    sign_in_command,
)
from ai_usage_monitor.services.runtime import Runtime
from ai_usage_monitor.services.speedtest import CliInfo

HEADERS = {"x-aium-client": "dashboard"}
windows_only = pytest.mark.skipif(sys.platform != "win32", reason="batch file")


class FakeWindow:
    def __init__(self) -> None:
        self.returncode: int | None = None

    def poll(self) -> int | None:
        return self.returncode


class Desk:
    """A login service whose windows and CLI answers are controlled by the test."""

    def __init__(self, script: Path) -> None:
        self.opened: list[tuple[str, str]] = []
        self.checks = 0
        self.signed_in: dict[str, bool | None] = {"codex": True, "claude": False}
        self.missing: set[str] = set()
        self.windows: dict[str, FakeWindow] = {}

        def discover(provider: str) -> CliInfo:
            if provider in self.missing:
                return CliInfo(provider, None, None, f"{provider} not found")
            return CliInfo(provider, (f"C:/synthetic/{provider}.exe",), "path")

        def check(provider: str) -> Any:
            def run(_: tuple[str, ...]) -> bool | None:
                self.checks += 1
                return self.signed_in[provider], "active" if self.signed_in[provider] else "unknown"

            return run

        def opener(_: Path, provider: str, cli: str) -> Any:
            self.opened.append((provider, cli))
            self.windows[provider] = FakeWindow()
            return self.windows[provider]

        self.service = CliLoginService(discover, {p: check(p) for p in ("codex", "claude")}, opener, script)


@pytest.fixture
def desk(tmp_path: Path) -> Desk:
    script = tmp_path / "login.bat"
    script.write_text("@echo off\n")
    return Desk(script)


def test_manual_guard_only_reads_fresh_checks_for_same_cli(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> None:
    command = ("C:/synthetic/codex.exe",)
    assert not desk.service.ready("codex", command, False)
    desk.service.entry("codex", False)
    assert desk.service.ready("codex", command, False)
    assert not desk.service.ready("codex", ("changed.exe",), False)
    monkeypatch.setattr("ai_usage_monitor.services.cli_login.STATE_TTL_S", 0.0)
    assert not desk.service.ready("codex", command, False)
    assert desk.checks == 1


def test_scheduled_guard_rechecks_without_a_dashboard(desk: Desk) -> None:
    command = ("C:/synthetic/claude.exe",)
    assert not desk.service.ready("claude", command, True)
    desk.signed_in["claude"] = True
    assert desk.service.ready("claude", command, True)
    desk.service.open("claude")
    assert not desk.service.ready("claude", command, False)
    assert desk.checks == 2


def test_open_reports_the_window_until_it_closes(desk: Desk) -> None:
    desk.service.open("claude")
    assert desk.opened == [("claude", "C:/synthetic/claude.exe")]
    assert desk.service.status()["clis"]["claude"]["window_open"] is True
    with pytest.raises(LoginError) as again:
        desk.service.open("claude")
    assert again.value.category == "already_open" and len(desk.opened) == 1

    desk.windows["claude"].returncode = 0
    desk.signed_in["claude"] = True
    after = desk.service.status(refresh=True)["clis"]
    assert after["claude"] == {
        "available": True,
        "source": "path",
        "signed_in": True,
        "subscription": "active",
        "window_open": False,
        "login_command": "claude auth login",
    }
    assert after["codex"]["window_open"] is False
    desk.service.open("claude")
    assert len(desk.opened) == 2


def test_sign_in_state_is_cached_until_refresh(desk: Desk) -> None:
    desk.service.status()
    desk.service.status()
    assert desk.checks == 2  # one per provider
    desk.service.status(refresh=True)
    assert desk.checks == 4


def test_missing_cli_and_missing_script(desk: Desk) -> None:
    desk.missing.add("codex")
    entry = desk.service.status()["clis"]["codex"]
    assert entry == {
        "available": False,
        "source": None,
        "signed_in": None,
        "subscription": "unknown",
        "window_open": False,
        "login_command": None,
    }
    with pytest.raises(LoginError) as missing:
        desk.service.open("codex")
    assert missing.value.category == "cli_missing"
    desk.service.script.unlink()
    with pytest.raises(LoginError) as script:
        desk.service.open("claude")
    assert script.value.category == "script_missing" and not desk.opened


@pytest.mark.parametrize(
    ("code", "text", "expected"),
    [(0, "Logged in using an account", True), (1, "Not logged in", False), (1, "config error", None)],
)
def test_codex_state_comes_from_exit_code(tmp_path: Path, code: int, text: str, expected: bool | None) -> None:
    fake = tmp_path / "fake.py"
    fake.write_text(
        f"import sys\nassert sys.argv[1:] == ['login', 'status']\nprint({text!r}, file=sys.stderr)\nsys.exit({code})\n"
    )
    assert codex_logged_in((sys.executable, str(fake))) is expected


def test_codex_state_is_unknown_when_the_cli_cannot_start(tmp_path: Path) -> None:
    assert codex_logged_in((str(tmp_path / "absent.exe"),)) is None


@pytest.fixture
def client(tmp_path: Path, desk: Desk) -> Iterator[TestClient]:
    runtime = Runtime(AppConfig(data_dir=tmp_path / "data", port=8798, roots=[], collect=False))
    runtime.cli_login = desk.service
    with TestClient(create_app(runtime, EventHub(), extra_hosts=("testserver",))) as c:
        yield c
    runtime.stop()


def test_api_only_opens_known_providers_for_the_dashboard(client: TestClient, desk: Desk) -> None:
    assert client.post("/api/v1/cli-login/codex").status_code == 403
    foreign = client.post("/api/v1/cli-login/codex", headers={**HEADERS, "origin": "https://evil.example"})
    assert foreign.status_code == 403
    for name in ("gemini", "codex%20%26%20calc", "CODEX"):
        assert client.post(f"/api/v1/cli-login/{name}", headers=HEADERS).status_code == 422
    assert desk.opened == []

    assert client.post("/api/v1/cli-login/codex", headers=HEADERS).json() == {"provider": "codex", "window_open": True}
    assert client.post("/api/v1/cli-login/codex", headers=HEADERS).status_code == 409
    body = client.get("/api/v1/cli-login").json()
    assert set(body["clis"]) == {"codex", "claude"} and body["clis"]["codex"]["window_open"] is True


def fake_cli(folder: Path, code: int) -> tuple[Path, Path]:
    """A stand-in CLI that only writes down how it was called."""
    folder.mkdir(parents=True)
    seen = folder / "seen.txt"
    cli = folder / "fake cli.cmd"
    cli.write_text(f'@echo off\n>"%~dp0seen.txt" echo %*\nexit /b {code}\n')
    return cli, seen


@windows_only
@pytest.mark.parametrize(("provider", "arguments"), [("codex", "login"), ("claude", "auth login")])
def test_script_runs_the_providers_own_sign_in(tmp_path: Path, provider: str, arguments: str) -> None:
    cli, seen = fake_cli(tmp_path / "with space (x86) & more", 0)
    env = {**os.environ, "AIUM_LOGIN_CLI": str(cli)}
    done = subprocess.run(
        ["cmd.exe", "/d", "/c", str(SCRIPT), provider], env=env, input=b"", capture_output=True, timeout=30
    )
    assert done.returncode == 0, done.stdout
    assert seen.read_text().strip() == arguments
    assert b"is signed in" in done.stdout


@windows_only
def test_script_says_when_sign_in_was_not_completed(tmp_path: Path) -> None:
    cli, _ = fake_cli(tmp_path / "cli", 3)
    env = {**os.environ, "AIUM_LOGIN_CLI": str(cli)}
    done = subprocess.run(
        ["cmd.exe", "/d", "/c", str(SCRIPT), "claude"], env=env, input=b"", capture_output=True, timeout=30
    )
    assert done.returncode == 3
    assert b"was not completed" in done.stdout and b"is signed in" not in done.stdout


@windows_only
def test_window_starts_the_script_from_a_path_with_spaces(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    folder = tmp_path / "app folder (1)"
    folder.mkdir()
    script = folder / "login.bat"
    script.write_text('@echo off\n>"%~dp0seen.txt" echo %1 %AIUM_LOGIN_CLI%\n')
    # The same call without the visible window.
    monkeypatch.setattr("ai_usage_monitor.services.cli_login.CREATE_NEW_CONSOLE", 0x08000000)
    assert open_window(script, "codex", "C:/synthetic/codex.exe").wait(20) == 0
    assert (folder / "seen.txt").read_text().split() == ["codex", "C:/synthetic/codex.exe"]


def test_sign_in_command_uses_the_short_name_only_where_it_works() -> None:
    assert sign_in_command(CliInfo("codex", ("C:/on path/codex.EXE",), "path")) == "codex login"
    # npm puts codex.ps1 next to codex.cmd, and PowerShell would pick the script it is not allowed to run.
    assert sign_in_command(CliInfo("codex", ("C:/npm/codex.cmd",), "path")) == "& 'C:/npm/codex.cmd' login"
    fresh = sign_in_command(CliInfo("claude", ("C:/Users/O'Neil/claude.exe",), "claude-native"))
    assert fresh == "& 'C:/Users/O''Neil/claude.exe' auth login"


@windows_only
def test_sign_in_command_runs_in_powershell(tmp_path: Path) -> None:
    cli, seen = fake_cli(tmp_path / "O'Neil & (co)", 0)
    line = sign_in_command(CliInfo("claude", (str(cli),), "claude-native"))
    assert line is not None
    subprocess.run(["powershell.exe", "-NoProfile", "-Command", line], stdin=subprocess.DEVNULL, timeout=60, check=True)
    assert seen.read_text().strip() == "auth login"


def new_pc(tmp_path: Path) -> dict[str, str]:
    """The environment of someone who has neither CLI."""
    env = {k: v for k, v in os.environ.items() if k.upper() not in {"PATH", "AIUM_LOGIN_CLI"}}
    folders = {"APPDATA": "roaming", "LOCALAPPDATA": "local", "USERPROFILE": "home"}
    return {**env, "PATH": "", **{k: str(tmp_path / v) for k, v in folders.items()}}


@windows_only
@pytest.mark.parametrize(
    ("provider", "command"),
    [
        ("codex", b'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"'),
        ("claude", b"irm https://claude.ai/install.ps1 | iex"),
    ],
)
def test_script_shows_how_to_install_a_missing_cli(tmp_path: Path, provider: str, command: bytes) -> None:
    done = subprocess.run(
        [os.environ["COMSPEC"], "/d", "/c", str(SCRIPT), provider],
        env=new_pc(tmp_path),
        input=b"",
        capture_output=True,
        timeout=30,
    )
    assert done.returncode == 2
    assert command in [line.strip() for line in done.stdout.splitlines()]


@windows_only
def test_script_finds_codex_from_the_official_installer(tmp_path: Path) -> None:
    installed = tmp_path / "local/Programs/OpenAI/Codex/bin/codex.exe"
    installed.parent.mkdir(parents=True)
    # Any program that ends by itself will do: here it only has to be found and started.
    shutil.copy(Path(os.environ["SYSTEMROOT"]) / "System32" / "where.exe", installed)
    done = subprocess.run(
        [os.environ["COMSPEC"], "/d", "/c", str(SCRIPT), "codex"],
        env=new_pc(tmp_path),
        input=b"",
        capture_output=True,
        timeout=30,
    )
    assert done.returncode != 2
    assert b"was not found on this PC" not in done.stdout and b"Sign in to Codex" in done.stdout


def test_plan_evidence_is_separate_from_sign_in() -> None:
    from ai_usage_monitor.services.cli_login import codex_plan
    from ai_usage_monitor.services.speedtest import claude_plan

    old = {"authMethod": "claude.ai", "apiProvider": "firstParty", "subscriptionType": "pro", "planTier": "pro"}
    assert claude_plan(old) == "unknown"
    assert claude_plan({**old, "subscriptionStatus": "expired"}) == "inactive"
    assert claude_plan({**old, "subscriptionStatus": "active"}) == "active"
    assert claude_plan({**old, "isSubscriptionActive": False}) == "inactive"
    assert codex_plan({"account": {"type": "chatgpt", "planType": "plus"}}) == (True, "plan")
    assert codex_plan({"account": {"type": "chatgpt", "planType": "free"}}) == (True, "inactive")
    assert codex_plan({"account": None}) == (False, "unknown")
