"""App login (ris_core.gate): stateless sessions, login pages, rate limit, websocket and static gate – offline."""

import json
import logging
from urllib.parse import unquote

import httpx
import pytest
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from ris_core import gate
from ris_core.gate import SESSION_SECONDS, AppGate, hash_password, safe_next, verify_password
from ris_core.web import Config, create_app

PASSWORD = "correct horse battery"
SECRET = "s" * 40
ORIGIN = "http://testserver"
ITER = 1000  # low iteration count keeps the tests fast; verification reads it from the hash


@pytest.fixture
def env(monkeypatch):
    """Configured app login; cookies without Secure so that TestClient (http) sends them."""
    monkeypatch.setenv("LEXNAV_APP_USERS", f"alice:{hash_password(PASSWORD, iterations=ITER)}")
    monkeypatch.setenv("LEXNAV_SESSION_SECRET", SECRET)
    monkeypatch.setenv("LEXNAV_INSECURE_COOKIE", "1")
    return monkeypatch


def app_for(tmp_path, enabled=True, web_dir=None):
    cfg = Config(data_dir=tmp_path, app_login=enabled, web_dir=web_dir)
    return create_app(cfg, inner_transport=httpx.MockTransport(lambda req: httpx.Response(200, json={})))


def login(client, username="alice", password=PASSWORD, next_url="/app/", origin=ORIGIN):
    headers = {"origin": origin} if origin else {}
    return client.post("/login", data={"username": username, "password": password, "next": next_url},
                       headers=headers)


def ws_connect(client, cookie=None):
    headers = {"origin": ORIGIN}
    if cookie:
        headers["cookie"] = f"lexnav_app={cookie}"
    return client.websocket_connect("/rpc", headers=headers)


def gate_for(users=None, secret=SECRET, clock=None):
    users = users if users is not None else {"alice": hash_password(PASSWORD, iterations=ITER)}
    return AppGate(users, secret, True, clock=clock or (lambda: 1_000_000))


# ---------------------------------------------------------------------- passwords
def test_hash_roundtrip_and_wrong_password():
    encoded = hash_password(PASSWORD, iterations=ITER)
    assert encoded.startswith(f"pbkdf2_sha256${ITER}$")
    assert len(encoded.split("$")) == 4
    assert verify_password(PASSWORD, encoded)
    assert not verify_password("falsch", encoded)
    assert encoded != hash_password(PASSWORD, iterations=ITER)  # fresh salt each time


@pytest.mark.parametrize("encoded", [
    "", "pbkdf2_sha256$1000$abc", "md5$1000$AAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "pbkdf2_sha256$x$AAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "pbkdf2_sha256$0$AAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "pbkdf2_sha256$1000$!!!$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", None,
])
def test_malformed_hash_is_rejected(encoded):
    assert verify_password(PASSWORD, encoded) is False


# ---------------------------------------------------------------------- tokens
def test_token_roundtrip():
    g = gate_for()
    assert g.user_for(g.issue("alice")) == "alice"


def test_token_tamper_is_rejected():
    g = gate_for()
    token = g.issue("alice")
    payload, signature = token.split(".")
    flipped = signature[:-1] + ("A" if signature[-1] != "A" else "B")
    assert g.user_for(f"{payload}.{flipped}") is None
    forged = gate._b64e(json.dumps({"u": "alice", "exp": 2**40, "k": "0" * 16}).encode())
    assert g.user_for(f"{forged}.{signature}") is None
    assert g.user_for(token + "x") is None
    assert g.user_for("kaputt") is None
    assert g.user_for(None) is None


def test_token_expires_after_30_days():
    now = [1_000_000]
    g = gate_for(clock=lambda: now[0])
    token = g.issue("alice")
    now[0] += SESSION_SECONDS - 1
    assert g.user_for(token) == "alice"
    now[0] += 1
    assert g.user_for(token) is None


def test_password_change_and_removal_invalidate_session():
    token = gate_for().issue("alice")
    changed = gate_for(users={"alice": hash_password("neu und anders", iterations=ITER)})
    assert changed.user_for(token) is None
    removed = gate_for(users={"bob": hash_password(PASSWORD, iterations=ITER)})
    assert removed.user_for(token) is None


