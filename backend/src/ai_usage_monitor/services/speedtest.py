"""Active speed test: one fixed synthetic prompt sent through the user's own logged-in CLI.

Only started by an explicit user action (or the opt-in daily schedule). The prompt is synthetic,
the generated text is streamed to the dashboard for the live view but never stored; only timing
and token metrics are persisted.

Timing is measured here with one monotonic clock for one attempt:

* TTFT            = first streamed output - request sent
* Streaming TPS   = answer tokens / (last answer delta - first answer delta)          -> Measured
* Generation TPS  = output tokens / (last delta - first delta), estimated only if
                    the measured window covers the reported kinds of output
* End-to-End TPS  = output tokens / (turn complete - request sent)                     -> Measured
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import queue
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from ai_usage_monitor.repositories.db import connect, transaction
from ai_usage_monitor.repositories.speed_samples import ANSWER_ONLY, PROFILE, SPEED_SOURCE

log = logging.getLogger(__name__)

PROMPT = (
    "This is an automated speed test. Do not use any tools and do not inspect files. Write a plain-text "
    "explanation of how TCP congestion control works (slow start, congestion avoidance, fast retransmit and "
    "fast recovery) in about 350 words. No headings, lists or code."
)
# Keep the assignment constant across runs. Approximate length is enough for this
# writing task. This guidance applies only to the private Codex speed-test thread.
SPEED_INSTRUCTIONS = (
    "Answer directly in plain text without tools. Begin the explanation immediately. "
    "The word count is approximate. Write four natural paragraphs, one per phase, "
    "roughly 85 words each. Do not count words, draft an outline or rehearse the answer."
)
RUN_TIMEOUT_S = 240
MIN_STREAM_MS = 300
MIN_ANSWER_TOKENS = 20
CREATE_NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0


class SpeedTestError(Exception):
    def __init__(self, category: str, message: str) -> None:
        super().__init__(message)
        self.category = category
        self.message = message


# -- CLI discovery --------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class CliInfo:
    provider: str
    command: tuple[str, ...] | None  # argv prefix of the CLI
    source: str | None  # "codex-npm" | "codex-desktop" | "codex-native" | "claude-native" | "claude-desktop" | "path"
    note: str | None = None


def _newest(pattern_root: Path, glob: str) -> Path | None:
    if not pattern_root.is_dir():
        return None
    found = [p for p in pattern_root.glob(glob) if p.is_file()]
    return max(found, key=lambda p: p.stat().st_mtime) if found else None


def discover_cli(provider: str) -> CliInfo:
    """Known install locations of the providers' own CLIs (read-only lookup, nothing is installed)."""
    if provider == "codex":
        # Prefer the user-updatable Windows npm install. Launch the native binary without cmd.exe.
        roaming = os.environ.get("APPDATA")
        if roaming:
            npm = Path(roaming) / "npm"
            package = npm / "node_modules" / "@openai" / "codex"
            if (npm / "codex.cmd").is_file():
                binary = _newest(package / "node_modules" / "@openai", "codex-win32-*/vendor/*/bin/codex.exe")
                if binary is not None:
                    return CliInfo(
                        "codex",
                        (str(binary),),
                        "codex-npm",
                        "Uses the npm-installed Codex CLI through a private app-server with a read-only sandbox.",
                    )
        local = os.environ.get("LOCALAPPDATA")
        if local:
            p = _newest(Path(local) / "OpenAI" / "Codex" / "bin", "*/codex.exe")
            if p is not None:
                return CliInfo("codex", (str(p),), "codex-desktop")
        found = shutil.which("codex")
        if found:
            return CliInfo("codex", (found,), "path", "standalone CLI; may be older than Codex Desktop")
        # The official installer's folder. As for Claude below, the PATH of this process can predate the install.
        if local:
            native = Path(local) / "Programs" / "OpenAI" / "Codex" / "bin" / "codex.exe"
            if native.is_file():
                return CliInfo("codex", (str(native),), "codex-native")
        return CliInfo("codex", None, None, "Codex CLI not found")
    if provider == "claude":
        found = shutil.which("claude")
        if found:
            return CliInfo("claude", (found,), "path")
        # The native installer's folder. The PATH of this process can predate the install, or come from the
        # program that started it, and a restart from the dashboard inherits it.
        native = Path.home() / ".local" / "bin" / "claude.exe"
        if native.is_file():
            return CliInfo("claude", (str(native),), "claude-native")
        appdata = os.environ.get("APPDATA")
        if appdata:
            p = _newest(Path(appdata) / "Claude" / "claude-code", "*/*/claude.exe")
            if p is not None:
                return CliInfo(
                    "claude",
                    (str(p),),
                    "claude-desktop",
                    "Bundled with Claude Desktop; run `claude` once in a terminal and /login if tests report "
                    "'not logged in'",
                )
        return CliInfo("claude", None, None, "Claude Code CLI not found")
    raise ValueError(provider)


