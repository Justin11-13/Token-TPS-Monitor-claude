"""Controlled restart / full exit of this backend (requested from the dashboard or the launcher).

Restart = graceful stop (collector drains, transactions commit, the instance lock is released) followed
by a fresh process started with the same arguments. Only this application's own process is affected;
nothing is ever terminated by PID or port.
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
import threading
from typing import Any

from ai_usage_monitor.bundle import is_frozen, self_command

log = logging.getLogger(__name__)

DETACHED_PROCESS = 0x00000008
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_BREAKAWAY_FROM_JOB = 0x01000000


class Lifecycle:
    def __init__(self) -> None:
        self.action: str | None = None
        self._server: Any = None
        self._lock = threading.Lock()

    def attach(self, server: Any) -> None:
        self._server = server

    def request(self, action: str) -> bool:
        """Ask the running server to stop; ``action`` is ``restart`` or ``shutdown``."""
        if action not in ("restart", "shutdown"):
            raise ValueError(action)
        with self._lock:
            if self.action is not None or self._server is None:
                return False
            self.action = action
            self._server.should_exit = True
            log.info("backend %s requested", action)
            return True


def relaunch_command() -> list[str]:
    """The exact interpreter (or packaged .exe) and arguments this process was started with."""
    if is_frozen():
        return self_command(*sys.argv[1:])
    return [sys.executable, *sys.orig_argv[1:]]


def relaunch() -> bool:
    """Start the replacement process detached from this one (it outlives the current process)."""
    return spawn_detached(relaunch_command())


def spawn_detached(cmd: list[str], cwd: str | None = None) -> bool:
    """Start a process without a console window that survives its parent."""
    kwargs: dict[str, Any] = {
        "cwd": cwd,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "close_fds": True,
    }
    if is_frozen() and cmd[0] == sys.executable:
        # The new process must unpack its own copy: ours is deleted when this process exits.
        kwargs["env"] = {**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"}
    if sys.platform == "win32":
        flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        for extra in (CREATE_BREAKAWAY_FROM_JOB, 0):
            try:
                subprocess.Popen(cmd, creationflags=flags | extra, **kwargs)
                return True
            except OSError:
                continue
        log.error("could not start a detached backend process")
        return False
    subprocess.Popen(cmd, start_new_session=True, **kwargs)
    return True
