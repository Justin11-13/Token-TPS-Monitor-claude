from ai_usage_monitor.analytics.agents import lineage, overlap, peak, report
from ai_usage_monitor.analytics.quota import forecast
from ai_usage_monitor.analytics.usage import Filters, aggregate


def test_agent_totals(scanned):
    conn = scanned.conn
    for filters in (Filters(), Filters(provider="claude"), Filters(provider="codex"), Filters(model="none")):
        data = report(conn, filters, None, None)
        assert data["total"] == aggregate(conn, filters, None, None)["all"].to_dict()
        assert sum(sum(f["parts"]) for f in data["flows"]) == data["total"]["processed_total"]
        assert all(sum(f["parts"]) == f["amount"] for f in data["flows"])
    child = next(a for a in report(conn, Filters(), None, None)["agents"] if a["sub"] and a["root"])
    group = report(conn, Filters(), None, None, child["key"])
    assert group["delegation"] == 1
    assert {a["root"] for a in group["agents"]} == {child["root"]}
    assert report(conn, Filters(), 1, 2)["count"] == 0


def test_boundaries():
    assert peak([(1, 1, "x"), (2, 1, "x"), (3, -1, "x"), (4, -1, "x"), (4, 1, "y"), (5, -1, "y")]) == 1
    assert lineage("a", {"a": "b", "b": "a"}, {"a", "b"}) == (None, None)
    assert lineage("a", {"a": "b", "b": "c", "c": None}, {"a", "b"}) == ("c", 2)
    assert overlap([(1, 1, "a"), (2, 1, "a"), (3, 1, "b"), (5, -1, "a"), (6, -1, "a"), (8, -1, "b")]) == (7, 3)


def test_five_hour_percentage(scanned):
    db = scanned.conn
    ts = db.execute("select min(ts) from token_usage where provider='codex' and status='active'").fetchone()[0]
    start = ts - 60
    for offset, used in [(0, 0), (75, 4), (80, 0), (120, 20)]:
        db.execute(
            """insert into rate_limit_snapshots
            (provider, limit_id, scope, window_minutes, used_percent, resets_at, observed_at, source)
            values ('codex','test','test',300,?,?,?,'fixture')""",
            (used, start + 18000, start + offset),
        )
    row = db.execute("select * from rate_limit_snapshots where limit_id='test' order by observed_at desc").fetchone()
    data = forecast(db, row, start + 120, True)
    amount = aggregate(db, Filters(provider="codex"), start, start + 120.0001)["codex"].to_dict()["processed_total"]
    assert amount and data["capacity"] == amount * 5 and data["remaining"] == amount * 4
    assert data["seconds"] == 480 and not data["until_reset"]
    assert forecast(db, row, start + 18100, True)["remaining"] is None
    assert forecast(db, row, start + 121, False)["seconds"] is None
    partial = dict(row, used_percent=2)
    assert forecast(db, partial, start + 120, True)["capacity"] is None
