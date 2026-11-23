"""Exercise real WebAuthn verification using locally generated test credentials."""

import hashlib
import json
import os
import sqlite3

import cbor2
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from starlette.testclient import TestClient
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

from ris_core.web import Config, create_app

RP = "preview.example.ts.net"
ORIGIN = f"https://{RP}:8443"
EMAIL = "example@example.test"


class Authenticator:
    def __init__(self, user_id):
        self.user_id = user_id
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.id = os.urandom(32)

    def credential(self, options, *, create, uv=True, origin=ORIGIN, count=0):
        client_data = json.dumps({
            "type": "webauthn.create" if create else "webauthn.get",
            "challenge": options["publicKey"]["challenge"],
            "origin": origin,
        }).encode()
        flags = 1 | (4 if uv else 0) | (64 if create else 0)
        data = hashlib.sha256(RP.encode()).digest() + bytes([flags]) + count.to_bytes(4, "big")
        response = {"clientDataJSON": bytes_to_base64url(client_data)}
        if create:
            key = self.key.public_key().public_numbers()
            cose = {1: 2, 3: -7, -1: 1, -2: key.x.to_bytes(32, "big"), -3: key.y.to_bytes(32, "big")}
            data += bytes(16) + len(self.id).to_bytes(2, "big") + self.id + cbor2.dumps(cose)
            response["attestationObject"] = bytes_to_base64url(cbor2.dumps(
                {"fmt": "none", "authData": data, "attStmt": {}}))
        else:
            signature = self.key.sign(data + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256()))
            response.update(authenticatorData=bytes_to_base64url(data), signature=bytes_to_base64url(signature),
                            userHandle=self.user_id)
        return {"id": bytes_to_base64url(self.id), "rawId": bytes_to_base64url(self.id),
                "type": "public-key", "response": response}


def post(client, path, **data):
    return client.post(f"/account/passkey/{path}", data=data, headers={"origin": ORIGIN})


def complete(client, options, authenticator, **kwargs):
    return post(client, "verify", challenge=options["challenge"],
                credential=json.dumps(authenticator.credential(options, **kwargs)))


