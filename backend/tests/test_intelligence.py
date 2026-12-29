"""Intelligence Test: every expected answer is solved again here from the prompt the model gets, then grading,
running against fake CLIs, storage and the statistics."""

from __future__ import annotations

import contextlib
import csv
import io
import itertools
import re
import sqlite3
import sys
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest

from ai_usage_monitor.analytics import intelligence as intel
from ai_usage_monitor.repositories.intelligence_store import (
    FILE_NAME,
    AnswerRow,
    RunRow,
    StoredRun,
    load_runs,
    open_store,
    save_run,
)
from ai_usage_monitor.services.intelligence import IntelligenceRun, IntelligenceService, is_alias
from ai_usage_monitor.services.intelligence_suite import (
    CATEGORIES,
    FULL,
    KNOWLEDGE,
    PROFESSIONAL,
    QUESTIONS,
    REASONING,
    STANDARD,
    Question,
    grade,
)
from ai_usage_monitor.services.speedtest import CliInfo, Meter, Run, SpeedTestError

FAKE = str(Path(__file__).with_name("fake_cli.py"))
DAY = 86400.0


# -- the questions ------------------------------------------------------------------------------------


def _modular(text: str) -> str:
    base, exponent, modulus = map(int, re.findall(r"\d+", text))
    value = 1
    for _ in range(exponent):
        value = value * base % modulus
    return str(value)


def _base(text: str) -> str:
    n, base = map(int, re.findall(r"\d+", text))
    digits = ""
    while n:
        n, digit = divmod(n, base)
        digits = str(digit) + digits
    return digits


def _letters(text: str) -> str:
    letter = re.search(r"letter (\w) ", text)
    assert letter
    return str(sum(ch == letter.group(1) for ch in text.splitlines()[-1]))


def _numbers(text: str) -> str:
    low, high, *divisors, rest, modulus = map(int, re.findall(r"\d+", text))
    assert len(divisors) == 3
    return str(
        sum(
            1
            for n in range(low, high + 1)
            if sum(n % d == 0 for d in divisors) == 1 and sum(map(int, str(n))) % modulus == rest
        )
    )


def _queue(text: str) -> str:
    names = ["Ana", "Ben", "Cleo", "Dev", "Eva", "Finn", "Gus"]
    rules: list[tuple[str, Callable[..., bool]]] = [
        (r"(\w+) is somewhere ahead of (\w+)\.", lambda p, a, b: p[a] < p[b]),
        (r"Exactly two people stand between (\w+) and (\w+)\.", lambda p, a, b: abs(p[a] - p[b]) == 3),
        (r"(\w+) is directly behind (\w+)\.", lambda p, a, b: p[a] - p[b] == 1),
        (r"(\w+) is neither first nor last\.", lambda p, a: p[a] not in (0, 6)),
        (r"(\w+) is directly next to (\w+)\.", lambda p, a, b: abs(p[a] - p[b]) == 1),
        (r"(\w+) is not first\.", lambda p, a: p[a] != 0),
    ]
    clues = []
    for line in re.findall(r"^- (.*)$", text, re.MULTILINE):
        matches = [(rule, m.groups()) for pattern, rule in rules if (m := re.fullmatch(pattern, line))]
        assert len(matches) == 1, line
        clues += matches
    assert len(clues) == 7
    found = [
        order
        for order in itertools.permutations(names)
        if all(rule({n: i for i, n in enumerate(order)}, *who) for rule, who in clues)
    ]
    assert len(found) == 1  # exactly one solution
    return "".join(name[0] for name in found[0])


def _knaves(text: str) -> str:
    people = "ABCDEFGHJK"

    def holds(claim: str, knight: dict[str, bool]) -> bool:
        if m := re.fullmatch(r"(\w) is a knave or (\w) is a knight", claim):
            return not knight[m[1]] or knight[m[2]]
        if m := re.fullmatch(r"Exactly (\d) of the ten of us are knaves", claim):
            return sum(not k for k in knight.values()) == int(m[1])
        if m := re.fullmatch(r"Both (\w) and (\w) are knaves", claim):
            return not knight[m[1]] and not knight[m[2]]
        if m := re.fullmatch(r"(\w) and (\w) are the same kind", claim):
            return knight[m[1]] == knight[m[2]]
        m = re.fullmatch(r"(\w) and (\w) are different kinds", claim)
        assert m, claim
        return knight[m[1]] != knight[m[2]]

    claims = re.findall(r"^(\w) says: (.*)\.$", text, re.MULTILINE)
    assert [who for who, _ in claims] == list(people)
    found = []
    for values in itertools.product((True, False), repeat=len(people)):
        knight = dict(zip(people, values, strict=True))
        if all(holds(claim, knight) == knight[who] for who, claim in claims):
            found.append("".join(p for p in people if not knight[p]))
    assert len(found) == 1
    return found[0]


