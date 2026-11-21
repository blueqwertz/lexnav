"""Error reports through the real session resolver, WebSocket and operations view."""

import sqlite3

import httpx
import pytest
from starlette.routing import Route
from starlette.testclient import TestClient

from ris_core.accounts import COOKIE
from ris_core.bridge import VERSION
from ris_core.error_reports import DAY, RETENTION_DAYS, ErrorReports
from ris_core.web import Config, WebBridge, create_app
from test_accounts import HEADERS, ORIGIN, confirm, link, socket
from test_web import Rpc

PREFERENCE = "/account/error-reports"
EVENTS = PREFERENCE + "/events"
DASHBOARD = "/ops/error-reports"
PRIVATE = "synthetic-account-session-document-query-https://example.test/?private"


def read_reports(data):
    with sqlite3.connect(data / "error-reports.db") as db:
        assert [row[1] for row in db.execute("PRAGMA table_info(reports)")] == [
            "day", "event", "component", "version", "count"]
        return db.execute("SELECT event, component, version, count FROM reports ORDER BY event").fetchall()


def test_account_consent_and_fixed_error_fields(tmp_path, monkeypatch):
    cfg = Config(data_dir=tmp_path, account_origin=ORIGIN, error_reports=True, smtp_host="test")
    app = create_app(cfg, inner_transport=httpx.MockTransport(lambda _: httpx.Response(200, json={})))
    mail = []
    monkeypatch.setattr(app.state.accounts, "send_mail", lambda email, token: mail.append((email, token)))

    async def http_error(request):
        raise RuntimeError(PRIVATE + request.url.query)

    async def rpc_error(self, data, emit):
        raise RuntimeError(PRIVATE + data["query"])

    app.router.routes.append(Route("/synthetic-error", http_error))
    monkeypatch.setattr(WebBridge, "op_search", rpc_error)
    old_email = "account@example.test"

    with TestClient(app, base_url=ORIGIN, follow_redirects=False) as client:
        def fail(ws):
            assert client.post(EVENTS, data={"event": "browser_exception"}, headers=HEADERS).status_code == 204
            assert client.get("/synthetic-error", params={"query": PRIVATE}).json() == {
                "error": "Interner Serverfehler"}
            assert Rpc(ws).call("search", query=PRIVATE)["error_type"] == "RuntimeError"

        assert client.get(DASHBOARD).status_code == 401
        password = (tmp_path / "error-reports-password").read_text().strip()
        assert (tmp_path / "error-reports-password").stat().st_mode & 0o777 == 0o600
        assert client.get(DASHBOARD, auth=("lexnav", "wrong")).status_code == 401
        with socket(client) as guest:
            assert "error_reports" not in Rpc(guest).call("hello")["result"]
            fail(guest)
        assert read_reports(tmp_path) == []

        assert confirm(client, link(client, mail, old_email)).status_code == 303
        session = client.cookies[COOKIE]
        assert client.get(PREFERENCE).json() == {"preference": "undecided"}
        with socket(client) as ws:
            assert Rpc(ws).call("hello")["result"]["error_reports"] is True
            fail(ws)
            assert read_reports(tmp_path) == []
            assert client.post(PREFERENCE, data={"preference": "off"}, headers=HEADERS).status_code == 303
            fail(ws)
            assert read_reports(tmp_path) == []
            assert client.post(PREFERENCE, data={"preference": "on"}, headers={
                "origin": "https://other.test"}).status_code == 403
            assert client.post(PREFERENCE, data={"preference": "on"}, headers=HEADERS).status_code == 303
            assert "Fehlerberichte ausschalten" in client.get("/account").text
            assert client.get(DASHBOARD).status_code == 401
            assert client.post(EVENTS, data={"event": "browser_exception", "url": "test"},
                               headers=HEADERS).status_code == 400
            assert client.post(EVENTS, data={"event": PRIVATE}, headers=HEADERS).status_code == 403
            assert client.post(EVENTS, data={"event": "server_rpc_error"}, headers=HEADERS).status_code == 400
            assert client.post(EVENTS, data={"event": "browser_exception"},
                               headers={"origin": "https://other.test"}).status_code == 403
            fail(ws)
            expected = [
                ("browser_exception", "Browser", VERSION, 1),
                ("server_http_error", "HTTP", VERSION, 1),
                ("server_rpc_error", "WebSocket-RPC", VERSION, 1),
            ]
            assert read_reports(tmp_path) == expected
            view = client.get(DASHBOARD, auth=("lexnav", password))
            assert view.status_code == 200 and view.headers["cache-control"] == "no-store"
            assert all(event in view.text for event, *_ in expected)
            for secret in (PRIVATE, old_email, session):
                assert secret not in view.text
                assert secret.encode() not in (tmp_path / "error-reports.db").read_bytes()

            assert client.post(PREFERENCE, data={"preference": "off"}, headers=HEADERS).status_code == 303
            fail(ws)
            assert read_reports(tmp_path) == expected

        client.cookies.clear()
        assert confirm(client, link(client, mail, "second@example.test")).status_code == 303
        assert client.get(PREFERENCE).json() == {"preference": "undecided"}
        assert client.post(PREFERENCE, data={"preference": "on"}, headers=HEADERS).status_code == 303
        assert client.post("/account/logout", data={"logout": "yes"}, headers=HEADERS).status_code == 303
        with socket(client) as guest:
            fail(guest)
        assert read_reports(tmp_path) == expected


def test_retention_and_storage_failure(tmp_path):
    now = [200 * DAY]
    reports = ErrorReports(tmp_path, clock=lambda: now[0])
    reports.prune()
    reports.record("browser_rejection")
    now[0] += (RETENTION_DAYS - 1) * DAY
    reports.prune()
    assert read_reports(tmp_path) == [("browser_rejection", "Browser", VERSION, 1)]
    now[0] += DAY
    reports.prune()
    assert read_reports(tmp_path) == []

    reports.path.unlink()
    reports.path.mkdir()
    reports.record("server_http_error")
    reports.prune()
    reports.path.rmdir()
    reports.prune()
    reports.record("server_http_error")
    assert read_reports(tmp_path) == [("server_http_error", "HTTP", VERSION, 1)]


@pytest.mark.parametrize("error_reports, account_origin", [(False, ORIGIN), (True, "")])
def test_reporting_routes_require_feature_and_real_accounts(tmp_path, error_reports, account_origin):
    cfg = Config(data_dir=tmp_path, account_origin=account_origin, error_reports=error_reports)
    with TestClient(create_app(cfg), base_url=ORIGIN) as client:
        assert client.get(PREFERENCE).status_code == 404
        assert client.post(EVENTS).status_code == 404
        assert client.get(DASHBOARD).status_code == 404
    assert not (tmp_path / "error-reports.db").exists()
