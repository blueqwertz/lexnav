"""LexNav web server (launch plan W.3): the core behind a WebSocket, for the browser app.

    GET /health   liveness + source status (no secrets)
    WS  /rpc      same JSON-RPC as ``bridge.serve()``: {id, op, data} → {id, event|result|error}, {cancel}
    GET /*        static web build (``LEXNAV_WEB_DIR``), if present

Design (docs/WEBAPP.md):

* **Allow-list of ops** (:data:`WEB_OPS`): nothing that touches the server's file system or
  settings; ``remember_law`` (writes the shared cache from client input) is off; ``set_setting``
  only accepts UI keys.
* **Shared legal-data cache** (``<data>/cache.db``) for everybody, **user data per account**
  (``<data>/users/<account-id>.db``; without account only in memory). A connection opens only the
  file of its own account, so accounts cannot see each other (tests/test_web.py).
* **One HTTP client for the whole server**: per-source concurrency limit + backoff (``net``),
  requests per second per source, and only the fixed source hosts over https (no SSRF through
  client-supplied URLs).
* **Limits**: requests per day per IP (without account, IPv6 per /64) and per account, open
  connections (total and per IP), message size. Counters live in memory, IPs only as a hash with a
  daily salt.
* Configuration only via environment variables (:meth:`Config.from_env`).

Accounts (W.4) use the configured mail and session routes. Tests may inject a resolver through ``create_app(resolve_account=...)``: a function
``(Request/WebSocket headers+cookies) -> account id | None``. Without one every visitor is
anonymous.
"""

from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import hashlib
import ipaddress
import json
import logging
import os
import re
import secrets
import sqlite3
import time
from collections import defaultdict
from pathlib import Path
from typing import Awaitable, Callable

import httpx
from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import HTTPConnection
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.websockets import WebSocket, WebSocketDisconnect

from . import net
from .accounts import Accounts, Connection, page
from .bridge import PROTOCOL, VERSION, Bridge, serve
from .error_reports import BROWSER_EVENTS, ErrorReports
from .licensing import PRO_KINDS, Licenses, ProRequired
from .query import parse
from .service import Navigator
from .store import Store
from .useragent import USER_AGENT

log = logging.getLogger("ris_core.web")
cache_log = log.getChild("cache")
source_log = log.getChild("sources")

# ---------------------------------------------------------------------- allow-list
# Review new core operations before exposing them to the browser.
WEB_OPS = (
    "search", "choose_norm", "summary", "library", "hello", "ping", "parse", "history",
    "settings", "set_setting", "run_query", "choose_law", "open_law_name", "references",
    "open_doc", "session_open", "session_docs", "session_toc", "session_headings",
    "session_prefetch", "session_find", "session_search", "doc_search", "marks_add",
    "marks_remove", "highlights_all", "highlight_open", "projects", "project_add_current",
    "item_open", "item_move", "item_copy", "context", "record_position", "norm_info",
    "norm_history", "norm_version", "norm_diff", "law_at", "judikatur", "watch_add",
    "watch_remove", "watch_toggle", "watch_list", "watch_check", "watch_seen", "citation",
    "sources", "data_export", "data_import", "plan",
)

# Client-writable settings (UI state). Everything else ("pos:…", "doc:…", "project") is written by
# the core itself.
SETTING_KEYS = {"theme", "ris_width", "start_search", "compare_layout", "split", "project"}



def allowed_setting(key) -> bool:
    """UI settings plus the saved view of a project ("view:<project id>")."""
    return key in SETTING_KEYS or (isinstance(key, str) and re.fullmatch(r"view:\d{1,9}", key) is not None)


# Ops that store user data: need an account (E15). Without one: error "AccountRequired".
ACCOUNT_OPS = {"marks_add", "marks_remove", "project_add_current", "item_move", "watch_add",
               "watch_remove", "watch_toggle", "watch_seen", "data_import"}
ACCOUNT_PROJECT_OPS = {"new", "open", "delete"}
# Ops that do not count against the daily limit.
FREE_OPS = {"hello", "ping"}

# Legal search and reading can be exempted from the daily limit in the private preview.
READ_OPS = frozenset({
    "parse", "search", "run_query", "choose_norm", "choose_law", "open_law_name",
    "references", "open_doc", "session_open", "session_docs", "session_toc",
    "session_headings", "session_prefetch", "session_find", "session_search",
    "doc_search", "norm_info", "norm_history", "norm_version", "norm_diff",
    "law_at", "judikatur", "citation",
})

