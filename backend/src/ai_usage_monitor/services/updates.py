"""Opt-in check for a newer published version.

Asks GitHub for this project's latest Release and compares version numbers. Nothing is downloaded or installed,
and the request carries no usage data, version or identifier of this PC. While the setting is off, no request is
made at all. The result lives in memory only.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from typing import Any

REPOSITORY = "Justin11-13/Token-TPS-Monitor-claude"
LATEST_URL = f"https://api.github.com/repos/{REPOSITORY}/releases/latest"
RELEASE_PAGE = f"https://github.com/{REPOSITORY}/releases/tag/"
TIMEOUT_S = 6
MAX_RESPONSE_BYTES = 512 * 1024
CHECK_INTERVAL_S = 24 * 3600
RETRY_INTERVAL_S = 3600
# "Check now" cannot be used to send requests in a tight loop.
REFRESH_FLOOR_S = 20
_TAG = re.compile(r"v?(\d{1,6}(?:\.\d{1,6}){0,3})")


class UpdateCheckError(Exception):
    def __init__(self, category: str) -> None:
        super().__init__(category)
        self.category = category


def parse_version(text: str) -> tuple[int, ...] | None:
    """``v1.2`` -> ``(1, 2, 0, 0)``. Pre-release or unknown formats are not compared, so they give ``None``."""
    match = _TAG.fullmatch(text)
    if match is None:
        return None
    parts = [int(p) for p in match[1].split(".")]
    return tuple(parts + [0] * (4 - len(parts)))


def fetch_latest_tag() -> str:
    """Tag of the latest full Release. GitHub leaves drafts and pre-releases out of this answer."""
    request = urllib.request.Request(
        LATEST_URL, headers={"Accept": "application/vnd.github+json", "User-Agent": "ai-usage-monitor"}
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            body = json.loads(response.read(MAX_RESPONSE_BYTES))
    except urllib.error.HTTPError as exc:
        exc.close()
        category = {404: "not_published", 403: "rate_limited", 429: "rate_limited"}.get(exc.code, "unreachable")
        raise UpdateCheckError(category) from exc
    except OSError as exc:
        raise UpdateCheckError("unreachable") from exc
    except ValueError as exc:
        raise UpdateCheckError("unreadable") from exc
    tag = body.get("tag_name") if isinstance(body, dict) else None
    if not isinstance(tag, str):
        raise UpdateCheckError("unreadable")
    return tag


class UpdateService:
    def __init__(
        self,
        enabled: Callable[[], bool],
        fetch: Callable[[], str] = fetch_latest_tag,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._enabled = enabled
        self._fetch = fetch
        self._clock = clock
        self._lock = threading.Lock()
        self._tag: str | None = None
        self._error: str | None = None
        self._checked_at: float | None = None

    def status(self, current: str, refresh: bool = False) -> dict[str, Any]:
        """Checks at most once a day (hourly after a failure) and only when the dashboard asks."""
        if not self._enabled():
            return self._report(current, enabled=False)
        # One check at a time: a second page waits for the first answer instead of asking again.
        with self._lock:
            if self._due(refresh):
                self._check()
            return self._report(current, enabled=True)

    def _due(self, refresh: bool) -> bool:
        if self._checked_at is None:
            return True
        wait = REFRESH_FLOOR_S if refresh else RETRY_INTERVAL_S if self._error else CHECK_INTERVAL_S
        # A clock that was set back must not postpone the next check indefinitely.
        return not 0 <= self._clock() - self._checked_at < wait

    def _check(self) -> None:
        try:
            tag = self._fetch()
            if parse_version(tag) is None:
                raise UpdateCheckError("unreadable")
            self._tag, self._error = tag, None
        except UpdateCheckError as exc:
            # A version that was already seen stays known while GitHub cannot be reached.
            self._error = exc.category
        self._checked_at = self._clock()

    def _report(self, current: str, enabled: bool) -> dict[str, Any]:
        tag = self._tag if enabled else None
        latest = parse_version(tag) if tag else None
        installed = parse_version(current)
        return {
            "enabled": enabled,
            "current": current,
            "latest": tag.removeprefix("v") if tag else None,
            "update_available": latest is not None and installed is not None and latest > installed,
            # Built from the validated tag: the address never comes from the response.
            "url": RELEASE_PAGE + tag if tag else None,
            "checked_at": self._checked_at if enabled else None,
            "error": self._error if enabled else None,
        }
