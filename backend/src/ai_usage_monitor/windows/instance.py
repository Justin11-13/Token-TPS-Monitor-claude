"""Single-instance guard and instance identity.

A Windows named mutex (scoped to the data directory) prevents a second backend. The instance file
records identity data that the launcher verifies against ``/api/v1/health`` before trusting it;
a PID or port alone is never treated as proof of identity.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

INSTANCE_FILE = "instance.json"


@dataclass(slots=True)
class InstanceInfo:
    instance_id: str
    pid: int
    port: int
    host: str
    started_at: float
    executable: str
    data_dir: str


def mutex_name(data_dir: Path) -> str:
    digest = hashlib.blake2b(str(data_dir.resolve()).lower().encode(), digest_size=8).hexdigest()
    return f"Local\\AIUsageMonitor-{digest}"


class InstanceLock:
    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir
        self._handle: Any = None
        self._fallback: Any = None

    def acquire(self) -> bool:
        if sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
            kernel32.CreateMutexW.restype = wintypes.HANDLE
            handle = kernel32.CreateMutexW(None, True, mutex_name(self.data_dir))
            if not handle:
                return False
            if ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
                kernel32.CloseHandle(handle)
                return False
            self._handle = handle
            return True
        # Non-Windows development fallback: exclusive lock file.
        self.data_dir.mkdir(parents=True, exist_ok=True)
        try:
            self._fallback = os.open(self.data_dir / "instance.lock", os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            return False
        return True

    def release(self) -> None:
        if self._handle is not None:
            import ctypes

            ctypes.WinDLL("kernel32").CloseHandle(self._handle)
            self._handle = None
        if self._fallback is not None:
            os.close(self._fallback)
            (self.data_dir / "instance.lock").unlink(missing_ok=True)
            self._fallback = None


def write_instance(data_dir: Path, info: InstanceInfo) -> None:
    path = data_dir / INSTANCE_FILE
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(asdict(info)), encoding="utf-8")
    os.replace(tmp, path)


def read_instance(data_dir: Path) -> InstanceInfo | None:
    try:
        data = json.loads((data_dir / INSTANCE_FILE).read_text(encoding="utf-8"))
        return InstanceInfo(**data)
    except (OSError, ValueError, TypeError):
        return None


def clear_instance(data_dir: Path, instance_id: str) -> None:
    info = read_instance(data_dir)
    if info is not None and info.instance_id == instance_id:
        (data_dir / INSTANCE_FILE).unlink(missing_ok=True)


def new_info(instance_id: str, host: str, port: int, data_dir: Path) -> InstanceInfo:
    return InstanceInfo(
        instance_id=instance_id,
        pid=os.getpid(),
        port=port,
        host=host,
        started_at=time.time(),
        executable=sys.executable,
        data_dir=str(data_dir),
    )
