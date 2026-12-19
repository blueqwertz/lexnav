"""Web server (ris_core.web, plan W.3): allow-list, accounts apart, limits, SSRF guard – offline."""

import asyncio
import contextlib
import json
import time
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

import httpx
import pytest
from starlette.requests import HTTPConnection
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from ris_core import net, web
from ris_core.store import Store
from ris_core.web import Config, create_app

OK = lambda req: httpx.Response(200, json={})  # noqa: E731


def cfg(tmp_path, **kw) -> Config:
    return Config(data_dir=tmp_path, **kw)


def app_for(tmp_path, accounts=None, handler=OK, **kw):
    """accounts: {cookie value: account id}; the resolver reads the cookie 'acc'."""
    def resolve(conn):
        return (accounts or {}).get(conn.cookies.get("acc", ""))
    return create_app(cfg(tmp_path, **kw), resolve_account=resolve,
                      inner_transport=httpx.MockTransport(handler))


class Rpc:
    def __init__(self, ws):
        self.ws = ws
        self.n = 0

    def call(self, _op, **data):
        self.n += 1
        self.ws.send_text(json.dumps(dict(id=self.n, op=_op, data=data)))
        while True:
            m = json.loads(self.ws.receive_text())
            if m.get("id") == self.n and ("result" in m or "error" in m):
                return m


def connect(client, cookie=None, origin="http://testserver"):
    headers = {"origin": origin}
    if cookie:
        headers["cookie"] = f"acc={cookie}"
    return client.websocket_connect("/rpc", headers=headers)


def test_document_refresh_updates_the_text_and_stored_fetch_time(tmp_path, monkeypatch):
    monkeypatch.setenv("LEXNAV_RESPONSE_CACHE_TTL", "600")
    calls = []

    def source(request):
        calls.append(request.headers.get("cache-control"))
        if len(calls) == 3:
            return httpx.Response(200, text="Keine XML-Antwort")
        xml = f"<risdok><nutzdaten><absatz>Text {len(calls)}</absatz></nutzdaten></risdok>"
        return httpx.Response(200, text=xml)

    hit = dict(doc_id="JJT_TEST", kind="decision", title="Testentscheidung",
               xml_url="https://www.ris.bka.gv.at/test.xml")
    with TestClient(app_for(tmp_path, handler=source, host_rate=0)) as client, connect(client) as ws:
        rpc = Rpc(ws)
        rpc.call("hello", document_status=True)
        first = rpc.call("open_doc", hit=hit)["result"]["doc"]
        assert first["fetched_at"] > 0
        assert "Text 1" in [block["text"] for block in first["blocks"]]
        assert rpc.call("open_doc", hit=hit)["result"]["doc"] == first
        fresh = rpc.call("open_doc", hit=hit, refresh=True)["result"]["doc"]
        assert fresh["fetched_at"] > first["fetched_at"]
        assert "Text 2" in [block["text"] for block in fresh["blocks"]]
        assert rpc.call("open_doc", hit=hit, refresh=True)["error_type"] == "ParseError"
        assert rpc.call("open_doc", hit=hit)["result"]["doc"] == fresh
    assert calls == [None, "no-cache", "no-cache"]


@pytest.fixture(autouse=True)
def _reset():
    net.reset()
    yield
    net.reset()


def test_health_and_static(tmp_path):
    (tmp_path / "web").mkdir()
    (tmp_path / "web" / "index.html").write_text("<h1>LexNav</h1>")
    (tmp_path / "web" / "drittlizenzen").write_text("Lizenztexte")
    with TestClient(app_for(tmp_path, web_dir=tmp_path / "web")) as c:
        r = c.get("/health")
        assert r.json()["ok"] is True and r.headers["x-content-type-options"] == "nosniff"
        shell = c.get("/")
        assert "LexNav" in shell.text
        assert shell.headers["cache-control"] == "no-cache"
        assert "script-src 'self'" in shell.headers["content-security-policy"]
        assert "connect-src 'self';" in shell.headers["content-security-policy"]
        assert "frame-ancestors 'none'" in shell.headers["content-security-policy"]
        assert c.get("/account/unknown").headers["cache-control"] == "no-store"
        notices = c.get("/drittlizenzen")
        assert notices.headers["content-type"] == "text/plain; charset=utf-8"
        assert notices.text == "Lizenztexte"


