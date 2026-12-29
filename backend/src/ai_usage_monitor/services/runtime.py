"""Application runtime: one writer thread (collector), watchdog hints, periodic reconciliation and
post-commit update notifications."""

from __future__ import annotations

import logging
import queue
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable
from typing import Any

from ai_usage_monitor.collectors.file_collector import FileCollector
from ai_usage_monitor.collectors.jsonl_reader import is_source_file
from ai_usage_monitor.config import AppConfig
from ai_usage_monitor.repositories.db import connect, initialise
from ai_usage_monitor.services.cli_login import CliLoginService
from ai_usage_monitor.services.intelligence import IntelligenceService
from ai_usage_monitor.services.settings import SettingsStore
from ai_usage_monitor.services.speedtest import SpeedTestService
from ai_usage_monitor.services.updates import UpdateService

log = logging.getLogger(__name__)

RECONCILE_SECONDS = 30.0


class Runtime:
    def __init__(self, cfg: AppConfig) -> None:
        self.cfg = cfg
        self.instance_id = uuid.uuid4().hex
        self.started_at = time.time()
        cfg.data_dir.mkdir(parents=True, exist_ok=True)
        self._writer = connect(cfg.db_path)
        initialise(self._writer)
        self.settings = SettingsStore(cfg.db_path, cfg.display_timezone)
        self.collector = FileCollector(self._writer, cfg.roots, on_commit=self._on_commit)
        # The two tests never run at the same time: they would share the provider's limits and slow each other.
        start_lock = threading.RLock()
        self.cli_login = CliLoginService()
        self.speedtest = SpeedTestService(
            cfg.db_path, cfg.data_dir, self.settings.all, start_lock=start_lock,
            login_ready=self.cli_login.ready,
            other_test_running=lambda: self.intelligence.running,
        )
        self.intelligence = IntelligenceService(
            cfg.data_dir, start_lock=start_lock, other_test_running=lambda: self.speedtest.running,
            login_ready=self.cli_login.ready,
        )
        self.updates = UpdateService(lambda: bool(self.settings.get("update_check_enabled")))
        self._listeners: list[Callable[[int], None]] = []
        self._queue: queue.Queue[str] = queue.Queue()
        self._stop = threading.Event()
        self._paused = threading.Event()
        self._thread: threading.Thread | None = None
        self._observer: Any = None
        self._read_local = threading.local()

    # -- lifecycle -----------------------------------------------------------------------
    def start(self) -> None:
        self.speedtest.start_scheduler()
        if not self.cfg.collect:
            self.collector.status.state = "disabled"
            return
        self._start_watchers()
        self._thread = threading.Thread(target=self._loop, name="collector", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 15.0) -> None:
        self.speedtest.stop()
        self.intelligence.stop()
        self.collector.stop_requested.set()
        self._stop.set()
        self._queue.put("")
        if self._observer is not None:
            try:
                self._observer.stop()
                self._observer.join(timeout=5)
            except Exception:  # pragma: no cover - watchdog shutdown is best effort
                log.warning("watcher shutdown failed")
        if self._thread is not None:
            self._thread.join(timeout=timeout)
        self._writer.close()

    def pause(self) -> None:
        self._paused.set()
        self.collector.status.state = "paused"

    def resume(self) -> None:
        self._paused.clear()
        self.collector.status.state = "watching"
        self._queue.put("__reconcile__")

    @property
    def paused(self) -> bool:
        return self._paused.is_set()

    # -- notifications ---------------------------------------------------------------------
    def add_listener(self, fn: Callable[[int], None]) -> None:
        self._listeners.append(fn)

    def _on_commit(self, revision: int) -> None:
        for fn in list(self._listeners):
            try:
                fn(revision)
            except Exception:
                log.exception("listener failed")

    # -- reads ---------------------------------------------------------------------------
    def read_conn(self) -> sqlite3.Connection:
        """Per-thread read-only connection (WAL readers never block the writer)."""
        conn: sqlite3.Connection | None = getattr(self._read_local, "conn", None)
        if conn is None:
            conn = connect(self.cfg.db_path)
            conn.execute("PRAGMA query_only=ON")
            self._read_local.conn = conn
        return conn

    # -- collector loop --------------------------------------------------------------------
    def _loop(self) -> None:
        status = self.collector.status
        try:
            status.state = "importing"
            self.collector.scan_all()
        except Exception as exc:
            log.exception("initial import failed")
            status.last_error = type(exc).__name__
        status.state = "paused" if self.paused else "watching"
        next_reconcile = time.monotonic() + RECONCILE_SECONDS
        while not self._stop.is_set():
            timeout = max(0.1, next_reconcile - time.monotonic())
            pending: set[str] = set()
            try:
                item = self._queue.get(timeout=timeout)
                pending.add(item)
                time.sleep(0.25)  # coalesce bursts of writes
                while True:
                    pending.add(self._queue.get_nowait())
            except queue.Empty:
                pass
            if self._stop.is_set():
                break
            if self.paused:
                continue
            reconcile = "__reconcile__" in pending or time.monotonic() >= next_reconcile
            for path in pending - {"", "__reconcile__"}:
                root = self.collector.root_for(path)
                if root is None:
                    continue
                try:
                    self.collector.scan_file(root, path)
                except Exception as exc:
                    log.exception("scan failed")
                    status.last_error = type(exc).__name__
            if reconcile:
                try:
                    self.collector.scan_all()
                    status.state = "watching"
                except Exception as exc:
                    log.exception("reconcile failed")
                    status.last_error = type(exc).__name__
                next_reconcile = time.monotonic() + RECONCILE_SECONDS

    def _start_watchers(self) -> None:
        try:
            from watchdog.events import FileSystemEvent, FileSystemEventHandler
            from watchdog.observers import Observer
        except ImportError:  # pragma: no cover
            log.warning("watchdog unavailable; relying on reconciliation")
            return

        q = self._queue

        class Handler(FileSystemEventHandler):
            def on_any_event(self, event: FileSystemEvent) -> None:
                if event.is_directory:
                    return
                for p in (getattr(event, "src_path", None), getattr(event, "dest_path", None)):
                    if isinstance(p, bytes):
                        p = p.decode(errors="replace")
                    if isinstance(p, str) and is_source_file(p):
                        q.put(p)

        observer = Observer()
        for root in self.cfg.roots:
            if root.exists:
                try:
                    observer.schedule(Handler(), str(root.path), recursive=True)
                except OSError as exc:
                    log.warning("cannot watch %s: %s", root.kind, type(exc).__name__)
        observer.daemon = True
        observer.start()
        self._observer = observer
