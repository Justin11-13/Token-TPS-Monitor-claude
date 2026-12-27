"""Bundled files and self-start commands, for a source checkout and for the packaged ``.exe``."""

from __future__ import annotations

import sys
from pathlib import Path


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def resource_root() -> Path:
    """Folder that holds ``frontend/dist`` and ``scripts``: the repository, or the unpacked bundle."""
    bundle = getattr(sys, "_MEIPASS", None)
    if is_frozen() and bundle:
        return Path(bundle)
    # Repository layout: backend/src/ai_usage_monitor/bundle.py
    return Path(__file__).resolve().parents[3]


def windowless_python() -> str:
    exe = Path(sys.executable)
    if exe.name.lower() == "python.exe" and exe.with_name("pythonw.exe").is_file():
        return str(exe.with_name("pythonw.exe"))
    return str(exe)


def self_command(*args: str) -> list[str]:
    """Command line that runs this application again without a console window."""
    if is_frozen():
        return [sys.executable, *args]
    return [windowless_python(), "-m", "ai_usage_monitor", *args]
