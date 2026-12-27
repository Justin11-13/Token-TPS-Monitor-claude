"""Windowless launcher for desktop shortcuts (``pythonw.exe -m ai_usage_monitor launch``) and the packaged .exe.

* An instance is trusted only when ``instance.json`` and ``/api/v1/health`` report the same instance id.
* Otherwise the backend is started detached and without a console; a port used by any other program is
  skipped (never taken over, never terminated).
* The dashboard opens in the requested browser; automatic selection prefers Chrome.
* Each open gets a fresh URL, so a running browser cannot reuse the old dashboard document.
* Problems are shown in a message box because there is no terminal.
"""

from __future__ import annotations

import contextlib
import json
import shutil
import socket
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path
from typing import Literal
from urllib.parse import urlencode

from ai_usage_monitor.bundle import is_frozen, self_command
from ai_usage_monitor.services.lifecycle import spawn_detached
from ai_usage_monitor.windows.instance import InstanceInfo, read_instance

APP_ID = "ai-usage-monitor"
TITLE = "AI Usage Monitor"
PORT_CANDIDATES = range(8000, 8021)
START_TIMEOUT_S = 60
STOP_TIMEOUT_S = 20
Browser = Literal["auto", "chrome", "edge"]


def health(port: int) -> dict[str, object] | None:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/health", timeout=2) as resp:
            data = json.loads(resp.read())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def is_ours(info: InstanceInfo | None) -> bool:
    if info is None:
        return False
    h = health(info.port)
    return bool(h and h.get("app") == APP_ID and h.get("instance_id") == info.instance_id)


def port_busy(port: int) -> bool:
    """Busy if something accepts connections there or the port cannot be bound (e.g. a full backlog)."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        if s.connect_ex(("127.0.0.1", port)) == 0:
            return True
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", port))
        except OSError:
            return True
    return False


def choose_port(preferred: int | None) -> int | None:
    if preferred is not None:
        return None if port_busy(preferred) else preferred
    return next((p for p in PORT_CANDIDATES if not port_busy(p)), None)


def dashboard_built() -> bool:
    from ai_usage_monitor.services.server import default_static_dir

    return default_static_dir() is not None


def dashboard_url(port: int) -> str:
    """Version the document and force a fresh navigation, even when the browser is already running."""
    from ai_usage_monitor.services.server import default_static_dir

    params = {"launch": str(time.time_ns())}
    static_dir = default_static_dir()
    if static_dir is not None:
        # A rebuild can briefly replace index.html; the per-open URL still bypasses the old document.
        with contextlib.suppress(OSError):
            params["build"] = str((static_dir / "index.html").stat().st_mtime_ns)
    return f"http://127.0.0.1:{port}/?{urlencode(params)}"


def browser_executable(preference: Browser) -> str | None:
    candidates = {
        "chrome": (
            Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
            Path(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
            Path.home() / "AppData/Local/Google/Chrome/Application/chrome.exe",
        ),
        "edge": (
            Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
            Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        ),
    }
    programs = {"chrome": "chrome", "edge": "msedge"}
    choices = ("chrome", "edge") if preference == "auto" else (preference,)
    for choice in choices:
        installed = next((p for p in candidates[choice] if p.is_file()), None)
        found = str(installed) if installed else shutil.which(programs[choice])
        if found:
            return found
    return None


def open_dashboard(port: int, browser: Browser = "auto") -> bool:
    executable = browser_executable(browser)
    url = dashboard_url(port)
    opened = (
        spawn_detached([executable, f"--app={url}"])
        if executable
        else (webbrowser.open(url) if browser == "auto" else False)
    )
    if not opened:
        name = {"chrome": "Google Chrome", "edge": "Microsoft Edge", "auto": "a browser"}[browser]
        alert(f"Could not open the dashboard in {name}. Check that it is installed. The backend is still running.")
    return opened


def alert(message: str) -> None:
    if sys.platform == "win32":
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, message, TITLE, 0x10)
    else:
        print(message, file=sys.stderr)


def launch(data_dir: Path, port: int | None = None, open_browser: bool = True, browser: Browser = "auto") -> int:
    data_dir.mkdir(parents=True, exist_ok=True)
    current = read_instance(data_dir)
    if is_ours(current):
        assert current is not None
        return 0 if not open_browser or open_dashboard(current.port, browser) else 1
    if not dashboard_built():
        alert("The dashboard has not been built yet.\n\nRun `npm install` and `npm run build` in the frontend folder.")
        return 1
    chosen = choose_port(port)
    if chosen is None:
        alert("No free local port was found (8000-8020), or the requested port is used by another program.")
        return 1
    cmd = self_command("--data-dir", str(data_dir), "serve", "--port", str(chosen))
    if not spawn_detached(cmd, cwd=str(data_dir)):
        alert("The backend could not be started.")
        return 1
    deadline = time.monotonic() + START_TIMEOUT_S
    while time.monotonic() < deadline:
        time.sleep(0.5)
        info = read_instance(data_dir)
        if info is not None and info.port == chosen and is_ours(info):
            return 0 if not open_browser or open_dashboard(chosen, browser) else 1
    hint = "" if is_frozen() else ", or the Python environment is incomplete (run `uv sync` in the backend folder)"
    alert(
        f"The backend did not answer within {START_TIMEOUT_S} seconds.\n\n"
        f"Another copy may already be using this data folder{hint}."
    )
    return 1


def stop(data_dir: Path) -> int:
    """Ask the verified backend of this data folder to exit; nothing is terminated by PID or port."""
    info = read_instance(data_dir)
    if info is None or not is_ours(info):
        return 0
    request = urllib.request.Request(
        f"http://127.0.0.1:{info.port}/api/v1/system/shutdown", method="POST", headers={"X-AIUM-Client": "dashboard"}
    )
    # A backend that is already stopping may refuse or drop the request; only the outcome below counts.
    with contextlib.suppress(OSError):
        urllib.request.urlopen(request, timeout=5).close()
    deadline = time.monotonic() + STOP_TIMEOUT_S
    while time.monotonic() < deadline:
        if not is_ours(info):
            return 0
        time.sleep(0.5)
    alert(f"The backend did not exit within {STOP_TIMEOUT_S} seconds.")
    return 1
