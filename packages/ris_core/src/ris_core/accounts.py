"""Local account storage and same-origin web forms for passwordless sign-in."""

from __future__ import annotations

import asyncio
import hashlib
import html
import logging
import re
import secrets
import smtplib
import sqlite3
import ssl
import time
from collections import defaultdict
from dataclasses import dataclass
from email.message import EmailMessage
from urllib.parse import parse_qs, urlsplit

from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse
from starlette.routing import Route

from . import userdata
from .bridge import VERSION
from .store import Store

COOKIE = "__Host-lexnav_session"
LINK_LIFETIME = 15 * 60
IDLE_LIFETIME = 30 * 86400
TERMS = "web-local-1"
PRIVACY = "web-local-1"
EMAIL = re.compile(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def page(title, content, status=200, *, scripting=False):
    scripts = "script-src 'self'; connect-src 'self'; " if scripting else ""
    return HTMLResponse(
        f'<!doctype html><html lang="de"><meta charset="utf-8">'
        f'<meta name="viewport" content="width=device-width, initial-scale=1">'
        f'<title>{title} · LexNav</title><main><h1>{title}</h1>{content}'
        '<p><a href="/">Zur LexNav-App</a></p></main></html>',
        status,
        # A native same-origin form needs a non-opaque Origin on POST.
        headers={"Cache-Control": "no-store", "Referrer-Policy": "strict-origin",
                 "Content-Security-Policy":
                 f"default-src 'none'; {scripts}form-action 'self'; base-uri 'none'; frame-ancestors 'none'"},
    )


@dataclass(eq=False)
class Connection:
    session: str
    revoked: asyncio.Event
    closed: asyncio.Event


class Accounts:
    def __init__(self, cfg, ip, clock=time.time):
        self.cfg, self.ip, self.clock = cfg, ip, clock
        origin = urlsplit(cfg.account_origin)
        loopback = origin.hostname in {"localhost", "127.0.0.1", "::1"}
        if (not origin.hostname or origin.username is not None or origin.path or origin.query
                or origin.fragment or (origin.scheme != "https" and
                                       (origin.scheme != "http" or not loopback))):
            raise ValueError("LEXNAV_ACCOUNT_ORIGIN muss ein HTTPS-Origin oder lokaler HTTP-Origin sein")
        self.passkeys = None
        if cfg.passkey_rp_id:
            if origin.hostname != cfg.passkey_rp_id or cfg.smtp_host:
                raise ValueError("Passkey-Modus erfordert RP-ID gleich Origin-Host und deaktiviertes SMTP")
            from .passkeys import Passkeys

            self.passkeys = Passkeys(self)
        self.sockets: dict[str, set[Connection]] = defaultdict(set)
        self.hour = -1
        self.attempts = {}
        self.salt = ""

    def open(self, *, finish_deletions=True):
        self.cfg.data_dir.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(self.cfg.data_dir / "accounts.db")
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            PRAGMA foreign_keys = ON;
            PRAGMA secure_delete = ON;
            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, created INTEGER NOT NULL,
                terms TEXT NOT NULL, privacy TEXT NOT NULL, consent INTEGER NOT NULL,
                deleting INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS links (
                token TEXT PRIMARY KEY, email TEXT NOT NULL, expires INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id)
                    ON DELETE CASCADE, used INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS error_report_preferences (
                account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
                preference TEXT NOT NULL CHECK(preference IN ('on', 'off'))
            );
        """)
        if self.passkeys:
            self.passkeys.open()
        if finish_deletions:
            for row in self.db.execute("SELECT id FROM accounts WHERE deleting = 1").fetchall():
                self.finish_deletion(row["id"])

    def routes(self):
        routes = [
            Route("/account", self.home),
            Route("/account/logout", self.logout, methods=["POST"]),
            Route("/account/export", self.export),
            Route("/account/delete", self.delete, methods=["POST"]),
        ]
        if self.cfg.error_reports:
            routes.append(Route("/account/error-reports", self.error_report_setting,
                                methods=["GET", "POST"]))

        if self.passkeys:
            return routes + self.passkeys.routes()
        return routes + [
            Route("/account/link", self.request_link, methods=["POST"]),
            Route("/account/sign-in", self.sign_in, methods=["GET", "POST"]),
        ]

    async def form(self, request, max_bytes=4096):
        if (request.headers.get("origin") != self.cfg.account_origin
                or request.headers.get("content-type", "").split(";")[0] !=
                "application/x-www-form-urlencoded"):
            return None
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > max_bytes:
                return None
            body.extend(chunk)
        try:
            return {k: v[0] for k, v in parse_qs(body.decode(), max_num_fields=8).items()}
        except ValueError:
            return None

    def session_key(self, conn):
        token = conn.cookies.get(COOKIE, "")
        return digest(token) if TOKEN.fullmatch(token) else None

    def resolve(self, conn, touch=True):
        key = self.session_key(conn)
        if key is None:
            return None
        now = int(self.clock())
        row = self.db.execute("""
            SELECT sessions.account, sessions.used FROM sessions
            JOIN accounts ON accounts.id = sessions.account
            WHERE token = ? AND accounts.deleting = 0
        """, (key,)).fetchone()
        if row is None or row["used"] <= now - IDLE_LIFETIME:
            return None
        if touch and row["used"] != now:
            with self.db:
                self.db.execute("UPDATE sessions SET used = ? WHERE token = ?", (now, key))
        return row["account"]

    async def home(self, request):
        if account := self.resolve(request):
            row = self.db.execute("SELECT email FROM accounts WHERE id = ?", (account,)).fetchone()
            passkey_link = '<p><a href="/account/passkey/add">Weiteren Passkey hinzufügen</a></p>' if self.passkeys else ""
            reporting = self.error_report_form(account) if self.cfg.error_reports else ""
            return page("LexNav-Konto", f'<p>{html.escape(row["email"])}</p>{passkey_link}'
                        '<p><a href="/account/export">Nutzerdaten als JSON exportieren</a></p>'
                        f'{reporting}'
                        '<form method="post" action="/account/logout"><button>Abmelden</button></form>'
                        '<form method="post" action="/account/delete"><p><label>'
                        '<input type="checkbox" name="confirm" value="yes" required> '
                        'Ich möchte mein Konto und meine gespeicherten Daten endgültig löschen.'
                        '</label></p><button>Konto löschen</button></form>')
        if self.passkeys:
            return self.passkeys.screen("login")
        return page("Anmelden", '<form method="post" action="/account/link"><label>E-Mail '
                    '<input type="email" name="email" required maxlength="254" autocomplete="email">'
                    '</label> <button>Anmeldelink senden</button></form>')

    def error_report_preference(self, account):
        row = self.db.execute("SELECT preference FROM error_report_preferences WHERE account = ?",
                              (account,)).fetchone()
        return row["preference"] if row else "undecided"

    def error_report_form(self, account):
        enabled = self.error_report_preference(account) == "on"
        status = "Eingeschaltet" if enabled else "Ausgeschaltet"
        value = "off" if enabled else "on"
        label = "Fehlerberichte ausschalten" if enabled else "Fehlerberichte einschalten"
        return (
            '<section><h2>Freiwillige Fehlerberichte</h2>'
            '<p>Hilf uns, technische Fehler in der privaten Vorschau zu erkennen. Berichte enthalten '
            'feste Fehlercodes, die Komponente und die Serverversion. Suchbegriffe, Dokumentinhalte '
            'und Angaben zu deinem Konto werden weggelassen.</p>'
            f'<p>Für dieses Konto: {status}.</p>'
            '<form method="post" action="/account/error-reports">'
            f'<button name="preference" value="{value}">{label}</button></form></section>'
        )

    async def error_report_setting(self, request):
        if request.method == "POST":
            form = await self.form(request, max_bytes=32)
            if form is None:
                return page("Ungültige Anfrage", "", 403)
            if set(form) != {"preference"} or form["preference"] not in {"on", "off"}:
                return page("Ungültige Einstellung", "", 400)
        account = self.resolve(request, touch=False)
        if account is None:
            return JSONResponse({"preference": "off"}, status_code=401)
        if request.method == "POST":
            with self.db:
                self.db.execute("""
                    INSERT INTO error_report_preferences (account, preference) VALUES (?, ?)
                    ON CONFLICT (account) DO UPDATE SET preference = excluded.preference
                """, (account, form["preference"]))
            if request.headers.get("accept") != "application/json":
                return RedirectResponse("/account", 303)
        return JSONResponse({"preference": self.error_report_preference(account)})

    def allow_attempt(self, ip, email, *, limit=5, namespace="mail"):
        hour = int(self.clock() // 3600)
        if hour != self.hour:
            self.hour, self.attempts, self.salt = hour, {}, secrets.token_hex(16)
        ip_key = digest(self.salt + namespace + ":ip:" + ip)
        email_key = digest(self.salt + namespace + ":email:" + email)
        if self.attempts.get(ip_key, 0) >= limit:
            return False
        self.attempts[ip_key] = self.attempts.get(ip_key, 0) + 1
        if self.attempts.get(email_key, 0) >= limit:
            return False
        self.attempts[email_key] = self.attempts.get(email_key, 0) + 1
        return True

    def send_mail(self, email, token):
        message = EmailMessage()
        message["From"] = self.cfg.mail_from
        message["To"] = email
        message["Subject"] = "Dein LexNav-Anmeldelink"
        message.set_content(f"{self.cfg.account_origin}/account/sign-in?token={token}\n\n"
                            "Der Link ist 15 Minuten gültig und einmal verwendbar.")
        with smtplib.SMTP(self.cfg.smtp_host, self.cfg.smtp_port, timeout=10) as smtp:
            if self.cfg.smtp_starttls:
                smtp.starttls(context=ssl.create_default_context())
            smtp.send_message(message)

    async def request_link(self, request):
        form = await self.form(request)
        if form is None:
            return page("Ungültige Anfrage", "", 403)
        email = form.get("email", "").strip().lower()
        if len(email) > 254 or not EMAIL.fullmatch(email):
            return page("Ungültige E-Mail-Adresse", '<a href="/account">Erneut versuchen</a>', 400)
        if self.allow_attempt(self.ip(request), email):
            if not self.cfg.smtp_host:
                return page("Mail-Versand ist nicht eingerichtet", "", 503)
            token = secrets.token_urlsafe(32)
            now = int(self.clock())
            with self.db:
                self.db.execute("DELETE FROM links WHERE expires <= ?", (now,))
                self.db.execute("DELETE FROM sessions WHERE used <= ?", (now - IDLE_LIFETIME,))
                self.db.execute("INSERT INTO links VALUES (?, ?, ?)", (digest(token), email, now + LINK_LIFETIME))
            try:
                await asyncio.to_thread(self.send_mail, email, token)
            except (OSError, smtplib.SMTPException):
                with self.db:
                    self.db.execute("DELETE FROM links WHERE token = ?", (digest(token),))
                logging.getLogger(__name__).warning("Anmeldelink konnte nicht zugestellt werden")
                return page("Mail-Versand vorübergehend nicht verfügbar", "", 503)
        return page("Anmeldelink angefordert", "<p>Falls du keinen Link bekommst, versuche es später erneut.</p>")

    async def sign_in(self, request):
        if request.method == "GET":
            values = request.query_params
        else:
            values = await self.form(request)
            if values is None:
                return page("Ungültige Anfrage", "", 403)
        token = values.get("token", "")
        now = int(self.clock())
        link = (self.db.execute("SELECT email FROM links WHERE token = ? AND expires > ?",
                                (digest(token), now)).fetchone() if TOKEN.fullmatch(token) else None)
        if link is None:
            return page("Anmeldelink ungültig oder abgelaufen", '<a href="/account">Neuen Link anfordern</a>', 400)
        email = link["email"]
        account = self.db.execute("SELECT * FROM accounts WHERE email = ?", (email,)).fetchone()
        if account is not None and account["deleting"]:
            return page("Kontolöschung läuft", "", 409)
        needs_consent = account is None or (account["terms"], account["privacy"]) != (TERMS, PRIVACY)
        if request.method == "GET" or (needs_consent and values.get("consent") != f"{TERMS}/{PRIVACY}"):
            consent = (
                '<h2>Nutzungsbedingungen für den lokalen Test</h2>'
                '<p>LexNav dient der Recherche. Für zitierte Texte gelten die amtlichen Fassungen.</p>'
                '<h2>Datenschutz für den lokalen Test</h2>'
                '<p>LexNav speichert deine E-Mail-Adresse, den Zustimmungsnachweis und deine Nutzerdaten. '
                'Der Mail-Empfänger erhält Adresse und Anmeldelink. '
                'Der notwendige Sitzungscookie läuft nach 30 Tagen Inaktivität ab. '
                'Suchanfragen gehen zur Verarbeitung an die Rechtsquellen. '
                'Nutzerdaten kannst du im Konto exportieren und das Konto löschen.</p>'
                f'<p><label><input type="checkbox" name="consent" value="{TERMS}/{PRIVACY}" required> '
                'Ich stimme den lokalen Nutzungsbedingungen und Datenschutzbestimmungen zu.</label></p>'
                if needs_consent else ""
            )
            return page("Anmeldung bestätigen", '<form method="post" action="/account/sign-in">'
                        f'<input type="hidden" name="token" value="{token}">{consent}'
                        '<button>Anmelden</button></form>')

        account_id = account["id"] if account else secrets.token_hex(16)
        with self.db:
            if account is None:
                self.db.execute("INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?, 0)",
                                (account_id, email, now, TERMS, PRIVACY, now))
            elif needs_consent:
                self.db.execute("UPDATE accounts SET terms = ?, privacy = ?, consent = ? WHERE id = ?",
                                (TERMS, PRIVACY, now, account_id))
            self.db.execute("DELETE FROM links WHERE token = ?", (digest(token),))
            session, old_key = self.create_session(request, account_id, now)
        return self.session_response(session, old_key, RedirectResponse("/", 303))

    def create_session(self, request, account, now):
        session = secrets.token_urlsafe(32)
        old_key = self.session_key(request)
        self.db.execute("DELETE FROM sessions WHERE token = ? OR used <= ?", (old_key, now - IDLE_LIFETIME))
        self.db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (digest(session), account, now))
        return session, old_key

    def session_response(self, session, old_key, response):
        self.revoke_session(old_key)
        response.headers["Cache-Control"] = "no-store"
        response.set_cookie(COOKIE, session, secure=True, httponly=True, samesite="lax")
        return response

    async def logout(self, request):
        if await self.form(request) is None:
            return page("Ungültige Anfrage", "", 403)
        key = self.session_key(request)
        with self.db:
            self.db.execute("DELETE FROM sessions WHERE token = ?", (key,))
        self.revoke_session(key)
        return self.signed_out()

    def revoke_session(self, key):
        if key is not None:
            for connections in self.sockets.values():
                for connection in connections:
                    if connection.session == key:
                        connection.revoked.set()

    def signed_out(self):
        response = RedirectResponse("/", 303, headers={"Cache-Control": "no-store"})
        response.delete_cookie(COOKIE, secure=True, httponly=True, samesite="lax")
        return response

    async def export(self, request):
        account = self.resolve(request)
        if account is None:
            return page("Anmeldung erforderlich", '<a href="/account">Anmelden</a>', 401)
        store = Store(self.user_path(account), shared=self.cfg.data_dir / "cache.db")
        try:
            data = userdata.export(store, VERSION)
        finally:
            store.db.close()
        return JSONResponse(data, headers={"Cache-Control": "no-store",
                                          "Content-Disposition": 'attachment; filename="lexnav-nutzerdaten.json"'})

    def user_path(self, account):
        return self.cfg.data_dir / "users" / f"{account}.db"

    def finish_deletion(self, account):
        path = self.user_path(account)
        for suffix in ("", "-wal", "-shm", "-journal"):
            path.with_name(path.name + suffix).unlink(missing_ok=True)
        with self.db:
            self.db.execute("DELETE FROM accounts WHERE id = ?", (account,))

    async def delete(self, request):
        form = await self.form(request)
        if form is None or form.get("confirm") != "yes":
            return page("Bestätigung erforderlich", '<a href="/account">Zum Konto</a>', 403)
        account = self.resolve(request, touch=False)
        if account is None:
            return page("Anmeldung erforderlich", '<a href="/account">Anmelden</a>', 401)
        with self.db:
            self.db.execute("UPDATE accounts SET deleting = 1 WHERE id = ?", (account,))
            self.db.execute("DELETE FROM links WHERE email = (SELECT email FROM accounts WHERE id = ?)",
                            (account,))
            if self.passkeys:
                self.db.execute("DELETE FROM passkey_links WHERE email = (SELECT email FROM accounts WHERE id = ?)",
                                (account,))
            self.db.execute("DELETE FROM sessions WHERE account = ?", (account,))
        sockets = list(self.sockets.get(account, {}))
        for connection in sockets:
            connection.revoked.set()
        await asyncio.gather(*(connection.closed.wait() for connection in sockets))
        self.finish_deletion(account)
        return self.signed_out()
