"""Command line entry point: ``serve`` (default from source), ``launch`` (default for the .exe), ``stop``, ``scan``."""

from __future__ import annotations

import argparse
import logging
import os
import sys
import time
from pathlib import Path

from ai_usage_monitor.bundle import is_frozen
from ai_usage_monitor.config import DEFAULT_HOST, DEFAULT_PORT, AppConfig, default_data_dir, discover_roots


def _config(args: argparse.Namespace) -> AppConfig:
    data_dir = (Path(args.data_dir) if args.data_dir else default_data_dir()).resolve()
    return AppConfig(
        data_dir=data_dir,
        host=getattr(args, "host", DEFAULT_HOST),
        port=getattr(args, "port", DEFAULT_PORT),
        dev_origins=tuple(getattr(args, "dev_origin", None) or ()),
        roots=discover_roots(),
        static_dir=Path(args.static_dir) if getattr(args, "static_dir", None) else None,
        collect=not getattr(args, "no_collect", False),
    )


def cmd_scan(args: argparse.Namespace) -> int:
    from ai_usage_monitor.collectors.file_collector import FileCollector
    from ai_usage_monitor.repositories.db import connect, initialise

    cfg = _config(args)
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    conn = connect(cfg.db_path)
    initialise(conn)
    collector = FileCollector(conn, cfg.roots)
    started = time.perf_counter()
    results = collector.scan_all()
    elapsed = time.perf_counter() - started
    totals = {
        "files": len(results),
        "lines": sum(r.lines for r in results),
        "records": sum(r.records for r in results),
        "new_facts": sum(r.new_facts for r in results),
        "revised": sum(r.revised for r in results),
        "duplicates": sum(r.duplicates for r in results),
        "errors": sum(r.errors for r in results),
        "resets": sum(1 for r in results if r.reset),
    }
    print(" ".join(f"{k}={v}" for k, v in totals.items()), f"seconds={elapsed:.1f}")
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    from ai_usage_monitor.services.server import run

    return run(_config(args))


def cmd_launch(args: argparse.Namespace) -> int:
    from ai_usage_monitor.windows.launcher import launch

    data_dir = (Path(args.data_dir) if args.data_dir else default_data_dir()).resolve()
    return launch(data_dir, port=args.port, open_browser=not args.no_browser, browser=args.browser)


def cmd_stop(args: argparse.Namespace) -> int:
    from ai_usage_monitor.windows.launcher import stop

    return stop((Path(args.data_dir) if args.data_dir else default_data_dir()).resolve())


def _ensure_streams() -> None:
    """Under pythonw.exe there is no console: give logging somewhere harmless to write."""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")  # noqa: SIM115 - process-lifetime stream
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")  # noqa: SIM115 - process-lifetime stream


def main(argv: list[str] | None = None) -> int:
    _ensure_streams()
    parser = argparse.ArgumentParser(prog="ai-usage-monitor")
    parser.add_argument("--data-dir", help="override the application data directory")
    sub = parser.add_subparsers(dest="cmd")
    p_scan = sub.add_parser("scan", help="import new log records once and exit")
    p_scan.set_defaults(func=cmd_scan)
    p_serve = sub.add_parser("serve", help="run collector + API (default from source)")
    p_serve.add_argument("--host", default=DEFAULT_HOST)
    p_serve.add_argument("--port", type=int, default=DEFAULT_PORT)
    p_serve.add_argument("--dev-origin", action="append", help="allowed local dev origin (e.g. Vite)")
    p_serve.add_argument("--static-dir", help="built dashboard directory to serve")
    p_serve.add_argument("--no-collect", action="store_true", help="serve stored data without collecting")
    p_serve.set_defaults(func=cmd_serve)
    p_launch = sub.add_parser(
        "launch", help="start the backend if needed (no console) and open the dashboard (default for the .exe)"
    )
    p_launch.add_argument("--port", type=int, default=None, help="fixed port (default: first free of 8000-8020)")
    p_launch.add_argument("--no-browser", action="store_true")
    p_launch.add_argument(
        "--browser",
        choices=("auto", "chrome", "edge"),
        default="auto",
        help="dashboard browser (auto: Chrome, Edge, then default browser)",
    )
    p_launch.set_defaults(func=cmd_launch)
    p_stop = sub.add_parser("stop", help="ask the running backend of this data directory to exit")
    p_stop.set_defaults(func=cmd_stop)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    if args.cmd is None:
        # Only global options were given; they go before the subcommand.
        given = sys.argv[1:] if argv is None else argv
        args = parser.parse_args([*given, "launch" if is_frozen() else "serve"])
    result: int = args.func(args)
    return result


if __name__ == "__main__":
    raise SystemExit(main())