def _program(text: str) -> str:
    printed = io.StringIO()
    with contextlib.redirect_stdout(printed):
        exec(text.split("\n\n", 1)[1], {})  # our own constant, not input
    return printed.getvalue().replace(" ", "").strip()


def _cups(text: str) -> str:
    cups = re.findall(r"\b([A-K])\b", text.splitlines()[0])
    assert len(cups) == 10
    for a, b in re.findall(r"(\d+)-(\d+)", text):
        cups[int(a) - 1], cups[int(b) - 1] = cups[int(b) - 1], cups[int(a) - 1]
    return "".join(cups)


def _die(text: str) -> str:
    """Tracks the outward direction of all six faces as vectors instead of only three numbers."""
    faces = {1: (0, 0, 1), 6: (0, 0, -1), 2: (0, 1, 0), 5: (0, -1, 0), 3: (1, 0, 0), 4: (-1, 0, 0)}
    turn: dict[str, Callable[[int, int, int], tuple[int, int, int]]] = {
        "N": lambda x, y, z: (x, z, -y),
        "S": lambda x, y, z: (x, -z, y),
        "E": lambda x, y, z: (z, y, -x),
        "W": lambda x, y, z: (-z, y, x),
    }
    moves = text.splitlines()[1].split()
    assert len(moves) == 40
    for move in moves:
        faces = {n: turn[move](*v) for n, v in faces.items()}
    at = {v: str(n) for n, v in faces.items()}
    return at[(0, 0, 1)] + at[(0, 1, 0)] + at[(1, 0, 0)]


def _trip(text: str) -> str:
    roads = {frozenset(pair): int(km) for *pair, km in re.findall(r"([A-H])-([A-H]) (\d+)", text)}
    assert len(roads) == 28  # every pair of the eight towns
    trips = (("A", *order, "A") for order in itertools.permutations("BCDEFGH"))
    return str(min(sum(roads[frozenset(leg)] for leg in itertools.pairwise(trip)) for trip in trips))


def _load(text: str) -> str:
    limit = re.search(r"at most (\d+) kg", text)
    items = [(int(kg), int(value)) for kg, value in re.findall(r"[M-Y] (\d+) kg (\d+)", text)]
    assert limit and len(items) == 12
    packed = (c for n in range(13) for c in itertools.combinations(items, n))
    return str(max(sum(v for _, v in c) for c in packed if sum(kg for kg, _ in c) <= int(limit[1])))


SOLVERS = {
    "modular-power": _modular,
    "base-conversion": _base,
    "letter-count": _letters,
    "number-count": _numbers,
    "queue-order": _queue,
    "knights-knaves": _knaves,
    "code-loop": _program,
    "code-list": _program,
    "cup-swaps": _cups,
    "rolling-die": _die,
    "round-trip": _trip,
    "best-load": _load,
}


@pytest.mark.parametrize("question", REASONING, ids=lambda q: q.id)
def test_expected_answer_is_right(question: Question) -> None:
    assert SOLVERS[question.id](question.body) == question.expected
    assert question.prompt.startswith(question.body) and "ANSWER: <" in question.prompt
    assert question.expected not in question.body.replace(" ", "")


def test_suite_is_balanced() -> None:
    for items, each in ((STANDARD, 2), (QUESTIONS, 5), (PROFESSIONAL, 10)):
        assert len({q.id for q in items}) == len({q.prompt for q in items}) == len(items) == 12 * each
        assert [sum(q.category == c for q in items) for c in CATEGORIES] == [each] * 12
    assert set(STANDARD) < set(QUESTIONS) < set(PROFESSIONAL)
    assert len(FULL) == 300


