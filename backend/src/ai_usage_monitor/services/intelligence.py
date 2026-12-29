"""Intelligence Test: the fixed questions of ``intelligence_suite`` sent through the user's own CLI.

Started only by an explicit user action. Every question is a request of its own in a fresh conversation,
with bounded concurrency for Codex, through the drivers of the Speed Test with tools and without the user's own
instructions. The reply is graded in memory and dropped; only the outcome and token/time metrics are stored.
"""

from __future__ import annotations

import contextlib
import logging
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable, Sequence
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from pathlib import Path
from statistics import median
from typing import Any

from ai_usage_monitor.repositories.db import SchemaError
from ai_usage_monitor.repositories.intelligence_store import (
    AnswerRow,
    RunRow,
    StoredRun,
    last_run,
    load_runs,
    open_store,
    recent_durations,
    save_run,
    store_exists,
)
from ai_usage_monitor.services.intelligence_suite import (
    FULL,
    KNOWLEDGE,
    PROFESSIONAL,
    QUESTIONS,
    REASONING,
    STANDARD,
    SUITE_VERSION,
    VERSIONS,
    Question,
    grade,
)
from ai_usage_monitor.services.speedtest import (
    DRIVERS,
    CliInfo,
    Driver,
    Meter,
    Run,
    SpeedTestError,
    compute_result,
    discover_cli,
    stop_cli,
)

log = logging.getLogger(__name__)

QUESTION_TIMEOUT_S = 480
# The next question would end the same way: stop instead of sending it.
FATAL = frozenset(
    {"rate_limited", "claude_not_logged_in", "cancelled", "cli_exited", "cli_missing", "codex_request_failed"}
)
# This many questions in a row without a reply are a problem with the provider, not with a question.
MAX_ERRORS_IN_A_ROW = 3


@dataclass
class IntelligenceRun:
    run_id: str
    provider: str
    model: str | None
    effort: str | None
    questions: Sequence[Question]
    suite_version: int = SUITE_VERSION
    started_at: float = field(default_factory=time.time)
    answers: list[AnswerRow] = field(default_factory=list)
    active: dict[int, tuple[Run, float]] = field(default_factory=dict)
    cancel: threading.Event = field(default_factory=threading.Event)
    status: str = "running"
    error: SpeedTestError | None = None
    client_version: str | None = None
    finished: threading.Event = field(default_factory=threading.Event)

    @property
    def current(self) -> Run | None:
        first = next(iter(self.active.copy().values()), None)
        return first[0] if first else None

    def summary(self) -> dict[str, Any]:
        answers = list(self.answers)
        activities = []
        # The coordinator owns the active set. Readers only see fixed puzzles and phases.
        for index, (request, started) in self.active.copy().items():
            question = self.questions[index]
            phase = request.status
            if phase == "streaming":
                phase = "writing" if request.answer else "reasoning"
            activities.append({
                "question_id": question.id,
                "body": question.body,
                "phase": phase,
                "elapsed_ms": max(0, round((time.monotonic() - started) * 1000)),
            })
        return {
            "activities": activities,
            "activity": activities[0] if activities else None,
            "run_id": self.run_id,
            "provider": self.provider,
            "model": self.model,
            "effort": self.effort,
            "status": self.status,
            "started_at": self.started_at,
            "answers": [{"question_id": a.question_id, "outcome": a.outcome} for a in answers],
            "error_category": self.error.category if self.error else None,
            "error_message": self.error.message if self.error else None,
        }


def is_alias(model: str) -> bool:
    """``opus`` or ``sonnet`` name whichever version is current; a full id names one model."""
    return "-" not in model


