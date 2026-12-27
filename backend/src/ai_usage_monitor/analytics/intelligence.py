"""Leaderboard and degradation check of the Intelligence Test.

Score = correct answers / graded answers. A question without a usable reply (timeout, provider error, a tool
was used) is not graded and never counts as wrong. Model and effort are always kept apart.

The degradation check compares the newest runs with the earlier runs of the *same* model and effort, question
by question. Each question has its own chance of a correct answer, estimated from the earlier runs with the
Jeffreys prior Beta(1/2, 1/2); the number of correct answers in the newest runs then follows a sum of
beta-binomial distributions. ``p_value`` is the chance of a result this low or lower if nothing had changed.
"""

from __future__ import annotations

import math
import re
from collections import defaultdict
from collections.abc import Iterable, Sequence
from typing import Any, Protocol

from ai_usage_monitor.analytics.stats import mean
from ai_usage_monitor.repositories.intelligence_store import AnswerRow, StoredRun

GRADED = ("correct", "wrong", "no_answer")
MIN_BASELINE_RUNS = 2
LIKELY_P = 0.01
POSSIBLE_P = 0.05
# Runs this close to the newest one describe the same moment: repeating a doubtful run adds evidence to it
# instead of moving into the baseline it is compared with.
RECENT_SECONDS = 24 * 3600.0
WILSON_Z = 1.959963984540054  # 95 %
HISTORY_RUNS = 30
_DATE_SUFFIX = re.compile(r"-\d{4}-?\d{2}-?\d{2}")


class QuestionInfo(Protocol):
    @property
    def id(self) -> str: ...
    @property
    def title(self) -> str: ...
    @property
    def category(self) -> str: ...


Tally = tuple[int, int]  # correct, graded


def tally(answers: Iterable[AnswerRow]) -> Tally:
    graded = [a.outcome for a in answers if a.outcome in GRADED]
    return graded.count("correct"), len(graded)


def wilson(correct: int, graded: int) -> tuple[float, float] | None:
    """95 % Wilson score interval of the pass rate."""
    if graded == 0:
        return None
    z2 = WILSON_Z**2
    rate = correct / graded
    centre = rate + z2 / (2 * graded)
    spread = WILSON_Z * math.sqrt(rate * (1 - rate) / graded + z2 / (4 * graded**2))
    scale = 1 + z2 / graded
    return max(0.0, (centre - spread) / scale), min(1.0, (centre + spread) / scale)


def _beta_binomial(n: int, a: float, b: float) -> list[float]:
    def log_beta(x: float, y: float) -> float:
        return math.lgamma(x) + math.lgamma(y) - math.lgamma(x + y)

    base = log_beta(a, b)
    return [math.comb(n, k) * math.exp(log_beta(k + a, n - k + b) - base) for k in range(n + 1)]


def expected_correct(baseline: dict[str, Tally], recent: dict[str, Tally]) -> list[float]:
    """Distribution of the number of correct answers in the recent runs if nothing had changed."""
    total = [1.0]
    for question, (_, asked) in recent.items():
        correct, graded = baseline.get(question, (0, 0))
        if asked == 0 or graded == 0:
            continue  # nothing to compare this question with
        single = _beta_binomial(asked, correct + 0.5, graded - correct + 0.5)
        combined = [0.0] * (len(total) + asked)
        for i, p in enumerate(total):
            for k, q in enumerate(single):
                combined[i + k] += p * q
        total = combined
    return total


def _by_question(runs: Sequence[StoredRun]) -> dict[str, Tally]:
    answers: dict[str, list[AnswerRow]] = defaultdict(list)
    for _, items in runs:
        for a in items:
            answers[a.question_id].append(a)
    return {q: tally(items) for q, items in answers.items()}


def split_recent(runs: Sequence[StoredRun]) -> tuple[Sequence[StoredRun], Sequence[StoredRun]]:
    """(earlier runs, newest runs). ``runs`` is ordered by time."""
    newest = runs[-1][0].started_at
    earlier = [r for r in runs if r[0].started_at < newest - RECENT_SECONDS]
    if len(earlier) < MIN_BASELINE_RUNS:
        return runs[:-1], runs[-1:]
    return earlier, runs[len(earlier) :]


def degradation(runs: Sequence[StoredRun]) -> dict[str, Any]:
    earlier, recent = split_recent(runs)
    result: dict[str, Any] = {
        "status": "baseline",
        "recent_runs": len(recent),
        "baseline_runs": len(earlier),
        "runs_needed": max(0, MIN_BASELINE_RUNS - len(earlier)),
        "p_value": None,
        "recent_score": None,
        "baseline_score": None,
        "alert_score": None,
        **_effort_change(earlier, recent),
    }
    if len(earlier) < MIN_BASELINE_RUNS:
        return result
    before, now = _by_question(earlier), _by_question(recent)
    shared = [q for q in now if now[q][1] and before.get(q, (0, 0))[1]]
    asked = sum(now[q][1] for q in shared)
    if asked == 0:
        return result
    correct = sum(now[q][0] for q in shared)
    distribution = expected_correct(before, now)
    p_value = min(1.0, math.fsum(distribution[: correct + 1]))
    # Highest number of correct answers that would still raise an alert: how sensitive the check is today.
    alert = None
    cumulative = 0.0
    for k, p in enumerate(distribution):
        cumulative += p
        if cumulative >= POSSIBLE_P:
            break
        alert = k
    result.update(
        status="likely_drop" if p_value < LIKELY_P else "possible_drop" if p_value < POSSIBLE_P else "no_drop",
        p_value=p_value,
        recent_score=correct / asked,
        # Weighted like the recent runs, so both numbers describe the same mix of questions.
        baseline_score=sum(now[q][1] * before[q][0] / before[q][1] for q in shared) / asked,
        alert_score=alert / asked if alert is not None else None,
    )
    return result


