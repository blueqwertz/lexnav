"""Account endpoints and persistent user data from the real WebSocket resolver."""

import sqlite3

import httpx
import pytest
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from ris_core import userdata
from ris_core.store import Store
from ris_core.accounts import COOKIE, IDLE_LIFETIME, LINK_LIFETIME, PRIVACY, TERMS
from ris_core.web import Config, create_app
from test_web import Rpc

ORIGIN = "https://lexnav.test"
HEADERS = {"origin": ORIGIN}
CONSENT = f"{TERMS}/{PRIVACY}"


@pytest.fixture
def setup(tmp_path, monkeypatch):
    cfg = Config(data_dir=tmp_path, account_origin=ORIGIN, smtp_host="local", host_rate=0, proxy_hops=1)
    app = create_app(cfg, inner_transport=httpx.MockTransport(lambda _: httpx.Response(200, json={})))
    accounts = app.state.accounts
    clock = [100 * 86400]
    mail = []
    monkeypatch.setattr(accounts, "clock", lambda: clock[0])
    monkeypatch.setattr(accounts, "send_mail", lambda email, token: mail.append((email, token)))
    with TestClient(app, base_url=ORIGIN, follow_redirects=False) as client:
        yield client, clock, mail


def link(client, mail, email):
    assert client.post("/account/link", data={"email": email}, headers=HEADERS).status_code == 200
    assert mail[-1][0] == email
    return mail[-1][1]


def confirm(client, token, consent=CONSENT):
    return client.post("/account/sign-in", data={"token": token, "consent": consent}, headers=HEADERS)


def socket(client, cookie=None):
    headers = dict(HEADERS)
    if cookie is None:
        cookie = client.cookies.get(COOKIE)
    if cookie is not None:
        headers["cookie"] = f"{COOKIE}={cookie}"
    return client.websocket_connect("/rpc", headers=headers)


def test_mail_link_consent_cookie_logout_and_expiry(setup, tmp_path):
    client, clock, mail = setup
    email = "one@example.test"
    token = link(client, mail, email)
    response = client.get("/account/sign-in", params={"token": token})
    assert response.status_code == 200 and 'name="consent"' in response.text
    assert COOKIE not in client.cookies
    assert confirm(client, token, "").status_code == 200
    assert COOKIE not in client.cookies
    assert client.post("/account/sign-in", data={"token": token, "consent": CONSENT}).status_code == 403

    response = confirm(client, token)
    assert response.status_code == 303
    cookie = response.headers["set-cookie"]
    assert all(flag in cookie for flag in ("HttpOnly", "Secure", "SameSite=lax", "Path=/"))
    assert confirm(client, token).status_code == 400
    with sqlite3.connect(tmp_path / "accounts.db") as db:
        assert db.execute("SELECT email, terms, privacy, consent FROM accounts").fetchone() == (
            email, TERMS, PRIVACY, clock[0])
        assert db.execute("SELECT token FROM sessions").fetchone()[0] != client.cookies[COOKIE]

    with socket(client) as ws:
        clock[0] += IDLE_LIFETIME - 1
        assert Rpc(ws).call("projects")["result"]
        clock[0] += IDLE_LIFETIME - 1
        assert Rpc(ws).call("hello")["result"]["account"] is True
        clock[0] += 1
        with pytest.raises(WebSocketDisconnect):
            Rpc(ws).call("hello")
    assert client.get("/account/export").status_code == 401

    token = link(client, mail, email)
    clock[0] += LINK_LIFETIME
    assert confirm(client, token).status_code == 400
    token = link(client, mail, email)
    assert confirm(client, token, "").status_code == 303
    stale = client.cookies[COOKIE]
    with socket(client) as ws:
        assert client.post("/account/logout", content="", headers={
            **HEADERS, "content-type": "application/x-www-form-urlencoded"}).status_code == 303
        with pytest.raises(WebSocketDisconnect):
            ws.receive_text()
    with socket(client, stale) as ws:
        assert Rpc(ws).call("hello")["result"]["account"] is False


def test_two_real_accounts_export_and_delete(setup, tmp_path):
    client, _, mail = setup
    email_a = "a@example.test"
    assert confirm(client, link(client, mail, email_a)).status_code == 303
    cookie_a = client.cookies[COOKIE]
    client.cookies.clear()
    assert confirm(client, link(client, mail, "b@example.test")).status_code == 303
    cookie_b = client.cookies[COOKIE]
    with socket(client, cookie_a) as wa, socket(client, cookie_b) as wb:
        assert Rpc(wa).call("projects", op="new", name="Akte A")["result"]
        assert Rpc(wb).call("projects", op="new", name="Akte B")["result"]
        for cookie, name in ((cookie_a, "Akte A"), (cookie_b, "Akte B")):
            data = client.get("/account/export", headers={"cookie": f"{COOKIE}={cookie}"}).json()
            assert data["format"] == "lexnav-userdata"
            assert [r["name"] for r in data["projects"]] == [name]
            desktop = Store(":memory:")
            try:
                userdata.import_(desktop, data)
                assert [r["name"] for r in userdata.export(desktop)["projects"]] == [name]
            finally:
                desktop.db.close()
        client.cookies.clear()
        client.cookies.set(COOKIE, cookie_a, domain="lexnav.test")
        outstanding = link(client, mail, email_a)
        assert client.post("/account/delete", data={"confirm": "yes"}, headers=HEADERS).status_code == 303
        with pytest.raises(WebSocketDisconnect):
            wa.receive_text()
        assert Rpc(wb).call("projects")["result"]["projects"][0]["name"] == "Akte B"
        assert confirm(client, outstanding).status_code == 400
    with sqlite3.connect(tmp_path / "accounts.db") as db:
        assert db.execute("SELECT email FROM accounts").fetchall() == [("b@example.test",)]
        assert db.execute("SELECT COUNT(*) FROM sessions").fetchone() == (1,)
    assert len(list((tmp_path / "users").glob("*.db"))) == 1


def test_mail_requests_are_limited_per_ip_and_address(setup):
    client, clock, mail = setup
    for i in range(7):
        address = f"user{i}@example.test"
        assert client.post("/account/link", data={"email": address}, headers=HEADERS).status_code == 200
    assert len(mail) == 5
    assert client.post("/account/link", data={"email": "x@example.test"},
                       headers={"origin": "https://another.test"}).status_code == 403

    clock[0] += 3600
    for i in range(1, 8):
        assert client.post("/account/link", data={"email": "one@example.test"},
                           headers={**HEADERS, "x-forwarded-for": f"192.0.2.{i}"}).status_code == 200
    assert len(mail) == 10