def claude_logged_in(command: tuple[str, ...]) -> bool | None:
    return claude_access(command)[0]


def claude_plan(data: dict[str, Any]) -> str:
    """A cached plan name and a login expiry are not proof of subscription validity."""
    state = str(data.get("subscriptionStatus", "")).strip().lower()
    tier = str(data.get("subscriptionType") or data.get("planTier") or "").lower()
    if state in {"expired", "inactive", "unpaid", "past_due", "suspended", "canceled", "cancelled"}:
        return "inactive"
    if data.get("isSubscriptionActive") is False or tier in {"free", "none"}:
        return "inactive"
    if data.get("authMethod") != "claude.ai" or data.get("apiProvider") != "firstParty":
        return "unknown"
    if state == "active" or data.get("isSubscriptionActive") is True:
        return "active"
    return "unknown"


def claude_access(command: tuple[str, ...]) -> tuple[bool | None, str]:
    """Keep only the sign-in and entitlement verdicts from one CLI invocation."""
    try:
        proc = subprocess.run(
            [*command, "auth", "status", "--json"],
            capture_output=True,
            timeout=20,
            creationflags=CREATE_NO_WINDOW,
            stdin=subprocess.DEVNULL,
        )
        data = json.loads(proc.stdout or b"{}")
    except (OSError, ValueError, subprocess.SubprocessError):
        return None, "unknown"
    if not isinstance(data, dict) or not isinstance(data.get("loggedIn"), bool):
        return None, "unknown"
    if proc.returncode != 0 and data["loggedIn"]:
        return None, "unknown"
    return data["loggedIn"], claude_plan(data) if data["loggedIn"] else "unknown"


# -- measurement ------------------------------------------------------------------------------------


@dataclass
class Meter:
    t0: float = field(default_factory=time.perf_counter)
    wall0: float = field(default_factory=time.time)
    request_at: float | None = None
    first_any: float | None = None
    first_answer: float | None = None
    last_answer: float | None = None
    last_any: float | None = None
    end_at: float | None = None
    answer_chars: int = 0
    reasoning_chars: int = 0
    reasoning_at: float | None = None
    answer_chunks: int = 0
    retries: int = 0
    window: deque[tuple[float, int]] = field(default_factory=deque)

    def now(self) -> float:
        return time.perf_counter()

    def retry(self) -> None:
        """The provider is retrying the request: streaming boundaries restart with the new attempt so the
        measured window always belongs to one attempt. TTFT keeps the original request time (incl. retry)."""
        self.retries += 1
        self.first_any = self.first_answer = self.last_answer = self.last_any = None
        self.reasoning_at = None
        self.answer_chars = self.reasoning_chars = self.answer_chunks = 0
        self.window.clear()

    def ms(self, t: float | None, base: float | None) -> int | None:
        if t is None or base is None:
            return None
        return max(0, round((t - base) * 1000))

    def delta(self, kind: str, text: str, received_at: float | None = None) -> None:
        if not text:
            return
        t = self.now() if received_at is None else received_at
        if self.first_any is None:
            self.first_any = t
        self.last_any = t
        if kind == "answer":
            if self.first_answer is None:
                self.first_answer = t
            self.last_answer = t
            self.answer_chars += len(text)
            self.answer_chunks += 1
            self.window.append((t, len(text)))
        else:
            self.reasoning_chars += len(text)
        while self.window and t - self.window[0][0] > 1.5:
            self.window.popleft()

    def live(self) -> dict[str, Any]:
        """Live TPS is an estimate until the final CLI usage arrives."""
        t = self.now()
        chars = sum(n for ts, n in self.window if t - ts <= 1.5)
        elapsed = t - self.first_answer if self.first_answer is not None else 0.0
        # One buffered chunk and a late completion do not establish a streaming rate.
        span = min(1.5, elapsed)
        observed_ms = self.ms(self.last_answer, self.first_answer)
        ready = observed_ms is not None and observed_ms >= MIN_STREAM_MS and chars > 0 and span > 0
        return {
            "elapsed_ms": self.ms(t, self.request_at or self.t0),
            "ttft_ms": self.ms(self.first_any, self.request_at),
            "answer_ttft_ms": self.ms(self.first_answer, self.request_at),
            "answer_chars": self.answer_chars,
            "reasoning_started_ms": self.ms(self.reasoning_at, self.request_at),
            "answer_chunks": self.answer_chunks,
            "reasoning_chars": self.reasoning_chars,
            "live_chars_per_s": round(chars / span, 1) if ready else None,
            "est_tokens": round(self.answer_chars / 4),
            "live_tps_estimate": round(chars / 4 / span, 1) if ready else None,
        }


