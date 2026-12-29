"""Deterministic stand-ins for the Codex app-server and Claude stream-json CLIs (speed test tests).

Usage: python fake_cli.py codex [mode] app-server     |    python fake_cli.py claude [mode] -p ...
"""

from __future__ import annotations

import json
import sys
import time


def out(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def say(text: str) -> None:
    delta = {"delta": text, "itemId": "m", "threadId": "thr-1", "turnId": "turn-1"}
    out({"method": "item/agentMessage/delta", "params": delta})


def codex_quiz(mode: str) -> None:
    """Answers an isolated prompt: ``quiz`` repeats the last word of the question, other modes misbehave."""
    for raw in sys.stdin:
        msg = json.loads(raw)
        method = msg.get("method")
        if method == "initialize":
            out({"id": msg["id"], "result": {"userAgent": "ai-usage-monitor/9.8.7 (Test; x86_64)"}})
        elif method == "thread/start":
            config = msg["params"]["config"]
            assert config["features.shell_tool"] and config["web_search"] == "live"
            result = {"thread": {"id": "thr-1"}, "model": msg["params"].get("model", "gpt-fake")}
            out({"id": msg["id"], "result": {**result, "reasoningEffort": "medium"}})
        elif method == "turn/start":
            out({"id": msg["id"], "result": {}})
            question = msg["params"]["input"][0]["text"].splitlines()[0]
            if mode == "quiz-reroute":
                out({"method": "model/rerouted", "params": {"fromModel": "gpt-fake", "toModel": "gpt-small"}})
            if mode == "quiz-tool":
                out({"method": "item/started", "params": {"item": {"type": "commandExecution", "id": "c"}}})
            if mode == "quiz-limit" and question.endswith("two"):
                error = {"message": "You've hit your usage limit"}
                out({"method": "error", "params": {"error": error, "threadId": "thr-1", "willRetry": False}})
                continue
            if mode == "quiz-hang":
                time.sleep(60)
            out({"method": "item/started", "params": {"item": {"type": "agentMessage", "id": "a"}}})
            say("ANSWER: a first idea")
            out({"method": "item/started", "params": {"item": {"type": "agentMessage", "id": "b"}}})
            time.sleep(0.01)
            answer = question.split()[-1]
            say(answer if mode == "quiz-tool" else f"So the result is\nANSWER: {answer}")
            total = {"inputTokens": 100, "cachedInputTokens": 0, "outputTokens": 90, "reasoningOutputTokens": 60}
            last = {**total, "inputTokens": 50} if mode == "quiz-hidden-tool" else total
            out({"method": "thread/tokenUsage/updated", "params": {"tokenUsage": {"last": last, "total": total}}})
            out({"method": "turn/completed", "params": {"turn": {"status": "completed"}}})


def claude_quiz() -> None:
    args = sys.argv
    assert "--safe-mode" in args and args[args.index("--tools") + 1] == "WebSearch,WebFetch"
    assert args[args.index("--allowedTools") + 1] == "WebSearch,WebFetch"
    question = sys.stdin.read()
    assert question not in args  # several lines do not survive a .cmd shim
    out({"type": "system", "subtype": "init", "model": "claude-fake-1", "claude_code_version": "2.1.0"})
    out({"type": "system", "subtype": "status", "status": "requesting"})
    out({"type": "stream_event", "event": {"type": "message_start", "message": {"model": "claude-fake-1"}}})
    delta = {"type": "text_delta", "text": f"**ANSWER: {question.splitlines()[0].split()[-1]}**"}
    out({"type": "stream_event", "event": {"type": "content_block_delta", "index": 0, "delta": delta}})
    out({"type": "stream_event", "event": {"type": "message_stop"}})
    usage = {"input_tokens": 10, "output_tokens": 20}
    out({"type": "result", "is_error": False, "result": delta["text"], "usage": usage})


def codex(mode: str) -> None:
    assert "features.plugins=false" in sys.argv and "features.apps=false" in sys.argv
    for raw in sys.stdin:
        msg = json.loads(raw)
        method = msg.get("method")
        if method == "initialize":
            out({"id": msg["id"], "result": {"userAgent": "fake"}})
        elif method == "thread/start":
            params = msg["params"]
            assert params["sandbox"] == "read-only" and params["approvalPolicy"] == "never"
            assert params["config"]["project_doc_max_bytes"] == 0 and params["config"]["web_search"] == "disabled"
            assert params["config"]["features.shell_tool"] is False and "baseInstructions" in params
            result = {"thread": {"id": "thr-1"}, "model": "gpt-fake", "reasoningEffort": "medium"}
            out({"id": msg["id"], "result": result})
        elif method == "turn/start":
            if mode == "reject":
                out({"id": msg["id"], "error": {"message": "unsupported effort"}})
                return
            if mode == "reroute":
                assert msg["params"]["effort"] == "xhigh"
                out({"method": "model/rerouted", "params": {"toModel": "gpt-other"}})
            out({"id": msg["id"], "result": {"turn": {"id": "turn-1", "items": [], "status": "inProgress"}}})
            # A server -> client approval request must be declined by the speed test.
            out({"id": 99, "method": "item/commandExecution/requestApproval", "params": {}})
            out({"method": "item/started", "params": {"item": {"type": "reasoning"}}})
            time.sleep(0.05)
            for _ in range(5):
                out(
                    {
                        "method": "item/reasoning/summaryTextDelta",
                        "params": {
                            "delta": "think " * 4,
                            "itemId": "r",
                            "summaryIndex": 0,
                            "threadId": "thr-1",
                            "turnId": "turn-1",
                        },
                    }
                )
                time.sleep(0.02)
            if mode in ("retry", "retry-no-usage"):
                stale = {"outputTokens": 999, "reasoningOutputTokens": 10}
                out({"method": "thread/tokenUsage/updated", "params": {"tokenUsage": {"total": stale}}})
                for i in range(5):
                    out(
                        {
                            "method": "item/agentMessage/delta",
                            "params": {"delta": f"lost{i} ", "itemId": "m0", "threadId": "thr-1", "turnId": "turn-1"},
                        }
                    )
                out(
                    {
                        "method": "error",
                        "params": {
                            "error": {"message": "stream disconnected before completion; retrying 1/5"},
                            "threadId": "thr-1",
                            "turnId": "turn-1",
                            "willRetry": True,
                        },
                    }
                )
                time.sleep(0.1)
            if mode == "fail":
                out(
                    {
                        "method": "turn/completed",
                        "params": {
                            "threadId": "thr-1",
                            "turn": {
                                "id": "turn-1",
                                "items": [],
                                "status": "failed",
                                "error": {"message": "model overloaded"},
                            },
                        },
                    }
                )
                return
            for i in range(40):
                out(
                    {
                        "method": "item/agentMessage/delta",
                        "params": {"delta": f"word{i} " * 3, "itemId": "m", "threadId": "thr-1", "turnId": "turn-1"},
                    }
                )
                time.sleep(0.015)
            if mode == "retry-no-usage":
                out({"method": "turn/completed", "params": {"turn": {"status": "completed"}}})
                return
            out(
                {
                    "method": "thread/tokenUsage/updated",
                    "params": {
                        "threadId": "thr-1",
                        "turnId": "turn-1",
                        "tokenUsage": {
                            "last": {
                                "inputTokens": 1000,
                                "cachedInputTokens": 0,
                                "outputTokens": 300,
                                "reasoningOutputTokens": 100,
                                "totalTokens": 1300,
                            },
                            "total": {
                                "inputTokens": 1000,
                                "cachedInputTokens": 0,
                                "outputTokens": 1299 if mode in ("retry", "mixed") else 300,
                                "reasoningOutputTokens": 100,
                                "totalTokens": 1300,
                            },
                        },
                    },
                }
            )
            out(
                {
                    "method": "turn/completed",
                    "params": {"threadId": "thr-1", "turn": {"id": "turn-1", "items": [], "status": "completed"}},
                }
            )
        elif msg.get("id") == 99:
            assert "error" in msg  # declined
        if mode == "hang" and method == "turn/start":
            time.sleep(60)


def claude(mode: str) -> None:
    out({"type": "system", "subtype": "init", "model": "claude-fake", "tools": []})
    if mode == "nologin":
        out({"type": "result", "is_error": True, "result": "Not logged in · Please run /login", "usage": {}})
        return
    if mode == "expired":
        text = "Failed to authenticate: OAuth session expired and could not be refreshed"
        out({"type": "result", "is_error": True, "result": text, "usage": {}})
        return
    if mode == "ratelimit":
        out(
            {
                "type": "result",
                "is_error": True,
                "result": "You've hit your session limit · resets 11:50pm",
                "usage": {},
            }
        )
        return
    out({"type": "system", "subtype": "status", "status": "requesting"})
    time.sleep(0.05)
    out({"type": "stream_event", "event": {"type": "message_start", "message": {"usage": {"input_tokens": 10}}}})
    for i in range(30):
        out(
            {
                "type": "stream_event",
                "event": {
                    "type": "content_block_delta",
                    "index": 0,
                    "delta": {"type": "text_delta", "text": f"token{i} "},
                },
            }
        )
        time.sleep(0.015)
    out({"type": "stream_event", "event": {"type": "message_delta", "usage": {"output_tokens": 120}}})
    out({"type": "stream_event", "event": {"type": "message_stop"}})
    out(
        {
            "type": "result",
            "is_error": False,
            "result": "x",
            "usage": {
                "input_tokens": 10,
                "cache_read_input_tokens": 5,
                "output_tokens": 120,
                "output_tokens_details": {"thinking_tokens": 0},
            },
        }
    )


if __name__ == "__main__":
    provider, mode = sys.argv[1], sys.argv[2]
    if mode.startswith("quiz"):
        codex_quiz(mode) if provider == "codex" else claude_quiz()
    else:
        codex(mode) if provider == "codex" else claude(mode)
