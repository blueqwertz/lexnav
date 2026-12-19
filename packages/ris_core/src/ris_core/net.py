"""Network policy shared by every client of ris_core (desktop bridge, TUI, web server):

* **Load limit per host** – at most ``MAX_PER_HOST`` requests in flight per host for the whole
  process (all ``Navigator``/``httpx`` clients share one limiter per event loop, so a web
  server with many users still sends at most 4 parallel requests to the RIS).
* **Backoff** on 429/503 (``Retry-After`` honoured, capped), up to ``RETRIES`` retries.
* **Outage detection per source** – connection failures, timeouts and 429/502/503/504 after the
  retries raise :class:`SourceUnavailable` ("Findok derzeit nicht erreichbar") instead of a
  generic error; :func:`status` lists the sources that failed recently.

Logging: logger ``ris_core.net`` (one line per request with host, in-flight count, status,
duration). ``LEXNAV_NET_LOG=1`` sends it to stderr (bridge: ends up in the app's log).
"""

from __future__ import annotations

import asyncio
import email.utils
import logging
import os
import time
import weakref
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field

import httpx

log = logging.getLogger("ris_core.net")

_fresh_source = ContextVar("fresh_source", default=False)


def wants_fresh_source() -> bool:
    return _fresh_source.get()


@contextmanager
def fresh_source():
    token = _fresh_source.set(True)
    try:
        yield
    finally:
        _fresh_source.reset(token)


MAX_PER_HOST = int(os.environ.get("LEXNAV_MAX_PER_HOST", "4"))
RETRIES = 3
BACKOFF = 1.0          # s, doubles per retry
MAX_WAIT = 30.0        # cap for Retry-After
DOWN_FOR = 120.0       # a source counts as "down" for this long after a failure
RETRY_STATUS = {429, 503}
DOWN_STATUS = {429, 502, 503, 504}

# host → source name shown to the user
SOURCES = {
    "data.bka.gv.at": "RIS",
    "ogd.ris.bka.gv.at": "RIS",
    "www.ris.bka.gv.at": "RIS",
    "findok.bmf.gv.at": "Findok",
    "www.parlament.gv.at": "Parlament",
    "parlament.gv.at": "Parlament",
    "publications.europa.eu": "EUR-Lex",
    "eur-lex.europa.eu": "EUR-Lex",
    "api.shrinkwrap.legal": "shrinkwrap.legal",
}


def source_of(host: str) -> str:
    host = (host or "").lower()
    if host in SOURCES:
        return SOURCES[host]
    for h, name in SOURCES.items():
        if host.endswith("." + h):
            return name
    return host or "Quelle"


class SourceUnavailable(httpx.TransportError):
    """A data source does not answer (or refuses with 429/503 after the backoff).
    Subclass of httpx.TransportError, so existing ``except httpx.HTTPError`` keep working."""

    def __init__(self, source: str, detail: str = "", request: httpx.Request | None = None):
        self.source = source
        self.detail = detail
        super().__init__(f"{source} derzeit nicht erreichbar", request=request)


# ---------------------------------------------------------------------- per-host limiter
@dataclass
class HostStats:
    requests: int = 0
    in_flight: int = 0
    peak: int = 0
    retries: int = 0
    failures: int = 0
    last_error: str = ""
    down_since: float | None = None
    last_failure: float = 0.0


@dataclass
class _Limiter:
    parallel: int = field(default_factory=lambda: MAX_PER_HOST)
    sems: dict[str, asyncio.Semaphore] = field(default_factory=dict)

    def sem(self, host: str) -> asyncio.Semaphore:
        s = self.sems.get(host)
        if s is None:
            s = self.sems[host] = asyncio.Semaphore(self.parallel)
        return s


_limiters: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, _Limiter]" = weakref.WeakKeyDictionary()
_stats: dict[str, HostStats] = {}


def _limiter() -> _Limiter:
    loop = asyncio.get_running_loop()
    lim = _limiters.get(loop)
    if lim is None:
        lim = _limiters[loop] = _Limiter()
    return lim


def stats(host: str) -> HostStats:
    s = _stats.get(host)
    if s is None:
        s = _stats[host] = HostStats()
    return s


def reset() -> None:
    """Tests: forget stats and limiters."""
    _stats.clear()
    _limiters.clear()


def _retry_after(r: httpx.Response, attempt: int) -> float:
    v = r.headers.get("Retry-After")
    if v:
        try:
            return min(MAX_WAIT, max(0.0, float(v)))
        except ValueError:
            try:
                d = email.utils.parsedate_to_datetime(v)
                return min(MAX_WAIT, max(0.0, d.timestamp() - time.time()))
            except (TypeError, ValueError):
                pass
    return min(MAX_WAIT, BACKOFF * 2 ** attempt)


