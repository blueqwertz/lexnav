"""Invitation-only WebAuthn ceremonies for the same-origin account pages."""

from __future__ import annotations

import argparse
import json
import secrets
import sqlite3
from pathlib import Path

from starlette.responses import JSONResponse, Response
from starlette.routing import Route
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import parse_authentication_credential_json
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from .accounts import EMAIL, PRIVACY, TERMS, TOKEN, Accounts, digest, page

CEREMONY_SECONDS = 300
UV = UserVerificationRequirement.REQUIRED


class Passkeys:
    def __init__(self, accounts):
        self.accounts = accounts
        self.rp_id = accounts.cfg.passkey_rp_id
        self.origin = accounts.cfg.account_origin

    @property
    def db(self):
        return self.accounts.db

    def open(self):
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS passkeys (
                id BLOB PRIMARY KEY NOT NULL,
                account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                public_key BLOB NOT NULL,
                sign_count INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS passkeys_account ON passkeys(account);
            CREATE TABLE IF NOT EXISTS passkey_links (
                token TEXT PRIMARY KEY, email TEXT NOT NULL, user_id TEXT NOT NULL,
                recovery_account TEXT REFERENCES accounts(id) ON DELETE CASCADE,
                expires INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS passkey_ceremonies (
                challenge BLOB PRIMARY KEY NOT NULL, mode TEXT NOT NULL,
                link TEXT REFERENCES passkey_links(token) ON DELETE CASCADE,
                session TEXT REFERENCES sessions(token) ON DELETE CASCADE,
                expires INTEGER NOT NULL
            );
        """)

    def routes(self):
        return [
            Route("/account/passkey/enroll", self.enroll),
            Route("/account/passkey/add", self.add),
            Route("/account/passkey/browser.js", self.script),
            Route("/account/passkey/options", self.options, methods=["POST"]),
            Route("/account/passkey/verify", self.verify, methods=["POST"]),
        ]

    def screen(self, mode):
        title = {"login": "Mit Passkey anmelden", "enroll": "Passkey einrichten",
                 "add": "Weiteren Passkey hinzufügen"}[mode]
        consent = (
            '<section id="consent-info" hidden><h2>Nutzungsbedingungen und Datenschutz</h2>'
            '<p>LexNav dient der Recherche. Für zitierte Texte gelten die amtlichen Fassungen. '
            'LexNav speichert deine E-Mail-Adresse, den öffentlichen Passkey, den Zustimmungsnachweis '
            'und deine Nutzerdaten. Der Sitzungscookie läuft nach 30 Tagen Inaktivität ab. '
            'Suchanfragen gehen zur Verarbeitung an die Rechtsquellen. '
            'Nutzerdaten kannst du im Konto exportieren und das Konto löschen.</p>'
            '<p><label><input type="checkbox" id="consent"> '
            'Ich stimme den lokalen Nutzungsbedingungen und Datenschutzbestimmungen zu.</label></p>'
            '</section>' if mode == "enroll" else ""
        )
        return page(title, f'{consent}<button id="passkey" type="button" data-mode="{mode}">{title}</button>'
                    '<p id="status" role="status"></p><noscript>Passkeys benötigen JavaScript.</noscript>'
                    '<script type="module" src="/account/passkey/browser.js"></script>', scripting=True)

    async def enroll(self, request):
        return self.screen("enroll")

    async def add(self, request):
        if self.accounts.resolve(request) is None:
            return page("Anmeldung erforderlich", '<a href="/account">Anmelden</a>', 401)
        return self.screen("add")

    async def script(self, request):
        return Response(Path(__file__).with_name("passkeys.js").read_text(), media_type="text/javascript")

    def active_link(self, key, now):
        return self.db.execute("SELECT * FROM passkey_links WHERE token = ? AND expires > ?",
                               (key, now)).fetchone()

    def eligible_link(self, link):
        account = self.db.execute("SELECT id, deleting FROM accounts WHERE email = ?",
                                  (link["email"],)).fetchone()
        if link["recovery_account"] is None:
            return account is None
        return account is not None and not account["deleting"] and account["id"] == link["recovery_account"]

    def issue_link(self, mode, email, minutes):
        now = int(self.accounts.clock())
        token = secrets.token_urlsafe(32)
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            self.db.execute("DELETE FROM passkey_links WHERE expires <= ?", (now,))
            account = self.db.execute("SELECT id, deleting FROM accounts WHERE email = ?",
                                      (email,)).fetchone()
            if mode == "invite" and account is not None:
                raise ValueError("Konto existiert bereits. Verwende recover.")
            if mode == "recover" and (account is None or account["deleting"]):
                raise ValueError("Aktives Konto fehlt.")
            account_id = account["id"] if account else None
            self.db.execute("INSERT INTO passkey_links VALUES (?, ?, ?, ?, ?)",
                            (digest(token), email, account_id or secrets.token_hex(16),
                             account_id, now + minutes * 60))
        # The fragment stays in the browser and is never sent in the navigation URL.
        kind = "recover" if mode == "recover" else "invite"
        return f"{self.origin}/account/passkey/enroll#{kind}.{token}"

    async def guarded_form(self, request):
        form = await self.accounts.form(request, max_bytes=32768)
        if form is None:
            return self.error("Ungültige Anfrage.", 403)
        ip = self.accounts.ip(request)
        if not self.accounts.allow_attempt(ip, ip, limit=60, namespace="passkey"):
            return self.error("Zu viele Passkey-Anfragen. Bitte versuche es später erneut.", 429)
        return form

    @staticmethod
    def error(message="Passkey-Vorgang ungültig oder abgelaufen.", status=400):
        return JSONResponse({"error": message}, status_code=status)

    async def options(self, request):
        form = await self.guarded_form(request)
        if isinstance(form, Response):
            return form
        now = int(self.accounts.clock())
        mode = form.get("mode")
        challenge = secrets.token_urlsafe(32)
        session = link_key = None
        account = email = None
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            self.db.execute("DELETE FROM passkey_ceremonies WHERE expires <= ?", (now,))
            self.db.execute("DELETE FROM passkey_links WHERE expires <= ?", (now,))
            if mode == "enroll":
                token = form.get("token", "")
                link_key = digest(token) if TOKEN.fullmatch(token) else None
                link = self.active_link(link_key, now)
                if link is None or not self.eligible_link(link):
                    return self.error("Link ungültig, abgelaufen oder bereits verwendet.")
                account, email = link["user_id"], link["email"]
                if link["recovery_account"] is None and form.get("consent") != "yes":
                    return self.error("Bitte bestätige Nutzungsbedingungen und Datenschutz.")
            elif mode == "add":
                account = self.accounts.resolve(request, touch=False)
                if account is None:
                    return self.error("Anmeldung erforderlich.", 401)
                session = self.accounts.session_key(request)
                email = self.db.execute("SELECT email FROM accounts WHERE id = ?", (account,)).fetchone()["email"]
            elif mode != "login":
                return self.error()

            if mode == "login":
                options = generate_authentication_options(
                    rp_id=self.rp_id, challenge=challenge.encode(),
                    timeout=CEREMONY_SECONDS * 1000, user_verification=UV)
            else:
                credentials = self.db.execute("SELECT id FROM passkeys WHERE account = ?", (account,))
                options = generate_registration_options(
                    rp_id=self.rp_id, rp_name="LexNav", user_id=account.encode(),
                    user_name=email, challenge=challenge.encode(), timeout=CEREMONY_SECONDS * 1000,
                    exclude_credentials=[PublicKeyCredentialDescriptor(id=row["id"]) for row in credentials],
                    authenticator_selection=AuthenticatorSelectionCriteria(
                        resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UV))
            self.db.execute("INSERT INTO passkey_ceremonies VALUES (?, ?, ?, ?, ?)",
                            (digest(challenge), mode, link_key, session, now + CEREMONY_SECONDS))
        return JSONResponse({"challenge": challenge, "publicKey": json.loads(options_to_json(options))})

    def register(self, ceremony, request, verification, now):
        if ceremony["mode"] == "add":
            account = self.accounts.resolve(request, touch=False)
            if account is None or self.accounts.session_key(request) != ceremony["session"]:
                raise ValueError("Expired or different session")
        else:
            link = self.active_link(ceremony["link"], now)
            if link is None or not self.eligible_link(link):
                raise ValueError("Unavailable link")
            account = link["user_id"]
            if link["recovery_account"] is None:
                self.db.execute("INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?, 0)",
                                (account, link["email"], now, TERMS, PRIVACY, now))
                self.db.execute("DELETE FROM passkey_links WHERE email = ? AND recovery_account IS NULL",
                                (link["email"],))
            else:
                self.db.execute("DELETE FROM passkey_links WHERE token = ?", (link["token"],))
        self.db.execute("INSERT INTO passkeys VALUES (?, ?, ?, ?)",
                        (verification.credential_id, account, verification.credential_public_key,
                         verification.sign_count))
        return account

    def authenticate(self, credential, expected):
        assertion = parse_authentication_credential_json(credential)
        row = self.db.execute("""
            SELECT passkeys.* FROM passkeys JOIN accounts ON accounts.id = passkeys.account
            WHERE passkeys.id = ? AND accounts.deleting = 0
        """, (assertion.raw_id,)).fetchone()
        if row is None or assertion.response.user_handle != row["account"].encode():
            raise ValueError("Unknown credential or user")
        verified = verify_authentication_response(
            credential=assertion, credential_public_key=row["public_key"],
            credential_current_sign_count=row["sign_count"], **expected)
        self.db.execute("UPDATE passkeys SET sign_count = ? WHERE id = ?",
                        (verified.new_sign_count, verified.credential_id))
        return row["account"]

    async def verify(self, request):
        form = await self.guarded_form(request)
        if isinstance(form, Response):
            return form
        challenge = form.get("challenge", "")
        if not TOKEN.fullmatch(challenge):
            return self.error()
        now = int(self.accounts.clock())
        with self.db:
            ceremony = self.db.execute("""
                DELETE FROM passkey_ceremonies WHERE challenge = ? AND expires > ? RETURNING *
            """, (digest(challenge), now)).fetchone()
        if ceremony is None:
            return self.error()
        expected = dict(expected_challenge=challenge.encode(), expected_rp_id=self.rp_id,
                        expected_origin=self.origin, require_user_verification=True)
        try:
            credential = json.loads(form.get("credential", ""))
            with self.db:
                self.db.execute("BEGIN IMMEDIATE")
                if ceremony["mode"] == "login":
                    account = self.authenticate(credential, expected)
                else:
                    verified = verify_registration_response(credential=credential, **expected)
                    account = self.register(ceremony, request, verified, now)
                if ceremony["mode"] != "add":
                    session, old_key = self.accounts.create_session(request, account, now)
        except (WebAuthnException, ValueError, TypeError, sqlite3.IntegrityError):
            return self.error()
        if ceremony["mode"] == "add":
            return JSONResponse({"redirect": "/account"})
        return self.accounts.session_response(session, old_key, JSONResponse({"redirect": "/"}))


def main():
    from .web import Config

    parser = argparse.ArgumentParser(description="LexNav-Passkey-Links erstellen")
    parser.add_argument("mode", choices=["invite", "recover"])
    parser.add_argument("email")
    parser.add_argument("--minutes", type=int, default=30, choices=range(1, 1441), metavar="1–1440")
    args = parser.parse_args()
    email = args.email.strip().lower()
    if len(email) > 254 or not EMAIL.fullmatch(email):
        parser.error("Ungültige E-Mail-Adresse")
    cfg = Config.from_env()
    if not cfg.passkey_rp_id or not cfg.account_origin:
        parser.error("Passkey-RP-ID und Konto-Origin müssen eingerichtet sein")
    accounts = Accounts(cfg, None)
    accounts.open(finish_deletions=False)
    try:
        print(accounts.passkeys.issue_link(args.mode, email, args.minutes))
    except ValueError as exc:
        parser.error(str(exc))
    finally:
        accounts.db.close()


if __name__ == "__main__":
    main()