def test_public_bank_and_fixed_selection() -> None:
    path = Path(__file__).parents[1] / "src/ai_usage_monitor/services/aa_public/omniscience-v1.1.csv"
    with path.open(encoding="utf-8-sig", newline="") as source:
        rows = list(csv.DictReader(source))
    assert len(rows) == len({row["question_id"] for row in rows}) == 300
    by_id = {q.id: q for q in FULL}
    assert all("without tools" not in q.prompt and "UNKNOWN" not in q.prompt for q in FULL)
    assert grade(by_id["aa-27"], "After checking:\n**Perpendicular.** [1](https://example.org)") == "correct"
    assert grade(by_id["aa-28"], "Answer: Raynaud and Gruson.\nSources: example") == "correct"
    for row in rows:
        question = by_id["aa-" + row["question_id"]]
        for template in ("ANSWER: {}", "ANSWER: <{}>", "**ANSWER:** {}", "**ANSWER:**\r\n<{}>"):
            assert grade(question, template.format(row["answer"])) == "correct", question.id
        assert grade(question, "ANSWER: <UNKNOWN>") == "no_answer"
        assert grade(question, "ANSWER: <not-the-answer>") == "wrong"
    expected = ["-1", "2004", "3.13", "4", "$5.47", "2000", "2004", "Loretta Bender",
                "1130", "Demosthenes", "269", "148-285"]
    for q, answer in zip(KNOWLEDGE, expected, strict=True):
        row = next(r for r in rows if "aa-" + r["question_id"] == q.id)
        assert q.body == row["question"] and row["answer"] == answer
        assert grade(q, f"ANSWER: {answer}") == "correct"
        assert grade(q, "ANSWER: UNKNOWN") == "no_answer"
        assert grade(q, "ANSWER: 987654") == "wrong"
    assert grade(KNOWLEDGE[0], "ANSWER: −1") == "correct"
    assert grade(KNOWLEDGE[0], "ANSWER: 1") == "wrong"
    assert grade(KNOWLEDGE[2], "ANSWER: Python 3.13") == "correct"
    assert grade(KNOWLEDGE[4], "ANSWER: 5.47 USD") == "correct"
    assert grade(KNOWLEDGE[-1], "ANSWER: 148–285") == "correct"


def test_combined_and_short_suites_are_independent(tmp_path: Path) -> None:
    sent: list[str] = []
    keys = {q.prompt: q for q in PROFESSIONAL + FULL}

    def driver(cli: Any, request: Run, meter: Meter, workdir: Path) -> dict[str, int]:
        q = keys[request.prompt]
        sent.append(q.id)
        request.answer = "ANSWER: " + q.expected
        return {}

    svc = _service(tmp_path, questions=QUESTIONS, drivers={"codex": driver})
    for name, suite in (
        ("standard", STANDARD), ("advanced", QUESTIONS), ("professional", PROFESSIONAL),
        ("full", FULL), ("reasoning", REASONING), ("knowledge", KNOWLEDGE),
    ):
        sent.clear()
        run = svc.start("codex", "gpt-test", "low", name)
        assert _finish(run) == ["correct"] * len(suite)
        assert sorted(sent) == sorted(q.id for q in suite)
        if name == "standard":
            assert all(key.startswith("aa-") for key in sent[:2])
        ((_, answers),) = svc.completed(suite=name)
        assert len(answers) == len(suite)
    assert len(svc.completed()[0][1]) == 60


@pytest.mark.parametrize(
    ("reply", "outcome"),
    [
        ("Some steps.\nANSWER: 6523", "correct"),
        ("**ANSWER:** 6,523.", "correct"),
        ("**Answer: `6523`**", "correct"),
        ("ANSWER: $\\boxed{6523}$", "correct"),
        ("ANSWER: 7\nNo, once more.\nANSWER: 6523", "correct"),
        ("ANSWER: 6523\nANSWER: 6524", "wrong"),
        ("ANSWER: -6523", "wrong"),
        ("ANSWER: 65.23", "wrong"),
        ("ANSWER: 65230", "wrong"),
        ("The result is 6523.", "correct"),
        ("After checking:\n6523", "correct"),
        ("最终答案：6523。", "correct"),
        ("Final answer: 6523 [1](https://example.org)", "correct"),
        ("ANSWER:", "no_answer"),
        ("", "no_answer"),
    ],
)
def test_grading(reply: str, outcome: str) -> None:
    assert grade(QUESTIONS[0], reply) == outcome


