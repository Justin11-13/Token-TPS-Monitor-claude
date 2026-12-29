import sqlite3

from ai_usage_monitor.analytics.quota_history import history


def test_checkpoint_history():
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE rate_limit_snapshots(provider,limit_id,scope,window_minutes,
          observed_at,used_percent,resets_at,plan_type);
        CREATE TABLE token_usage(provider,status,ts,processed_total);
        INSERT INTO token_usage VALUES
          ('codex','active',9,999),('codex','active',10,20),('codex','active',15,30),
          ('codex','pending',17,500),('claude','active',18,900),('codex','active',20,45),
          ('codex','active',25,999),('codex','active',41,NULL),('codex','active',42,13);
    """)
    db.executemany(
        "INSERT INTO rate_limit_snapshots VALUES ('codex','main','account',300,?,?,?,'plus')",
        [
            (10, 0, 18000),
            (12, 40, 18001),
            (15, 40, 18000),
            (20, 100, 18000),
            (25, 100, 18001),
            (40, 12, 37000),
            (42, 56, 37000),
        ],
    )
    recent, full = history(db, "codex", "main", "account", 300)
    assert not full["partial"]
    assert [(p["used"], p["tokens"]) for p in full["points"]] == [(0, 20), (40, 20), (100, 95)]
    assert recent["partial"] and recent["points"][0]["tokens"] is None
    assert recent["points"][-1]["missing"] and recent["points"][-1]["tokens"] == 13
    assert not history(db, "codex", "main", "account", 10080)
    assert not history(db, "codex", "main", "other", 300)