def compute_result(meter: Meter, usage: dict[str, int | None]) -> dict[str, Any]:
    output = _int(usage.get("output_tokens"))
    reasoning = _int(usage.get("reasoning_tokens"))
    if reasoning is not None and output is not None and reasoning > output:
        output = reasoning = None
    answer = output - reasoning if output is not None and reasoning is not None else None
    start, end = meter.request_at, meter.end_at
    first, last = meter.first_any, meter.last_any
    head, tail = meter.first_answer, meter.last_answer
    # An absent request boundary (e.g. an older CLI) still permits a timed text stream.
    ordered = (
        first is not None and last is not None and end is not None
        and (start is None or start <= first) and first <= last <= end
    )
    text_window = ordered and head is not None and tail is not None and (
        first is not None and last is not None and first <= head <= tail <= last
    )
    stream_ms = meter.ms(tail, head) if text_window else None
    generation_ms = meter.ms(last, first) if ordered and reasoning is not None else None
    total_ms = meter.ms(end, start) if ordered else None
    stream_tps = None
    if answer is not None and stream_ms is not None and stream_ms >= MIN_STREAM_MS and answer >= MIN_ANSWER_TOKENS:
        stream_tps = answer / (stream_ms / 1000)
    generation_tps = None
    # Reasoning tokens outside the visible window inflate generation speed. A coincident
    # first/last answer boundary cannot establish how long that reasoning took.
    hidden = bool(reasoning) and meter.first_any == meter.first_answer and meter.last_any == meter.last_answer
    if hidden or (head is not None and not text_window):
        generation_ms = None
    if output is not None and generation_ms is not None and generation_ms >= MIN_STREAM_MS:
        generation_tps = output / (generation_ms / 1000)
    e2e_tps = output / (total_ms / 1000) if output is not None and total_ms else None
    return {
        "ttft_ms": meter.ms(first, start) if ordered else None,
        "answer_ttft_ms": meter.ms(head, start) if text_window else None,
        "reasoning_started_ms": meter.ms(meter.reasoning_at, start),
        "answer_chunks": meter.answer_chunks,
        "stream_ms": stream_ms,
        "generation_ms": generation_ms,
        "total_ms": total_ms,
        "input_tokens": _int(usage.get("input_tokens")),
        "cached_input_tokens": _int(usage.get("cached_input_tokens")),
        "output_tokens": output,
        "reasoning_tokens": reasoning,
        "answer_tokens": answer,
        "stream_tps": stream_tps,
        "generation_tps": generation_tps,
        "end_to_end_tps": e2e_tps,
        "stream_quality": "Measured" if stream_tps is not None else "Unavailable",
        "generation_quality": "Estimated" if generation_tps is not None else "Unavailable",
        # TTFT and End-to-End include the time lost to retried attempts; streaming covers the final attempt.
        "retries": meter.retries,
    }


# -- run state --------------------------------------------------------------------------------------


@dataclass
class Run:
    run_id: str
    provider: str
    model: str | None
    effort: str | None
    trigger: str
    started_at: float = field(default_factory=time.time)
    status: str = "starting"
    events: list[dict[str, Any]] = field(default_factory=list)
    cond: threading.Condition = field(default_factory=threading.Condition)
    cancel: threading.Event = field(default_factory=threading.Event)
    proc: subprocess.Popen[bytes] | None = None
    result: dict[str, Any] | None = None
    finished: bool = False
    # The Intelligence Test sends its own prompts through the same drivers.
    profile: str = "standard"
    prompt: str = PROMPT
    timeout_s: int = RUN_TIMEOUT_S
    isolated: bool = False  # leave out the user's own instructions, plugins and hooks
    # Filled in by the driver. The answer only lives in memory, never in the database.
    answer: str = ""
    served_model: str | None = None  # the model the provider says it used
    used_tools: bool = False
    client_version: str | None = None

    def emit(self, event: dict[str, Any]) -> None:
        with self.cond:
            event["seq"] = len(self.events)
            self.events.append(event)
            self.cond.notify_all()

    def phase(self, phase: str, meter: Meter | None = None, **extra: Any) -> None:
        self.status = phase
        payload: dict[str, Any] = {"type": "phase", "phase": phase, **extra}
        if meter is not None:
            payload["elapsed_ms"] = meter.ms(meter.now(), meter.request_at or meter.t0)
        self.emit(payload)

    def summary(self) -> dict[str, Any]:
        return {
            "run_id": self.run_id,
            "provider": self.provider,
            "model": self.model,
            "effort": self.effort,
            "trigger": self.trigger,
            "profile": self.profile,
            "status": self.status,
            "started_at": self.started_at,
            "finished": self.finished,
        }


# -- drivers -----------------------------------------------------------------------------------------


def stop_cli(run: Run) -> None:
    """Wait for the private process to exit before reporting cancellation on Windows."""
    proc = run.proc
    if proc is not None and proc.poll() is None:
        with contextlib.suppress(OSError, subprocess.TimeoutExpired):
            proc.kill()
            proc.wait(timeout=2)


def _spawn(cmd: list[str], cwd: Path, stdin: bool) -> subprocess.Popen[bytes]:
    return subprocess.Popen(
        cmd,
        cwd=cwd,
        stdin=subprocess.PIPE if stdin else subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        creationflags=CREATE_NO_WINDOW,
    )


