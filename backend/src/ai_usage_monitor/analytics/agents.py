"""Read-only agent analytics over canonical facts and observed turn boundaries."""

from __future__ import annotations

import sqlite3
import time
from collections import defaultdict
from statistics import median
from typing import Any

from .stats import quantile
from .usage import AGG_SQL, Filters, TokenAgg


def peak(intervals: list[tuple[float, int, str]]) -> int | None:
    # A single agent can have overlapping turns. Count it only once.
    active: dict[str, int] = defaultdict(int)
    high = 0
    for _, delta, key in sorted(intervals):
        active[key] += delta
        if not active[key]:
            del active[key]
        high = max(high, len(active))
    return high or None


def overlap(events: list[tuple[float, int, str]]) -> tuple[float, float]:
    """Seconds with any activity and with multiple distinct sessions in one root."""
    active: dict[str, int] = defaultdict(int)
    previous = busy = parallel = 0.0
    for at, delta, key in sorted(events):
        if active:
            busy += at - previous
        if len(active) > 1:
            parallel += at - previous
        active[key] += delta
        if not active[key]:
            del active[key]
        previous = at
    return busy, parallel


def lineage(key: str | None, parents: dict[str, str | None], children: set[str]) -> tuple[str | None, int | None]:
    seen = set()
    while key is not None and key in children:
        if key in seen or key not in parents:
            return None, None
        seen.add(key)
        key = parents[key]
    return (key, len(seen)) if key is not None and key in parents else (None, None)


