"""Built dashboard documents must not remain stale after an application update."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ai_usage_monitor.api.app import create_app
from ai_usage_monitor.api.events import EventHub
from ai_usage_monitor.config import AppConfig
from ai_usage_monitor.services.runtime import Runtime


@pytest.fixture
def dashboard(tmp_path: Path) -> Iterator[tuple[TestClient, Path]]:
    static_dir = tmp_path / "dashboard"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<html>old dashboard</html>", encoding="utf-8")
    cfg = AppConfig(data_dir=tmp_path / "data", roots=[], collect=False)
    runtime = Runtime(cfg)
    try:
        app = create_app(runtime, EventHub(), static_dir=static_dir, extra_hosts=("testserver",))
        with TestClient(app) as client:
            yield client, static_dir
    finally:
        runtime.stop()


@pytest.mark.parametrize("path", ["/", "/index.html", "/settings", "/?build=123&launch=456"])
def test_dashboard_html_is_not_cached(dashboard: tuple[TestClient, Path], path: str) -> None:
    client, _static_dir = dashboard
    response = client.get(path)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-type"].startswith("text/html")


def test_rebuild_is_served_by_the_same_instance(dashboard: tuple[TestClient, Path]) -> None:
    client, static_dir = dashboard
    previous = client.get("/")
    identity = client.get("/api/v1/health").json()["instance_id"]
    (static_dir / "index.html").write_text("<html>new floating header and capsule navigation</html>", encoding="utf-8")
    updated = client.get("/?launch=new", headers={"If-None-Match": previous.headers["etag"]})
    assert updated.status_code == 200
    assert "new floating header" in updated.text
    assert updated.headers["cache-control"] == "no-store"
    assert client.get("/api/v1/health").json()["instance_id"] == identity


def test_static_assets_are_served_as_files(dashboard: tuple[TestClient, Path]) -> None:
    client, static_dir = dashboard
    assets = static_dir / "assets"
    assets.mkdir()
    (assets / "app.js").write_text("console.log('fixture');", encoding="utf-8")
    response = client.get("/assets/app.js")
    assert response.status_code == 200
    assert response.text == "console.log('fixture');"
    assert "html" not in response.headers["content-type"]