class _LeasedStream(httpx.AsyncByteStream):
    def __init__(self, stream: httpx.AsyncByteStream, sem: asyncio.Semaphore):
        self.stream, self.sem = stream, sem
        self.closed = False

    async def __aiter__(self):
        async for chunk in self.stream:
            yield chunk

    async def aclose(self):
        if not self.closed:
            self.closed = True
            try:
                await self.stream.aclose()
            finally:
                self.sem.release()


class LimitedTransport(httpx.AsyncBaseTransport):
    """Wraps a transport: per-host concurrency limit, backoff on 429/503, outage errors."""

    def __init__(self, inner: httpx.AsyncBaseTransport | None = None, sleep=asyncio.sleep,
                 source_parallel: int | None = None):
        self.inner = inner or httpx.AsyncHTTPTransport()
        self._sleep = sleep
        self._sources = _Limiter(source_parallel) if source_parallel is not None else None

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if wants_fresh_source():
            request.headers["Cache-Control"] = "no-cache"
        host = request.url.host
        st = stats(host)
        sem = self._sources.sem(source_of(host)) if self._sources else _limiter().sem(host)
        for attempt in range(RETRIES + 1):
            await sem.acquire()
            leased = False
            try:
                st.in_flight += 1
                st.peak = max(st.peak, st.in_flight)
                st.requests += 1
                t0 = time.monotonic()
                try:
                    r = await self.inner.handle_async_request(request)
                except httpx.TransportError as e:
                    self._failed(host, st, f"{type(e).__name__}: {e}", log_detail=type(e).__name__)
                    log.info("%s %s → %s (%.2fs, in flight %d)", request.method, host,
                             e.__class__.__name__, time.monotonic() - t0, st.in_flight - 1)
                    raise SourceUnavailable(source_of(host), str(e), request) from e
                finally:
                    st.in_flight -= 1
                log.info("%s %s → %d (%.2fs, in flight %d)", request.method, host,
                         r.status_code, time.monotonic() - t0, st.in_flight)
                if r.status_code in RETRY_STATUS and attempt < RETRIES:
                    wait = _retry_after(r, attempt)
                    await r.aclose()
                    st.retries += 1
                    log.warning("%s: HTTP %d – Backoff %.1fs (Versuch %d/%d)", host, r.status_code,
                                wait, attempt + 1, RETRIES)
                elif self._sources and r.status_code not in DOWN_STATUS and not r.is_closed:
                    r.stream = _LeasedStream(r.stream, sem)
                    leased = True
            finally:
                if not leased:
                    sem.release()
            if r.status_code in RETRY_STATUS and attempt < RETRIES:
                await self._sleep(wait)
                continue
            if r.status_code in DOWN_STATUS:
                await r.aclose()
                self._failed(host, st, f"HTTP {r.status_code}")
                raise SourceUnavailable(source_of(host), f"HTTP {r.status_code}", request)
            if st.down_since is not None:
                log.info("%s wieder erreichbar", host)
            st.down_since = None
            return r
        raise AssertionError("unreachable")

    @staticmethod
    def _failed(host: str, st: HostStats, msg: str, *, log_detail: str | None = None) -> None:
        now = time.time()
        st.failures += 1
        st.last_error = msg
        st.last_failure = now
        if st.down_since is None:
            st.down_since = now
        log.warning("%s (%s) nicht erreichbar: %s", host, source_of(host), log_detail or msg)

    async def aclose(self) -> None:
        await self.inner.aclose()


def make_client(user_agent: str, inner: httpx.AsyncBaseTransport | None = None, **kw) -> httpx.AsyncClient:
    kw.setdefault("timeout", httpx.Timeout(30.0, connect=10.0))
    kw.setdefault("follow_redirects", True)
    headers = {"User-Agent": user_agent, **kw.pop("headers", {})}
    return httpx.AsyncClient(transport=LimitedTransport(inner), headers=headers, **kw)


def status(now: float | None = None) -> dict:
    """Per source: down (failed within DOWN_FOR and not recovered) + counters for logs/tests."""
    now = time.time() if now is None else now
    out: dict[str, dict] = {}
    for host, st in _stats.items():
        src = source_of(host)
        d = out.setdefault(src, dict(source=src, down=False, error="", requests=0, retries=0,
                                     failures=0, peak=0, hosts=[]))
        d["hosts"].append(host)
        d["requests"] += st.requests
        d["retries"] += st.retries
        d["failures"] += st.failures
        d["peak"] = max(d["peak"], st.peak)
        if st.down_since is not None and now - st.last_failure < DOWN_FOR:
            d["down"] = True
            d["error"] = st.last_error
    return out


def down_sources(now: float | None = None) -> list[str]:
    return sorted(s for s, d in status(now).items() if d["down"])


def setup_logging() -> None:
    if os.environ.get("LEXNAV_NET_LOG") and not log.handlers:
        h = logging.StreamHandler()
        h.setFormatter(logging.Formatter("%(asctime)s %(name)s %(levelname)s %(message)s"))
        log.addHandler(h)
        log.setLevel(logging.INFO)
