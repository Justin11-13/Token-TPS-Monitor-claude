import json
from pathlib import Path

import pytest

from ai_usage_monitor.services.codex_models import codex_models


def test_local_models(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    cache = tmp_path / "models_cache.json"
    assert codex_models() == []
    cache.write_text("{", encoding="utf-8")
    assert codex_models() == []
    rows = [
        {"slug": "second", "priority": 2, "visibility": "list", "description": "not exposed"},
        {"slug": "hidden", "visibility": "hide"},
        {"slug": "bad id", "visibility": "list"},
        {"slug": "first", "priority": 1, "visibility": "list",
         "supported_reasoning_levels": [{"effort": "low"}, "low", "ultra", {"effort": "persistent"}]},
        {"slug": "first", "visibility": "list"},
        None,
    ]
    cache.write_text(json.dumps({"models": rows}), encoding="utf-8")
    assert codex_models() == [
        {"model": "first", "efforts": ["low", "ultra", "persistent"]},
        {"model": "second", "efforts": []},
    ]
    cache.write_text('{"models":[]}', encoding="utf-8")
    assert codex_models() == []