def test_session_from_other_secret_is_rejected():
    token = gate_for().issue("alice")
    assert gate_for(secret="t" * 40).user_for(token) is None


def test_from_env_skips_invalid_entries_and_short_secret(monkeypatch, caplog):
    good = hash_password(PASSWORD, iterations=ITER)
    monkeypatch.setenv("LEXNAV_APP_USERS", f"alice:{good}, bad name:{good}, bob:nope, carol:{good}")
    monkeypatch.setenv("LEXNAV_SESSION_SECRET", SECRET)
    with caplog.at_level(logging.WARNING, logger="ris_core.gate"):
        g = AppGate.from_env(True)
    assert sorted(g.users) == ["alice", "carol"]
    assert g.configured
    assert good not in caplog.text  # the hash is never logged
    monkeypatch.setenv("LEXNAV_SESSION_SECRET", "zu kurz")
    assert not AppGate.from_env(True).configured
    assert not AppGate.from_env(False).configured


def test_safe_next():
    assert safe_next("/app/x") == "/app/x"
    assert safe_next("/app") == "/app"
    assert safe_next("/app?x=1") == "/app?x=1"
    for bad in ["//evil.com", "https://x", "/\\evil.com", "/application", "/", "app/x", "", None,
                "/app/\nx", "/app/x y", "javascript:alert(1)"]:
        assert safe_next(bad) == "/app/", bad


# ---------------------------------------------------------------------- login pages
def test_login_page_503_when_unconfigured(env, tmp_path):
    env.delenv("LEXNAV_APP_USERS")
    with TestClient(app_for(tmp_path), follow_redirects=False) as c:
        r = c.get("/login")
        assert r.status_code == 503
        assert "Die Anmeldung ist auf diesem Server noch nicht eingerichtet." in r.text
        assert r.headers["cache-control"] == "no-store"
        assert "script-src" not in r.headers["content-security-policy"]


def test_login_form_is_german_and_has_hidden_next(env, tmp_path):
    with TestClient(app_for(tmp_path), follow_redirects=False) as c:
        r = c.get("/login?next=/app/suche")
        assert r.status_code == 200
        assert "Bei LexNav anmelden" in r.text
        assert "Benutzername" in r.text and "Passwort" in r.text
        assert 'name="next" value="/app/suche"' in r.text
        assert r.headers["cache-control"] == "no-store"


def test_successful_login_sets_cookie_and_redirects(env, tmp_path):
    with TestClient(app_for(tmp_path), follow_redirects=False) as c:
        r = login(c)
        assert r.status_code == 303
        assert r.headers["location"] == "/app/"
        cookie = r.headers["set-cookie"]
        assert cookie.startswith("lexnav_app=")
        for attribute in ("HttpOnly", "Path=/", "SameSite=lax", f"Max-Age={SESSION_SECONDS}"):
            assert attribute in cookie
        assert "Secure" not in cookie  # LEXNAV_INSECURE_COOKIE=1 in this test only
        assert r.headers["cache-control"] == "no-store"
        # Logged in: the login page sends the browser on to the target.
        again = c.get("/login?next=/app/x")
        assert again.status_code == 303 and again.headers["location"] == "/app/x"


def test_cookie_is_secure_by_default(env, tmp_path):
    env.delenv("LEXNAV_INSECURE_COOKIE")
    with TestClient(app_for(tmp_path), follow_redirects=False) as c:
        assert "Secure" in login(c).headers["set-cookie"]


def test_wrong_password_and_unknown_user_give_401(env, tmp_path):
    with TestClient(app_for(tmp_path), follow_redirects=False) as c:
        for user, password in [("alice", "falsch"), ("niemand", PASSWORD)]:
            r = login(c, username=user, password=password)
            assert r.status_code == 401
            assert "Benutzername oder Passwort ist falsch." in r.text
            assert "set-cookie" not in r.headers


@pytest.mark.parametrize("next_url, expected", [
    ("//evil.com", "/app/"), ("https://x", "/app/"), ("/app/x", "/app/x"), ("/\\evil.com", "/app/"),
])
def test_next_is_sanitized_on_login(env, tmp_path, next_url, expected):
    with TestClient(app_for(tmp_path), follow_redirects=False) as c:
        assert login(c, next_url=next_url).headers["location"] == expected