def _effort_change(earlier: Sequence[StoredRun], recent: Sequence[StoredRun]) -> dict[str, float | None]:
    """Reasoning tokens and time per question. Less reasoning is a hint for the cause, not a verdict."""

    def per_question(runs: Sequence[StoredRun], column: str) -> dict[str, float]:
        values: dict[str, list[float]] = defaultdict(list)
        for _, answers in runs:
            for a in answers:
                value = getattr(a, column)
                if a.outcome in GRADED and value is not None:
                    values[a.question_id].append(value)
        return {q: sum(v) / len(v) for q, v in values.items()}

    out: dict[str, float | None] = {}
    for column in ("reasoning_tokens", "output_tokens", "duration_ms"):
        before, now = per_question(earlier, column), per_question(recent, column)
        shared = [q for q in now if q in before]
        out[f"recent_{column}"] = mean([now[q] for q in (shared or now)])
        out[f"baseline_{column}"] = mean([before[q] for q in shared])
    return out


def _same_model(requested: str, served: str) -> bool:
    """A dated id (``claude-x-20260101``) or a context suffix (``[1m]``) is the same model."""
    a, b = (m.split("[")[0].lower() for m in (requested, served))
    return a == b or _dated(a, b) or _dated(b, a)


def _dated(model: str, dated: str) -> bool:
    return dated.startswith(model) and _DATE_SUFFIX.fullmatch(dated[len(model) :]) is not None


def leaderboard(
    runs: Sequence[StoredRun],
    questions: Sequence[QuestionInfo],
    start: float | None = None,
    end: float | None = None,
) -> list[dict[str, Any]]:
    """One row per provider, model and effort. Score and rank use the runs in the range; the degradation
    check needs its baseline and therefore uses every run up to ``end``."""
    groups: dict[tuple[str, str | None, str | None], list[StoredRun]] = defaultdict(list)
    for stored in runs:
        run = stored[0]
        if end is None or run.started_at < end:
            groups[(run.provider, run.model, run.effort)].append(stored)
    categories: dict[str, set[str]] = {}
    for q in questions:
        categories.setdefault(q.category, set()).add(q.id)
    rows: list[dict[str, Any]] = []
    for (provider, model, effort), items in groups.items():
        in_range = [r for r in items if start is None or r[0].started_at >= start]
        if not in_range:
            continue
        answers = [a for _, run_answers in in_range for a in run_answers]
        correct, graded = tally(answers)
        interval = wilson(correct, graded)
        earlier, recent = split_recent(items)
        before, now = _by_question(earlier), _by_question(recent)
        rows.append(
            {
                "provider": provider,
                "model": model,
                "effort": effort,
                "runs": len(in_range),
                "correct": correct,
                "graded": graded,
                "ungraded": len(answers) - graded,
                "score": correct / graded if graded else None,
                "interval": list(interval) if interval else None,
                "categories": [
                    {"category": name, **_named(tally(a for a in answers if a.question_id in ids))}
                    for name, ids in categories.items()
                ],
                "questions": [
                    {
                        "id": q.id,
                        "title": q.title,
                        "category": q.category,
                        "recent": _named(now.get(q.id, (0, 0))),
                        "earlier": _named(before.get(q.id, (0, 0))),
                    }
                    for q in questions
                ],
                "check": degradation(items),
                "history": [_history(r) for r in in_range[-HISTORY_RUNS:]],
            }
        )
    rows.sort(key=lambda r: (r["score"] is None, -(r["score"] or 0.0), -r["graded"], r["model"] or ""))
    scores = [row["score"] for row in rows if row["score"] is not None]
    for row in rows:
        row["rank"] = None if row["score"] is None else 1 + sum(s > row["score"] for s in scores)
    return rows


def _named(value: Tally) -> dict[str, int]:
    return {"correct": value[0], "graded": value[1]}


def _history(stored: StoredRun) -> dict[str, Any]:
    run, answers = stored
    correct, graded = tally(answers)
    served = {a.served_model for a in answers if a.served_model}
    others = {m for m in served if run.model and not _same_model(run.model, m)}
    return {
        "run_id": run.run_id,
        "started_at": run.started_at,
        "duration_s": run.finished_at - run.started_at,
        "correct": correct,
        "graded": graded,
        "client_version": run.client_version,
        # The provider answered with another model than the one that was asked for.
        "other_models": sorted(others),
    }