def _lines(proc: subprocess.Popen[bytes], out: queue.Queue[dict[str, Any] | None]) -> None:
    assert proc.stdout is not None
    for raw in proc.stdout:
        # Capture arrival before parsing, queueing, SSE throttling or UI rendering.
        received_at = time.perf_counter()
        try:
            obj = json.loads(raw)
        except ValueError:
            continue
        if isinstance(obj, dict):
            obj["_received_at"] = received_at
            out.put(obj)
    out.put(None)


class _Progress:
    """Throttle progress events (~12 per second) and batch streamed answer text."""

    def __init__(self, run: Run, meter: Meter) -> None:
        self.run = run
        self.meter = meter
        self.pending = ""
        self.last = 0.0

    def add(self, kind: str, text: str, received_at: float) -> None:
        if not text:
            return
        # Never hold the first output or the first visible text behind a reasoning update.
        first = self.meter.first_any is None or (kind == "answer" and self.meter.first_answer is None)
        self.meter.delta(kind, text, received_at)
        if self.run.isolated:
            # Quiz progress is polled. Avoid buffering a second copy in speed-test SSE events.
            if kind == "answer":
                self.run.answer += text
            self.run.status = "streaming"
            return
        if kind == "answer":
            self.pending += text
            self.run.answer += text
        if self.run.status != "streaming":
            self.run.phase("streaming", self.meter)
        self.flush(force=first)

    def flush(self, force: bool) -> None:
        t = self.meter.now()
        if not force and t - self.last < 0.08:
            return
        self.last = t
        self.run.emit({"type": "progress", **self.meter.live(), "text": self.pending})
        self.pending = ""


# Everything of Codex that can be switched off and could do the work for the model or change its instructions.
# Some models keep a code tool of their own that has no switch: ``run_codex`` notices when it was used.
CODEX_ISOLATION: dict[str, Any] = {
    "web_search": "disabled",
    "project_doc_max_bytes": 0,
    **{
        f"features.{name}": False
        for name in (
            "shell_tool",
            "unified_exec",
            "apps",
            "plugins",
            "hooks",
            "browser_use",
            "computer_use",
            "multi_agent",
            "image_generation",
            "view_image",
            "sleep_tool",
            "goals",
            "tool_suggest",
        )
    },
}
CODEX_TOOL_ITEMS = frozenset(
    {
        "commandExecution",
        "fileChange",
        "mcpToolCall",
        "dynamicToolCall",
        "collabAgentToolCall",
        "subAgentActivity",
        "webSearch",
        "imageView",
        "imageGeneration",
    }
)
# Only the options that keep the user's CLAUDE.md, hooks, plugins and skills away; the sign-in stays.
CLAUDE_ISOLATION = ("--safe-mode", "--allowedTools", "WebSearch,WebFetch")