@pytest.mark.parametrize(
    "reply", ["EGCBDFA", "E G C B D F A", "e, g, c, b, d, f, a", "E-G-C-B-D-F-A", "E->G->C->B->D->F->A"]
)
def test_letter_answers_ignore_separators(reply: str) -> None:
    question = next(q for q in QUESTIONS if q.id == "queue-order")
    assert grade(question, f"ANSWER: {reply}") == "correct"


# -- running it -----------------------------------------------------------------------------------------


def _q(number: int, word: str, expected: str | None = None) -> Question:
    return Question(f"q{number}", word, "Logic", f"Repeat the word {word}", "the word", (expected or word).upper())


THREE = (_q(1, "one"), _q(2, "two"), _q(3, "three", expected="four"))


def _service(tmp_path: Path, mode: str = "quiz", **kwargs: Any) -> IntelligenceService:
    def discover(provider: str) -> CliInfo:
        return CliInfo(provider, (sys.executable, FAKE, provider, mode), "test")

    return IntelligenceService(tmp_path, discover=discover, questions=kwargs.pop("questions", THREE), **kwargs)


def _finish(run: IntelligenceRun) -> list[str]:
    assert run.finished.wait(30)
    return [a.outcome for a in run.answers]


def test_activity_reports_the_puzzle_and_phase_but_never_the_reply(tmp_path: Path) -> None:
    def writing(_cli: object, request: Run, _meter: Meter, _workdir: Path) -> dict[str, int]:
        request.phase("streaming")
        request.answer = "private reply"
        status = service.status()["run"]
        assert "private reply" not in str(status)
        activity = status["activity"]
        assert activity["phase"] == "writing" and activity["elapsed_ms"] >= 0
        assert activity["body"] == THREE[0].body and activity["question_id"] == "q1"
        request.answer = "ANSWER: one"
        return {}

    service = _service(tmp_path, questions=THREE[:1], drivers={"codex": writing})
    run = service.start("codex", None, None)
    assert _finish(run) == ["correct"]
    assert run.current is None and service.status()["run"]["activity"] is None


def test_codex_run_is_graded_and_stored_without_the_answer(tmp_path: Path) -> None:
    svc = _service(tmp_path)
    assert svc.status()["run"] is None and not (tmp_path / FILE_NAME).exists()
    run = svc.start("codex", None, None)
    assert svc.running and svc.status()["running"] is True
    assert _finish(run) == ["correct", "correct", "wrong"]
    # The CLI's defaults are written down, so a later change of the default is not compared with this run.
    ((stored, answers),) = svc.completed()
    assert (stored.model, stored.effort, stored.client_version) == ("gpt-fake", "medium", "9.8.7")
    assert [(a.question_id, a.outcome, a.reasoning_tokens) for a in answers] == [
        ("q1", "correct", 60),
        ("q2", "correct", 60),
        ("q3", "wrong", 60),
    ]
    assert all(a.duration_ms is not None and a.served_model == "gpt-fake" for a in answers)
    for file in tmp_path.glob(f"{FILE_NAME}*"):
        assert b"result is" not in file.read_bytes() and b"first idea" not in file.read_bytes()
    assert svc.completed(provider="claude") == [] and svc.completed(model="other") == []
    # A restarted backend still knows how the last run ended.
    last = _service(tmp_path).status()
    assert last["running"] is False and last["run"]["status"] == "done"


def test_claude_alias_is_stored_as_the_model_behind_it(tmp_path: Path) -> None:
    svc = _service(tmp_path)
    run = svc.start("claude", "sonnet", "high")
    assert _finish(run) == ["correct", "correct", "wrong"]
    ((stored, answers),) = svc.completed()
    assert (stored.model, stored.effort, stored.client_version) == ("claude-fake-1", "high", "2.1.0")
    assert answers[0].reasoning_tokens is None  # not reported: unknown, not zero
    assert is_alias("opus[1m]") and not is_alias("claude-opus-5-6")


