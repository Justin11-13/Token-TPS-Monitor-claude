"""Serve the API + dashboard with the collector, guarded by the single-instance lock."""

from __future__ import annotations

import logging
from pathlib import Path

import uvicorn

from ai_usage_monitor.api.app import create_app
from ai_usage_monitor.api.events import EventHub
from ai_usage_monitor.config import AppConfig
from ai_usage_monitor.repositories.store import current_revision
from ai_usage_monitor.services.lifecycle import Lifecycle, relaunch
from ai_usage_monitor.services.runtime import Runtime
from ai_usage_monitor.windows.instance import InstanceLock, clear_instance, new_info, read_instance, write_instance

log = logging.getLogger(__name__)

EXIT_ALREADY_RUNNING = 3


def default_static_dir() -> Path | None:
    # Repository layout: backend/src/ai_usage_monitor/services -> frontend/dist
    candidate = Path(__file__).resolve().parents[4] / "frontend" / "dist"
    return candidate if (candidate / "index.html").is_file() else None


def run(cfg: AppConfig) -> int:
    if cfg.host not in ("127.0.0.1", "localhost", "::1"):
        log.error("refusing to bind to a non-loopback address")
        return 2
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    lock = InstanceLock(cfg.data_dir)
    if not lock.acquire():
        info = read_instance(cfg.data_dir)
        where = f" (instance {info.instance_id} on port {info.port})" if info else ""
        log.error("another AI Usage Monitor backend is already running for this data directory%s", where)
        return EXIT_ALREADY_RUNNING
    runtime = Runtime(cfg)
    lifecycle = Lifecycle()
    try:
        hub = EventHub(current_revision(runtime.read_conn()))
        runtime.add_listener(hub.publish_threadsafe)
        app = create_app(runtime, hub, static_dir=cfg.static_dir or default_static_dir(), lifecycle=lifecycle)
        config = uvicorn.Config(
            app,
            host=cfg.host,
            port=cfg.port,
            log_level="warning",
            ws="websockets-sansio",
            access_log=False,
            # Open WebSocket / SSE streams must not hold a restart or exit hostage.
            timeout_graceful_shutdown=3,
        )
        server = uvicorn.Server(config)
        lifecycle.attach(server)
        write_instance(cfg.data_dir, new_info(runtime.instance_id, cfg.host, cfg.port, cfg.data_dir))
        runtime.start()
        server.run()
    finally:
        runtime.stop()
        clear_instance(cfg.data_dir, runtime.instance_id)
        lock.release()
    if lifecycle.action == "restart" and not relaunch():
        return 1
    return 0