def test_assets_are_compressed_but_account_pages_are_not(tmp_path):
    (tmp_path / "web").mkdir()
    (tmp_path / "web" / "index.html").write_text("<h1>LexNav</h1>" + "x" * 5000)
    with TestClient(app_for(tmp_path, web_dir=tmp_path / "web")) as c:
        shell = c.get("/", headers={"accept-encoding": "gzip"})
        assert shell.headers["content-encoding"] == "gzip" and shell.text.endswith("x" * 5000)
        assert shell.headers["content-security-policy"] and shell.headers["cache-control"] == "no-cache"
        assert "content-encoding" not in c.get("/", headers={"accept-encoding": "identity"}).headers
        assert "content-encoding" not in c.get("/account/unknown", headers={"accept-encoding": "gzip"}).headers


def test_operational_metrics_and_logs_exclude_request_contents(tmp_path, caplog):
    secret = "synthetic-private-query"

    def source_failure(request):
        raise httpx.ConnectError(secret, request=request)

    async def http_failure(request):
        raise RuntimeError(secret)

    app = app_for(tmp_path, handler=source_failure, metrics=True)
    app.add_route("/test-error", http_failure)
    with TestClient(app) as client:
        before = client.get("/metrics").json()
        assert before["errors"] == {"http": 0, "rpc": 0}
        assert client.get("/test-error", params={"q": secret}).status_code == 500
        with connect(client) as ws:
            assert "error" in Rpc(ws).call("invalid-operation")
            assert client.get("/metrics").json()["connections"] == 1
        with pytest.raises(net.SourceUnavailable):
            client.portal.call(app.state.http.get, f"https://data.bka.gv.at/?q={secret}")
        after = client.get("/metrics").json()
        assert after["uptime_seconds"] >= before["uptime_seconds"]
        assert after["errors"] == {"http": 1, "rpc": 1}
        assert after["sources"]["RIS"] == dict(requests=1, retries=0, failures=1, down=True)
        assert secret not in json.dumps(after)
        assert secret not in caplog.text