def test_rerouted_model_is_noticed(tmp_path: Path) -> None:
    svc = _service(tmp_path, "quiz-reroute")
    _finish(svc.start("codex", None, None))
    ((stored, answers),) = svc.completed()
    assert stored.model == "gpt-fake" and {a.served_model for a in answers} == {"gpt-small"}
    (row,) = intel.leaderboard(svc.completed(), THREE)
    assert row["history"][0]["other_models"] == ["gpt-small"]


@pytest.mark.parametrize("mode", ["quiz-tool", "quiz-hidden-tool"])
def test_tool_use_is_graded(tmp_path: Path, mode: str) -> None:
    svc = _service(tmp_path, mode)
    assert _finish(svc.start("codex", None, None)) == ["correct", "correct", "wrong"]
    (row,) = intel.leaderboard(svc.completed(), THREE)
    assert (row["correct"], row["graded"], row["ungraded"]) == (2, 3, 0)


def test_plan_limit_ends_the_run_without_a_score(tmp_path: Path) -> None:
    svc = _service(tmp_path, "quiz-limit")
    run = svc.start("codex", None, None)
    assert _finish(run) == ["correct"]  # the third question is not sent
    status = svc.status()["run"]
    assert (status["status"], status["error_category"]) == ("error", "rate_limited")
    assert svc.completed() == []


def test_missing_sign_in_ends_the_run_at_once(tmp_path: Path) -> None:
    svc = _service(tmp_path, "nologin")
    run = svc.start("claude", None, None)
    assert _finish(run) == []
    assert run.error is not None and run.error.category == "claude_not_logged_in"


def test_repeated_errors_end_the_run(tmp_path: Path) -> None:
    asked: list[str] = []

    def overloaded(cli: Any, run: Any, meter: Any, workdir: Path) -> dict[str, int | None]:
        asked.append(run.prompt)
        raise SpeedTestError("codex_turn_failed", "overloaded")

    svc = _service(tmp_path, drivers={"codex": overloaded}, questions=[_q(i, "x") for i in range(6)])
    run = svc.start("codex", None, None)
    assert _finish(run) == ["error"] * 3 and len(asked) == 3
    assert svc.status()["run"]["error_message"] == "overloaded" and svc.completed() == []


@pytest.mark.parametrize("finish", ["complete", "stop", "limit"])
def test_parallel_codex_is_bounded_and_stops_both_requests(tmp_path: Path, finish: str) -> None:
    questions = [_q(i, str(i)) for i in range(6)]
    calls: list[int] = []
    pair = threading.Barrier(3)
    release = threading.Event()
    drained = threading.Event()

    def driver(cli: Any, request: Run, meter: Meter, workdir: Path) -> dict[str, int]:
        index = int(request.prompt.splitlines()[0].split()[-1])
        calls.append(index)
        assert request.effort == "high" and request.isolated and not request.answer
        request.answer = "private reply"
        if index in (2, 3):
            pair.wait(timeout=5)
            if index == 3:
                assert release.wait(5)
                if finish == "limit":
                    raise SpeedTestError("rate_limited", "limit")
            if finish != "complete":
                assert request.cancel.wait(5)
                drained.set()
                raise SpeedTestError("cancelled", "cancelled")
            if index == 2:
                assert drained.wait(5)
        if index == 4:
            drained.set()
        request.answer = f"ANSWER: {index}"
        return {}

    svc = _service(tmp_path, drivers={"codex": driver}, questions=questions)
    run = svc.start("codex", "gpt-fake", "high")
    pair.wait(timeout=5)
    status = svc.status()["run"]
    assert "private reply" not in str(status)
    assert [a["question_id"] for a in status["activities"]] == ["q2", "q3"]
    assert sorted(calls) == [0, 1, 2, 3]
    if finish == "stop":
        assert svc.cancel(run.run_id)
    release.set()
    outcomes = _finish(run)
    assert drained.is_set() and not run.active
    if finish == "complete":
        assert outcomes == ["correct"] * 6 and sorted(calls) == list(range(6))
        assert [a.question_id for a in run.answers] == [q.id for q in questions]
    else:
        assert run.error and run.error.category == ("cancelled" if finish == "stop" else "rate_limited")
        assert sorted(calls) == [0, 1, 2, 3] and svc.completed() == []