MSG_ACCOUNT = "Dafür braucht es ein kostenloses Konto."
MSG_DAY_ANON = "Tageslimit ohne Konto erreicht – mit kostenlosem Konto weiterarbeiten."
MSG_DAY_ACCOUNT = "Tageslimit erreicht – bitte morgen wieder versuchen."
MSG_PRO_SOURCE = "Findok und EU-Recht sind Pro-Funktionen. RIS-Suche und Lesen bleiben frei."
MSG_BUSY = "Zu viele Anfragen auf einmal – bitte kurz warten."

# fixed source hosts (SSRF guard) – everything else is refused by the outgoing client
SOURCE_HOSTS = frozenset(net.SOURCES) - {"api.shrinkwrap.legal"}
WEB_SOURCES = sorted({net.SOURCES[host] for host in SOURCE_HOSTS})
ACCOUNT_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


# ---------------------------------------------------------------------- config
def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


def _float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


@dataclasses.dataclass
class Config:
    data_dir: Path = Path("/data")
    web_dir: Path | None = None
    host: str = "0.0.0.0"
    port: int = 8080
    allowed_origins: tuple[str, ...] = ()      # empty: Origin host must equal Host header
    proxy_hops: int = 0                        # trusted reverse proxies in front (X-Forwarded-For)
    tailscale_serve: bool = False              # private Tailscale Serve on IPv4 loopback
    limit_anon_day: int = 200                  # requests per day and IP without account
    limit_account_day: int = 2000              # requests per day and account
    limit_exempt_read_ops: bool = False
    max_connections: int = 500
    max_connections_per_ip: int = 10
    max_message: int = 256 * 1024
    doc_cache: int = 50                        # parsed documents per connection (desktop: 600)
    host_rate: float = 5.0                     # outgoing requests per second per source
    host_parallel: int = 4                     # (net.MAX_PER_HOST, LEXNAV_MAX_PER_HOST)

    metrics: bool = False
    error_reports: bool = False
    cache_log_interval: int = 0
    source_log_interval: int = 0
    account_origin: str = ""
    passkey_rp_id: str = ""
    smtp_host: str = ""
    smtp_port: int = 25
    smtp_starttls: bool = False
    mail_from: str = "lexnav@localhost"
    billing_secret: str = ""                   # webhook signature secret (licensing.py)
    pro_enforce: bool = False                  # off: every visitor keeps all functions (beta)
    pro_grace_days: int = 3

    @classmethod
    def from_env(cls) -> "Config":
        web = os.environ.get("LEXNAV_WEB_DIR")
        origins = tuple(o.strip().rstrip("/") for o in os.environ.get("LEXNAV_ALLOWED_ORIGINS", "").split(",")
                        if o.strip())
        return cls(
            data_dir=Path(os.environ.get("LEXNAV_DATA_DIR", "/data")),
            web_dir=Path(web) if web else None,
            host=os.environ.get("LEXNAV_HOST", "0.0.0.0"),
            port=_int("LEXNAV_PORT", 8080),
            allowed_origins=origins,
            proxy_hops=_int("LEXNAV_PROXY_HOPS", 0),
            tailscale_serve=os.environ.get("LEXNAV_TAILSCALE_SERVE") == "1",
            limit_anon_day=_int("LEXNAV_LIMIT_ANON_DAY", 200),
            limit_account_day=_int("LEXNAV_LIMIT_ACCOUNT_DAY", 2000),
            limit_exempt_read_ops=os.environ.get("LEXNAV_LIMIT_EXEMPT_READ_OPS") == "1",
            max_connections=_int("LEXNAV_MAX_CONNECTIONS", 500),
            max_connections_per_ip=_int("LEXNAV_MAX_CONNECTIONS_PER_IP", 10),
            max_message=_int("LEXNAV_MAX_MESSAGE", 256 * 1024),
            doc_cache=_int("LEXNAV_DOC_CACHE", 50),
            host_rate=_float("LEXNAV_RATE_PER_HOST", 5.0),
            host_parallel=net.MAX_PER_HOST,
            metrics=os.environ.get("LEXNAV_METRICS") == "1",
            error_reports=os.environ.get("LEXNAV_ERROR_REPORTS") == "1",
            cache_log_interval=_int("LEXNAV_CACHE_LOG_INTERVAL", 0),
            source_log_interval=_int("LEXNAV_SOURCE_LOG_INTERVAL", 0),
            account_origin=os.environ.get("LEXNAV_ACCOUNT_ORIGIN", "").rstrip("/"),
            passkey_rp_id=os.environ.get("LEXNAV_PASSKEY_RP_ID", ""),
            smtp_host=os.environ.get("LEXNAV_SMTP_HOST", ""),
            smtp_port=_int("LEXNAV_SMTP_PORT", 25),
            smtp_starttls=os.environ.get("LEXNAV_SMTP_STARTTLS") == "1",
            mail_from=os.environ.get("LEXNAV_MAIL_FROM", "lexnav@localhost"),
            billing_secret=os.environ.get("LEXNAV_BILLING_SECRET", ""),
            pro_enforce=os.environ.get("LEXNAV_PRO_ENFORCE") == "1",
            pro_grace_days=_int("LEXNAV_PRO_GRACE_DAYS", 3),
        )