def test_preview_source_counters_isolate_failure_and_recovery(tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("LEXNAV_SOURCE_LOG_INTERVAL", "1")
    caplog.set_level("INFO", logger="ris_core.web.sources")
    findok_unavailable = False
    query = "synthetic-private-query"
    attempts = []

    def source(request):
        attempts.append(request.url.host)
        if request.url.host == "findok.bmf.gv.at":
            assert request.url.params["suchbegriff"].startswith(query)
            if findok_unavailable:
                return httpx.Response(503, headers={"Retry-After": "0"})
            event = {"registerName": "BFG", "pageResults": {"totalSize": 1, "searchResults": [
                {"dokumentId": "synthetic-document", "title": "Testdokument"},
            ]}}
            return httpx.Response(200, text=f"data: {json.dumps(event)}\n\n")
        return httpx.Response(200)

    config = Config.from_env()
    config.data_dir = tmp_path
    config.host_rate = 0
    app = create_app(config, inner_transport=httpx.MockTransport(source))

    async def wait_for_report(findok):
        async with asyncio.timeout(5):
            while True:
                for record in caplog.records:
                    if record.name == "ris_core.web.sources":
                        snapshot = json.loads(record.getMessage().removeprefix("source_stats "))
                        if snapshot["Findok"] == findok:
                            return snapshot
                await asyncio.sleep(0.05)

    def counters(requests=0, retries=0, failures=0, down=False):
        return dict(requests=requests, retries=retries, failures=failures, down=down)

    with TestClient(app) as client, connect(client) as ws:
        rpc = Rpc(ws)
        for host in ("data.bka.gv.at", "www.ris.bka.gv.at",
                     "publications.europa.eu", "www.parlament.gv.at"):
            assert client.portal.call(app.state.http.get, f"https://{host}/").status_code == 200
        baseline = {"RIS": counters(2), "Findok": counters(),
                    "EUR-Lex": counters(1), "Parlament": counters(1), "shrinkwrap.legal": counters()}
        assert client.portal.call(wait_for_report, counters()) == baseline
        assert client.get("/metrics").status_code == 404

        findok_unavailable = True
        attempts.clear()
        failure = rpc.call("search", text=f"findok {query}", ai=False)["result"]
        assert failure["ok"] is False
        assert attempts == ["findok.bmf.gv.at"] * 4
        failed = counters(4, 3, 1, True)
        assert client.portal.call(wait_for_report, failed) == {**baseline, "Findok": failed}
        assert client.get("/health").json()["sources_down"] == ["Findok"]

        findok_unavailable = False
        recovered = rpc.call("search", text=f"findok {query}-recovery", ai=False)["result"]
        assert recovered["ok"] is True
        healthy = counters(5, 3, 1)
        assert client.portal.call(wait_for_report, healthy) == {**baseline, "Findok": healthy}
        assert client.get("/health").json()["sources_down"] == []
        assert all(query not in record.getMessage() for record in caplog.records
                   if record.name == "ris_core.web.sources")


@pytest.mark.parametrize("expired", [False, True])
def test_shared_document_cache_is_reported_only_in_log(tmp_path, monkeypatch, caplog, expired):
    monkeypatch.setenv("LEXNAV_CACHE_LOG_INTERVAL", "1")
    caplog.set_level("INFO", logger="ris_core.web.cache")
    fixture = Path(__file__).parent / "fixtures" / "docs" / "bfg.json"
    document = json.loads(fixture.read_text(encoding="utf-8"))["doc"]
    hit = document["hit"]
    ids = dict(parse_qsl(urlsplit(hit["web_url"]).query))
    hit["meta"]["findok"] = ids
    text = document["blocks"][0]["text"]
    account_id = "acct-cache-test"
    query = "synthetic-private-query"

    if expired:
        with contextlib.closing(Store(tmp_path / "cache.db").db) as db, db:
            db.execute("INSERT INTO cache VALUES (?, ?, ?)", ("findok:vt:" + hit["doc_id"], "expired", 0))

    requests = []

    def source(request):
        requests.append(request)
        assert request.url.path == "/findok/api/volltext"
        assert dict(request.url.params) == ids
        return httpx.Response(200, json={"titel": hit["title"], "content": f"<h1>{text}</h1>"})

    def new_app():
        config = Config.from_env()
        config.data_dir = tmp_path
        config.metrics = True
        return create_app(config, resolve_account=lambda conn: account_id if conn.cookies.get("acc") else None,
                          inner_transport=httpx.MockTransport(source))

    async def wait_for_report(hits, misses, stale, rate):
        message = f"cache_stats interval_seconds=1 hits={hits} misses={misses} stale={stale} hit_rate={rate}"
        async with asyncio.timeout(5):
            while message not in caplog.messages:
                await asyncio.sleep(0.05)

    misses, stale = (0, 2) if expired else (2, 0)
    with TestClient(new_app()) as client:
        client.portal.call(wait_for_report, 0, 0, 0, "n/a")
        with connect(client, "a") as ws:
            rpc = Rpc(ws)
            assert "result" in rpc.call("parse", text=query)
            first = rpc.call("open_doc", hit=hit)["result"]
            assert first["doc"]["blocks"][0]["text"] == text
            client.portal.call(wait_for_report, 1, misses, stale, "33.33%")
        with connect(client) as ws:
            rpc = Rpc(ws)
            assert rpc.call("open_doc", hit=hit)["result"] == first
            assert set(rpc.call("sources")["result"]) == {"down", "sources"}
        assert len(requests) == 1
        client.portal.call(wait_for_report, 3, misses, stale, "60.00%")
        assert set(client.get("/metrics").json()) == {"uptime_seconds", "connections", "errors", "sources"}
        assert set(client.get("/health").json()) == {"ok", "protocol", "version", "sources_down"}
        assert all(value not in caplog.text for value in (account_id, query, hit["doc_id"], text))

    caplog.clear()
    with TestClient(new_app()) as client, connect(client) as ws:
        assert Rpc(ws).call("open_doc", hit=hit)["result"] == first
        client.portal.call(wait_for_report, 2, 0, 0, "100.00%")
        assert len(requests) == 1


def test_hello_hides_server_paths_and_lists_allowlist(tmp_path):
    with TestClient(app_for(tmp_path)) as c, connect(c) as ws:
        r = Rpc(ws).call("hello")["result"]
        assert r["db"] == "" and str(tmp_path) not in json.dumps(r)
        assert "remember_law" not in r["ops"] and "search" in r["ops"] and r["account"] is False


def test_blocked_ops_and_settings(tmp_path):
    with TestClient(app_for(tmp_path, {"a": "acct-aaaa1111"})) as c, connect(c, "a") as ws:
        rpc = Rpc(ws)
        assert "Unbekannter Befehl" in rpc.call("remember_law", query={}, law={})["error"]
        assert "Unbekannter Befehl" in rpc.call("os_system")["error"]
        assert rpc.call("set_setting", key="llm_key", value="x")["error"] == "Einstellung nicht erlaubt"
        assert rpc.call("set_setting", key="theme", value="dark")["result"] is True


def test_anonymous_cannot_store_data(tmp_path):
    with TestClient(app_for(tmp_path)) as c, connect(c) as ws:
        rpc = Rpc(ws)
        m = rpc.call("projects", op="new", name="X")
        assert m["error_type"] == "AccountRequired"
        assert rpc.call("watch_add", kind="law")["error_type"] == "AccountRequired"
        assert "projects" in rpc.call("projects")["result"]       # reading is fine


def test_two_accounts_in_parallel_do_not_mix(tmp_path):
    accounts = {"a": "acct-aaaa1111", "b": "acct-bbbb2222"}
    with TestClient(app_for(tmp_path, accounts)) as c:
        with connect(c, "a") as wa, connect(c, "b") as wb:
            a, b = Rpc(wa), Rpc(wb)
            a.call("set_setting", key="theme", value="dark")
            b.call("set_setting", key="theme", value="light")
            a.call("projects", op="new", name="Akte A")
            b.call("projects", op="new", name="Akte B")
            assert a.call("settings", keys=["theme"])["result"] == {"theme": "dark"}
            assert b.call("settings", keys=["theme"])["result"] == {"theme": "light"}
            na = [p["name"] for p in a.call("projects")["result"]["projects"]]
            nb = [p["name"] for p in b.call("projects")["result"]["projects"]]
            assert na == ["Akte A"] and nb == ["Akte B"]
        # persisted per account in its own file, and still apart after reconnecting
        assert (tmp_path / "users" / "acct-aaaa1111.db").exists()
        with connect(c, "b") as wb:
            assert [p["name"] for p in Rpc(wb).call("projects")["result"]["projects"]] == ["Akte B"]
        with connect(c) as anon:     # no account: sees neither
            assert not {"Akte A", "Akte B"} & {p["name"] for p in Rpc(anon).call("projects")["result"]["projects"]}


def test_legal_data_cache_is_shared_but_user_data_is_not(tmp_path):
    sh = tmp_path / "cache.db"
    a, b = Store(tmp_path / "u" / "a.db", shared=sh), Store(tmp_path / "u" / "b.db", shared=sh)
    a.cache_put("k", "v")
    a.set_setting("x", "1")
    assert b.cache_get("k") == "v" and b.setting("x") is None
    # the other user's file is not even attached to the connection
    assert [r[1] for r in b.db.execute("PRAGMA database_list")] == ["main", "shared"]


def test_invalid_account_id_rejected(tmp_path):
    with TestClient(app_for(tmp_path, {"a": "../../etc/passwd"})) as c:
        with pytest.raises(WebSocketDisconnect):
            with connect(c, "a") as ws:
                ws.receive_text()


def test_origin_check(tmp_path):
    with TestClient(app_for(tmp_path)) as c:
        with pytest.raises(WebSocketDisconnect):
            with connect(c, origin="https://evil.example") as ws:
                ws.receive_text()
        with pytest.raises(WebSocketDisconnect):
            with c.websocket_connect("/rpc") as ws:      # no Origin at all
                ws.receive_text()
    with TestClient(app_for(tmp_path, allowed_origins=("https://app.lexnav.at",))) as c:
        with connect(c, origin="https://app.lexnav.at") as ws:
            assert Rpc(ws).call("ping")["result"]["pong"]
        with pytest.raises(WebSocketDisconnect):
            with connect(c) as ws:
                ws.receive_text()


def test_daily_limits_per_ip_and_account(tmp_path):
    with TestClient(app_for(tmp_path, {"a": "acct-aaaa1111"}, limit_anon_day=3, limit_account_day=5)) as c:
        with connect(c) as ws:
            rpc = Rpc(ws)
            assert all("result" in rpc.call("parse", text="§ 1 ABGB") for _ in range(3))
            m = rpc.call("parse", text="§ 1 ABGB")
            assert m["error_type"] == "RateLimited" and "Konto" in m["error"]
            assert "result" in rpc.call("ping")          # hello/ping do not count
        with connect(c) as ws2:                          # new connection, same IP: still used up
            assert Rpc(ws2).call("parse", text="x")["error_type"] == "RateLimited"
        with connect(c, "a") as ws3:                     # an account has its own, higher limit
            r = Rpc(ws3)
            assert all("result" in r.call("parse", text="§ 1 ABGB") for _ in range(5))
            assert r.call("parse", text="x")["error_type"] == "RateLimited"


@pytest.mark.parametrize("cookie", [None, "a"])
@pytest.mark.parametrize("enabled", ["0", "1"])
def test_read_ops_daily_limit_from_env(tmp_path, monkeypatch, cookie, enabled):
    monkeypatch.setenv("LEXNAV_LIMIT_EXEMPT_READ_OPS", enabled)
    monkeypatch.setenv("LEXNAV_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LEXNAV_LIMIT_ANON_DAY", "1")
    monkeypatch.setenv("LEXNAV_LIMIT_ACCOUNT_DAY", "1")
    config = Config.from_env()
    app = create_app(config, resolve_account=lambda conn: "acct-aaaa1111" if conn.cookies.get("acc") else None)
    with TestClient(app) as client, connect(client, cookie) as ws:
        rpc = Rpc(ws)
        assert "result" in rpc.call("parse", text="§ 1 ABGB")
        if enabled == "1":
            assert "result" in rpc.call("projects")
            assert rpc.call("projects")["error_type"] == "RateLimited"
            assert "result" in rpc.call("parse", text="§ 1 ABGB")
        else:
            assert rpc.call("parse", text="§ 1 ABGB")["error_type"] == "RateLimited"


def test_connection_limit_per_ip(tmp_path):
    with TestClient(app_for(tmp_path, max_connections_per_ip=1)) as c:
        with connect(c):
            with pytest.raises(WebSocketDisconnect):
                with connect(c) as ws:
                    ws.receive_text()


def test_oversized_message(tmp_path):
    with TestClient(app_for(tmp_path, max_message=100)) as c, connect(c) as ws:
        ws.send_text(json.dumps(dict(id=1, op="parse", data=dict(text="x" * 500))))
        assert json.loads(ws.receive_text())["error"] == "Nachricht zu groß"
        assert Rpc(ws).call("ping")["result"]["pong"]


def test_ip_key_and_forwarded_for():
    assert web.ip_key("2001:db8:1:2:aaaa:bbbb:cccc:dddd") == web.ip_key("2001:db8:1:2::1")
    assert web.ip_key("::ffff:1.2.3.4") == "1.2.3.4" and web.ip_key("1.2.3.4") == "1.2.3.4"

    class C:
        client = type("A", (), {"host": "10.0.0.1"})()
        headers = {"x-forwarded-for": "6.6.6.6, 1.2.3.4"}
    assert web.client_ip(C, 0) == "10.0.0.1"
    assert web.client_ip(C, 1) == "1.2.3.4"          # the forged left entry is ignored


@pytest.mark.parametrize(("peer", "values", "expected"), [
    ("127.0.0.1", [b"100.64.0.1"], "100.64.0.1"),
    ("127.0.0.1", [b"fd7a:115c:a1e0:0::1"], "fd7a:115c:a1e0::1"),
    ("127.0.0.1", [], "127.0.0.1"),
    ("127.0.0.1", [b"invalid"], "127.0.0.1"),
    ("127.0.0.1", [b"192.0.2.5"], "127.0.0.1"),
    ("127.0.0.1", [b"fd7a:115c:a1e0::1%test"], "127.0.0.1"),
    ("127.0.0.1", [b"100.64.0.1, 100.64.0.2"], "127.0.0.1"),
    ("127.0.0.1", [b"100.64.0.1", b"100.64.0.2"], "127.0.0.1"),
    ("192.0.2.5", [b"100.64.0.1"], "192.0.2.5"),
])
def test_tailnet_client_key(peer, values, expected):
    conn = HTTPConnection({"type": "http", "client": (peer, 12000),
                           "headers": [(b"x-forwarded-for", value) for value in values]})
    assert web.client_key(conn, Config(tailscale_serve=True, proxy_hops=1)) == expected


def test_daily_limiter_resets_next_day():
    t = [1_000_000.0]
    lim = web.DailyLimiter(clock=lambda: t[0])
    assert lim.hit("k", 1) and not lim.hit("k", 1)
    t[0] += 86400
    assert lim.hit("k", 1)


async def test_source_guard_blocks_foreign_hosts_and_http():
    guard = web.SourceGuard(httpx.MockTransport(OK), rate=0)
    assert not guard.allowed(httpx.URL("https://other.data.bka.gv.at/"))
    assert not guard.allowed(httpx.URL("https://data.bka.gv.at:8443/"))
    async with httpx.AsyncClient(transport=guard) as c:
        assert (await c.get("https://data.bka.gv.at/x")).status_code == 200
        assert (await c.get("https://ogd.ris.bka.gv.at/x")).status_code == 200
        for bad in ("https://evil.example/x", "http://data.bka.gv.at/x", "https://data.bka.gv.at.evil.example/",
                    "https://169.254.169.254/latest/meta-data", "https://localhost/"):
            with pytest.raises(httpx.UnsupportedProtocol):
                await c.get(bad)


async def test_source_guard_paces_across_hosts_of_a_source():
    now = [0.0]
    slept: list[float] = []

    async def sleep(s):
        slept.append(s)
        now[0] += s

    guard = web.SourceGuard(httpx.MockTransport(OK), rate=5.0, clock=lambda: now[0], sleep=sleep)
    async with httpx.AsyncClient(transport=guard) as c:
        for _ in range(4):
            await c.get("https://data.bka.gv.at/x")
        await c.get("https://www.ris.bka.gv.at/x")
        await c.get("https://findok.bmf.gv.at/x")        # other source: own pace
    assert slept == pytest.approx([0.2, 0.2, 0.2, 0.2])


async def test_source_parallel_cap_includes_streamed_responses():
    class Body(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"body"

    second_started = asyncio.Event()

    async def source(request):
        if request.url.host == "www.ris.bka.gv.at":
            second_started.set()
        return httpx.Response(200, stream=Body())

    async with web.make_shared_client(Config(host_rate=0, host_parallel=1),
                                      httpx.MockTransport(source)) as client:
        # Event streams bypass the shared response cache, so they hold their slot while open.
        async with client.stream("GET", "https://data.bka.gv.at/document",
                                 headers={"Accept": "text/event-stream"}) as first:
            second = asyncio.create_task(client.get("https://www.ris.bka.gv.at/document"))
            await asyncio.sleep(0)
            assert not second_started.is_set()
            assert await first.aread() == b"body"
        assert (await asyncio.wait_for(second, timeout=1)).content == b"body"
        assert second_started.is_set()


def test_rpc_errors_log_only_fixed_codes(tmp_path, monkeypatch, caplog):
    secret = "synthetic-lex37-query"
    caplog.set_level("INFO", logger="ris_core")

    def source_failure(request):
        raise httpx.ConnectError(secret, request=request)

    async def boom(self, op, data, emit):
        if op == "hello":
            return {}
        if data.get("query") == "source":
            raise net.SourceUnavailable("RIS", secret)
        raise RuntimeError(secret)

    app = app_for(tmp_path, handler=source_failure)
    with TestClient(app) as client:
        with connect(client) as ws:
            rpc = Rpc(ws)
            monkeypatch.setattr("ris_core.bridge.Bridge.dispatch", boom)
            assert rpc.call("search", query=secret)["error_type"] == "RuntimeError"
            reply = rpc.call("search", query="source")
            assert reply["error_type"] == "SourceUnavailable" and secret not in json.dumps(reply)
    assert secret not in caplog.text
    lines = [m for m in caplog.messages if m.startswith("rpc_error")]
    assert "rpc_error error_type=RuntimeError source=-" in lines
    assert "rpc_error error_type=SourceUnavailable source=RIS" in lines
