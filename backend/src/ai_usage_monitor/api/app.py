"""FastAPI application: loopback-only REST + WebSocket API and the built dashboard."""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
import sqlite3
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import asdict
from datetime import date, timedelta
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, StreamingResponse

from ai_usage_monitor.analytics import agents, exports, live, overview, quota, sessions, usage
from ai_usage_monitor.analytics import benchmark as bench
from ai_usage_monitor.analytics import intelligence as intel
from ai_usage_monitor.analytics.cache import QueryCache
from ai_usage_monitor.analytics.diagnostics import diagnostics
from ai_usage_monitor.analytics.timebuckets import Granularity, iso, local_midnight, local_today, zone
from ai_usage_monitor.api.events import EventHub
from ai_usage_monitor.repositories.db import SCHEMA_VERSION
from ai_usage_monitor.repositories.store import current_revision
from ai_usage_monitor.services.cli_login import LoginError
from ai_usage_monitor.services.codex_models import codex_models
from ai_usage_monitor.services.intelligence_suite import VERSIONS
from ai_usage_monitor.services.lifecycle import Lifecycle
from ai_usage_monitor.services.runtime import Runtime
from ai_usage_monitor.services.settings import SettingsError
from ai_usage_monitor.services.speedtest import SpeedTestError

APP_NAME = "ai-usage-monitor"
APP_VERSION = "0.1.0"
WINDOW_CLOSE_DELAY = 4.0
MAX_BODY_BYTES = 64 * 1024
MUTATION_HEADER = "x-aium-client"
Provider = Annotated[str, Query(pattern="^(all|codex|claude)$")]
QuizSuite = Annotated[str, Query(pattern="^(advanced|standard|professional|full|combined|reasoning|knowledge)$")]


def _parse_date(value: str | None, name: str) -> date | None:
    if value is None or value == "":
        return None
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise HTTPException(422, f"{name} must be YYYY-MM-DD") from exc


