"""App login: a stateless gate in front of the web build (no database, serverless friendly).

Users and the session secret come from the environment (``LEXNAV_APP_USERS``, ``LEXNAV_SESSION_SECRET``).
A session is a signed token in the ``lexnav_app`` cookie, so every instance that knows the secret accepts
it. The token carries a fingerprint of the user's password hash: changing a password invalidates that
user's sessions. Independent from the magic-link accounts (accounts.py) and passkeys (passkeys.py).

Password hashes: ``pbkdf2_sha256$<iterations>$<salt b64url>$<hash b64url>``.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import html
import json
import logging
import os
import re
import secrets
import time
from collections import defaultdict
from functools import lru_cache
from urllib.parse import parse_qs, urlencode, urlsplit

from starlette.requests import HTTPConnection, Request
from starlette.responses import RedirectResponse, Response
from starlette.routing import Route

from .accounts import page

log = logging.getLogger("ris_core.gate")

COOKIE = "lexnav_app"
SESSION_SECONDS = 30 * 86400
ALGORITHM = "pbkdf2_sha256"
DEFAULT_ITERATIONS = 600_000
MAX_ITERATIONS = 10_000_000
SALT_BYTES = 16
MIN_SECRET = 32
USERNAME = re.compile(r"[A-Za-z0-9._@-]{1,64}")
MAX_FORM = 4096
MAX_NEXT = 2048
LOGIN_FAILURES = 10
LOGIN_WINDOW = 15 * 60
DEFAULT_NEXT = "/app/"
TITLE = "Bei LexNav anmelden"
MSG_NOT_CONFIGURED = "Die Anmeldung ist auf diesem Server noch nicht eingerichtet."
MSG_WRONG = "Benutzername oder Passwort ist falsch."
MSG_LIMITED = "Zu viele Fehlversuche – bitte in 15 Minuten erneut versuchen."
MSG_REJECTED = "Anfrage abgelehnt."
MSG_BAD_FORM = "Die Anfrage ist ungültig."


# ---------------------------------------------------------------------- passwords
def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64d(text: str) -> bytes:
    if not re.fullmatch(r"[A-Za-z0-9_-]+", text or ""):
        raise ValueError("kein base64url")
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _parse(encoded) -> tuple[int, bytes, bytes] | None:
    """(iterations, salt, digest) of a valid encoded hash, else None."""
    if not isinstance(encoded, str):
        return None
    parts = encoded.split("$")
    if len(parts) != 4 or parts[0] != ALGORITHM or not re.fullmatch(r"[1-9][0-9]{0,8}", parts[1]):
        return None
    iterations = int(parts[1])
    if iterations > MAX_ITERATIONS:
        return None
    try:
        salt, digest = _b64d(parts[2]), _b64d(parts[3])
    except ValueError:
        return None
    if len(salt) < 8 or len(digest) < 16:
        return None
    return iterations, salt, digest


def hash_password(pw: str, iterations: int = DEFAULT_ITERATIONS) -> str:
    salt = secrets.token_bytes(SALT_BYTES)
    digest = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8", "replace"), salt, iterations)
    return f"{ALGORITHM}${iterations}${_b64e(salt)}${_b64e(digest)}"


def verify_password(pw: str, encoded: str) -> bool:
    parsed = _parse(encoded)
    if parsed is None:
        return False
    iterations, salt, digest = parsed
    candidate = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8", "replace"), salt, iterations,
                                    dklen=len(digest))
    return hmac.compare_digest(candidate, digest)


@lru_cache(maxsize=1)
def _dummy_hash() -> str:
    """Checked for unknown users so that they cost as much time as known ones."""
    return hash_password(secrets.token_urlsafe(16))


def _users_from_env(raw: str) -> dict[str, str]:
    users: dict[str, str] = {}
    for index, entry in enumerate(raw.split(","), 1):
        entry = entry.strip()
        if not entry:
            continue
        name, sep, encoded = entry.partition(":")
        # The entry itself is never logged: it contains the password hash.
        if not sep or not USERNAME.fullmatch(name) or _parse(encoded) is None:
            log.warning("LEXNAV_APP_USERS: Eintrag %d ist ungültig und wird übersprungen", index)
            continue
        if name in users:
            log.warning("LEXNAV_APP_USERS: Eintrag %d doppelt, wird übersprungen", index)
            continue
        users[name] = encoded
    return users


# ---------------------------------------------------------------------- next + pages
def safe_next(value) -> str:
    """Only relative paths below /app; anything else goes to the default."""
    if not isinstance(value, str) or not value or len(value) > MAX_NEXT:
        return DEFAULT_NEXT
    if any(ord(c) <= 32 or ord(c) == 127 for c in value) or "\\" in value:
        return DEFAULT_NEXT
    if not (value == "/app" or value.startswith(("/app/", "/app?", "/app#"))):
        return DEFAULT_NEXT
    parts = urlsplit(value)
    if parts.scheme or parts.netloc:
        return DEFAULT_NEXT
    return value


def _no_store(response: Response) -> Response:
    response.headers["Cache-Control"] = "no-store"
    return response


def _login_page(next_url: str, username: str = "", error: str = "", status: int = 200) -> Response:
    alert = f'<p role="alert">{html.escape(error)}</p>' if error else ""
    content = (
        f'{alert}<form method="post" action="/login">'
        f'<input type="hidden" name="next" value="{html.escape(next_url, quote=True)}">'
        '<p><label for="username">Benutzername</label><br>'
        f'<input id="username" name="username" value="{html.escape(username, quote=True)}" '
        'autocomplete="username" maxlength="64" required></p>'
        '<p><label for="password">Passwort</label><br>'
        '<input id="password" name="password" type="password" autocomplete="current-password" required></p>'
        '<p><button type="submit">Anmelden</button></p></form>'
    )
    return _no_store(page(TITLE, content, status=status))


def _message_page(message: str, status: int) -> Response:
    return _no_store(page(TITLE, f"<p>{html.escape(message)}</p>", status=status))


# ---------------------------------------------------------------------- gate
class AppGate:
    def __init__(self, users: dict[str, str], secret: str, enabled: bool, secure_cookie: bool = True,
                 *, clock=time.time):
        self.users = dict(users)
        self.secret = secret
        self.enabled = enabled
        self.secure_cookie = secure_cookie
        self.clock = clock
        self._failures: dict[str, list[float]] = defaultdict(list)

    @classmethod
    def from_env(cls, enabled: bool) -> "AppGate":
        users: dict[str, str] = {}
        secret = ""
        if enabled:
            users = _users_from_env(os.environ.get("LEXNAV_APP_USERS", ""))
            secret = os.environ.get("LEXNAV_SESSION_SECRET", "")
            if secret and len(secret) < MIN_SECRET:
                log.warning("LEXNAV_SESSION_SECRET hat weniger als %d Zeichen und wird ignoriert", MIN_SECRET)
                secret = ""
            if not users or not secret:
                log.warning("App-Login ist aktiv, aber LEXNAV_APP_USERS oder LEXNAV_SESSION_SECRET fehlt")
        return cls(users, secret, enabled,
                   secure_cookie=os.environ.get("LEXNAV_INSECURE_COOKIE") != "1")

    @property
    def configured(self) -> bool:
        return bool(self.enabled and self.users and len(self.secret) >= MIN_SECRET)

    # -- sessions
    def _sign(self, payload: str) -> str:
        mac = hmac.new(self.secret.encode("utf-8"), payload.encode("ascii"), hashlib.sha256).digest()
        return _b64e(mac)

    def _fingerprint(self, user: str) -> str:
        return hmac.new(self.secret.encode("utf-8"), self.users[user].encode("ascii"),
                        hashlib.sha256).hexdigest()[:16]

    def issue(self, user: str) -> str:
        if not self.configured or user not in self.users:
            raise ValueError("kein konfigurierter Benutzer")
        body = json.dumps({"u": user, "exp": int(self.clock()) + SESSION_SECONDS,
                           "k": self._fingerprint(user)}, separators=(",", ":"))
        payload = _b64e(body.encode("utf-8"))
        return f"{payload}.{self._sign(payload)}"

    def user_for(self, token) -> str | None:
        if not self.configured or not isinstance(token, str) or token.count(".") != 1:
            return None
        payload, signature = token.split(".")
        if not payload.isascii() or not hmac.compare_digest(signature.encode("ascii", "replace"),
                                                             self._sign(payload).encode("ascii")):
            return None
        try:
            data = json.loads(_b64d(payload))
        except ValueError:
            return None
        if not isinstance(data, dict):
            return None
        user, expires, fingerprint = data.get("u"), data.get("exp"), data.get("k")
        if not (isinstance(user, str) and isinstance(expires, int) and not isinstance(expires, bool)
                and isinstance(fingerprint, str)):
            return None
        if self.clock() >= expires or user not in self.users:
            return None
        if not hmac.compare_digest(fingerprint.encode("ascii", "replace"),
                                   self._fingerprint(user).encode("ascii")):
            return None
        return user

    def user_from_conn(self, conn: HTTPConnection) -> str | None:
        if not self.configured:
            return None
        return self.user_for(conn.cookies.get(COOKIE))

    def _set_cookie(self, response: Response, value: str, max_age: int) -> None:
        response.set_cookie(COOKIE, value, max_age=max_age, path="/", httponly=True,
                            samesite="lax", secure=self.secure_cookie)

    # -- passwords and rate limit
    def authenticate(self, user: str, password: str) -> bool:
        encoded = self.users.get(user)
        if encoded is None:
            verify_password(password, _dummy_hash())
            return False
        return verify_password(password, encoded)

    def _recent_failures(self, key: str) -> list[float]:
        now = self.clock()
        recent = [t for t in self._failures.get(key, ()) if now - t < LOGIN_WINDOW]
        if recent:
            self._failures[key] = recent
        else:
            self._failures.pop(key, None)
        return recent

    def limited(self, key: str) -> bool:
        return len(self._recent_failures(key)) >= LOGIN_FAILURES

    def record_failure(self, key: str) -> None:
        if len(self._failures) > 10_000:
            for other in list(self._failures):
                self._recent_failures(other)
        self._failures[key].append(self.clock())

    # -- routes
    def routes(self, client_key_fn, origin_ok_fn) -> list[Route]:
        gate = self

        async def login_get(request: Request) -> Response:
            if not gate.configured:
                return _message_page(MSG_NOT_CONFIGURED, 503)
            target = safe_next(request.query_params.get("next"))
            if gate.user_from_conn(request) is not None:
                return _no_store(RedirectResponse(target, status_code=303))
            return _login_page(target)

        async def login_post(request: Request) -> Response:
            if not origin_ok_fn(request):
                return _message_page(MSG_REJECTED, 403)
            if not gate.configured:
                return _message_page(MSG_NOT_CONFIGURED, 503)
            if request.headers.get("content-type", "").split(";")[0].strip().lower() != \
                    "application/x-www-form-urlencoded":
                return _message_page(MSG_BAD_FORM, 400)
            body = bytearray()
            async for chunk in request.stream():
                body.extend(chunk)
                if len(body) > MAX_FORM:
                    return _message_page(MSG_BAD_FORM, 413)
            try:
                form = {k: v[0] for k, v in parse_qs(body.decode("utf-8"), max_num_fields=8).items()}
            except ValueError:
                return _message_page(MSG_BAD_FORM, 400)
            target = safe_next(form.get("next"))
            key = client_key_fn(request)
            if gate.limited(key):
                return _message_page(MSG_LIMITED, 429)
            user = form.get("username", "").strip()
            if gate.authenticate(user, form.get("password", "")):
                response = _no_store(RedirectResponse(target, status_code=303))
                gate._set_cookie(response, gate.issue(user), SESSION_SECONDS)
                return response
            gate.record_failure(key)
            return _login_page(target, username=user, error=MSG_WRONG, status=401)

        async def logout(request: Request) -> Response:
            if request.method == "POST" and not origin_ok_fn(request):
                return _message_page(MSG_REJECTED, 403)
            response = _no_store(RedirectResponse("/login", status_code=303))
            gate._set_cookie(response, "", 0)
            return response

        return [
            Route("/login", login_get, methods=["GET"]),
            Route("/login", login_post, methods=["POST"]),
            Route("/logout", logout, methods=["GET", "POST"]),
        ]


class RequireLogin:
    """ASGI wrapper for the static web build: GET/HEAD without a session go to the login page."""

    def __init__(self, app, gate: AppGate):
        self.app = app
        self.gate = gate

    async def __call__(self, scope, receive, send):
        if (scope["type"] == "http" and scope["method"] in ("GET", "HEAD") and self.gate.enabled
                and self.gate.user_from_conn(HTTPConnection(scope)) is None):
            target = safe_next(scope.get("path"))
            response = _no_store(RedirectResponse("/login?" + urlencode({"next": target}), status_code=303))
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)