def test_single_error_is_left_out_of_the_score(tmp_path: Path) -> None:
    def flaky(cli: Any, run: Any, meter: Any, workdir: Path) -> dict[str, int | None]:
        if "two" in run.prompt:
            raise SpeedTestError("timeout", "no completion within 480s")
        run.answer = "ANSWER: one"
        return {}

    svc = _service(tmp_path, drivers={"codex": flaky})
    assert _finish(svc.start("codex", "gpt-x", None)) == ["correct", "error", "wrong"]
    (row,) = intel.leaderboard(svc.completed(), THREE)
    assert (row["correct"], row["graded"], row["ungraded"]) == (1, 2, 1)


def test_cancel_and_busy(tmp_path: Path) -> None:
    svc = _service(tmp_path, "quiz-hang")
    run = svc.start("codex", None, None)
    with pytest.raises(SpeedTestError) as busy:
        svc.start("claude", None, None)
    assert busy.value.category == "busy"
    deadline = time.monotonic() + 20
    while (run.current is None or run.current.status != "waiting") and time.monotonic() < deadline:
        time.sleep(0.02)
    request = run.current
    assert request is not None and request.proc is not None
    assert not svc.cancel("0" * 32)
    assert svc.cancel(run.run_id)
    assert _finish(run) == [] and run.status == "cancelled"
    assert request.proc.poll() is not None and run.current is None
    assert not svc.cancel(run.run_id)


def test_waits_for_a_running_speed_test(tmp_path: Path) -> None:
    svc = _service(tmp_path, other_test_running=lambda: True)
    with pytest.raises(SpeedTestError) as busy:
        svc.start("codex", None, None)
    assert busy.value.category == "busy" and not svc.running


def test_unwritable_store_is_reported(tmp_path: Path) -> None:
    svc = _service(tmp_path)
    (tmp_path / FILE_NAME).mkdir()
    run = svc.start("codex", None, None)
    _finish(run)
    assert run.status == "error" and run.error is not None and run.error.category == "not_stored"


def test_store_refuses_another_version(tmp_path: Path) -> None:
    conn = sqlite3.connect(tmp_path / FILE_NAME)
    conn.execute("PRAGMA user_version=9")
    conn.close()
    with pytest.raises(RuntimeError, match="v9"):
        open_store(tmp_path)


# -- statistics -------------------------------------------------------------------------------------------


def _run(
    at: float,
    outcomes: str,
    *,
    model: str = "m",
    effort: str | None = None,
    served: str | None = None,
    reasoning: int | None = None,
    suite: int = 1,
) -> StoredRun:
    """``outcomes``: one letter per question - c(orrect), w(rong), n(o answer), e(rror)."""
    names = {"c": "correct", "w": "wrong", "n": "no_answer", "e": "error"}
    run_id = f"{model}-{effort}-{at}"
    row = RunRow(run_id, suite, "codex", model, effort, "test", "1.0", at, at + 60, "done")
    answers = [
        AnswerRow(run_id, f"q{i}", names[o], None, served or model, 1000, 100, reasoning)
        for i, o in enumerate(outcomes, start=1)
    ]
    return row, answers


FOUR = tuple(_q(i, "x") for i in range(1, 5))