def test_passkey_account_lifecycle(tmp_path, monkeypatch):
    app = create_app(Config(data_dir=tmp_path, account_origin=ORIGIN, passkey_rp_id=RP))
    accounts = app.state.accounts
    now = [100 * 86400]
    monkeypatch.setattr(accounts, "clock", lambda: now[0])
    with TestClient(app, base_url=ORIGIN, follow_redirects=False) as client:
        assert client.post("/account/link", data={"email": EMAIL}).status_code == 404
        assert client.get("/account/sign-in").status_code == 404
        assert "script-src 'self'" in client.get("/account").headers["content-security-policy"]
        assert client.get("/account/passkey/browser.js").headers["cache-control"] == "no-store"
        assert client.post("/account/passkey/options", data={"mode": "login"},
                           headers={"origin": f"https://{RP}"}).status_code == 403
        assert post(client, "options", mode="add").status_code == 401
        assert post(client, "options", mode="enroll").status_code == 400

        with sqlite3.connect(tmp_path / "accounts.db") as cli_db:
            def issue(mode, minutes):
                cli_db.execute("PRAGMA foreign_keys = ON")
                # Use a separate DB connection just as the operator CLI does.
                from types import SimpleNamespace
                from ris_core.passkeys import Passkeys
                cli_db.row_factory = sqlite3.Row
                operator = Passkeys(SimpleNamespace(db=cli_db, cfg=accounts.cfg, clock=accounts.clock))
                return operator.issue_link(mode, EMAIL, minutes).split(".")[-1]

            expired = issue("invite", 1)
            now[0] += 60
            assert post(client, "options", mode="enroll", token=expired, consent="yes").status_code == 400
            invitation = issue("invite", 30)
            assert post(client, "options", mode="enroll", token=invitation).status_code == 400

            def enrollment(token):
                return post(client, "options", mode="enroll", token=token, consent="yes").json()

            options = enrollment(invitation)
            assert options["publicKey"]["rp"]["id"] == RP
            user_id = options["publicKey"]["user"]["id"]
            assert len(base64url_to_bytes(user_id)) == 32
            first = Authenticator(user_id)
            assert complete(client, options, first, create=True, uv=False).status_code == 400
            assert complete(client, options, first, create=True).status_code == 400
            assert cli_db.execute("SELECT count(*) FROM accounts").fetchone()[0] == 0

            options = enrollment(invitation)
            racing = enrollment(invitation)
            response = complete(client, options, first, create=True)
            assert response.status_code == 200
            cookie = response.headers["set-cookie"]
            assert all(flag in cookie for flag in ("HttpOnly", "Secure", "SameSite=lax", "Path=/"))
            assert "Domain=" not in cookie
            assert complete(client, racing, Authenticator(user_id), create=True).status_code == 400
            assert post(client, "options", mode="enroll", token=invitation, consent="yes").status_code == 400

            extra = post(client, "options", mode="add").json()
            assert extra["publicKey"]["excludeCredentials"][0]["id"] == bytes_to_base64url(first.id)
            second = Authenticator(user_id)
            assert complete(client, extra, second, create=True).status_code == 200

            idle_30_days = 30 * 86400
            now[0] += idle_30_days - 1
            assert client.get("/account/export").status_code == 200
            # The successful export renews the session for another 30 days.
            now[0] += idle_30_days
            assert client.get("/account/export").status_code == 401
            login = post(client, "options", mode="login").json()
            assert complete(client, login, second, create=False, origin=f"https://{RP}").status_code == 400
            login = post(client, "options", mode="login").json()
            assert complete(client, login, second, create=False, uv=False).status_code == 400
            login = post(client, "options", mode="login").json()
            assert complete(client, login, second, create=False, count=1).status_code == 200
            assert complete(client, login, second, create=False, count=1).status_code == 400

            recovery = issue("recover", 30)
            client.cookies.clear()
            options = enrollment(recovery)
            assert options["publicKey"]["user"]["id"] == user_id
            assert complete(client, options, Authenticator(user_id), create=True).status_code == 200
            assert post(client, "options", mode="enroll", token=recovery).status_code == 400
            assert cli_db.execute("SELECT count(*) FROM accounts").fetchone()[0] == 1
            assert cli_db.execute("SELECT count(*) FROM passkeys").fetchone()[0] == 3
            assert client.get("/account/export").status_code == 200
            assert client.post("/account/delete", data={"confirm": "yes"},
                               headers={"origin": ORIGIN}).status_code == 303
            assert client.get("/account/export").status_code == 401
            assert cli_db.execute("SELECT count(*) FROM passkeys").fetchone()[0] == 0


def test_passkey_rate_limit(tmp_path):
    app = create_app(Config(data_dir=tmp_path, account_origin=ORIGIN, passkey_rp_id=RP))
    with TestClient(app, base_url=ORIGIN) as client:
        for _ in range(60):
            assert post(client, "options", mode="login").status_code == 200
        assert post(client, "verify", challenge="invalid").status_code == 429


@pytest.mark.parametrize(("first", "second"), [
    ("100.64.0.1", "100.64.0.2"),
    ("fd7a:115c:a1e0::1", "fd7a:115c:a1e0::2"),
])
def test_tailnet_passkey_rate_limit_per_device(tmp_path, monkeypatch, first, second):
    monkeypatch.setenv("LEXNAV_TAILSCALE_SERVE", "1")
    monkeypatch.setenv("LEXNAV_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LEXNAV_ACCOUNT_ORIGIN", ORIGIN)
    monkeypatch.setenv("LEXNAV_PASSKEY_RP_ID", RP)
    app = create_app(Config.from_env())
    monkeypatch.setattr(app.state.accounts, "clock", lambda: 100 * 86400)
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 12000)) as client:
        client.headers["x-forwarded-for"] = first
        for _ in range(60):
            assert post(client, "options", mode="login").status_code == 200
        client.headers["forwarded"] = f'for="{second}"'
        client.headers["x-real-ip"] = second
        assert post(client, "verify", challenge="invalid").status_code == 429

        client.headers["x-forwarded-for"] = second
        for _ in range(60):
            assert post(client, "options", mode="login").status_code == 200
        assert post(client, "verify", challenge="invalid").status_code == 429
        client.headers["x-forwarded-for"] = first
        assert post(client, "options", mode="login").status_code == 429
