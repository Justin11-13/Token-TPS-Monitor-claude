"""Only the visible IDs and effort levels from the local Codex model list."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any


def codex_models() -> list[dict[str, Any]]:
    home = os.environ.get("CODEX_HOME")
    path = (Path(home) if home else Path.home() / ".codex") / "models_cache.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, RecursionError):
        return []
    rows = data.get("models") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return []
    models: dict[str, dict[str, Any]] = {}
    for row in rows:
        if not isinstance(row, dict) or row.get("visibility") != "list":
            continue
        slug = row.get("slug")
        if not isinstance(slug, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,119}", slug):
            continue
        if slug in models:
            continue
        levels = row.get("supported_reasoning_levels")
        efforts: list[str] = []
        for entry in levels if isinstance(levels, list) else []:
            value = entry.get("effort") if isinstance(entry, dict) else entry
            if isinstance(value, str) and re.fullmatch("[a-z]{1,12}", value) and value not in efforts:
                efforts.append(value)
        priority = row.get("priority")
        models[slug] = {"model": slug, "efforts": efforts, "priority": priority if isinstance(priority, int) else 999}
    ordered = sorted(models.values(), key=lambda m: m["priority"])
    return [{"model": m["model"], "efforts": m["efforts"]} for m in ordered]
