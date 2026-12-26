"""Golden Dataset: totals, dedup, attribution and TPS against hand-computed answers."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
import zstandard

from ai_usage_monitor.analytics.usage import Filters, aggregate, pending
from ai_usage_monitor.repositories.db import connect, initialise

from .conftest import SECRET, GoldenEnv, copy_golden, make_roots


def _totals(env: GoldenEnv) -> dict[str, dict]:
    return {k: v.to_dict() for k, v in aggregate(env.conn, Filters(), None, None).items()}


def _archive(path: Path) -> Path:
    """What Codex does to a closed session: replace ``x.jsonl`` with ``x.jsonl.zst`` (mtime kept)."""
    st = path.stat()
    target = path.with_name(path.name + ".zst")
    target.write_bytes(zstandard.ZstdCompressor().compress(path.read_bytes()))
    os.utime(target, ns=(st.st_atime_ns, st.st_mtime_ns))
    path.unlink()
    return target


def _rows(env: GoldenEnv, sql: str) -> list[tuple]:
    return [tuple(r) for r in env.conn.execute(sql).fetchall()]


@pytest.mark.parametrize("provider", ["codex", "claude"])
def test_provider_totals(scanned: GoldenEnv, expected: dict, provider: str) -> None:
    got = _totals(scanned)[provider]
    exp = expected[provider]
    for key in (
        "facts",
        "requests",
        "processed_total",
        "input",
        "fresh_input",
        "cache_read",
        "cache_write",
        "output",
        "reasoning",
    ):
        assert got[key] == exp[key], key
    assert got["cache_hit_rate"] == pytest.approx(expected["cache_hit_rate"][provider])


def test_claude_reasoning_unknown_is_reported_missing(scanned: GoldenEnv, expected: dict) -> None:
    got = _totals(scanned)["claude"]
    assert got["missing"]["reasoning"] == expected["claude"]["reasoning_missing"]
    assert got["processed_input"] == expected["claude"]["processed_input"]


def test_combined_totals(scanned: GoldenEnv, expected: dict) -> None:
    got = _totals(scanned)["all"]
    assert got["processed_total"] == expected["all"]["processed_total"]
    assert got["output"] == expected["all"]["output"]


def test_pending_usage_is_separate(scanned: GoldenEnv, expected: dict) -> None:
    p = pending(scanned.conn, Filters(provider="codex"), None, None)
    assert p["facts"] == expected["codex_pending"]["facts"]
    assert p["processed_total"] == expected["codex_pending"]["processed_total"]


def test_rescan_and_restart_do_not_double_count(scanned: GoldenEnv, expected: dict) -> None:
    before = _totals(scanned)
    results = scanned.collector().scan_all(only_changed=False)
    assert sum(r.new_facts for r in results) == 0
    assert _totals(scanned) == before
    # Simulated restart: new connection, new collector, checkpoints reloaded from SQLite.
    scanned.conn.close()
    scanned.conn = connect(scanned.db_path)
    for f in scanned.root.rglob("*.jsonl"):
        f.touch()
    scanned.collector().scan_all()
    assert _totals(scanned) == before
    assert before["all"]["processed_total"] == expected["all"]["processed_total"]


def test_archived_copy_is_only_a_duplicate(scanned: GoldenEnv) -> None:
    rows = scanned.conn.execute(
        "SELECT fact_key, COUNT(*) AS n FROM request_sources WHERE fact_key LIKE 'codex:resp:resp-a%' GROUP BY 1"
    ).fetchall()
    assert {r["fact_key"]: r["n"] for r in rows} == {"codex:resp:resp-a1": 2, "codex:resp:resp-a2": 2}
    dup = scanned.conn.execute(
        "SELECT COUNT(*) FROM request_sources WHERE method = 'duplicate' AND accepted = 0"
    ).fetchone()[0]
    assert dup >= 3  # two Codex copies + Claude message B in the resumed session


def test_session_attribution_and_subagents(scanned: GoldenEnv, expected: dict) -> None:
    for key, exp in expected["sessions"].items():
        row = scanned.conn.execute("SELECT * FROM sessions WHERE session_key = ?", (key,)).fetchone()
        assert row is not None, key
        assert bool(row["is_subagent"]) == exp["is_subagent"]
        if "parent" in exp:
            assert row["parent_session_key"] == exp["parent"]
        total = scanned.conn.execute(
            "SELECT SUM(processed_total) FROM token_usage WHERE status = 'active' AND session_key = ?", (key,)
        ).fetchone()[0]
        assert total == exp["processed_total"], key


def test_model_attribution_follows_turn_context(scanned: GoldenEnv, expected: dict) -> None:
    for key, exp in expected["models"].items():
        provider, model = key.split("|")
        out = scanned.conn.execute(
            "SELECT SUM(output_tokens) FROM token_usage WHERE status = 'active' AND provider = ? AND model = ?",
            (provider, model),
        ).fetchone()[0]
        assert out == exp["output"], key
    unknown = scanned.conn.execute(
        "SELECT COUNT(*) FROM token_usage WHERE status = 'active' AND model IS NULL"
    ).fetchone()
    assert unknown[0] == 0


def test_turn_tps(scanned: GoldenEnv, expected: dict) -> None:
    for key, exp in expected["turn_tps"].items():
        row = scanned.conn.execute(
            "SELECT * FROM tps_measurements WHERE scope = 'turn' AND subject_key = ? AND metric = 'end_to_end'", (key,)
        ).fetchone()
        assert row is not None, key
        assert row["tps"] == pytest.approx(exp["tps"]), key
        assert row["quality"] == exp["quality"], key
        for field in ("ttft_ms", "model", "effort", "speed"):
            if field in exp:
                assert row[field] == exp[field], (key, field)


def test_codex_per_response_timing(scanned: GoldenEnv, expected: dict) -> None:
    for key, exp in expected["request_tps"].items():
        if key.startswith("_"):
            continue
        rows = {
            r["metric"]: r
            for r in scanned.conn.execute(
                "SELECT * FROM tps_measurements WHERE scope = 'request' AND subject_key = ?", (key,)
            )
        }
        if exp is None:
            assert rows == {}, key
            continue
        assert rows["generation"]["tps"] == pytest.approx(exp["generation"]), key
        assert rows["request"]["tps"] == pytest.approx(exp["request"]), key
        assert rows["generation"]["ttft_ms"] == exp["ttft_ms"], key
        assert rows["generation"]["quality"] == exp["quality"], key
        assert rows["generation"]["method"] == "codex.item_stream"


def test_interrupted_turn(scanned: GoldenEnv, expected: dict) -> None:
    for key, status in expected["turn_status"].items():
        row = scanned.conn.execute("SELECT status FROM turns WHERE turn_key = ?", (key,)).fetchone()
        assert row["status"] == status
        tps = scanned.conn.execute("SELECT * FROM tps_measurements WHERE subject_key = ?", (key,)).fetchone()
        assert tps is None  # no model output in that turn: no TPS row at all


def test_rate_limits(scanned: GoldenEnv, expected: dict) -> None:
    for key, exp in expected["rate_limits"].items():
        provider, limit_id, scope, window = key.split("|")
        row = scanned.conn.execute(
            "SELECT * FROM rate_limit_current WHERE provider = ? AND limit_id = ? AND scope = ? AND window_minutes = ?",
            (provider, limit_id, scope, int(window)),
        ).fetchone()
        assert row is not None, key
        assert row["used_percent"] == exp["used_percent"]
        if "status" in exp:
            assert row["status"] == exp["status"]


def test_no_prompt_content_is_persisted(scanned: GoldenEnv) -> None:
    scanned.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    for path in scanned.db_path.parent.iterdir():
        assert SECRET not in path.read_bytes(), path.name


def test_raw_logs_are_not_modified(golden: GoldenEnv) -> None:
    before = {p: p.read_bytes() for p in golden.root.rglob("*.jsonl")}
    golden.collector().scan_all()
    after = {p: p.read_bytes() for p in golden.root.rglob("*.jsonl")}
    assert before == after


def test_compressed_rollouts_give_identical_results(scanned: GoldenEnv, tmp_path: Path) -> None:
    """Reading only Codex's .jsonl.zst archives must reproduce the plain-file results exactly."""
    data = copy_golden(tmp_path / "archived")
    for f in sorted((data / "codex_home").rglob("*.jsonl")):
        _archive(f)
    conn = connect(tmp_path / "archived.sqlite3")
    initialise(conn)
    env = GoldenEnv(root=data, roots=make_roots(data), db_path=tmp_path / "archived.sqlite3", conn=conn)
    results = env.collector().scan_all()
    codex = [r for r in results if "codex_home" in r.path]
    assert codex and all(r.path.endswith(".jsonl.zst") for r in codex)
    assert sum(r.errors for r in results) == 0
    assert _totals(env) == _totals(scanned)
    for sql in (
        "SELECT * FROM requests ORDER BY request_key",
        "SELECT * FROM turns ORDER BY turn_key",
        "SELECT fact_key, status, output_tokens, model, effort FROM token_usage ORDER BY fact_key",
    ):
        assert _rows(env, sql) == _rows(scanned, sql)
    assert env.conn.execute("SELECT COUNT(*) FROM file_checkpoints WHERE status != 'ok'").fetchone()[0] == 0
    conn.close()


def test_archiving_after_import_only_adds_duplicates(scanned: GoldenEnv) -> None:
    before = _totals(scanned)
    for f in sorted((scanned.root / "codex_home").rglob("*.jsonl")):
        _archive(f)
    collector = scanned.collector()
    removed = [p for (p,) in scanned.conn.execute("SELECT path FROM file_checkpoints") if not Path(p).exists()]
    assert removed
    for path in removed:  # the watcher reports each deleted .jsonl
        root = collector.root_for(path)
        assert root is not None
        assert collector.scan_file(root, path).errors == 0
    results = collector.scan_all()
    assert sum(r.new_facts for r in results) == 0
    assert sum(r.duplicates for r in results) > 0
    assert sum(r.errors for r in results) == 0
    assert _totals(scanned) == before
    assert scanned.conn.execute("SELECT COUNT(*) FROM collector_errors").fetchone()[0] == 0


def test_raw_compressed_logs_are_not_modified(golden: GoldenEnv) -> None:
    archives = [_archive(f) for f in sorted((golden.root / "codex_home").rglob("*.jsonl"))]
    before = {p: p.read_bytes() for p in archives}
    golden.collector().scan_all()
    assert {p: p.read_bytes() for p in archives} == before
