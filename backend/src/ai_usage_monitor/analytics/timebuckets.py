"""Local-time bucketing over UTC-stored facts.

Facts are aggregated in SQL into 15-minute UTC bins (every real-world UTC offset is a multiple of
15 minutes) and folded into local day / ISO week (Monday) / month buckets here, so DST and
non-hour offsets stay exact. Every bucket is a half-open interval ``[start, end)``.
"""

from __future__ import annotations

import bisect
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from enum import StrEnum
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

BIN_SECONDS = 900


class Granularity(StrEnum):
    HOUR = "hour"
    DAY = "day"
    WEEK = "week"
    MONTH = "month"


@dataclass(frozen=True, slots=True)
class Bucket:
    label: str
    start: float  # UTC epoch seconds, inclusive
    end: float  # UTC epoch seconds, exclusive


def zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError(f"unknown timezone: {name}") from exc


def local_midnight(d: date, tz: ZoneInfo) -> float:
    return datetime.combine(d, time(0), tzinfo=tz).timestamp()


def local_today(tz: ZoneInfo, now: float) -> date:
    return datetime.fromtimestamp(now, tz=tz).date()


def align(d: date, granularity: Granularity) -> date:
    if granularity is Granularity.WEEK:
        return d - timedelta(days=d.weekday())
    if granularity is Granularity.MONTH:
        return d.replace(day=1)
    return d


def _next(d: date, granularity: Granularity) -> date:
    if granularity is Granularity.WEEK:
        return d + timedelta(days=7)
    if granularity is Granularity.MONTH:
        return date(d.year + (d.month == 12), d.month % 12 + 1, 1)
    return d + timedelta(days=1)


def buckets(tz: ZoneInfo, granularity: Granularity, first: date, last: date) -> list[Bucket]:
    """Buckets covering local dates ``first``..``last`` (inclusive)."""
    if last < first:
        raise ValueError("end date precedes start date")
    if granularity is Granularity.HOUR:
        out = []
        start = local_midnight(first, tz)
        stop = local_midnight(last + timedelta(days=1), tz)
        t = start
        while t < stop:
            local = datetime.fromtimestamp(t, tz=tz)
            out.append(Bucket(local.strftime("%Y-%m-%d %H:00"), t, t + 3600))
            t += 3600
        return out
    out = []
    d = align(first, granularity)
    while d <= last:
        nxt = _next(d, granularity)
        if granularity is Granularity.MONTH:
            label = d.strftime("%Y-%m")
        elif granularity is Granularity.WEEK:
            iso = d.isocalendar()
            label = f"{iso.year}-W{iso.week:02d}"
        else:
            label = d.isoformat()
        out.append(Bucket(label, local_midnight(d, tz), local_midnight(nxt, tz)))
        d = nxt
    return out


class BinFolder:
    """Map 15-minute UTC bins onto buckets."""

    def __init__(self, items: list[Bucket]) -> None:
        self.items = items
        self.starts = [b.start for b in items]

    def index(self, bin_id: int) -> int | None:
        t = bin_id * BIN_SECONDS
        i = bisect.bisect_right(self.starts, t) - 1
        if i < 0 or t >= self.items[i].end:
            return None
        return i


def iso(epoch: float | None) -> str | None:
    if epoch is None:
        return None
    return datetime.fromtimestamp(epoch, tz=UTC).isoformat().replace("+00:00", "Z")