def test_adaptive_order_uses_only_matching_timings_and_keeps_scores_in_suite_order(tmp_path: Path) -> None:
    questions = tuple(_q(i, str(i)) for i in range(1, 7))
    with contextlib.closing(open_store(tmp_path)) as conn:
        for at, effort, suite, served in (
            (1, "low", 10, "gpt-test"), (2, "high", 10, "gpt-test"),
            (3, "low", 1, "gpt-test"), (4, "low", 10, "gpt-other"),
        ):
            row, answers = _run(at, "cccccc", model="gpt-test", effort=effort, served=served, suite=suite)
            times = [30, 22, 5, 6, 80, 60] if at == 1 else [1, 2, 3, 4, 5, 6]
            save_run(conn, replace(row, status="error"), [
                replace(a, duration_ms=ms * 1000) for a, ms in zip(answers, times, strict=True)
            ])

    calls: list[int] = []

    def driver(cli: Any, request: Run, meter: Meter, workdir: Path) -> dict[str, int]:
        i = int(request.prompt.splitlines()[0].split()[-1])
        calls.append(i)
        request.model = "gpt-test"
        request.effort = "low"
        request.answer = f"ANSWER: {i}"
        return {}

    svc = _service(tmp_path, drivers={"codex": driver}, questions=questions)
    assert not svc.completed()
    probe = IntelligenceRun("probe", "codex", "gpt-test", "low", questions)
    assert svc._order(probe, list(range(6)), 2) == [2, 3, 4, 5, 0, 1]
    assert svc._order(replace(probe, provider="claude"), list(range(6)), 2) == list(range(6))
    assert svc._order(replace(probe, effort="xhigh"), list(range(6)), 2) == list(range(6))
    for model, effort, first_two in (("gpt-test", "low", [3, 4]), (None, None, [1, 3])):
        calls.clear()
        run = svc.start("codex", model, effort)
        assert _finish(run) == ["correct"] * 6
        assert calls[:2] == first_two and sorted(calls) == list(range(1, 7))
        assert [a.question_id for a in run.answers] == [q.id for q in questions]


def test_score_interval_and_ties() -> None:
    runs = [
        _run(1, "cccw", model="a"),
        _run(2, "cccn", model="a"),
        _run(3, "ccce", model="b"),  # 3 of 3: the error is not graded
        _run(4, "wccc", model="c", effort="low"),
        _run(5, "wwww", model="c", effort="high"),
    ]
    rows = intel.leaderboard(runs, FOUR)
    assert [(r["model"], r["effort"], r["rank"], r["score"]) for r in rows] == [
        ("b", None, 1, 1.0),
        ("a", None, 2, 0.75),
        ("c", "low", 2, 0.75),
        ("c", "high", 4, 0.0),
    ]
    # Wilson interval of 6/8, worked out separately: (0.75 + z²/16 ± z·sqrt(0.1875/8 + z²/256)) / (1 + z²/8)
    assert rows[1]["interval"] == pytest.approx([0.40927, 0.92852], abs=1e-4)
    assert rows[3]["interval"][0] == 0.0 and rows[0]["interval"][1] == 1.0
    assert intel.wilson(0, 0) is None


def test_range_limits_the_score_but_not_the_baseline() -> None:
    runs = [_run(day * DAY, "cccc") for day in range(1, 6)] + [_run(10 * DAY, "wwww")]
    (row,) = intel.leaderboard(runs, FOUR, start=9 * DAY)
    assert (row["runs"], row["score"], len(row["history"])) == (1, 0.0, 1)
    assert row["check"]["baseline_runs"] == 5
    (before,) = intel.leaderboard(runs, FOUR, end=9 * DAY)
    assert before["score"] == 1.0 and before["check"]["status"] == "no_drop"
    assert intel.leaderboard(runs, FOUR, start=11 * DAY) == []


def _exact_tail(chances: Sequence[Fraction], correct: int) -> float:
    """Chance of ``correct`` or fewer passes, by listing every combination of outcomes."""
    total = Fraction(0)
    for outcome in itertools.product((0, 1), repeat=len(chances)):
        if sum(outcome) <= correct:
            weight = Fraction(1)
            for passed, chance in zip(outcome, chances, strict=True):
                weight *= chance if passed else 1 - chance
            total += weight
    return float(total)


def test_drop_is_judged_per_question() -> None:
    # Question 1 has always been wrong: failing it again says nothing. Questions 2 to 4 were always right.
    earlier = [_run(day * DAY, "wccc") for day in range(1, 7)]
    usual = intel.degradation([*earlier, _run(10 * DAY, "wccc")])
    assert usual["status"] == "no_drop" and usual["recent_score"] == usual["baseline_score"] == 0.75
    chances = [Fraction(1, 14), *[Fraction(13, 14)] * 3]  # (c + 1/2) / (n + 1) with n = 6
    assert usual["p_value"] == pytest.approx(_exact_tail(chances, 3))

    one_less = intel.degradation([*earlier, _run(10 * DAY, "wwcc")])
    assert one_less["p_value"] == pytest.approx(_exact_tail(chances, 2)) and one_less["status"] == "no_drop"

    dropped = intel.degradation([*earlier, _run(10 * DAY, "wwwc")])
    assert dropped["p_value"] == pytest.approx(_exact_tail(chances, 1)) and dropped["status"] == "possible_drop"
    assert dropped["alert_score"] == 0.25  # one of four or less raises the alert

    broken = intel.degradation([*earlier, _run(10 * DAY, "wwww")])
    assert broken["p_value"] == pytest.approx(_exact_tail(chances, 0)) and broken["status"] == "likely_drop"


