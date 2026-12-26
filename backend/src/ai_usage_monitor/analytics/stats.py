"""Sample statistics used by the benchmark (fixed rules, covered by tests)."""

from __future__ import annotations

import math
from collections.abc import Sequence


def quantile(values: Sequence[float], q: float) -> float | None:
    """Hyndman-Fan Type 7 (linear interpolation between closest ranks), as used by NumPy/R default."""
    if not values:
        return None
    if not 0 <= q <= 1:
        raise ValueError("q must be within [0, 1]")
    data = sorted(values)
    h = (len(data) - 1) * q
    lo = math.floor(h)
    hi = math.ceil(h)
    return data[lo] + (h - lo) * (data[hi] - data[lo])


def mean(values: Sequence[float]) -> float | None:
    return sum(values) / len(values) if values else None
