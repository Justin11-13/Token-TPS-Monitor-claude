"""Regenerate the synthetic Golden Dataset JSONL files.

Everything here is invented test data shaped like the verified Codex / Claude formats. The
expected results live in ``expected.json`` and were computed by hand from the numbers below;
they must never be produced by the implementation under test.

Run: python tests/fixtures/golden/build_fixtures.py
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SECRET = "SECRET-PROMPT-SENTINEL"  # must never reach the database or exports
T0 = 1790816400  # 2026-10-01T01:00:00Z


def ts(sec: float) -> str:
    from datetime import UTC, datetime

    return datetime.fromtimestamp(T0 + sec, tz=UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def usage(inp: int, cached: int, out: int, reasoning: int, cache_write: int = 0) -> dict[str, int]:
    return {
        "input_tokens": inp,
        "cached_input_tokens": cached,
        "cache_write_input_tokens": cache_write,
        "output_tokens": out,
        "reasoning_output_tokens": reasoning,
        "total_tokens": inp + out,
    }


def write(path: Path, lines: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        for obj in lines:
            fh.write(json.dumps(obj, separators=(",", ":"), ensure_ascii=False) + "\n")


def codex_line(sec: float, ordinal: int, kind: str, payload: dict) -> dict:
    return {"timestamp": ts(sec), "ordinal": ordinal, "type": kind, "payload": payload}


def item(sec: float, ordinal: int, thread: str, turn: str, kind: str, started: float | None, completed: float) -> dict:
    payload: dict[str, object] = {
        "type": "item_completed",
        "thread_id": thread,
        "turn_id": turn,
        "item": {"type": kind, "id": f"{kind}-{ordinal}", "summary_text": [SECRET]},
    }
    if started is not None:
        payload["started_at_ms"] = int((T0 + started) * 1000)
    payload["completed_at_ms"] = int((T0 + completed) * 1000)
    return codex_line(sec, ordinal, "event_msg", payload)


def codex_files() -> None:
    sessions = ROOT / "codex_home" / "sessions" / "2026" / "10" / "01"
    a = "aaaaaaaa-0000-4000-8000-00000000000a"
    rl = {
        "limit_id": "codex",
        "limit_name": None,
        "plan_type": "plus",
        "primary": {"used_percent": 40.0, "window_minutes": 300, "resets_at": T0 + 5 * 3600},
        "secondary": {"used_percent": 10.0, "window_minutes": 10080, "resets_at": T0 + 6 * 86400},
        "credits": {"has_credits": False, "unlimited": False, "balance": "0"},
        "rate_limit_reached_type": None,
    }
    lines_a = [
        codex_line(0, 0, "session_meta", {
            "id": a, "session_id": a, "timestamp": ts(0), "cwd": "C:\\work\\alpha", "originator": "Codex Desktop",
            "cli_version": "0.160.0", "model_provider": "openai", "source": "vscode",
            "base_instructions": {"text": SECRET},
        }),
        codex_line(1, 1, "event_msg", {"type": "thread_settings_applied", "thread_id": a, "thread_settings": {
            "model": "gpt-test-sol", "service_tier": "priority", "reasoning_effort": "high", "cwd": "C:\\work\\alpha"}}),
        codex_line(2, 2, "turn_context", {"turn_id": "turn-a1", "model": "gpt-test-sol", "effort": "high", "cwd": "C:\\work\\alpha"}),
        codex_line(2, 3, "event_msg", {"type": "task_started", "turn_id": "turn-a1", "started_at": T0 + 2}),
        codex_line(3, 4, "response_item", {"type": "message", "role": "user", "content": [{"type": "input_text", "text": SECRET}]}),
        # Request boundary at 2.2 s (user message registered), first streamed output at 3.5 s.
        item(2.2, 40, a, "turn-a1", "UserMessage", 2.1, 2.2),
        item(6, 41, a, "turn-a1", "Reasoning", 3.5, 6),
        codex_line(10, 5, "token_usage_record", {
            "response_id": "resp-a1", "session_id": a, "thread_id": a, "turn_id": "turn-a1", "root_turn_id": "turn-a1",
            "usage": usage(1000, 600, 200, 80), "turn_token_usage": usage(1000, 600, 200, 80),
            "thread_token_usage": usage(1000, 600, 200, 80)}),
        codex_line(10, 6, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": usage(1000, 600, 200, 80), "last_token_usage": usage(1000, 600, 200, 80),
            "model_context_window": 200000}, "rate_limits": rl}),
        codex_line(12, 7, "event_msg", {"type": "task_complete", "turn_id": "turn-a1", "started_at": T0 + 2,
                                         "completed_at": T0 + 12, "duration_ms": 10000, "time_to_first_token_ms": 1500,
                                         "last_agent_message": SECRET}),
        # Model switch: the second turn uses another model and effort.
        codex_line(60, 8, "turn_context", {"turn_id": "turn-a2", "model": "gpt-test-luna", "effort": "low"}),
        codex_line(60, 9, "event_msg", {"type": "task_started", "turn_id": "turn-a2", "started_at": T0 + 60}),
        item(62, 42, a, "turn-a2", "Reasoning", 61.0, 62),
        item(62.9, 43, a, "turn-a2", "AgentMessage", 62.2, 62.9),
        codex_line(63, 10, "token_usage_record", {
            "response_id": "resp-a2", "session_id": a, "thread_id": a, "turn_id": "turn-a2", "root_turn_id": "turn-a2",
            "usage": usage(800, 500, 100, 40), "turn_token_usage": usage(800, 500, 100, 40),
            "thread_token_usage": usage(1800, 1100, 300, 120)}),
        codex_line(63, 11, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": usage(1800, 1100, 300, 120), "last_token_usage": usage(800, 500, 100, 40)},
            "rate_limits": {**rl, "primary": {**rl["primary"], "used_percent": 42.0}}}),
        # Repeated snapshot (same totals) must not add usage.
        codex_line(63.5, 12, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": usage(1800, 1100, 300, 120), "last_token_usage": usage(800, 500, 100, 40)},
            "rate_limits": {**rl, "primary": {**rl["primary"], "used_percent": 42.0}}}),
        codex_line(64, 13, "event_msg", {"type": "task_complete", "turn_id": "turn-a2", "started_at": T0 + 60,
                                          "completed_at": T0 + 64, "duration_ms": 4000, "time_to_first_token_ms": 800}),
        # Compaction carries a copy of the last usage record: never a new fact.
        codex_line(70, 14, "compacted", {"message": SECRET, "latest_token_usage_record": {
            "response_id": "resp-a2", "session_id": a, "thread_id": a, "turn_id": "turn-a2",
            "usage": usage(800, 500, 100, 40)}, "replacement_history": []}),
    ]
    file_a = sessions / f"rollout-2026-10-01T09-00-00-{a}.jsonl"
    write(file_a, lines_a)
    # Archived copy of the same rollout: every record is a duplicate.
    write(ROOT / "codex_home" / "archived_sessions" / file_a.name, lines_a)

    # Older client: token_count snapshots only.
    b = "bbbbbbbb-0000-4000-8000-00000000000b"
    write(sessions / f"rollout-2026-10-01T09-10-00-{b}.jsonl", [
        codex_line(600, 0, "session_meta", {"id": b, "session_id": b, "timestamp": ts(600), "cwd": "C:\\work\\alpha",
                                            "originator": "Codex Desktop", "cli_version": "0.150.0"}),
        codex_line(601, 1, "turn_context", {"turn_id": "turn-b1", "model": "gpt-test-old", "effort": "medium"}),
        codex_line(601, 2, "event_msg", {"type": "task_started", "turn_id": "turn-b1", "started_at": T0 + 601}),
        codex_line(601.5, 3, "event_msg", {"type": "token_count", "info": None, "rate_limits": None}),
        codex_line(602, 4, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": usage(0, 0, 0, 0), "last_token_usage": usage(0, 0, 0, 0)}}),
        codex_line(604, 5, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": usage(300, 100, 50, 10), "last_token_usage": usage(300, 100, 50, 10)}}),
        codex_line(604.5, 6, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": usage(300, 100, 50, 10), "last_token_usage": usage(300, 100, 50, 10)}}),
        # Total-only snapshot (input/output 0, total > 0): neither usage nor a new baseline.
        codex_line(605, 6, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": {**usage(0, 0, 0, 0), "total_tokens": 51659},
            "last_token_usage": {**usage(0, 0, 0, 0), "total_tokens": 51659}}}),
        codex_line(606, 7, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": usage(700, 300, 120, 30), "last_token_usage": usage(400, 200, 70, 20)}}),
        codex_line(607, 8, "event_msg", {"type": "task_complete", "turn_id": "turn-b1", "started_at": T0 + 601,
                                         "completed_at": T0 + 607, "duration_ms": 6000}),
    ])

    # Fork of A on the old client: cumulative baseline inherited, then a counter decrease.
    c = "cccccccc-0000-4000-8000-00000000000c"
    write(sessions / f"rollout-2026-10-01T09-20-00-{c}.jsonl", [
        codex_line(1200, 15, "session_meta", {"id": c, "session_id": c, "forked_from_id": a, "timestamp": ts(1200),
                                              "cwd": "C:\\work\\alpha", "originator": "Codex Desktop", "cli_version": "0.150.0"}),
        codex_line(1201, 16, "turn_context", {"turn_id": "turn-c1", "model": "gpt-test-sol", "effort": "high"}),
        codex_line(1201, 17, "event_msg", {"type": "task_started", "turn_id": "turn-c1", "started_at": T0 + 1201}),
        codex_line(1204, 18, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": usage(2100, 1200, 350, 130), "last_token_usage": usage(300, 100, 50, 10)}}),
        codex_line(1205, 19, "event_msg", {"type": "token_count", "info": {
            "total_token_usage": usage(100, 0, 20, 0), "last_token_usage": usage(100, 0, 20, 0)}}),
        codex_line(1206, 20, "event_msg", {"type": "task_complete", "turn_id": "turn-c1", "started_at": T0 + 1201,
                                           "completed_at": T0 + 1206, "duration_ms": 5000}),
    ])

    # Guardian-style subagent of A.
    d = "dddddddd-0000-4000-8000-00000000000d"
    write(sessions / f"rollout-2026-10-01T09-30-00-{d}.jsonl", [
        codex_line(1800, 0, "session_meta", {"id": d, "session_id": d, "parent_thread_id": a, "timestamp": ts(1800),
                                             "cwd": "C:\\work\\alpha", "originator": "Codex Desktop", "cli_version": "0.160.0",
                                             "source": {"subagent": {"other": "guardian"}}}),
        codex_line(1801, 1, "turn_context", {"turn_id": "turn-d1", "model": "codex-test-review", "effort": "low"}),
        codex_line(1801, 2, "event_msg", {"type": "task_started", "turn_id": "turn-d1", "started_at": T0 + 1801}),
        codex_line(1803, 3, "token_usage_record", {
            "response_id": "resp-d1", "session_id": d, "thread_id": d, "turn_id": "turn-d1",
            "usage": usage(50, 0, 10, 0), "turn_token_usage": usage(50, 0, 10, 0), "thread_token_usage": usage(50, 0, 10, 0)}),
        codex_line(1803, 4, "event_msg", {"type": "task_complete", "turn_id": "turn-d1", "started_at": T0 + 1801,
                                          "completed_at": T0 + 1803, "duration_ms": 2000, "time_to_first_token_ms": 400}),
    ])


def claude_line(kind: str, sec: float, session: str, **extra: object) -> dict:
    base = {
        "parentUuid": None,
        "isSidechain": False,
        "userType": "external",
        "cwd": "C:\\work\\beta",
        "sessionId": session,
        "version": "2.1.290",
        "entrypoint": "claude-desktop",
        "type": kind,
        "timestamp": ts(sec),
        "uuid": f"{session[:8]}-{kind}-{sec}",
    }
    base.update(extra)
    return base


def assistant(sec: float, session: str, msg_id: str, req: str, block: str, u: dict, stop: str | None, **extra: object) -> dict:
    content = {"thinking": {"type": "thinking", "thinking": SECRET},
               "text": {"type": "text", "text": SECRET},
               "tool_use": {"type": "tool_use", "id": "tool-1", "name": "Bash", "input": {"command": SECRET}}}[block]
    return claude_line("assistant", sec, session, requestId=req, effort="high", message={
        "id": msg_id, "type": "message", "role": "assistant", "model": "claude-test-opus", "content": [content],
        "stop_reason": stop, "stop_sequence": None, "usage": u}, **extra)


def cu(inp: int, read: int, write_: int, out: int, thinking: int | None = None) -> dict:
    u: dict[str, object] = {
        "input_tokens": inp, "cache_read_input_tokens": read, "cache_creation_input_tokens": write_,
        "output_tokens": out, "service_tier": "standard", "speed": "standard",
    }
    if thinking is not None:
        u["output_tokens_details"] = {"thinking_tokens": thinking}
    return u


def claude_files() -> None:
    proj = ROOT / "claude_home" / "projects" / "C--work-beta"
    s = "51515151-0000-4000-8000-000000000051"
    base = 3600
    write(proj / f"{s}.jsonl", [
        {"type": "queue-operation", "operation": "enqueue", "timestamp": ts(base - 1), "sessionId": s, "content": SECRET},
        claude_line("user", base, s, promptId="p1", message={"role": "user", "content": SECRET}),
        # Message A: two content-block lines; output revised from a preliminary 12 to the final 400.
        assistant(base + 5, s, "msg_A", "req_A", "thinking", cu(300, 1000, 200, 12), None),
        assistant(base + 20, s, "msg_A", "req_A", "tool_use", cu(300, 1000, 200, 400), "tool_use"),
        claude_line("user", base + 21, s, promptId="p1", message={"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "tool-1", "content": SECRET}]}, toolUseResult={"stdout": SECRET}),
        assistant(base + 40, s, "msg_B", "req_B", "text", cu(100, 200, 0, 200), "end_turn"),
        {"type": "custom-title", "customTitle": SECRET, "sessionId": s},
        # Prompt p2 hits a client-side 429: synthetic, not a model call.
        claude_line("user", base + 600, s, promptId="p2", message={"role": "user", "content": SECRET}),
        claude_line("assistant", base + 601, s, isApiErrorMessage=True, apiErrorStatus=429, quotaLimits={
            "status": "rejected", "resetsAt": T0 + base + 3000, "rateLimitType": "five_hour", "isUsingOverage": False},
            message={"id": "synthetic-1", "model": "<synthetic>", "role": "assistant", "type": "message",
                     "content": [{"type": "text", "text": SECRET}], "stop_reason": "stop_sequence",
                     "usage": cu(0, 0, 0, 0)}),
        # Prompt p3 interrupts p2; a genuinely tiny final output must still count.
        claude_line("user", base + 1200, s, promptId="p3", message={"role": "user", "content": SECRET}),
        assistant(base + 1203, s, "msg_C", "req_C", "text", cu(10, 0, 0, 2), "end_turn"),
    ])
    # Subagent transcript of S.
    write(proj / s / "subagents" / "agent-x1.jsonl", [
        claude_line("user", base + 25, s, isSidechain=True, agentId="x1", promptId="p5",
                    message={"role": "user", "content": SECRET}),
        assistant(base + 30, s, "msg_E", "req_E", "text", cu(20, 0, 100, 40, thinking=15), "end_turn",
                  isSidechain=True, agentId="x1"),
    ])
    # Resumed session R repeats message B and continues.
    r = "52525252-0000-4000-8000-000000000052"
    write(proj / f"{r}.jsonl", [
        assistant(base + 40, r, "msg_B", "req_B", "text", cu(100, 200, 0, 200), "end_turn"),
        claude_line("user", base + 3000, r, promptId="p4", message={"role": "user", "content": SECRET}),
        assistant(base + 3010, r, "msg_D", "req_D", "text", cu(50, 500, 0, 30, thinking=0), "end_turn"),
    ])


if __name__ == "__main__":
    codex_files()
    claude_files()
    print("fixtures written to", ROOT)
