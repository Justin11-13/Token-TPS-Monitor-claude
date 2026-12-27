"""This application's own settings (never Provider configuration)."""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path
from typing import Any

from ai_usage_monitor.analytics.timebuckets import zone
from ai_usage_monitor.repositories.db import connect, transaction

DEFAULTS: dict[str, Any] = {
    "display_timezone": "Asia/Kuala_Lumpur",
    "quota_freshness_minutes": 30,
    "benchmark_min_samples": 20,
    "live_window_minutes": 15,
    "quota_alert_threshold_percent": 80,
    "quota_alerts_enabled": False,
    # Active speed tests send real requests and use quota: the daily schedule is opt-in.
    "speedtest_daily_enabled": False,
    "speedtest_daily_time": "09:00",
    "speedtest_daily_codex": True,
    "speedtest_daily_claude": False,
    "speedtest_codex_model": "",
    "speedtest_claude_model": "",
    # The only request this app sends by itself, so it is opt-in; see services/updates.py.
    "update_check_enabled": False,
}

_INT_BOUNDS = {
    "quota_freshness_minutes": (1, 1440),
    "benchmark_min_samples": (1, 1000),
    "live_window_minutes": (1, 240),
    "quota_alert_threshold_percent": (1, 100),
}


class SettingsError(ValueError):
    pass


def validate(key: str, value: Any) -> Any:
    if key not in DEFAULTS:
        raise SettingsError(f"unknown setting: {key}")
    if key == "display_timezone":
        if not isinstance(value, str):
            raise SettingsError("display_timezone must be a string")
        try:
            zone(value)
        except ValueError as exc:
            raise SettingsError(str(exc)) from exc
        return value
    if key in _INT_BOUNDS:
        lo, hi = _INT_BOUNDS[key]
        if isinstance(value, bool) or not isinstance(value, int) or not lo <= value <= hi:
            raise SettingsError(f"{key} must be an integer in [{lo}, {hi}]")
        return value
    if key == "speedtest_daily_time":
        if not isinstance(value, str) or not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", value):
            raise SettingsError("speedtest_daily_time must be HH:MM")
        return value
    if key in ("speedtest_codex_model", "speedtest_claude_model"):
        if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9._:\-\[\]]{0,120}", value):
            raise SettingsError(f"{key} must be a model id")
        return value
    if isinstance(DEFAULTS[key], bool):
        if not isinstance(value, bool):
            raise SettingsError(f"{key} must be a boolean")
        return value
    raise SettingsError(f"unsupported setting: {key}")


class SettingsStore:
    def __init__(self, db_path: Path, default_timezone: str) -> None:
        self._db_path = db_path
        self._lock = threading.Lock()
        self._defaults = {**DEFAULTS, "display_timezone": default_timezone}

    def all(self) -> dict[str, Any]:
        conn = connect(self._db_path)
        try:
            stored = {r["key"]: json.loads(r["value"]) for r in conn.execute("SELECT key, value FROM settings")}
        finally:
            conn.close()
        out = dict(self._defaults)
        for k, v in stored.items():
            if k in out:
                try:
                    out[k] = validate(k, v)
                except SettingsError:
                    continue
        return out

    def get(self, key: str) -> Any:
        return self.all()[key]

    def update(self, changes: dict[str, Any]) -> dict[str, Any]:
        clean = {k: validate(k, v) for k, v in changes.items()}
        with self._lock:
            conn = connect(self._db_path)
            try:
                with transaction(conn):
                    for k, v in clean.items():
                        conn.execute(
                            "INSERT INTO settings (key, value) VALUES (?, ?) "
                            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                            (k, json.dumps(v)),
                        )
            finally:
                conn.close()
        return self.all()