def create_app(
    runtime: Runtime,
    hub: EventHub,
    *,
    extra_hosts: tuple[str, ...] = (),
    static_dir: Path | None = None,
    lifecycle: Lifecycle | None = None,
) -> FastAPI:
    cfg = runtime.cfg
    port = cfg.port
    allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}", *extra_hosts}
    same_origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
    allowed_origins = same_origins | set(cfg.dev_origins)
    # One live event stream per dashboard. All transitions run on the ASGI loop.
    windows = 0
    pending_exit: asyncio.TimerHandle | None = None

    def window_opened() -> None:
        nonlocal windows, pending_exit
        windows += 1
        if pending_exit is not None:
            pending_exit.cancel()
            pending_exit = None

    def window_closed() -> None:
        nonlocal windows, pending_exit
        windows -= 1
        if not windows and lifecycle is not None and lifecycle.action is None:
            # Refresh and short reconnects also tear down the old document.
            pending_exit = asyncio.get_running_loop().call_later(WINDOW_CLOSE_DELAY, lifecycle.request, "shutdown")


    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        hub.bind(asyncio.get_running_loop())
        try:
            yield
        finally:
            if pending_exit is not None:
                pending_exit.cancel()
            await asyncio.to_thread(query_cache.close)
            await asyncio.to_thread(activity_cache.close)

    app = FastAPI(title="AI Usage Monitor", version=APP_VERSION, lifespan=lifespan, docs_url=None, redoc_url=None)
    app.state.runtime = runtime
    if cfg.dev_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(cfg.dev_origins),
            allow_methods=["GET", "PATCH", "POST"],
            allow_headers=["content-type", MUTATION_HEADER],
        )

    @app.middleware("http")
    async def guard(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        host = request.headers.get("host", "")
        if host not in allowed_hosts:
            return JSONResponse({"detail": "host not allowed"}, status_code=403)
        origin = request.headers.get("origin")
        if origin is not None and origin not in allowed_origins:
            return JSONResponse({"detail": "origin not allowed"}, status_code=403)
        if request.method in ("POST", "PATCH", "PUT", "DELETE"):
            if request.headers.get(MUTATION_HEADER) != "dashboard":
                return JSONResponse({"detail": "missing client header"}, status_code=403)
            length = request.headers.get("content-length")
            if length is not None and (not length.isdigit() or int(length) > MAX_BODY_BYTES):
                return JSONResponse({"detail": "request too large"}, status_code=413)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    def conn() -> sqlite3.Connection:
        return runtime.read_conn()

    def tz_name() -> str:
        name: str = runtime.settings.get("display_timezone")
        return name

    def filters(provider: str, model: str | None, project: str | None) -> usage.Filters:
        return usage.Filters(provider=provider, model=model or None, project=project or None)

    def date_range(start: str | None, end: str | None, granularity: Granularity) -> tuple[date, date]:
        tz = zone(tz_name())
        today = local_today(tz, time.time())
        d_first, d_last = usage.default_range(granularity, today)
        first = _parse_date(start, "start") or d_first
        last = _parse_date(end, "end") or d_last
        if last < first:
            raise HTTPException(422, "end precedes start")
        if (last - first).days > 3 * 366:
            raise HTTPException(422, "range too large")
        return first, last

    def epoch_range(start: str | None, end: str | None) -> tuple[float | None, float | None]:
        tz = zone(tz_name())
        first = _parse_date(start, "start")
        last = _parse_date(end, "end")
        return (
            local_midnight(first, tz) if first else None,
            local_midnight(last + timedelta(days=1), tz) if last else None,
        )

    query_cache = QueryCache()
    activity_cache = QueryCache(capacity=8)

    def cached(
        response: Response,
        name: str,
        parameters: tuple[Any, ...],
        calculate: Callable[[], dict[str, Any]],
        *,
        max_age: float = 30,
    ) -> dict[str, Any]:
        settings_version = tuple(sorted(runtime.settings.all().items()))
        cache = activity_cache if name in ("live", "projects") else query_cache

        def snapshot() -> dict[str, Any]:
            # A multi-query page must see one committed database snapshot throughout its calculation.
            c = conn()
            c.execute("BEGIN")
            try:
                return calculate()
            finally:
                c.execute("ROLLBACK")

        return cache.get(
            (name, *parameters, settings_version),
            lambda: current_revision(conn()),
            snapshot,
            max_age=max_age,
            min_interval=0 if cache is activity_cache else 2,
            on_stale=lambda: response.headers.__setitem__("X-AIUM-Stale", "1"),
        )

    # -- system ---------------------------------------------------------------------------
    @app.get("/api/v1/health")
    def health() -> dict[str, Any]:
        st = runtime.collector.status
        c = conn()
        errors = c.execute("SELECT COALESCE(SUM(count), 0) FROM collector_errors").fetchone()[0]
        return {
            "status": "ok",
            "app": APP_NAME,
            "version": APP_VERSION,
            "instance_id": runtime.instance_id,
            "started_at": iso(runtime.started_at),
            "schema_version": SCHEMA_VERSION,
            "revision": current_revision(c),
            "collector": {**asdict(st), "last_scan_at": iso(st.last_scan_at), "last_change_at": iso(st.last_change_at)},
            "paused": runtime.paused,
            "error_count": errors,
            "ws_clients": hub.client_count,
        }

    @app.get("/api/v1/diagnostics")
    def get_diagnostics(response: Response) -> dict[str, Any]:
        return cached(
            response,
            "diagnostics",
            (),
            lambda: diagnostics(conn(), asdict(runtime.collector.status), str(cfg.db_path), str(cfg.data_dir)),
        )

    @app.post("/api/v1/collector/pause")
    def pause() -> dict[str, Any]:
        runtime.pause()
        return {"paused": True}

    @app.post("/api/v1/collector/resume")
    def resume() -> dict[str, Any]:
        runtime.resume()
        return {"paused": False}

    async def _lifecycle(action: str) -> dict[str, Any]:
        if lifecycle is None:
            raise HTTPException(503, "restart is only available when started with `serve`")
        if lifecycle.action is not None:
            raise HTTPException(409, f"{lifecycle.action} already in progress")
        # Answer first, then stop: the dashboard learns the old instance id and polls for the new one.
        asyncio.get_running_loop().call_later(0.3, lifecycle.request, action)
        return {"action": action, "instance_id": runtime.instance_id}

    @app.post("/api/v1/system/restart")
    async def restart_backend() -> dict[str, Any]:
        return await _lifecycle("restart")

    @app.post("/api/v1/system/shutdown")
    async def shutdown_backend() -> dict[str, Any]:
        return await _lifecycle("shutdown")

    # -- pages ------------------------------------------------------------------------------
    @app.get("/api/v1/overview")
    def get_overview(
        response: Response, provider: Provider = "all", model: str | None = None, project: str | None = None
    ) -> dict[str, Any]:
        data = dict(
            cached(
                response,
                "overview",
                (provider, model, project),
                lambda: overview.overview(conn(), filters(provider, model, project), tz_name(), time.time()),
            )
        )
        data["quotas"] = quota.quotas(conn(), time.time(), runtime.settings.get("quota_freshness_minutes"), 24)
        data["collector"] = {"state": runtime.collector.status.state, "paused": runtime.paused}
        return data

    @app.get("/api/v1/live")
    def get_live(response: Response, provider: Provider = "all") -> dict[str, Any]:
        data = dict(
            cached(
                response,
                "live",
                (provider,),
                lambda: live.live(
                    conn(), time.time(), window_minutes=runtime.settings.get("live_window_minutes"), provider=provider
                ),
                max_age=1,
            )
        )
        st = runtime.collector.status
        data["collector"] = {
            "state": st.state,
            "paused": runtime.paused,
            "last_scan_at": iso(st.last_scan_at),
            "last_change_at": iso(st.last_change_at),
            "files_total": st.files_total,
            "files_done": st.files_done,
            "bytes_total": st.bytes_total,
            "bytes_done": st.bytes_done,
        }
        return data

    @app.get("/api/v1/analytics/usage")
    def get_usage(
        response: Response,
        granularity: Annotated[str, Query(pattern="^(hour|day|week|month)$")] = "day",
        start: str | None = None,
        end: str | None = None,
        provider: Provider = "all",
        model: str | None = None,
        project: str | None = None,
        group: Annotated[str, Query(pattern="^(provider|model)$")] = "provider",
    ) -> dict[str, Any]:
        g = Granularity(granularity)
        first, last = date_range(start, end, g)
        if g is Granularity.HOUR and (last - first).days > 14:
            raise HTTPException(422, "hourly range is limited to 14 days")
        try:
            data = cached(
                response,
                "usage",
                (provider, model, project, g, first, last, group),
                lambda: usage.series(conn(), filters(provider, model, project), tz_name(), g, first, last, group),
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        return data

    @app.get("/api/v1/codex/models")
    def get_codex_models() -> dict[str, Any]:
        return {"items": codex_models()}

    @app.get("/api/v1/analytics/models")
    def get_models(
        response: Response,
        start: str | None = None,
        end: str | None = None,
        provider: Provider = "all",
        project: str | None = None,
    ) -> dict[str, Any]:
        s, e = epoch_range(start, end)
        return cached(
            response,
            "models",
            (provider, project, s, e),
            lambda: {"items": usage.models(conn(), filters(provider, None, project), s, e)},
        )

    @app.get("/api/v1/analytics/projects")
    def get_projects(response: Response) -> dict[str, Any]:
        return cached(response, "projects", (), lambda: {"items": usage.projects(conn())})

    @app.get("/api/v1/benchmarks")
    def get_benchmarks(
        response: Response,
        provider: Provider = "all",
        model: str | None = None,
        project: str | None = None,
        start: str | None = None,
        end: str | None = None,
        metric: Annotated[str, Query(pattern="^(end_to_end|request|generation)$")] = "end_to_end",
        quality: Annotated[str, Query(pattern="^[A-Za-z,]{1,60}$")] = "Measured,Estimated",
        grouping: Annotated[str, Query(pattern="^(model|model_effort|model_effort_speed)$")] = "model_effort_speed",
        min_samples: Annotated[int | None, Query(ge=1, le=1000)] = None,
    ) -> dict[str, Any]:
        qualities = tuple(q for q in quality.split(",") if q in ("Measured", "Estimated", "Partial"))
        s, e = epoch_range(start, end)
        return cached(
            response,
            "benchmarks",
            (provider, model, project, s, e, metric, qualities, grouping, min_samples),
            lambda: bench.benchmark(
                conn(),
                filters(provider, model, project),
                s,
                e,
                metric=metric,
                qualities=qualities or ("Measured",),
                grouping=grouping,
                min_samples=min_samples or runtime.settings.get("benchmark_min_samples"),
                own_dirs=(str(runtime.speedtest.workdir), str(runtime.intelligence.workdir)),
            ),
        )

    @app.get("/api/v1/analytics/agents")
    def get_agents(response: Response, provider: Provider = "all", project: str | None = None,
                   model: str | None = None, start: str | None = None, end: str | None = None,
                   family: str | None = None, compact: bool = False) -> dict[str, Any]:
        s, e = epoch_range(start, end)
        return cached(response, "agents", (provider, project, model, s, e, family, compact),
                      lambda: agents.report(conn(), filters(provider, model, project), s, e, family, compact),
                      max_age=10)

    @app.get("/api/v1/sessions")
    def get_sessions(
        response: Response,
        provider: Provider = "all",
        project: str | None = None,
        model: str | None = None,
        include_subagents: bool = True,
        sort: Annotated[str, Query(pattern="^(recent|tokens|output)$")] = "recent",
        page: Annotated[int, Query(ge=1, le=100000)] = 1,
        page_size: Annotated[int, Query(ge=1, le=200)] = 50,
    ) -> dict[str, Any]:
        return cached(
            response,
            "sessions",
            (provider, project, model, include_subagents, sort, page, page_size),
            lambda: sessions.list_sessions(
                conn(),
                provider=provider,
                project=project or None,
                model=model or None,
                include_subagents=include_subagents,
                sort=sort,
                page=page,
                page_size=page_size,
            ),
        )

    @app.get("/api/v1/sessions/detail")
    def get_session(key: Annotated[str, Query(min_length=3, max_length=300)]) -> dict[str, Any]:
        data = sessions.session_detail(conn(), key)
        if data is None:
            raise HTTPException(404, "session not found")
        return data

    @app.get("/api/v1/turns/requests")
    def get_turn_requests(turn_key: Annotated[str, Query(min_length=3, max_length=400)]) -> dict[str, Any]:
        return {"items": sessions.turn_requests(conn(), turn_key)}

    @app.get("/api/v1/quotas/history")
    def quota_history(provider: str, limit_id: str, scope: str, minutes: int = Query(gt=0)) -> list[dict[str, Any]]:
        from ai_usage_monitor.analytics.quota_history import history

        if provider not in ("codex", "claude"):
            raise HTTPException(422, "Unsupported provider")
        return history(conn(), provider, limit_id, scope, minutes)

    @app.get("/api/v1/quotas")
    def get_quotas() -> dict[str, Any]:
        return quota.quotas(conn(), time.time(), runtime.settings.get("quota_freshness_minutes"))

    @app.get("/api/v1/settings")
    def get_settings() -> dict[str, Any]:
        return {
            "values": runtime.settings.all(),
            "roots": [
                {
                    "provider": r.provider.value,
                    "kind": r.kind,
                    "path": str(r.path),
                    "exists": r.exists,
                    "env_var": r.env_var,
                }
                for r in cfg.roots
            ],
            "data_dir": str(cfg.data_dir),
            "telemetry": {"enabled": False, "state": "disabled"},
        }

    @app.patch("/api/v1/settings")
    async def patch_settings(request: Request) -> dict[str, Any]:
        try:
            body = json.loads(await request.body() or b"{}")
        except ValueError as exc:
            raise HTTPException(400, "invalid JSON") from exc
        if not isinstance(body, dict) or len(body) > 20:
            raise HTTPException(422, "expected an object of settings")
        try:
            values = await asyncio.to_thread(runtime.settings.update, body)
        except SettingsError as exc:
            raise HTTPException(422, str(exc)) from exc
        return {"values": values}

    # -- exports ----------------------------------------------------------------------------
    def _export_rows(
        granularity: str, start: str | None, end: str | None, provider: str, model: str | None, project: str | None
    ) -> list[dict[str, Any]]:
        g = Granularity(granularity)
        first, last = date_range(start, end, g)
        return exports.rows(conn(), filters(provider, model, project), tz_name(), g, first, last)

    @app.get("/api/v1/exports/usage.csv")
    def export_csv(
        granularity: Annotated[str, Query(pattern="^(day|week|month)$")] = "day",
        start: str | None = None,
        end: str | None = None,
        provider: Provider = "all",
        model: str | None = None,
        project: str | None = None,
    ) -> PlainTextResponse:
        body = exports.to_csv(_export_rows(granularity, start, end, provider, model, project))
        return PlainTextResponse(
            body,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="ai-usage-{granularity}.csv"'},
        )

    @app.get("/api/v1/exports/usage.json")
    def export_json(
        granularity: Annotated[str, Query(pattern="^(day|week|month)$")] = "day",
        start: str | None = None,
        end: str | None = None,
        provider: Provider = "all",
        model: str | None = None,
        project: str | None = None,
    ) -> JSONResponse:
        data = _export_rows(granularity, start, end, provider, model, project)
        return JSONResponse(
            {"timezone": tz_name(), "granularity": granularity, "rows": data},
            headers={"Content-Disposition": f'attachment; filename="ai-usage-{granularity}.json"'},
        )

    # -- speed test --------------------------------------------------------------------------
    run_id_pattern = re.compile(r"[0-9a-f]{32}")

    @app.get("/api/v1/speedtest/status")
    def speedtest_status(refresh: bool = False, fast: bool = False) -> dict[str, Any]:
        if not fast or refresh:
            return runtime.speedtest.status(refresh)
        # /cli-login checks both providers. Share its per-provider cache and lock,
        # so Codex can become available without waiting for Claude's process.
        status = runtime.speedtest.status(check_claude=False)
        if not status["active"]:
            status["codex_login"] = runtime.cli_login.entry("codex", False)
        return status

    @app.get("/api/v1/speedtest/runs")
    def speedtest_runs(limit: Annotated[int, Query(ge=1, le=500)] = 100) -> dict[str, Any]:
        return {"items": runtime.speedtest.history(limit)}

    async def test_target(request: Request) -> tuple[str, str | None, str | None, str]:
        """Provider, model and effort of a test the user starts."""
        try:
            body = json.loads(await request.body() or b"{}")
        except ValueError as exc:
            raise HTTPException(400, "invalid JSON") from exc
        if not isinstance(body, dict):
            raise HTTPException(422, "expected an object")
        provider = body.get("provider")
        model = body.get("model") or None
        effort = body.get("effort") or None
        if provider not in ("codex", "claude"):
            raise HTTPException(422, "provider must be codex or claude")
        if model is not None and (
            not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9._:\-\[\]]{1,120}", model)
        ):
            raise HTTPException(422, "invalid model id")
        if effort is not None and (not isinstance(effort, str) or not re.fullmatch(r"[a-z]{1,12}", effort)):
            raise HTTPException(422, "invalid effort")
        profile = body.get("profile", "standard")
        if profile not in ("standard", "quick"):
            raise HTTPException(422, "invalid speed test profile")
        return provider, model, effort, profile

    @app.post("/api/v1/speedtest/runs")
    async def speedtest_start(request: Request) -> dict[str, Any]:
        provider, model, effort, profile = await test_target(request)
        try:
            run = runtime.speedtest.start(provider, model, effort, profile=profile)
        except SpeedTestError as exc:
            raise HTTPException(409 if exc.category == "busy" else 422, exc.message) from exc
        return run.summary()

    @app.post("/api/v1/speedtest/runs/{run_id}/cancel")
    def speedtest_cancel(run_id: str) -> dict[str, Any]:
        if not run_id_pattern.fullmatch(run_id):
            raise HTTPException(404)
        return {"cancelled": runtime.speedtest.cancel(run_id)}

    @app.get("/api/v1/speedtest/runs/{run_id}/events")
    async def speedtest_events(run_id: str, request: Request) -> StreamingResponse:
        if not run_id_pattern.fullmatch(run_id) or runtime.speedtest.get(run_id) is None:
            raise HTTPException(404)
        last = request.headers.get("last-event-id")
        start_after = int(last) + 1 if last and last.isdigit() else 0

        async def stream() -> AsyncIterator[bytes]:
            after = start_after
            while True:
                if await request.is_disconnected():
                    return
                events, finished = await asyncio.to_thread(runtime.speedtest.wait_events, run_id, after, 10.0)
                for e in events:
                    after = e["seq"] + 1
                    yield f"id: {e['seq']}\ndata: {json.dumps(e, separators=(',', ':'))}\n\n".encode()
                if finished and not events:
                    return
                if not events:
                    yield b": keep-alive\n\n"

        return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})

    # -- intelligence test ------------------------------------------------------------------
    @app.get("/api/v1/library")
    def question_library() -> list[dict[str, Any]]:
        # Shared questions appear once. Keep grading keys and CLI instructions server-side.
        items: dict[str, dict[str, Any]] = {}
        for suite in ("standard", "advanced", "professional", "full"):
            for q in runtime.intelligence.suite_questions(suite):
                item = items.setdefault(q.id, {
                    "id": q.id, "title": q.title, "category": q.category, "body": q.body, "suites": [],
                })
                item["suites"].append(suite)
        return list(items.values())

    @app.get("/api/v1/intelligence")
    def get_intelligence(
        provider: Provider = "all", model: str | None = None, start: str | None = None, end: str | None = None,
        suite: QuizSuite = "advanced",
    ) -> dict[str, Any]:
        first, last = epoch_range(start, end)
        runs = runtime.intelligence.completed(None if provider == "all" else provider, model or None, suite)
        return {
            "suite_version": VERSIONS[suite],
            "min_baseline_runs": intel.MIN_BASELINE_RUNS,
            "rows": intel.leaderboard(runs, runtime.intelligence.suite_questions(suite), first, last),
        }

    @app.get("/api/v1/intelligence/status")
    def intelligence_status(suite: QuizSuite = "advanced") -> dict[str, Any]:
        return runtime.intelligence.status(suite)

    @app.post("/api/v1/intelligence/runs")
    async def intelligence_start(request: Request, suite: QuizSuite = "advanced") -> dict[str, Any]:
        provider, model, effort, _ = await test_target(request)
        try:
            run = runtime.intelligence.start(provider, model, effort, suite)
        except SpeedTestError as exc:
            raise HTTPException(409 if exc.category == "busy" else 422, exc.message) from exc
        return run.summary()

    @app.post("/api/v1/intelligence/runs/{run_id}/cancel")
    def intelligence_cancel(run_id: str) -> dict[str, Any]:
        if not run_id_pattern.fullmatch(run_id):
            raise HTTPException(404)
        return {"cancelled": runtime.intelligence.cancel(run_id)}

    # -- CLI sign-in ------------------------------------------------------------------------
    @app.get("/api/v1/cli-login")
    def cli_login_status(refresh: bool = False) -> dict[str, Any]:
        return runtime.cli_login.status(refresh)

    @app.post("/api/v1/cli-login/{provider}")
    def cli_login_open(provider: str) -> dict[str, Any]:
        try:
            runtime.cli_login.open(provider)
        except LoginError as exc:
            codes = {"already_open": 409, "cli_missing": 422, "unknown_provider": 422}
            raise HTTPException(codes.get(exc.category, 503), exc.message) from exc
        return {"provider": provider, "window_open": True}

    # -- new version ------------------------------------------------------------------------
    @app.get("/api/v1/updates")
    def get_updates(refresh: bool = False) -> dict[str, Any]:
        status = runtime.updates.status(APP_VERSION, refresh)
        return {**status, "checked_at": iso(status["checked_at"])}

    # -- websocket --------------------------------------------------------------------------
    @app.websocket("/api/v1/events")
    async def events(ws: WebSocket) -> None:
        host = ws.headers.get("host", "")
        origin = ws.headers.get("origin")
        if host not in allowed_hosts or (origin is not None and origin not in allowed_origins):
            await ws.close(code=1008)
            return
        await ws.accept()
        q = hub.subscribe()
        dashboard = origin in same_origins and not cfg.dev_origins and lifecycle is not None
        if dashboard:
            window_opened()

        async def drain_incoming() -> None:
            while True:
                await ws.receive_text()

        reader = asyncio.create_task(drain_incoming())
        try:
            await ws.send_json({"type": "hello", "revision": hub.revision, "instance_id": runtime.instance_id})
            while not reader.done():
                getter = asyncio.create_task(q.get())
                done, _ = await asyncio.wait({getter, reader}, return_when=asyncio.FIRST_COMPLETED)
                if getter not in done:
                    getter.cancel()
                    break
                await asyncio.sleep(0.5)  # throttle bursts
                latest = getter.result()
                while not q.empty():
                    latest = q.get_nowait()
                await ws.send_json({"type": "revision", "revision": latest})
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            if dashboard:
                window_closed()
            hub.unsubscribe(q)
            reader.cancel()
            with contextlib.suppress(asyncio.CancelledError, WebSocketDisconnect, RuntimeError):
                await reader

    # -- static dashboard -----------------------------------------------------------------------
    if static_dir is not None and (static_dir / "index.html").is_file():
        root = static_dir.resolve()

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str) -> FileResponse:
            if path.startswith("api/"):
                raise HTTPException(404)
            target = (root / path).resolve()
            if path and target.is_file() and root in target.parents:
                headers = {"Cache-Control": "no-store"} if target.suffix.lower() == ".html" else None
                return FileResponse(target, headers=headers)
            return FileResponse(root / "index.html", headers={"Cache-Control": "no-store"})

    return app