# ---------------------------------------------------------------------- outgoing HTTP
class SourceGuard(httpx.AsyncBaseTransport):
    """Allow HTTPS source hosts and pace outgoing requests across each source's hosts."""

    def __init__(self, inner: httpx.AsyncBaseTransport, rate: float = 5.0,
                 hosts: frozenset[str] = SOURCE_HOSTS, clock=time.monotonic, sleep=asyncio.sleep):
        self.inner = inner
        self.interval = 1.0 / rate if rate > 0 else 0.0
        self.hosts = hosts
        self._next: dict[str, float] = defaultdict(float)
        self._pace: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._clock, self._sleep = clock, sleep

    def allowed(self, url: httpx.URL) -> bool:
        host = (url.host or "").lower()
        return (url.scheme == "https" and host in self.hosts and url.port in (None, 443)
                and not url.userinfo)

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if not self.allowed(request.url):
            raise httpx.UnsupportedProtocol(f"Quelle nicht erlaubt: {request.url.host}", request=request)
        if self.interval:
            source = net.source_of(request.url.host)
            async with self._pace[source]:
                while (remaining := self._next[source] - self._clock()) > 0:
                    await self._sleep(remaining)
                self._next[source] = self._clock() + self.interval
        return await self.inner.handle_async_request(request)

    async def aclose(self) -> None:
        await self.inner.aclose()


def make_shared_client(cfg: Config, inner: httpx.AsyncBaseTransport | None = None) -> httpx.AsyncClient:
    """The one client for all connections: per-source limit/backoff (net) → guard (host check and
    pacing right at the wire, retries included) → network."""
    transport = net.LimitedTransport(SourceGuard(inner or httpx.AsyncHTTPTransport(), rate=cfg.host_rate),
                                     source_parallel=cfg.host_parallel)
    return httpx.AsyncClient(transport=transport, headers={"User-Agent": USER_AGENT},
                             timeout=httpx.Timeout(30.0, connect=10.0), follow_redirects=True)


# ---------------------------------------------------------------------- limits
TAILSCALE_IPV4 = ipaddress.ip_network("100.64.0.0/10")
TAILSCALE_IPV6 = ipaddress.ip_network("fd7a:115c:a1e0::/48")


def client_ip(conn: HTTPConnection, hops: int = 0) -> str:
    """Client address; behind ``hops`` trusted proxies the entry they appended to X-Forwarded-For
    (counted from the right, so a forged header on the left is ignored)."""
    ip = conn.client.host if conn.client else "unknown"
    if hops > 0:
        parts = [p.strip() for p in conn.headers.get("x-forwarded-for", "").split(",") if p.strip()]
        if len(parts) >= hops:
            ip = parts[-hops]
    return ip


def ip_key(ip: str) -> str:
    """IPv6 per /64 (a device changes its address freely inside its prefix), IPv4 as is."""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if isinstance(a, ipaddress.IPv6Address):
        if a.ipv4_mapped:
            return str(a.ipv4_mapped)
        return str(ipaddress.ip_network(f"{a}/64", strict=False).network_address)
    return str(a)


