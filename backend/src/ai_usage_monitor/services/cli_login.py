"""Opens a provider's own CLI sign-in in a visible window, for people who do not use a terminal.

The window runs ``scripts/login.bat``, which can also be double-clicked. The CLI opens the browser and keeps
the sign-in in its own store; this app reads back only login and subscription verdicts. Installing a CLI is left to the
person: the dashboard and the window show the provider's command, and nothing here runs it.
"""

from __future__ import annotations

import json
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
from ai_usage_monitor.services.speedtest import CREATE_NO_WINDOW, CliInfo, claude_access, discover_cli

PROVIDERS = ("codex", "claude")
ARGUMENTS = {"codex": "login", "claude": "auth login"}
SCRIPT = resource_root() / "scripts" / "login.bat"
CREATE_NEW_CONSOLE = 0x00000010
STATE_TTL_S = 30.0
# Leave room for the next automatic check before a positive result expires.
PROBE_CACHE_S = 10.0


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


def codex_access(command: tuple[str, ...]) -> tuple[bool | None, str]:
    """Read the CLI's account metadata only. Never create a thread or send a prompt."""
    cmd = [*command, "app-server", "-c", "features.plugins=false", "-c", "features.apps=false",
           "-c", "features.hooks=false"]
    try:
        with subprocess.Popen(
            cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            creationflags=CREATE_NO_WINDOW,
        ) as proc:
            guard = threading.Timer(8, proc.kill)
            guard.start()
            try:
                assert proc.stdin and proc.stdout
                stream = proc.stdin

                def send(message: dict[str, Any]) -> None:
                    stream.write(json.dumps(message).encode() + b"\n")
                    stream.flush()

                info = {"name": "ai-usage-monitor", "version": "0.2.0"}
                send({"id": 1, "method": "initialize", "params": {"clientInfo": info}})
                for raw in proc.stdout:
                    msg = json.loads(raw)
                    if not isinstance(msg, dict) or "method" in msg:
                        continue
                    if "error" in msg:
                        break
                    if msg.get("id") == 1:
                        send({"method": "initialized"})
                        send({"id": 2, "method": "account/read", "params": {"refreshToken": False}})
                    elif msg.get("id") == 2:
                        return codex_plan(msg.get("result"))
            finally:
                guard.cancel()
                if proc.poll() is None:
                    proc.kill()
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None, "unknown"


def codex_plan(result: Any) -> tuple[bool | None, str]:
    if not isinstance(result, dict) or "account" not in result:
        return None, "unknown"
    account = result["account"]
    if account is None:
        return False, "unknown"
    if not isinstance(account, dict) or account.get("type") != "chatgpt":
        return None, "unknown"
    tier = str(account.get("planType", "")).lower()
    if tier in {"free", "expired", "inactive"}:
        return True, "inactive"
    if tier in {"plus", "pro", "team", "business", "enterprise", "edu", "go", "prolite", "pro_lite"}:
        return True, "plan"
    return True, "unknown"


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
        checks: dict[str, Callable[[tuple[str, ...]], bool | tuple[bool | None, str] | None]] | None = None,
        opener: Callable[[Path, str, str], subprocess.Popen[bytes]] = open_window,
        script: Path = SCRIPT,
    ) -> None:
        self.discover = discover
        self.checks = checks or {"codex": codex_access, "claude": claude_access}
        self.opener = opener
        self.script = script
        self._lock = threading.Lock()
        self._check_locks = {p: threading.Lock() for p in PROVIDERS}
        self._windows: dict[str, subprocess.Popen[bytes]] = {}
        self._states: dict[str, tuple[tuple[str, ...], float, bool | None, str]] = {}

    def status(self, refresh: bool = False) -> dict[str, Any]:
        with ThreadPoolExecutor(len(PROVIDERS)) as pool:
            entries = pool.map(lambda p: self.entry(p, refresh), PROVIDERS)
            return {"script": str(self.script), "clis": dict(zip(PROVIDERS, entries, strict=True))}

    def ready(self, provider: str, command: tuple[str, ...], scheduled: bool) -> bool:
        """Manual starts only consume an existing positive check. No subprocess or waiting."""
        if scheduled:
            self._access(provider, command, True)
        known = self._states.get(provider)
        return (
            known is not None and known[0] == command and known[2] is True
            and (known[3] == "active" or (provider == "codex" and known[3] == "plan"))
            and time.monotonic() - known[1] < STATE_TTL_S and not self._window_open(provider)
        )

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
                self._states.pop(provider, None)
            except OSError as exc:
                raise LoginError("not_opened", "The sign-in window could not be opened") from exc

    def _window_open(self, provider: str) -> bool:
        window = self._windows.get(provider)
        return window is not None and window.poll() is None

    def entry(self, provider: str, refresh: bool) -> dict[str, Any]:
        info = self.discover(provider)
        # Read first: a window that closes during the check is then reported once more, never missed.
        window_open = self._window_open(provider)
        signed_in, plan = self._access(provider, info.command, refresh) if info.command else (None, "unknown")
        return {
            "available": info.command is not None,
            "source": info.source,
            "signed_in": signed_in,
            "subscription": plan,
            "window_open": window_open,
            "login_command": sign_in_command(info),
        }

    def _access(self, provider: str, command: tuple[str, ...], refresh: bool) -> tuple[bool | None, str]:
        asked = time.monotonic()
        with self._check_locks[provider]:
            known = self._states.get(provider)
            # With refresh, only a check that finished while this one waited is fresh enough.
            oldest = asked if refresh else asked - PROBE_CACHE_S
            if known is not None and known[0] == command and known[1] > oldest:
                return known[2], known[3]
            result = self.checks[provider](command)
            if isinstance(result, tuple):
                state, plan = result
            else:
                state, plan = result, "unknown"
            self._states[provider] = (command, time.monotonic(), state, plan)
            return state, plan