def test_needs_a_baseline_first() -> None:
    first = intel.degradation([_run(DAY, "cccc")])
    assert (first["status"], first["runs_needed"], first["p_value"]) == ("baseline", 2, None)
    second = intel.degradation([_run(DAY, "cccc"), _run(2 * DAY, "wwww")])
    assert (second["status"], second["runs_needed"]) == ("baseline", 1)
    third = intel.degradation([_run(DAY, "cccc"), _run(2 * DAY, "cccc"), _run(3 * DAY, "wwww")])
    assert third["status"] == "likely_drop" and third["baseline_runs"] == 2


def test_repeating_a_bad_run_confirms_it() -> None:
    earlier = [_run(day * DAY, "cccc") for day in range(1, 5)]
    once = intel.degradation([*earlier, _run(10 * DAY, "ccww")])
    twice = intel.degradation([*earlier, _run(10 * DAY, "ccww"), _run(10 * DAY + 3600, "wwcc")])
    # The first bad run is evidence for the same moment, not part of the baseline.
    assert (twice["recent_runs"], twice["baseline_runs"], twice["baseline_score"]) == (2, 4, 1.0)
    assert twice["p_value"] < once["p_value"]
    # Beta-binomial for two draws with 4 of 4 earlier passes: P(0), P(1), P(2) with a = 9/2, b = 1/2.
    single = [Fraction(3, 120), Fraction(18, 120), Fraction(99, 120)]
    exact = sum(
        single[a] * single[b] * single[c] * single[d]
        for a, b, c, d in itertools.product(range(3), repeat=4)
        if a + b + c + d <= 4
    )
    assert twice["p_value"] == pytest.approx(float(exact))


def test_questions_without_an_earlier_grade_are_not_compared() -> None:
    earlier = [_run(day * DAY, "ccce") for day in range(1, 4)]
    check = intel.degradation([*earlier, _run(10 * DAY, "cccw")])
    assert check["recent_score"] == 1.0 and check["status"] == "no_drop"
    empty = intel.degradation([*earlier, _run(10 * DAY, "eeew")])
    assert empty["p_value"] is None and empty["recent_score"] is None


def test_reasoning_change_is_reported_per_shared_question() -> None:
    runs = [
        _run(DAY, "cccc", reasoning=1000),
        _run(2 * DAY, "cccc", reasoning=3000),
        _run(3 * DAY, "eccc", reasoning=500),
    ]
    check = intel.degradation(runs)
    assert (check["baseline_reasoning_tokens"], check["recent_reasoning_tokens"]) == (2000, 500)
    unknown = intel.degradation([_run(DAY, "cccc")])
    assert unknown["recent_reasoning_tokens"] is None and unknown["recent_output_tokens"] == 100


def test_dated_ids_are_the_same_model_but_versions_are_not() -> None:
    def others(asked: str, served: str) -> list[str]:
        (row,) = intel.leaderboard([_run(1, "cccc", model=asked, served=served)], FOUR)
        return list(row["history"][0]["other_models"])

    assert others("claude-haiku-5-5", "claude-haiku-5-5-20261001") == []
    assert others("gpt-6.3", "gpt-6.3-2026-10-01") == []
    assert others("claude-opus-5-6[1m]", "claude-opus-5-6") == []
    assert others("claude-opus-5", "claude-opus-5-6") == ["claude-opus-5-6"]


def test_suite_versions_are_never_pooled(tmp_path: Path) -> None:
    with contextlib.closing(open_store(tmp_path)) as conn:
        for run, answers in (_run(1, "cccc", suite=1), _run(2, "wwww", suite=2)):
            save_run(conn, run, answers)
        assert [r.suite_version for r, _ in load_runs(conn, 1)] == [1]
        assert [r.suite_version for r, _ in load_runs(conn, 2)] == [2]