def test_login_rejects_foreign_origin_and_big_bodies(env, tmp_path):
    with TestClient(app_for(tmp_path), follow_redirects=False) as c:
        assert login(c, origin=None).status_code == 403
        assert login(c, origin="http://evil.example").status_code == 403
        big = c.post("/login", content="username=alice&password=" + "x" * 5000,
                     headers={"origin": ORIGIN, "content-type": "application/x-www-form-urlencoded"})
        assert big.status_code == 413


def test_rate_limit_after_ten_failures(env, tmp_path):
    with TestClient(app_for(tmp_path), follow_redirects=False) as c:
        for _ in range(10):
            assert login(c, password="falsch").status_code == 401
        blocked = login(c)  # even the right password is refused for 15 minutes
        assert blocked.status_code == 429
        assert "Zu viele Fehlversuche" in blocked.text
        assert "set-cookie" not in blocked.headers


def test_logout_clears_cookie_on_get_and_post(env, tmp_path):
    with TestClient(app_for(tmp_path), follow_redirects=False) as c:
        r = c.post("/logout", headers={"origin": ORIGIN})
        assert r.status_code == 303 and r.headers["location"] == "/login"
        assert "Max-Age=0" in r.headers["set-cookie"]
        assert r.headers["cache-control"] == "no-store"
        assert c.post("/logout", headers={"origin": "http://evil.example"}).status_code == 403
        g = c.get("/logout")
        assert g.status_code == 303 and "Max-Age=0" in g.headers["set-cookie"]


# ---------------------------------------------------------------------- websocket and static gate
def test_rpc_closes_with_4401_without_session(env, tmp_path):
    with TestClient(app_for(tmp_path)) as c:
        with pytest.raises(WebSocketDisconnect) as closed:
            with ws_connect(c) as ws:
                ws.receive_text()
        assert closed.value.code == 4401


def test_rpc_works_with_session(env, tmp_path):
    app = app_for(tmp_path)
    token = app.state.gate.issue("alice")
    with TestClient(app) as c:
        with ws_connect(c, cookie=token) as ws:
            ws.send_text(json.dumps({"id": 1, "op": "hello", "data": {}}))
            reply = json.loads(ws.receive_text())
            assert reply["id"] == 1 and "result" in reply


def test_rpc_with_forged_session_is_closed(env, tmp_path):
    with TestClient(app_for(tmp_path)) as c:
        with pytest.raises(WebSocketDisconnect) as closed:
            with ws_connect(c, cookie=gate_for(secret="t" * 40).issue("alice")) as ws:
                ws.receive_text()
        assert closed.value.code == 4401


def test_static_build_redirects_without_session(env, tmp_path):
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<h1>LexNav</h1>")
    (web / "drittlizenzen").write_text("Lizenztexte")
    app = app_for(tmp_path, web_dir=web)
    with TestClient(app, follow_redirects=False) as c:
        r = c.get("/")
        assert r.status_code == 303
        assert r.headers["location"].startswith("/login?")
        assert unquote(r.headers["location"]) == "/login?next=/app/"
        assert "/app/x" in unquote(c.get("/app/x").headers["location"])
        assert c.get("/health").status_code == 200
        assert c.get("/drittlizenzen").status_code == 200
        assert c.get("/login").status_code == 200
        cookie = app.state.gate.issue("alice")
        c.cookies.set("lexnav_app", cookie)
        shell = c.get("/")
        assert shell.status_code == 200 and "LexNav" in shell.text


def test_gate_disabled_leaves_behaviour_unchanged(tmp_path, monkeypatch):
    monkeypatch.delenv("LEXNAV_APP_USERS", raising=False)
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<h1>LexNav</h1>")
    app = app_for(tmp_path, enabled=False, web_dir=web)
    with TestClient(app, follow_redirects=False) as c:
        assert c.get("/").status_code == 200
        assert c.get("/login").status_code == 404
        with ws_connect(c) as ws:
            ws.send_text(json.dumps({"id": 1, "op": "hello", "data": {}}))
            assert "result" in json.loads(ws.receive_text())