def run_codex(cli: tuple[str, ...], run: Run, meter: Meter, workdir: Path) -> dict[str, int | None]:
    """Drive a private ``codex app-server`` over stdio (JSON-RPC), never the Desktop's own server."""
    cmd = [*cli, "app-server"]
    if not run.isolated:
        # Apply the speed thread's exclusions before the server loads integrations.
        for key in ("features.apps", "features.plugins", "features.hooks"):
            cmd.extend(("-c", f"{key}=false"))
    proc = _spawn(cmd, workdir, stdin=True)
    run.proc = proc
    q: queue.Queue[dict[str, Any] | None] = queue.Queue()
    threading.Thread(target=_lines, args=(proc, q), daemon=True).start()
    assert proc.stdin is not None
    stdin = proc.stdin

    def send(msg: dict[str, Any]) -> None:
        stdin.write(json.dumps(msg).encode() + b"\n")
        stdin.flush()

    def wait_response(req_id: int, deadline: float) -> dict[str, Any]:
        while True:
            msg = _next(q, run, deadline)
            if msg.get("id") == req_id and "method" not in msg:
                if "error" in msg:
                    raise SpeedTestError(
                        "codex_request_failed", str(msg["error"].get("message", "request failed"))[:300]
                    )
                result: dict[str, Any] = msg.get("result") or {}
                return result
            _decline_server_request(msg, send)

    deadline = time.monotonic() + run.timeout_s
    send({"id": 1, "method": "initialize", "params": {"clientInfo": {"name": "ai-usage-monitor", "version": "0.2.0"}}})
    client = re.search(r"/(\d+(?:\.\d+)+)", str(wait_response(1, deadline).get("userAgent", "")))
    run.client_version = client.group(1) if client else None
    send({"method": "initialized"})
    thread_params: dict[str, Any] = {"cwd": str(workdir), "sandbox": "read-only", "approvalPolicy": "never"}
    if run.model:
        thread_params["model"] = run.model
    if run.isolated:
        # Quiz only. Leave the CLI's execution backend at its default in the read-only sandbox.
        config = CODEX_ISOLATION.copy()
        config.pop("features.unified_exec")
        config.update({"web_search": "live", "features.shell_tool": True})
        thread_params["config"] = config
    else:
        thread_params["config"] = CODEX_ISOLATION
        thread_params["baseInstructions"] = SPEED_INSTRUCTIONS
    send({"id": 2, "method": "thread/start", "params": thread_params})
    started = wait_response(2, deadline)
    thread_id = (started.get("thread") or {}).get("id")
    run.model = run.model or started.get("model")
    run.served_model = started.get("model") or run.model
    run.effort = run.effort or started.get("reasoningEffort")
    if not thread_id:
        raise SpeedTestError("codex_protocol", "thread/start returned no thread id")
    turn: dict[str, Any] = {
        "threadId": thread_id,
        "input": [{"type": "text", "text": run.prompt, "text_elements": []}],
    }
    if run.effort:
        turn["effort"] = run.effort
    if run.cancel.is_set():
        raise SpeedTestError("cancelled", "cancelled by user")
    meter.request_at = meter.now()
    send({"id": 3, "method": "turn/start", "params": turn})
    run.phase("waiting", meter, model=run.model, effort=run.effort, startup_ms=meter.ms(meter.request_at, meter.t0))
    progress = _Progress(run, meter)
    usage: dict[str, int | None] = {}
    while True:
        msg = _next(q, run, deadline)
        method = msg.get("method")
        params = msg.get("params") or {}
        if params.get("threadId") not in (None, thread_id):
            continue
        received_at = msg["_received_at"]
        if msg.get("id") == 3 and not method and "error" in msg:
            text = str(msg["error"].get("message", "turn/start failed"))[:300]
            raise SpeedTestError(_classify(text, "codex_request_failed"), text)
        if method == "item/agentMessage/delta":
            progress.add("answer", str(params.get("delta") or ""), received_at)
        elif method in ("item/reasoning/summaryTextDelta", "item/reasoning/textDelta"):
            progress.add("reasoning", str(params.get("delta") or ""), received_at)
        elif method == "item/started":
            item_type = (params.get("item") or {}).get("type")
            if item_type == "reasoning" and meter.reasoning_at is None:
                # A status event, not a token. Keep both first-output clocks untouched.
                meter.reasoning_at = received_at
                if run.isolated and not run.answer:
                    run.status = "reasoning"
                progress.flush(force=True)
            elif item_type in CODEX_TOOL_ITEMS:
                run.used_tools = True
            elif item_type == "agentMessage" and run.answer:
                # A pre-search guess must not override a later unlabelled conclusion.
                run.answer = "" if run.isolated else run.answer + "\n"
        elif method == "model/rerouted":
            run.served_model = params.get("toModel") or run.served_model
        elif method == "thread/tokenUsage/updated":
            token_usage = params.get("tokenUsage") or {}
            total = token_usage.get("total") or {}
            last = token_usage.get("last")
            if last and total and (run.isolated or not meter.retries) and last != total:
                # More than one model request in the turn: a tool ran in between, whether or not Codex
                # reported it as an item.
                run.used_tools = True
            counts = total if run.isolated and total else last or ({} if meter.retries else total)
            usage = {
                "input_tokens": _int(counts.get("inputTokens")),
                "cached_input_tokens": _int(counts.get("cachedInputTokens")),
                "output_tokens": _int(counts.get("outputTokens")),
                "reasoning_tokens": _int(counts.get("reasoningOutputTokens")),
            }
        elif method == "turn/completed":
            meter.end_at = received_at
            progress.flush(force=True)
            turn_info = params.get("turn") or {}
            if turn_info.get("status") != "completed":
                err = turn_info.get("error") or {}
                raise SpeedTestError("codex_turn_failed", str(err.get("message", turn_info.get("status")))[:300])
            return usage
        elif method == "error":
            err = params.get("error") or {}
            text = str(err.get("message", "error") if isinstance(err, dict) else err)[:300]
            if params.get("willRetry"):
                # Codex retries the stream itself; measure only the attempt that completes.
                meter.retry()
                # A throttled delta and the previous usage must never reach the next attempt.
                progress = _Progress(run, meter)
                usage = {}
                run.answer = ""
                run.emit({"type": "retry", "attempt": meter.retries + 1, "message": text})
                run.phase("waiting", meter, model=run.model)
                continue
            raise SpeedTestError(_classify(text, "codex_error"), text)
        elif "id" in msg and method:
            _decline_server_request(msg, send)


def _decline_server_request(msg: dict[str, Any], send: Callable[[dict[str, Any]], None]) -> None:
    """The speed test never grants tool approvals or answers questions."""
    if "id" in msg and "method" in msg:
        send({"id": msg["id"], "error": {"code": -32601, "message": "not supported by speed test"}})


