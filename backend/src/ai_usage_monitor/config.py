"""Runtime configuration and read-only data source discovery."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from ai_usage_monitor.domain.models import Provider

DEFAULT_TIMEZONE = "Asia/Kuala_Lumpur"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8000
DB_FILENAME = "ai-usage-monitor.sqlite3"


@dataclass(frozen=True, slots=True)
class SourceRoot:
    provider: Provider
    kind: str  # "codex.sessions" | "codex.archived" | "claude.projects" | "user"
    path: Path
    env_var: str | None = None

    @property
    def exists(self) -> bool:
        return self.path.is_dir()


@dataclass(slots=True)
class AppConfig:
    data_dir: Path
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    display_timezone: str = DEFAULT_TIMEZONE
    dev_origins: tuple[str, ...] = ()
    roots: list[SourceRoot] = field(default_factory=list)
    static_dir: Path | None = None
    collect: bool = True

    @property
    def db_path(self) -> Path:
        return self.data_dir / DB_FILENAME


def default_data_dir() -> Path:
    override = os.environ.get("AIUM_DATA_DIR")
    if override:
        return Path(override)
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    # Separate from the parallel Codex-built implementation, which uses %LOCALAPPDATA%\AIUsageMonitor.
    return Path(base) / "AIUsageMonitor-CC"


def discover_roots(extra: list[tuple[Provider, Path]] | None = None) -> list[SourceRoot]:
    """Known product directories only (plus explicit user paths). Environment variables are read,
    never modified, and nothing is created."""
    roots: list[SourceRoot] = []
    codex_env = os.environ.get("CODEX_HOME")
    codex_home = Path(codex_env) if codex_env else Path.home() / ".codex"
    env = "CODEX_HOME" if codex_env else None
    roots.append(SourceRoot(Provider.CODEX, "codex.sessions", codex_home / "sessions", env))
    roots.append(SourceRoot(Provider.CODEX, "codex.archived", codex_home / "archived_sessions", env))
    claude_env = os.environ.get("CLAUDE_CONFIG_DIR")
    claude_home = Path(claude_env) if claude_env else Path.home() / ".claude"
    roots.append(
        SourceRoot(
            Provider.CLAUDE, "claude.projects", claude_home / "projects", "CLAUDE_CONFIG_DIR" if claude_env else None
        )
    )
    for provider, path in extra or []:
        roots.append(SourceRoot(provider, "user", path))
    return roots