def report(
    conn: sqlite3.Connection,
    filters: Filters,
    start: float | None,
    end: float | None,
    family: str | None = None,
    compact: bool = False,
) -> dict[str, Any]:
    now = time.time()
    where, args = filters.where(start, end)
    meta = {
        r["session_key"]: r
        for r in conn.execute(
            "SELECT session_key, parent_session_key, is_subagent, project_name, agent_role, provider FROM sessions"
        )
    }
    parents = {k: r["parent_session_key"] for k, r in meta.items()}
    children = {k for k, r in meta.items() if r["is_subagent"]}
    paths = {k: lineage(k, parents, children) for k in meta}
    if family:
        root = paths.get(family, (None,))[0]
        keys = [k for k, path in paths.items() if path[0] == root] if root else [family]
        where += " AND u.session_key IN (" + ",".join("?" for _ in keys) + ")"
        args.extend(keys)

    agents: dict[str, dict[str, Any]] = {}
    turns: dict[str, dict[str, Any]] = {}
    flows: list[dict[str, Any]] = []
    totals: dict[str, TokenAgg] = defaultdict(TokenAgg)
    total = TokenAgg()
    intervals: list[tuple[float, int, str]] = []

    def agent(k: str) -> dict[str, Any]:
        if k not in agents:
            m = meta[k]
            root, depth = paths[k]
            agents[k] = dict(
                key=k,
                root=root,
                depth=depth,
                parent=parents[k],
                sub=k in children,
                role=(m["agent_role"] or "Subagent") if k in children else "Main",
                provider=m["provider"],
                project=m["project_name"] or "Unknown project",
                seconds=None,
                turns=[],
            )
        return agents[k]

    def add_turn(r: sqlite3.Row) -> None:
        k, tid = r["session_key"], r["turn_key"]
        if not tid or tid in turns:
            return
        a = agent(k)
        left, right = r["started_at"], r["ended_at"]
        running = r["status"] == "running"
        last = now if running else right
        if left is not None and last is not None:
            lo, hi = max(start or left, left), min(end or last, last)
            if hi > lo:
                intervals.extend([(lo, 1, k), (hi, -1, k)])
        secs = r["duration_ms"] / 1000 if r["duration_ms"] is not None else None
        if secs is not None:
            a["seconds"] = (a["seconds"] or 0) + secs
        turns[tid] = dict(
            id=tid,
            start=left,
            end=right,
            status=r["status"],
            seconds=secs,
            last=left,
            models=[],
            retries=False,
            tps=r["tps"],
            tps_quality=r["tps_quality"],
            ttft=r["ttft_ms"],
            spike=False,
            agg=TokenAgg(),
        )
        a["turns"].append(turns[tid])

    for r in conn.execute(
        f"""
        SELECT u.session_key, u.turn_key, u.model, t.started_at, t.ended_at, t.duration_ms, t.status,
               t.ttft_ms, x.tps, x.quality AS tps_quality,
               max(u.ts) AS last, max(r.attempt > 1 OR r.includes_retries = 1) AS retry, {AGG_SQL}
        FROM token_usage u JOIN sessions s ON s.session_key=u.session_key
        LEFT JOIN turns t ON t.turn_key=u.turn_key
        LEFT JOIN tps_measurements x ON x.scope='turn' AND x.subject_key=t.turn_key AND x.metric='end_to_end'
        LEFT JOIN requests r ON r.request_key=u.request_key
        WHERE {where} GROUP BY u.session_key, u.turn_key, u.model
        ORDER BY t.started_at, u.turn_key, u.model""",
        args,
    ):
        k = r["session_key"]
        a = agent(k)
        totals[k].add_row(r)
        total.add_row(r)
        add_turn(r)
        if t := turns.get(r["turn_key"]):
            t["agg"].add_row(r)
            t["last"] = max(t["last"] or 0, r["last"])
            t["retries"] |= bool(r["retry"])
            t["models"].append(r["model"] or "Unknown")
        if not compact and r["processed_total"]:
            parts = [r[x] or 0 for x in ("fresh_input", "cache_read", "cache_write", "output_tokens")]
            amount = r["processed_total"]
            if sum(parts) != amount:
                parts = [0] * 4
            flows.append(dict(key=k, model=r["model"] or "Unknown", amount=amount, parts=[*parts, amount - sum(parts)]))

    # Include starts before the first usage event. Bound stale, unclosed turns.
    for r in conn.execute(
        "SELECT *, NULL AS tps, NULL AS tps_quality FROM turns "
        "WHERE status='running' AND started_at BETWEEN ? AND ?",
        (max(start or 0, now - 86400), min(end or now, now)),
    ):
        k = r["session_key"]
        if k not in meta or (family and k not in keys):
            continue
        if filters.provider != "all" and meta[k]["provider"] != filters.provider:
            continue
        if filters.project and filters.project != meta[k]["project_name"]:
            continue
        if filters.model and filters.model != (r["model"] or "__unknown__"):
            continue
        if (
            r["turn_key"] not in turns
            and not conn.execute(
                "SELECT 1 FROM token_usage WHERE turn_key=? AND status='active'", (r["turn_key"],)
            ).fetchone()
        ):
            add_turn(r)
            turns[r["turn_key"]]["models"] = [r["model"] or "Unknown"]

    linked = TokenAgg()
    for t in turns.values():
        agg = t.pop("agg")
        linked.merge(agg)
        t["tokens"] = agg.to_dict()
    for k, a in agents.items():
        a["tokens"] = totals[k].to_dict()
        # Compare only with earlier completed turns from this agent in the same selection.
        history: list[int] = []
        for turn in a["turns"]:
            value = turn["tokens"]["processed_total"]
            if value is None or turn["tokens"]["missing"].get("processed_total"):
                continue
            if len(history) >= 5:
                baseline = median(history[-20:])
                turn["spike"] = baseline > 0 and value >= 3 * baseline
            if turn["status"] == "completed":
                history.append(value)
    roots = {a["root"] for a in agents.values() if a["root"]}
    multi = {a["root"] for a in agents.values() if a["sub"] and a["root"]}
    groups: dict[bool, list[int]] = defaultdict(list)
    families: dict[str, list[dict[str, Any]]] = defaultdict(list)
    durations: dict[bool, list[float]] = defaultdict(list)
    for a in agents.values():
        if a["root"]:
            families[a["root"]].append(a)
    by_root: dict[str, list[tuple[float, int, str]]] = defaultdict(list)
    for event in intervals:
        family_key = paths[event[2]][0]
        if family_key:
            by_root[family_key].append(event)
    parallel = busy = 0.0
    role_tokens: dict[str, TokenAgg] = defaultdict(TokenAgg)
    for k, a in agents.items():
        role_tokens[a["role"]].merge(totals[k])
    for root, group in families.items():
        amounts = [a["tokens"]["processed_total"] for a in group]
        if all(v is not None for v in amounts) and all(a["tokens"]["facts"] for a in group):
            groups[root in multi].append(sum(amounts))
        elapsed, concurrent = overlap(by_root[root])
        if elapsed:
            durations[root in multi].append(elapsed)
            busy += elapsed
            parallel += concurrent
    amount = total.to_dict()["processed_total"]
    sub = sum(a["tokens"]["processed_total"] or 0 for a in agents.values() if a["sub"])
    linked_total = linked.to_dict()["processed_total"]
    combined: dict[tuple[str, str], dict[str, Any]] = {}
    for item in flows:
        pair = (item["key"], item["model"])
        if pair in combined:
            target = combined[pair]
            target["amount"] += item["amount"]
            target["parts"] = [x + y for x, y in zip(target["parts"], item["parts"], strict=True)]
        else:
            combined[pair] = item
    return dict(
        roles=[
            dict(
                role=role,
                tokens=agg.to_dict(),
                seconds=sum(times)
                if (times := [a["seconds"] for a in agents.values() if a["role"] == role and a["seconds"] is not None])
                else None,
            )
            for role, agg in role_tokens.items()
        ]
        if not compact
        else [],
        parallel=parallel / busy if busy else None,
        count=len(agents),
        peak=peak(intervals),
        share=sub / amount if amount else None,
        total=total.to_dict(),
        delegation=len(multi) / len(roots) if roots else None,
        depth=max((d for k in agents if (d := paths[k][1]) is not None), default=None),
        average=linked_total / len(turns) if turns and linked_total is not None else None,
        requests=linked.requests / len(turns) if turns else None,
        groups=[
            dict(
                label=label,
                count=len(multi) if label == "Multi" else len(roots - multi),
                p90=quantile(g, 0.9),
                token_samples=len(g),
                duration_samples=len(durations[label == "Multi"]),
                seconds_p90=quantile(durations[label == "Multi"], 0.9),
                median=median(g) if g else None,
                seconds=median(times) if (times := durations[label == "Multi"]) else None,
            )
            for label, g in (("Single", groups[False]), ("Multi", groups[True]))
        ],
        agents=[] if compact else list(agents.values()),
        flows=list(combined.values()),
    )