def run_claude(cli: tuple[str, ...], run: Run, meter: Meter, workdir: Path) -> dict[str, int | None]:
    # An isolated prompt has several lines, which a .cmd shim would cut off: it goes through stdin.
    cmd = [
        *cli,
        "-p",
        *(CLAUDE_ISOLATION if run.isolated else (run.prompt,)),
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--tools",
        "WebSearch,WebFetch" if run.isolated else "",
        "--strict-mcp-config",
    ]
    if run.model:
        cmd += ["--model", run.model]
    if run.effort:
        cmd += ["--effort", run.effort]
    proc = _spawn(cmd, workdir, stdin=run.isolated)
    run.proc = proc
    if proc.stdin is not None:
        with contextlib.suppress(OSError):  # the CLI may already have exited with an error
            proc.stdin.write(run.prompt.encode())
            proc.stdin.close()
    q: queue.Queue[dict[str, Any] | None] = queue.Queue()
    threading.Thread(target=_lines, args=(proc, q), daemon=True).start()
    deadline = time.monotonic() + run.timeout_s
    progress = _Progress(run, meter)
    usage: dict[str, int | None] = {}
    while True:
        msg = _next(q, run, deadline)
        kind = msg.get("type")
        received_at = msg["_received_at"]
        if kind == "system":
            if msg.get("subtype") == "init":
                run.model = run.model or msg.get("model")
                run.client_version = msg.get("claude_code_version")
            elif msg.get("subtype") == "status" and msg.get("status") == "requesting" and meter.request_at is None:
                meter.request_at = received_at
                run.phase("waiting", meter, model=run.model)
        elif kind == "stream_event":
            event = msg.get("event") or {}
            if event.get("type") == "message_start":
                run.served_model = (event.get("message") or {}).get("model") or run.served_model
            elif event.get("type") == "content_block_start":
                block = (event.get("content_block") or {}).get("type")
                if block == "text" and run.answer:
                    run.answer += "\n"
                elif block in ("tool_use", "server_tool_use"):
                    run.used_tools = True
            elif event.get("type") == "content_block_delta":
                delta = event.get("delta") or {}
                if delta.get("type") == "text_delta":
                    progress.add("answer", str(delta.get("text") or ""), received_at)
                elif delta.get("type") == "thinking_delta":
                    progress.add("reasoning", str(delta.get("thinking") or ""), received_at)
            elif event.get("type") == "message_stop":
                meter.end_at = received_at
        elif kind == "result":
            if meter.end_at is None:
                meter.end_at = received_at
            progress.flush(force=True)
            if msg.get("is_error"):
                text = str(msg.get("result") or msg.get("error") or "error")
                category = "claude_not_logged_in" if _is_auth_error(text) else _classify(text, "claude_error")
                raise SpeedTestError(category, text[:300])
            if run.isolated and isinstance(msg.get("result"), str) and msg["result"].strip():
                run.answer = msg["result"]
            u = msg.get("usage") or {}
            details = u.get("output_tokens_details") or {}
            usage = {
                "input_tokens": _int(u.get("input_tokens")),
                "cached_input_tokens": _int(u.get("cache_read_input_tokens")),
                "output_tokens": _int(u.get("output_tokens")),
                "reasoning_tokens": _int(details.get("thinking_tokens")) if isinstance(details, dict) else None,
            }
            return usage


def _is_auth_error(message: str) -> bool:
    """Missing, expired or revoked CLI sign-in: the user has to sign in again."""
    text = message.lower()
    return any(s in text for s in ("not logged in", "failed to authenticate", "authentication_error", "/login"))


def _classify(message: str, default: str) -> str:
    """Provider plan / rate limits are reported separately from failures of the test itself."""
    text = message.lower()
    if "429" in text or "rate limit" in text or "usage limit" in text or "session limit" in text or "hit your" in text:
        return "rate_limited"
    return default


def _next(q: queue.Queue[dict[str, Any] | None], run: Run, deadline: float) -> dict[str, Any]:
    while True:
        if run.cancel.is_set():
            raise SpeedTestError("cancelled", "cancelled by user")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise SpeedTestError("timeout", f"no completion within {run.timeout_s}s")
        try:
            msg = q.get(timeout=min(0.25, remaining))
        except queue.Empty:
            continue
        if msg is None:
            raise SpeedTestError("cli_exited", "the CLI exited before the test completed")
        return msg


def _int(v: Any) -> int | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, int) and v >= 0:
        return v
    if isinstance(v, str) and v.isdigit():
        return int(v)
    return None


Driver = Callable[[tuple[str, ...], Run, Meter, Path], dict[str, int | None]]
DRIVERS: dict[str, Driver] = {
    "codex": run_codex,
    "claude": run_claude,
}


# -- service -------------------------------------------------------------------------------------------