class IntelligenceService:
    def __init__(
        self,
        data_dir: Path,
        *,
        discover: Callable[[str], CliInfo] = discover_cli,
        drivers: dict[str, Driver] | None = None,
        questions: Sequence[Question] = QUESTIONS,
        login_ready: Callable[[str, tuple[str, ...], bool], bool] | None = None,
        other_test_running: Callable[[], bool] = lambda: False,
        start_lock: threading.RLock | None = None,
    ) -> None:
        self.data_dir = data_dir
        self.workdir = data_dir / "intelligence"
        self.discover = discover
        self.drivers = drivers or DRIVERS
        self.login_ready = login_ready
        self.questions = questions
        self.other_test_running = other_test_running
        self._lock = start_lock if start_lock is not None else threading.RLock()
        self._run: IntelligenceRun | None = None

    @property
    def running(self) -> bool:
        return self._run is not None and not self._run.finished.is_set()

    def suite_questions(self, suite: str) -> Sequence[Question]:
        return {
            "advanced": self.questions, "standard": STANDARD, "professional": PROFESSIONAL,
            "full": FULL, "combined": STANDARD, "knowledge": KNOWLEDGE, "reasoning": REASONING,
        }[suite]

    def status(self, suite: str = "advanced") -> dict[str, Any]:
        run = self._run
        if run and self.running:
            suite = next(name for name, version in VERSIONS.items() if version == run.suite_version)
        elif run and run.suite_version != VERSIONS[suite]:
            run = None
        last: dict[str, Any] | None = None
        if run is not None:
            last = run.summary()
        else:
            stored = self._last_stored()
            if stored is not None and stored.suite_version == VERSIONS[suite]:
                last = {
                    "run_id": stored.run_id,
                    "provider": stored.provider,
                    "model": stored.model,
                    "effort": stored.effort,
                    "status": stored.status,
                    "started_at": stored.started_at,
                    "answers": [],
                    "error_category": stored.error_category,
                    "error_message": stored.error_message,
                }
        return {
            "running": self.running,
            "run": last,
            "suite_version": VERSIONS[suite],
            "suite": suite,
            "questions": [{"id": q.id, "title": q.title, "category": q.category} for q in self.suite_questions(suite)],
        }

    def completed(
        self, provider: str | None = None, model: str | None = None, suite: str = "advanced"
    ) -> list[StoredRun]:
        """Completed runs of the current questions, oldest first."""
        if not store_exists(self.data_dir):
            return []
        with contextlib.closing(open_store(self.data_dir)) as conn:
            return load_runs(conn, VERSIONS[suite], provider, model)

    def _last_stored(self) -> RunRow | None:
        if not store_exists(self.data_dir):
            return None
        with contextlib.closing(open_store(self.data_dir)) as conn:
            return last_run(conn)

    def start(
        self, provider: str, model: str | None, effort: str | None, suite: str = "advanced"
    ) -> IntelligenceRun:
        if suite not in VERSIONS:
            raise SpeedTestError("invalid_suite", "Unknown question set")
        if provider not in self.drivers:
            raise SpeedTestError("unknown_provider", provider)
        info = self.discover(provider)
        if info.command is None:
            raise SpeedTestError("cli_missing", info.note or "CLI not found")
        with self._lock:
            if self.running:
                raise SpeedTestError("busy", "another intelligence test is running")
            if self.other_test_running():
                raise SpeedTestError("busy", "a speed test is running")
            if self.login_ready and not self.login_ready(provider, info.command, False):
                raise SpeedTestError("login_required", "Login or subscription not confirmed.")
            run = IntelligenceRun(
                uuid.uuid4().hex, provider, model, effort, self.suite_questions(suite), VERSIONS[suite]
            )
            self._run = run
        threading.Thread(target=self._execute, args=(run, info), name="intelligence", daemon=True).start()
        return run

    def cancel(self, run_id: str) -> bool:
        run = self._run
        if run is None or run.run_id != run_id or run.finished.is_set():
            return False
        run.cancel.set()
        return True

    def stop(self) -> None:
        if self._run is not None:
            self.cancel(self._run.run_id)

    def _execute(self, run: IntelligenceRun, info: CliInfo) -> None:
        try:
            self.workdir.mkdir(parents=True, exist_ok=True)
            self._schedule(run, info)
        except Exception as exc:  # never let a failure escape the worker and block the next run
            log.exception("intelligence test failed")
            run.error = SpeedTestError("internal_error", type(exc).__name__)
        status = "done" if run.error is None else ("cancelled" if run.error.category == "cancelled" else "error")
        try:
            self._save(run, info, status)
        except (sqlite3.Error, SchemaError, OSError):
            log.exception("could not store the intelligence test result")
            run.error = SpeedTestError("not_stored", "the result could not be saved")
            status = "error"
        run.status = status
        run.finished.set()

    def _order(self, run: IntelligenceRun, indices: list[int], serial: int) -> list[int]:
        """Finish the serial checks quickly, then start the slow puzzles early."""
        if run.provider != "codex":
            return indices
        # Start with short recall checks. Leave short questions to fill the tail.
        recall = [i for i in indices if run.questions[i].id.startswith("aa-")]
        reasoning = [i for i in indices if i not in recall]
        fallback = indices
        if recall and reasoning:
            fallback = recall[:serial] + reasoning + recall[serial:]
        if not run.model or not run.effort or not store_exists(self.data_dir):
            return fallback
        try:
            with contextlib.closing(open_store(self.data_dir)) as conn:
                samples = recent_durations(conn, run.suite_version, run.model, run.effort)
                if recall:
                    # Identical prompts only. Scores and statistical baselines stay separate.
                    for version in sorted(set(VERSIONS.values()) - {run.suite_version}):
                        for key, durations in recent_durations(conn, version, run.model, run.effort).items():
                            samples.setdefault(key, durations)
        except (sqlite3.Error, SchemaError, OSError):
            return fallback
        costs = {
            i: median(samples[q.id]) for i, q in enumerate(run.questions)
            if q.id in samples and i in indices
        }
        if len(costs) < max(3, (len(indices) + 1) // 2):
            return fallback
        typical = median(costs.values())
        if recall and reasoning:
            # Prefer unknown short-answer tasks for the serial checks on a cold start.
            for i in recall:
                costs.setdefault(i, 0)
        checks = sorted(costs, key=costs.__getitem__)[:serial]
        return checks + sorted(
            (i for i in indices if i not in checks), key=lambda i: -costs.get(i, typical)
        )

    def _schedule(self, run: IntelligenceRun, info: CliInfo) -> None:
        # Confirm the CLI defaults and two successful requests before overlapping work.
        # Every worker owns a separate process and fresh conversation. No queued requests.
        limit = 2 if run.provider == "codex" else 1
        pending: dict[Future[tuple[AnswerRow, SpeedTestError | None]], int] = {}
        results: dict[int, AnswerRow] = {}
        remaining = list(range(len(run.questions)))
        planned = False
        failures = successes = 0
        with ThreadPoolExecutor(max_workers=limit, thread_name_prefix="puzzle") as pool:
            try:
                while pending or remaining:
                    if run.cancel.is_set():
                        run.error = SpeedTestError("cancelled", "cancelled by user")
                        return
                    capacity = limit if successes >= 2 else 1
                    # CLI defaults become known only after the first successful reply.
                    if not planned and ((run.model and run.effort) or not successes):
                        remaining = self._order(run, remaining, max(0, 2 - successes))
                        planned = bool(run.model and run.effort)
                    while remaining and len(pending) < capacity:
                        next_index = remaining.pop(0)
                        question = run.questions[next_index]
                        request = Run(
                            run_id=run.run_id, provider=run.provider, model=run.model, effort=run.effort,
                            trigger="intelligence", prompt=question.prompt, timeout_s=QUESTION_TIMEOUT_S,
                            isolated=True, cancel=run.cancel,
                        )
                        run.active[next_index] = (request, time.monotonic())
                        pending[pool.submit(self._ask, request, info, question)] = next_index
                    done, _ = wait(pending, return_when=FIRST_COMPLETED)
                    for task in sorted(done, key=pending.__getitem__):
                        index = pending.pop(task)
                        request, _ = run.active.pop(index)
                        answer, error = task.result()
                        if run.model is None:
                            run.model = request.model or request.served_model
                        elif is_alias(run.model):
                            run.model = request.served_model or run.model
                        run.effort = request.effort
                        run.client_version = request.client_version or run.client_version
                        if error and error.category in FATAL:
                            run.error = error
                            return
                        if run.cancel.is_set():
                            run.error = SpeedTestError("cancelled", "cancelled by user")
                            return
                        results[index] = answer
                        run.answers = [results[i] for i in sorted(results)]
                        successes = 0 if error else successes + 1
                        failures = failures + 1 if error else 0
                        if failures >= MAX_ERRORS_IN_A_ROW:
                            run.error = error
                            return
            finally:
                if pending:
                    run.cancel.set()
                run.active.clear()

    def _ask(self, request: Run, info: CliInfo, question: Question) -> tuple[AnswerRow, SpeedTestError | None]:
        meter = Meter()
        error: SpeedTestError | None = None
        metrics: dict[str, Any] = {}
        try:
            assert info.command is not None
            if request.cancel.is_set():
                raise SpeedTestError("cancelled", "cancelled by user")
            usage = self.drivers[request.provider](info.command, request, meter, self.workdir)
            metrics = compute_result(meter, usage)
            outcome = grade(question, request.answer)
        except SpeedTestError as exc:
            error, outcome = exc, "error"
        except Exception as exc:
            log.exception("intelligence test question failed")
            error, outcome = SpeedTestError("internal_error", type(exc).__name__), "error"
        finally:
            stop_cli(request)
        return (
            AnswerRow(
                run_id=request.run_id,
                question_id=question.id,
                outcome=outcome,
                error_category=error.category if error else None,
                served_model=request.served_model,
                duration_ms=metrics.get("total_ms"),
                output_tokens=metrics.get("output_tokens"),
                reasoning_tokens=metrics.get("reasoning_tokens"),
            ),
            error,
        )

    def _save(self, run: IntelligenceRun, info: CliInfo, status: str) -> None:
        row = RunRow(
            run_id=run.run_id,
            suite_version=run.suite_version,
            provider=run.provider,
            model=run.model,
            effort=run.effort,
            client=info.source,
            client_version=run.client_version,
            started_at=run.started_at,
            finished_at=time.time(),
            status=status,
            error_category=run.error.category if run.error else None,
            # Error text of the provider or the CLI only, never an answer.
            error_message=run.error.message[:300] if run.error else None,
        )
        with contextlib.closing(open_store(self.data_dir)) as conn:
            save_run(conn, row, run.answers)
