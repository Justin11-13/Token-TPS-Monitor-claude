"""Opens a provider's own CLI sign-in in a visible window, for people who do not use a terminal.

The window runs ``scripts/login.bat``, which can also be double-clicked. The CLI opens the browser and keeps
the sign-in in its own store; this app reads back only whether the CLI is signed in. Installing a CLI is left to the
person: the dashboard and the window show the provider's command, and nothing here runs it.
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from ai_usage_monitor.bundle import resource_root
from ai_usage_monitor.services.speedtest import CREATE_NO_WINDOW, CliInfo, claude_logged_in, discover_cli

PROVIDERS = ("codex", "claude")
ARGUMENTS = {"codex": "login", "claude": "auth login"}
SCRIPT = resource_root() / "scripts" / "login.bat"
CREATE_NEW_CONSOLE = 0x00000010
STATE_TTL_S = 30.0


class LoginError(Exception):
    def __init__(self, category: str, message: str) -> None:
        super().__init__(message)
        self.category = category
        self.message = message


def codex_logged_in(command: tuple[str, ...]) -> bool | None:
    """``codex login status`` answers with its exit code. The text may name the kind of account, so it is only
    searched for "not logged in" and never kept."""
    try:
        proc = subprocess.run(
            [*command, "login", "status"],
            capture_output=True,
            timeout=20,
            creationflags=CREATE_NO_WINDOW,
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode == 0:
        return True
    return False if b"not logged in" in (proc.stdout + proc.stderr).lower() else None


def sign_in_command(info: CliInfo) -> str | None:
    """The same sign-in as a line for PowerShell. The short name is only given for an .exe on PATH: right after an
    install it is not there yet, and for npm it would start a .ps1 file, which Windows blocks by default."""
    if info.command is None:
        return None
    path = info.command[0]
    if info.source == "path" and path.lower().endswith(".exe"):
        return f"{info.provider} {ARGUMENTS[info.provider]}"
    quoted = path.replace("'", "''")
    return f"& '{quoted}' {ARGUMENTS[info.provider]}"


def open_window(script: Path, provider: str, cli: str) -> subprocess.Popen[bytes]:
    """The command line holds only the script path and a provider name from ``PROVIDERS``."""
    if sys.platform != "win32":
        raise LoginError("unsupported", "The sign-in window is only available on Windows")
    shell = os.environ.get("COMSPEC") or "cmd.exe"
    return subprocess.Popen(
        f'"{shell}" /d /s /c ""{script}" {provider}"',
        cwd=Path.home(),
        env={**os.environ, "AIUM_LOGIN_CLI": cli},
        creationflags=CREATE_NEW_CONSOLE,
    )


class CliLoginService:
    def __init__(
        self,
        discover: Callable[[str], CliInfo] = discover_cli,
        checks: dict[str, Callable[[tuple[str, ...]], bool | None]] | None = None,
        opener: Callable[[Path, str, str], subprocess.Popen[bytes]] = open_window,
        script: Path = SCRIPT,
    ) -> None:
        self.discover = discover
        self.checks = checks or {"codex": codex_logged_in, "claude": claude_logged_in}
        self.opener = opener
        self.script = script
        self._lock = threading.Lock()
        self._check_locks = {p: threading.Lock() for p in PROVIDERS}
        self._windows: dict[str, subprocess.Popen[bytes]] = {}
        self._states: dict[str, tuple[tuple[str, ...], float, bool | None]] = {}

    def status(self, refresh: bool = False) -> dict[str, Any]:
        with ThreadPoolExecutor(len(PROVIDERS)) as pool:
            entries = pool.map(lambda p: self._entry(p, refresh), PROVIDERS)
            return {"script": str(self.script), "clis": dict(zip(PROVIDERS, entries, strict=True))}

    def open(self, provider: str) -> None:
        if provider not in PROVIDERS:
            raise LoginError("unknown_provider", "provider must be codex or claude")
        info = self.discover(provider)
        if info.command is None:
            raise LoginError("cli_missing", info.note or "CLI not found")
        if not self.script.is_file():
            raise LoginError("script_missing", f"The sign-in script is missing: {self.script}")
        with self._lock:
            if self._window_open(provider):
                raise LoginError("already_open", "The sign-in window is already open")
            try:
                self._windows[provider] = self.opener(self.script, provider, info.command[0])
            except OSError as exc:
                raise LoginError("not_opened", "The sign-in window could not be opened") from exc

    def _window_open(self, provider: str) -> bool:
        window = self._windows.get(provider)
        return window is not None and window.poll() is None

    def _entry(self, provider: str, refresh: bool) -> dict[str, Any]:
        info = self.discover(provider)
        # Read first: a window that closes during the check is then reported once more, never missed.
        window_open = self._window_open(provider)
        signed_in = self._signed_in(provider, info.command, refresh) if info.command is not None else None
        return {
            "available": info.command is not None,
            "source": info.source,
            "signed_in": signed_in,
            "window_open": window_open,
            "login_command": sign_in_command(info),
        }

    def _signed_in(self, provider: str, command: tuple[str, ...], refresh: bool) -> bool | None:
        asked = time.monotonic()
        with self._check_locks[provider]:
            known = self._states.get(provider)
            # With refresh, only a check that finished while this one waited is fresh enough.
            oldest = asked if refresh else asked - STATE_TTL_S
            if known is not None and known[0] == command and known[1] > oldest:
                return known[2]
            state = self.checks[provider](command)
            self._states[provider] = (command, time.monotonic(), state)
            return state