def client_key(conn: HTTPConnection, cfg: Config) -> str:
    if not cfg.tailscale_serve:
        return ip_key(client_ip(conn, cfg.proxy_hops))
    if conn.client and conn.client.host == "127.0.0.1":
        # Serve replaces X-Forwarded-For with the tailnet source address. The preview
        # backend is reachable only on loopback, within the trusted preview host.
        forwarded = conn.headers.getlist("x-forwarded-for")
        if len(forwarded) == 1 and "%" not in forwarded[0]:
            try:
                address = ipaddress.ip_address(forwarded[0])
            except ValueError:
                pass
            else:
                if address in TAILSCALE_IPV4 or address in TAILSCALE_IPV6:
                    # Multiple tailnet devices can share a /64.
                    return str(address)
    return ip_key(client_ip(conn))


class DailyLimiter:
    """Counts requests per key and day, in memory only. Keys are hashed with a salt that changes
    every day, so nothing stored can be traced back to an address or account."""

    def __init__(self, clock=time.time):
        self._clock = clock
        self._day = -1
        self._salt = b""
        self._n: dict[str, int] = {}

    def _roll(self) -> None:
        day = int(self._clock() // 86400)
        if day != self._day:
            self._day, self._salt, self._n = day, secrets.token_bytes(16), {}

    def hit(self, key: str, limit: int) -> bool:
        """Count one request; False if the limit for today is used up."""
        self._roll()
        h = hashlib.sha256(self._salt + key.encode()).hexdigest()[:24]
        n = self._n.get(h, 0)
        if n >= limit:
            return False
        self._n[h] = n + 1
        return True


# ---------------------------------------------------------------------- per-connection core
class SharedNavigator(Navigator):
    """Navigator on the server-wide HTTP client (must outlive the connection)."""

    def __init__(self, store: Store, http: httpx.AsyncClient):
        super().__init__(store, http)

    async def aclose(self) -> None:
        if hasattr(self.llm, "aclose"):
            try:
                await self.llm.aclose()
            except Exception:  # noqa: BLE001
                pass


class WebBridge(Bridge):
    OPS = WEB_OPS

    def __init__(self, nav: Navigator, account: str | None, doc_cache: int = 50, *,
                 report_failure: Callable[[], None] | None = None,
                 licenses: Licenses | None = None):
        super().__init__(nav)
        self.account = account
        self.licenses = licenses
        self.doc_cache = doc_cache
        self.report_failure = report_failure

    def remember_doc(self, doc) -> None:
        self.docs[doc.doc_id] = doc
        self.docs.move_to_end(doc.doc_id)
        while len(self.docs) > self.doc_cache:
            self.docs.popitem(last=False)

    async def op_sources(self, data, emit):
        return dict(down=net.down_sources(), sources=net.status())

    async def op_plan(self, data, emit):
        return self.licenses.plan(self.account) if self.licenses else Licenses.BETA

    def is_pro_ref(self, ref) -> bool:
        """Does a client-supplied hit/law/query/key point at Findok or EU law?"""
        if not isinstance(ref, dict):
            return False
        ident = str(ref.get("gesetzesnummer") or ref.get("doc_id") or "")
        meta = ref.get("meta") if isinstance(ref.get("meta"), dict) else {}
        return (ref.get("kind") in PRO_KINDS or ident.split(":", 1)[0] in PRO_KINDS
                or ref.get("source") in PRO_KINDS or bool(meta.get("findok") or meta.get("celex")))

    def stored_pro(self, info: str | None) -> bool:
        """hit_info JSON of a stored document (Griffband item title, setting doc:<id>)."""
        try:
            data = json.loads(info or "")
        except ValueError:
            return False
        return isinstance(data, dict) and self.is_pro_ref(data)

    def check_pro(self, op: str, data: dict) -> None:
        """Server-side Free/Pro cut: checked per request, so a purchase or expiry applies at once.
        Covers every way into Findok/EU: queries, hits, laws, open sessions, stored items."""
        if self.licenses is None:
            return
        self.licenses.check(self.account, op, data)
        if self.licenses.is_pro(self.account):
            return
        pro_source = False
        if op in ("search", "run_query"):
            data["ai"] = False        # KI-Suche (Jev) is Pro; Free gets rules + full text
            if op == "run_query":
                pro_source = self.is_pro_ref(data.get("query"))
            else:
                text = data.get("text")
                pro_source = isinstance(text, str) and any(q.kind.value in PRO_KINDS for q in parse(text)[:1])
        elif op in ("open_doc", "norm_version", "summary"):
            pro_source = self.is_pro_ref(data.get("hit"))
        elif op in ("choose_law", "session_open", "choose_norm"):
            pro_source = any(self.is_pro_ref(data.get(k)) for k in ("law", "focus", "query"))
        elif op in ("item_open", "highlight_open"):
            try:
                ident = int(data.get("id"))
            except (TypeError, ValueError):
                ident = None
            db = self.store.db
            if op == "item_open":
                row = db.execute("SELECT * FROM project_items WHERE id=?", (ident,)).fetchone()
                if row is not None:   # laws carry the source in the key, documents in hit_info JSON
                    pro_source = (self.is_pro_ref({"kind": row["kind"], "doc_id": row["ref"],
                                                   "gesetzesnummer": row["ref"] if row["kind"] == "law" else ""})
                                  or self.stored_pro(row["title"]))
            else:
                row = db.execute("SELECT * FROM highlights WHERE id=?", (ident,)).fetchone()
                if row is not None:
                    setting = db.execute("SELECT value FROM settings WHERE key=?",
                                         (f"doc:{row['doc_id']}",)).fetchone()
                    pro_source = (self.is_pro_ref({"doc_id": row["doc_id"],
                                                   "gesetzesnummer": row["gesetzesnummer"] or ""})
                                  or self.stored_pro(setting["value"] if setting else None))
        if not pro_source and isinstance(data.get("key"), str):
            session = self.sessions.get(data["key"])      # a session opened while Pro
            pro_source = session is not None and session.law.source in PRO_KINDS
        if pro_source:
            raise ProRequired(MSG_PRO_SOURCE)

    def check_pro_result(self, op: str, res) -> None:
        """Name lookups only reveal their source in the answer (open_law_name: "DSGVO")."""
        if (op == "open_law_name" and self.licenses is not None and isinstance(res, dict)
                and not self.licenses.is_pro(self.account)):
            laws = [res.get("law"), *(res.get("laws") or [])]
            if any(self.is_pro_ref(law) for law in laws if law) or self.is_pro_ref(res.get("open_hit")):
                raise ProRequired(MSG_PRO_SOURCE)

    async def dispatch(self, op: str, data: dict, emit):
        if not isinstance(data, dict):
            raise ValueError("data muss ein Objekt sein")
        if op in self.OPS:
            self.check_pro(op, data)
        if self.account is None and (op in ACCOUNT_OPS or (
                op == "projects" and data.get("op") in ACCOUNT_PROJECT_OPS)):
            raise AccountRequired(MSG_ACCOUNT)
        if op == "set_setting" and not allowed_setting(data.get("key")):
            raise ValueError("Einstellung nicht erlaubt")
        try:
            res = await super().dispatch(op, data, emit)
        except Exception as exc:
            if (self.report_failure and op in self.OPS and not isinstance(exc, RPC_INPUT_ERRORS)
                    and not isinstance(exc.__cause__, net.SourceUnavailable)):
                self.report_failure()
            raise
        self.check_pro_result(op, res)
        if op == "hello":
            res["db"] = ""        # never tell the browser where the server keeps its files
            res["account"] = self.account is not None
            res["plan"] = self.licenses.plan(self.account) if self.licenses else Licenses.BETA
            if self.report_failure:
                res["error_reports"] = True
        return res


class AccountRequired(Exception):
    pass


# ---------------------------------------------------------------------- app
Resolver = Callable[[HTTPConnection], "str | None | Awaitable[str | None]"]


class StaticGzip(GZipMiddleware):
    """Compress the app shell and its assets; account pages carry secrets and stay uncompressed."""

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and (scope["path"] == "/account" or scope["path"].startswith("/account/")):
            await self.app(scope, receive, send)
        else:
            await super().__call__(scope, receive, send)


class Headers(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        try:
            r = await call_next(request)
        except Exception:
            log.error("HTTP-Anfrage fehlgeschlagen")
            r = JSONResponse({"error": "Interner Serverfehler"}, status_code=500)
        if r.status_code >= 500:
            request.app.state.errors["http"] += 1
            if request.url.path not in REPORT_PATHS:
                request.app.state.report_error(request, "server_http_error")
        r.headers.setdefault("X-Content-Type-Options", "nosniff")
        r.headers.setdefault("Referrer-Policy", "no-referrer")
        r.headers.setdefault("X-Frame-Options", "DENY")
        if r.headers.get("Content-Type", "").startswith("text/html"):
            r.headers.setdefault("Cache-Control", "no-cache")
            r.headers.setdefault(
                "Content-Security-Policy",
                "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data:; font-src 'self' data:; connect-src 'self'; "
                "manifest-src 'self'; worker-src 'self'; base-uri 'none'; "
                "form-action 'self'; frame-ancestors 'none'",
            )
        if request.url.path == "/account" or request.url.path.startswith("/account/"):
            r.headers["Cache-Control"] = "no-store"
        return r


REPORT_PREFERENCE_PATH = "/account/error-reports"
REPORT_EVENT_PATH = "/account/error-reports/events"
REPORT_DASHBOARD_PATH = "/ops/error-reports"
REPORT_PATHS = {REPORT_PREFERENCE_PATH, REPORT_EVENT_PATH, REPORT_DASHBOARD_PATH}
RPC_INPUT_ERRORS = (ValueError, KeyError, net.SourceUnavailable, httpx.HTTPError)


def create_app(cfg: Config | None = None, resolve_account: Resolver | None = None,
               inner_transport: httpx.AsyncBaseTransport | None = None) -> Starlette:
    cfg = cfg or Config.from_env()
    if cfg.passkey_rp_id and not cfg.account_origin:
        raise ValueError("Passkey-Modus erfordert LEXNAV_ACCOUNT_ORIGIN")
    os.environ.setdefault("RIS_NAVIGATOR_AI", "off")   # no AI costs on the server (3.2a decides)
    net.setup_logging()
    shared_db = cfg.data_dir / "cache.db"
    cache_stats = {"hits": 0, "misses": 0, "stale": 0}
    users_dir = cfg.data_dir / "users"
    http = make_shared_client(cfg, inner_transport)
    daily = DailyLimiter()
    started = time.monotonic()
    errors = {"http": 0, "rpc": 0}
    conns = {"total": 0, "ip": defaultdict(int)}
    accounts = (Accounts(cfg, lambda conn: client_key(conn, cfg))
                if cfg.account_origin and resolve_account is None else None)
    licenses = Licenses(cfg.data_dir / "billing.db", secret=cfg.billing_secret,
                        enforce=cfg.pro_enforce, grace_days=cfg.pro_grace_days)
    reports = ErrorReports(cfg.data_dir) if cfg.error_reports and accounts else None
    report_limit = DailyLimiter()

    def report_error(conn: HTTPConnection, event: str) -> None:
        if reports is None:
            return
        try:
            account = accounts.resolve(conn, touch=False)
            if (account and accounts.error_report_preference(account) == "on"
                    and report_limit.hit(f"{event}:{account}", 20)):
                reports.record(event)
        except sqlite3.Error:
            # Diagnostics must fail closed without affecting the original request.
            return

    async def browser_error(request):
        form = await accounts.form(request, max_bytes=40)
        if form is None:
            return Response(status_code=403)
        if set(form) != {"event"} or form["event"] not in BROWSER_EVENTS:
            return Response(status_code=400)
        report_error(request, form["event"])
        return Response(status_code=204)

    def origin_ok(ws: HTTPConnection) -> bool:
        origin = ws.headers.get("origin")
        if not origin:
            return False
        origin = origin.rstrip("/")
        if cfg.allowed_origins:
            return origin in cfg.allowed_origins
        if accounts:
            return origin == cfg.account_origin
        host = ws.headers.get("host", "")
        return origin in (f"https://{host}", f"http://{host}")

    async def health(request):
        return JSONResponse(dict(ok=True, protocol=PROTOCOL, version=VERSION,
                                 sources_down=net.down_sources()))

    def source_metrics(names):
        observed = net.status()
        defaults = dict(requests=0, retries=0, failures=0, down=False)
        return {
            name: {key: observed.get(name, {}).get(key, default) for key, default in defaults.items()}
            for name in names
        }

    async def metrics(request):
        return JSONResponse(dict(uptime_seconds=time.monotonic() - started,
                                 connections=conns["total"], errors=errors,
                                 sources=source_metrics(sorted(set(net.SOURCES.values())))))

    def rpc_error(exc: BaseException | None = None):
        errors["rpc"] += 1
        if exc is not None:
            # Fixed codes only: never the message, request data or traceback.
            src = exc if isinstance(exc, net.SourceUnavailable) else exc.__cause__
            log.warning("rpc_error error_type=%s source=%s", type(exc).__name__,
                        src.source if isinstance(src, net.SourceUnavailable) else "-")

    async def rpc(ws: WebSocket):
        if not origin_ok(ws):
            await ws.close(code=1008)
            return
        ip = client_key(ws, cfg)
        if conns["total"] >= cfg.max_connections or conns["ip"][ip] >= cfg.max_connections_per_ip:
            await ws.close(code=1013)
            return
        account = accounts.resolve(ws) if accounts else (
            resolve_account(ws) if resolve_account else None)
        if asyncio.iscoroutine(account):
            account = await account
        if account is not None and not ACCOUNT_ID.match(account):
            log.error("ungültige Konto-ID vom Resolver abgelehnt")
            await ws.close(code=1011)
            return
        connection = None
        if accounts and account:
            connection = Connection(accounts.session_key(ws), asyncio.Event(), asyncio.Event())
            accounts.sockets[account].add(connection)
        conns["total"] += 1
        conns["ip"][ip] += 1
        try:
            await ws.accept()
            # Guest user data lives only for the duration of the connection.
            user_db = users_dir / f"{account}.db" if account else ":memory:"
            store = Store(user_db, shared=shared_db, cache_stats=cache_stats)
            bridge = WebBridge(SharedNavigator(store, http), account, cfg.doc_cache,
                               licenses=licenses,
                               report_failure=(lambda: report_error(ws, "server_rpc_error"))
                               if reports and account else None)
            key, limit, msg = ((f"acc:{account}", cfg.limit_account_day, MSG_DAY_ACCOUNT) if account
                               else (f"ip:{ip}", cfg.limit_anon_day, MSG_DAY_ANON))

            async def send(line: str) -> None:
                await ws.send_text(line)

            queue: asyncio.Queue[str | None] = asyncio.Queue()

            def write_line(line: str) -> None:
                queue.put_nowait(line)

            async def pump_out() -> None:
                while (line := await queue.get()) is not None:
                    await send(line)

            async def receive() -> str:
                if connection is None:
                    return await ws.receive_text()
                message = asyncio.create_task(ws.receive_text())
                revoked = asyncio.create_task(connection.revoked.wait())
                try:
                    await asyncio.wait((message, revoked), return_when=asyncio.FIRST_COMPLETED)
                    return "" if connection.revoked.is_set() else message.result()
                finally:
                    for pending in (message, revoked):
                        pending.cancel()
                    await asyncio.gather(message, revoked, return_exceptions=True)

            async def read_line() -> str:
                while True:
                    try:
                        line = await receive()
                    except (WebSocketDisconnect, RuntimeError):
                        return ""
                    if not line or (connection and accounts.resolve(ws, touch=False) != account):
                        return ""
                    if len(line.encode("utf-8")) > cfg.max_message:
                        write_line(json.dumps(dict(id=None, error="Nachricht zu groß",
                                                   error_type="ProtocolError")))
                        continue
                    try:
                        req = json.loads(line)
                    except json.JSONDecodeError:
                        return line + "\n"      # serve() reports the protocol error
                    if (not isinstance(req, dict)
                            or not isinstance(req.get("op", ""), str)
                            or not isinstance(req.get("cancel", req.get("id")), (str, int, type(None)))):
                        write_line(json.dumps(dict(id=None, error="Ungültige RPC-Anfrage",
                                                   error_type="ProtocolError")))
                        continue
                    op = req.get("op")
                    if "cancel" not in req and op not in FREE_OPS:
                        exempt = cfg.limit_exempt_read_ops and op in READ_OPS
                        if not exempt and not daily.hit(key, limit):
                            write_line(json.dumps(dict(id=req.get("id"), error=msg,
                                                       error_type="RateLimited"), ensure_ascii=False))
                            continue
                        if accounts and account:
                            accounts.resolve(ws)
                    return line + "\n"

            out = asyncio.create_task(pump_out())
            try:
                await serve(read_line, write_line, bridge, on_error=rpc_error)
            finally:
                if connection and connection.revoked.is_set():
                    out.cancel()
                else:
                    queue.put_nowait(None)
                try:
                    await out
                except (Exception, asyncio.CancelledError):  # noqa: BLE001 – client already gone
                    pass
        except Exception:
            report_error(ws, "server_rpc_error")
            raise
        finally:
            if connection:
                accounts.sockets[account].remove(connection)
                if not accounts.sockets[account]:
                    del accounts.sockets[account]
                connection.closed.set()
            conns["total"] -= 1
            conns["ip"][ip] -= 1
            if not conns["ip"][ip]:
                del conns["ip"][ip]
            try:
                await ws.close()
            except Exception:  # noqa: BLE001
                pass

    routes: list = [Route("/health", health), WebSocketRoute("/rpc", rpc)]
    if cfg.metrics:
        routes.append(Route("/metrics", metrics))
    routes.extend(licenses.routes())
    if accounts:
        routes.extend(accounts.routes())
    else:
        async def unavailable(request):
            return page("Anmeldung ist hier nicht eingerichtet", "<p>Suche und Lesen sind als Gast verfügbar.</p>")

        routes.append(Route("/account", unavailable))
    if reports:
        routes.extend([
            Route(REPORT_EVENT_PATH, browser_error, methods=["POST"]),
            Route(REPORT_DASHBOARD_PATH, reports.dashboard),
        ])
    if cfg.web_dir and cfg.web_dir.is_dir():
        notices = cfg.web_dir / "drittlizenzen"
        if notices.is_file():
            async def third_party_notices(request):
                return FileResponse(notices, media_type="text/plain")

            routes.append(Route("/drittlizenzen", third_party_notices))
        bot = cfg.web_dir / "landing" / "bot" / "index.html"
        if bot.is_file():
            async def bot_page(request):
                return FileResponse(bot, media_type="text/html")

            routes.append(Route("/bot", bot_page))
        routes.append(Mount("/", StaticFiles(directory=cfg.web_dir, html=True), name="web"))

    async def report_cache():
        while True:
            await asyncio.sleep(cfg.cache_log_interval)
            hits, misses, stale = (cache_stats[key] for key in ("hits", "misses", "stale"))
            lookups = hits + misses + stale
            hit_rate = f"{hits / lookups:.2%}" if lookups else "n/a"
            cache_log.info("cache_stats interval_seconds=%d hits=%d misses=%d stale=%d hit_rate=%s",
                           cfg.cache_log_interval, hits, misses, stale, hit_rate)

    async def report_sources():
        while True:
            await asyncio.sleep(cfg.source_log_interval)
            source_log.info("source_stats %s", json.dumps(source_metrics(WEB_SOURCES)))

    async def prune_reports():
        while True:
            await asyncio.sleep(3600)
            reports.prune()

    @contextlib.asynccontextmanager
    async def lifespan(app):
        if accounts:
            accounts.open()
        licenses.open()
        jobs = []
        if cfg.cache_log_interval > 0:
            jobs.append(asyncio.create_task(report_cache()))
        if cfg.source_log_interval > 0:
            jobs.append(asyncio.create_task(report_sources()))
        if reports:
            reports.prune()
            jobs.append(asyncio.create_task(prune_reports()))
        try:
            yield
        finally:
            for job in jobs:
                job.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)
            await http.aclose()
            licenses.close()
            if accounts:
                accounts.db.close()

    app = Starlette(routes=routes, lifespan=lifespan)
    app.add_middleware(Headers)
    app.add_middleware(StaticGzip, minimum_size=1024)
    app.state.errors = errors
    app.state.config = cfg
    app.state.http = http
    app.state.daily = daily
    app.state.accounts = accounts
    app.state.licenses = licenses
    app.state.report_error = report_error
    return app


def main() -> None:
    import uvicorn

    cfg = Config.from_env()
    logging.basicConfig(level=os.environ.get("LEXNAV_LOG", "INFO"),
                        format="%(asctime)s %(name)s %(levelname)s %(message)s")
    if cfg.cache_log_interval > 0:
        cache_log.setLevel(logging.INFO)
    if cfg.source_log_interval > 0:
        source_log.setLevel(logging.INFO)
    # httpx INFO includes full outbound URLs, which may contain search terms.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    # Server tracebacks can include exception messages from user requests and sources.
    logging.getLogger("uvicorn.error").addFilter(
        lambda record: not record.exc_info or record.exc_info[0] is None
    )
    uvicorn.run(create_app(cfg), host=cfg.host, port=cfg.port, proxy_headers=False,
                server_header=False, log_level="warning", access_log=False,
                ws_max_size=cfg.max_message)


if __name__ == "__main__":
    main()