class SpeedTestService:
    def __init__(
        self,
        db_path: Path,
        data_dir: Path,
        settings_get: Callable[[], dict[str, Any]],
        *,
        discover: Callable[[str], CliInfo] = discover_cli,
        drivers: dict[str, Driver] | None = None,
        login_ready: Callable[[str, tuple[str, ...], bool], bool] | None = None,
        login_check: Callable[[tuple[str, ...]], bool | None] = claude_logged_in,
        other_test_running: Callable[[], bool] = lambda: False,
        start_lock: threading.RLock | None = None,
    ) -> None:
        self.login_ready = login_ready
        self.login_check = login_check
        self.other_test_running = other_test_running
        self._login_cache: tuple[tuple[str, ...], float, bool | None] | None = None
        self.db_path = db_path
        self.workdir = data_dir / "speedtest"
        self.settings_get = settings_get
        self.discover = discover
        self.drivers = drivers or DRIVERS
        self._lock = start_lock if start_lock is not None else threading.RLock()
        self._runs: dict[str, Run] = {}
        self._active: Run | None = None
        self._stop = threading.Event()
        self._scheduler: threading.Thread | None = None

    # status / history
    def status(self, refresh: bool = False, *, check_claude: bool = True) -> dict[str, Any]:
        clis: dict[str, dict[str, Any]] = {}
        for p in ("codex", "claude"):
            info = self.discover(p)
            entry: dict[str, Any] = {"available": info.command is not None, "source": info.source, "note": info.note}
            if check_claude and p == "claude" and info.command is not None:
                entry["logged_in"] = self._login_state(info.command, refresh)
                entry["login_command"] = subprocess.list2cmdline([*info.command, "auth", "login"])
            clis[p] = entry
        active = self._active.summary() if self._active and self.running else None
        return {"clis": clis, "active": active, "prompt": PROMPT}

    def _login_state(self, command: tuple[str, ...], refresh: bool) -> bool | None:
        cached = self._login_cache
        if not refresh and cached is not None and cached[0] == command and time.monotonic() - cached[1] < 30:
            return cached[2]
        state = self.login_check(command)
        self._login_cache = (command, time.monotonic(), state)
        return state

    def history(self, limit: int = 100) -> list[dict[str, Any]]:
        conn = connect(self.db_path)
        try:
            rows = conn.execute(
                f"SELECT s.*, {PROFILE} AS profile, {ANSWER_ONLY} AS hidden FROM {SPEED_SOURCE} "
                "ORDER BY started_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        finally:
            conn.close()
        items = [dict(r) for r in rows]
        for item in items:
            if item.pop("hidden"):
                item.update(generation_tps=None, generation_ms=None, generation_quality="Unavailable")
        return items

    def get(self, run_id: str) -> Run | None:
        return self._runs.get(run_id)

    @property
    def running(self) -> bool:
        return self._active is not None and not self._active.finished

    # run lifecycle
    def start(
        self,
        provider: str,
        model: str | None,
        effort: str | None,
        trigger: str = "manual",
        *,
        profile: str = "standard",
    ) -> Run:
        if profile != "standard":
            raise SpeedTestError("unknown_profile", "Only Standard is available. Refresh the dashboard.")
        if provider not in self.drivers:
            raise SpeedTestError("unknown_provider", provider)
        info = self.discover(provider)
        if info.command is None:
            raise SpeedTestError("cli_missing", info.note or "CLI not found")
        if trigger == "scheduled" and self.login_ready and not self.login_ready(provider, info.command, True):
            raise SpeedTestError("login_required", "Scheduled test skipped: login or subscription not confirmed.")
        with self._lock:
            if self.running:
                raise SpeedTestError("busy", "another speed test is running")
            if self.other_test_running():  # both at once would slow each other down
                raise SpeedTestError("busy", "an intelligence test is running")
            if trigger != "scheduled" and self.login_ready and not self.login_ready(provider, info.command, False):
                raise SpeedTestError("login_required", "Login or subscription not confirmed. Recheck access.")
            run = Run(
                run_id=uuid.uuid4().hex, provider=provider, model=model, effort=effort, trigger=trigger,
            )
            self._runs[run.run_id] = run
            self._active = run
            while len(self._runs) > 20:
                self._runs.pop(next(iter(self._runs)))
        threading.Thread(target=self._execute, args=(run, info), name="speedtest", daemon=True).start()
        return run

    def cancel(self, run_id: str) -> bool:
        run = self._runs.get(run_id)
        if run is None or run.finished:
            return False
        run.cancel.set()
        return True

    def wait_events(self, run_id: str, after: int, timeout: float) -> tuple[list[dict[str, Any]], bool]:
        run = self._runs.get(run_id)
        if run is None:
            return [], True
        with run.cond:
            if len(run.events) <= after and not run.finished:
                run.cond.wait(timeout)
            return run.events[after:], run.finished

    def _execute(self, run: Run, info: CliInfo) -> None:
        meter = Meter()
        run.phase("starting", meter, client=info.source)
        error: SpeedTestError | None = None
        result: dict[str, Any] | None = None
        try:
            self.workdir.mkdir(parents=True, exist_ok=True)
            assert info.command is not None
            usage = self.drivers[run.provider](info.command, run, meter, self.workdir)
            if run.provider == "codex":
                run.model = run.served_model or run.model
            if run.used_tools:
                raise SpeedTestError("mixed_sample", "Tool use or multiple requests prevented a clean measurement.")
            result = compute_result(meter, usage)
            result["answer_words"] = len(run.answer.split())
        except SpeedTestError as exc:
            error = exc
        except Exception as exc:  # never let a CLI failure escape the worker
            log.exception("speed test failed")
            error = SpeedTestError("internal_error", type(exc).__name__)
        finally:
            stop_cli(run)
        status = "done" if error is None else ("cancelled" if error.category == "cancelled" else "error")
        run.result = result
        self._persist(run, info, status, error, result)
        if error is None and result is not None:
            run.emit({"type": "result", "model": run.model, **result})
        else:
            assert error is not None
            run.emit({"type": "error", "category": error.category, "message": error.message})
        run.phase(status)
        with run.cond:
            run.finished = True
            run.cond.notify_all()

    def _persist(
        self, run: Run, info: CliInfo, status: str, error: SpeedTestError | None, result: dict[str, Any] | None
    ) -> None:
        r = result or {}
        conn = connect(self.db_path)
        try:
            with transaction(conn):
                conn.execute(
                    """
                    INSERT OR REPLACE INTO speed_tests (run_id, provider, model, effort, trigger, client, started_at,
                        status, error_category, error_message, retries, ttft_ms, answer_ttft_ms, stream_ms,
                        generation_ms, total_ms, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
                        answer_tokens, stream_tps, generation_tps, end_to_end_tps, stream_quality, generation_quality)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        run.run_id,
                        run.provider,
                        run.model,
                        run.effort,
                        run.trigger,
                        info.source,
                        run.started_at,
                        status,
                        error.category if error else None,
                        # Provider error text only (e.g. rate-limit notices); generated text is never stored.
                        error.message[:300] if error else None,
                        r.get("retries"),
                        r.get("ttft_ms"),
                        r.get("answer_ttft_ms"),
                        r.get("stream_ms"),
                        r.get("generation_ms"),
                        r.get("total_ms"),
                        r.get("input_tokens"),
                        r.get("cached_input_tokens"),
                        r.get("output_tokens"),
                        r.get("reasoning_tokens"),
                        r.get("answer_tokens"),
                        r.get("stream_tps"),
                        r.get("generation_tps"),
                        r.get("end_to_end_tps"),
                        r.get("stream_quality"),
                        r.get("generation_quality"),
                    ),
                )
        except sqlite3.Error:
            log.exception("could not store speed test result")
        finally:
            conn.close()

    # opt-in daily schedule
    def start_scheduler(self) -> None:
        self._scheduler = threading.Thread(target=self._schedule_loop, name="speedtest-scheduler", daemon=True)
        self._scheduler.start()

    def stop(self) -> None:
        self._stop.set()
        active = self._active
        if active is not None and not active.finished:
            active.cancel.set()

    def _schedule_loop(self) -> None:
        while not self._stop.wait(30):
            try:
                self.tick(time.time())
            except Exception:
                log.exception("speed test schedule failed")

    def tick(self, now: float) -> list[str]:
        """Start due scheduled tests. Returns started providers (for tests)."""
        s = self.settings_get()
        if not s.get("speedtest_daily_enabled"):
            return []
        tz = ZoneInfo(s.get("display_timezone", "UTC"))
        local = datetime.fromtimestamp(now, tz)
        hh, mm = (int(x) for x in str(s.get("speedtest_daily_time", "09:00")).split(":"))
        if (local.hour, local.minute) < (hh, mm):
            return []
        today = local.date().isoformat()
        started: list[str] = []
        for provider in ("codex", "claude"):
            if not s.get(f"speedtest_daily_{provider}"):
                continue
            if self._last_scheduled(provider) == today:
                continue
            if self.running or self.other_test_running():
                return started  # the next tick tries again
            try:
                effort = "low" if provider == "codex" else None
                run = self.start(provider, s.get(f"speedtest_{provider}_model") or None, effort, trigger="scheduled")
            except SpeedTestError as exc:
                if exc.category == "busy":
                    return started  # Lost the race to a manual test. Retry on the next tick.
                log.info("scheduled %s speed test skipped: %s", provider, exc.category)
                self._mark_scheduled(provider, today)
                continue
            self._mark_scheduled(provider, today)
            started.append(provider)
            while not run.finished and not self._stop.is_set():
                time.sleep(0.5)
        return started

    def _last_scheduled(self, provider: str) -> str | None:
        conn = connect(self.db_path)
        try:
            row = conn.execute("SELECT value FROM meta WHERE key = ?", (f"speedtest_last_{provider}",)).fetchone()
        finally:
            conn.close()
        return str(row[0]) if row else None

    def _mark_scheduled(self, provider: str, day: str) -> None:
        conn = connect(self.db_path)
        try:
            with transaction(conn):
                conn.execute(
                    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (f"speedtest_last_{provider}", day),
                )
        finally:
            conn.close()
