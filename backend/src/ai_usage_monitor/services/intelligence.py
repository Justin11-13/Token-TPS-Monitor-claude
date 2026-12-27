"""Intelligence Test: the fixed questions of ``intelligence_suite`` sent through the user's own CLI.

Started only by an explicit user action. Every question is a request of its own in a fresh conversation, one
after another, through the drivers of the Speed Test but without tools and without the user's own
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
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ai_usage_monitor.repositories.db import SchemaError
from ai_usage_monitor.repositories.intelligence_store import (
    AnswerRow,
    RunRow,
    StoredRun,
    last_run,
    load_runs,
    open_store,
    save_run,
    store_exists,
)
from ai_usage_monitor.services.intelligence_suite import QUESTIONS, SUITE_VERSION, Question, grade
from ai_usage_monitor.services.speedtest import (
    DRIVERS,
    CliInfo,
    Driver,
    Meter,
    Run,
    SpeedTestError,
    compute_result,
    discover_cli,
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
    started_at: float = field(default_factory=time.time)
    answers: list[AnswerRow] = field(default_factory=list)
    current: Run | None = None
    cancel: threading.Event = field(default_factory=threading.Event)
    status: str = "running"
    error: SpeedTestError | None = None
    client_version: str | None = None
    finished: threading.Event = field(default_factory=threading.Event)

    def summary(self) -> dict[str, Any]:
        answers = list(self.answers)
        return {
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
        other_test_running: Callable[[], bool] = lambda: False,
    ) -> None:
        self.data_dir = data_dir
        self.workdir = data_dir / "intelligence"
        self.discover = discover
        self.drivers = drivers or DRIVERS
        self.questions = questions
        self.other_test_running = other_test_running
        self._lock = threading.Lock()
        self._run: IntelligenceRun | None = None

    @property
    def running(self) -> bool:
        return self._run is not None and not self._run.finished.is_set()

    def status(self) -> dict[str, Any]:
        run = self._run
        last: dict[str, Any] | None = None
        if run is not None:
            last = run.summary()
        else:
            stored = self._last_stored()
            if stored is not None:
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
            "suite_version": SUITE_VERSION,
            "questions": [{"id": q.id, "title": q.title, "category": q.category} for q in self.questions],
        }

    def completed(self, provider: str | None = None, model: str | None = None) -> list[StoredRun]:
        """Completed runs of the current questions, oldest first."""
        if not store_exists(self.data_dir):
            return []
        with contextlib.closing(open_store(self.data_dir)) as conn:
            return load_runs(conn, SUITE_VERSION, provider, model)

    def _last_stored(self) -> RunRow | None:
        if not store_exists(self.data_dir):
            return None
        with contextlib.closing(open_store(self.data_dir)) as conn:
            return last_run(conn)

    def start(self, provider: str, model: str | None, effort: str | None) -> IntelligenceRun:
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
            run = IntelligenceRun(uuid.uuid4().hex, provider, model, effort, self.questions)
            self._run = run
        threading.Thread(target=self._execute, args=(run, info), name="intelligence", daemon=True).start()
        return run

    def cancel(self, run_id: str) -> bool:
        run = self._run
        if run is None or run.run_id != run_id or run.finished.is_set():
            return False
        run.cancel.set()
        current = run.current
        if current is not None:
            current.cancel.set()
        return True

    def stop(self) -> None:
        if self._run is not None:
            self.cancel(self._run.run_id)

    def _execute(self, run: IntelligenceRun, info: CliInfo) -> None:
        failed_in_a_row = 0
        try:
            self.workdir.mkdir(parents=True, exist_ok=True)
            for question in run.questions:
                answer, error = self._ask(run, info, question)
                if error is not None and error.category in FATAL:
                    run.error = error
                    break
                run.answers.append(answer)
                failed_in_a_row = failed_in_a_row + 1 if error is not None else 0
                if error is not None and failed_in_a_row == MAX_ERRORS_IN_A_ROW:
                    run.error = error
                    break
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

    def _ask(self, run: IntelligenceRun, info: CliInfo, question: Question) -> tuple[AnswerRow, SpeedTestError | None]:
        request = Run(
            run_id=run.run_id,
            provider=run.provider,
            model=run.model,
            effort=run.effort,
            trigger="intelligence",
            prompt=question.prompt,
            timeout_s=QUESTION_TIMEOUT_S,
            isolated=True,
        )
        run.current = request
        if run.cancel.is_set():
            request.cancel.set()
        meter = Meter()
        error: SpeedTestError | None = None
        metrics: dict[str, Any] = {}
        try:
            assert info.command is not None
            usage = self.drivers[run.provider](info.command, request, meter, self.workdir)
            metrics = compute_result(meter, usage)
            outcome = "tool_used" if request.used_tools else grade(question, request.answer)
        except SpeedTestError as exc:
            error, outcome = exc, "error"
        except Exception as exc:
            log.exception("intelligence test question failed")
            error, outcome = SpeedTestError("internal_error", type(exc).__name__), "error"
        finally:
            proc = request.proc
            if proc is not None and proc.poll() is None:
                with contextlib.suppress(OSError):
                    proc.kill()
        # The default model and effort are only known once the CLI has started. An alias is replaced by the
        # model it stands for today, so that a new version is not mistaken for a change of the old one.
        if run.model is None:
            run.model = request.model or request.served_model
        elif is_alias(run.model):
            run.model = request.served_model or run.model
        run.effort = request.effort
        run.client_version = request.client_version or run.client_version
        return (
            AnswerRow(
                run_id=run.run_id,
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
            suite_version=SUITE_VERSION,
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
