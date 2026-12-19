"""Server-wide in-memory response cache with request coalescing, as an httpx transport.

Sits in front of the network (outermost, around ``net.LimitedTransport``): identical GET
requests to the source APIs (RIS, Findok, EUR-Lex, Parliament) are answered from memory for
every user, and concurrent identical requests wait for one upstream call instead of sending
their own. Only anonymous, successful, cookie-free responses are kept; the SQLite cache in
``store.py`` is unaffected.
"""

from __future__ import annotations

import asyncio
import os
import time
from collections import OrderedDict

import httpx

from .net import wants_fresh_source

# Hop-by-hop and encoding headers that no longer describe the body once it was decoded and
# re-wrapped; httpx sets Content-Length itself from the body.
_DROP_HEADERS = ("content-encoding", "content-length", "transfer-encoding")


class ResponseCache(httpx.AsyncBaseTransport):
    def __init__(self, inner: httpx.AsyncBaseTransport, ttl: float = 600.0, max_entries: int = 512,
                 max_bytes: int = 64 * 1024 * 1024, max_body: int = 4 * 1024 * 1024,
                 clock=time.monotonic):
        self.inner = inner
        self.ttl = ttl
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self.max_body = max_body
        self.clock = clock
        # key -> (expires, status, headers, body); insertion order is LRU order.
        self._entries: OrderedDict[str, tuple[float, int, list[tuple[str, str]], bytes]] = OrderedDict()
        self._bytes = 0
        # key -> future resolving to the stored value of the leader, or None when the leader
        # produced nothing shareable (failure, uncacheable response); waiters then retry.
        self._inflight: dict[str, asyncio.Future] = {}
        self.hits = 0
        self.misses = 0
        self.coalesced = 0

    # ------------------------------------------------------------------ transport

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if wants_fresh_source() or not _cacheable_request(request):
            return await self.inner.handle_async_request(request)
        key = _key(request)
        while True:
            entry = self._get(key)
            if entry is not None:
                self.hits += 1
                return _build(entry[1:], request)
            pending = self._inflight.get(key)
            if pending is None:
                break
            self.coalesced += 1
            # shield: a cancelled waiter must not cancel the future the others wait on.
            shared = await asyncio.shield(pending)
            if shared is not None:
                return _build(shared, request)
            # The leader failed or produced nothing shareable: loop and retry ourselves.

        fut = asyncio.get_running_loop().create_future()
        self._inflight[key] = fut
        self.misses += 1
        shared = None
        try:
            response, shared = await self._fetch(request, key)
            return response
        finally:
            if self._inflight.get(key) is fut:
                del self._inflight[key]
            if not fut.done():
                fut.set_result(shared)

    async def aclose(self) -> None:
        await self.inner.aclose()

    # ------------------------------------------------------------------ leader path

    async def _fetch(self, request: httpx.Request, key: str):
        """Fetch upstream. Returns (response for the leader, value to share or None)."""
        response = await self.inner.handle_async_request(request)
        if not self._storable_head(response):
            return response, None
        try:
            body = await response.aread()  # decoded content
        finally:
            await response.aclose()
        headers = [(k, v) for k, v in response.headers.multi_items()
                   if k.lower() not in _DROP_HEADERS]
        fresh = httpx.Response(response.status_code, headers=headers, content=body, request=request)
        value = (response.status_code, headers, body)
        if len(body) > self.max_body or len(body) > self.max_bytes:
            return fresh, None
        self._put(key, value)
        return fresh, value

    def _storable_head(self, response: httpx.Response) -> bool:
        if response.status_code != 200 or "set-cookie" in response.headers:
            return False
        if response.headers.get("content-type", "").startswith("text/event-stream"):
            return False
        directives = {d.strip().split("=")[0].lower()
                      for d in response.headers.get("cache-control", "").split(",")}
        # "private" is per-user by definition, so it must not go into a server-wide cache.
        if directives & {"no-store", "private"}:
            return False
        length = response.headers.get("content-length")
        return not (length is not None and length.isdigit() and int(length) > self.max_body)

    # ------------------------------------------------------------------ storage (LRU + TTL)

    def _get(self, key: str):
        entry = self._entries.get(key)
        if entry is None:
            return None
        if entry[0] <= self.clock():
            self._drop(key)
            return None
        self._entries.move_to_end(key)
        return entry

    def _put(self, key: str, value) -> None:
        status, headers, body = value
        if key in self._entries:
            self._drop(key)
        self._entries[key] = (self.clock() + self.ttl, status, headers, body)
        self._bytes += len(body)
        while self._entries and (len(self._entries) > self.max_entries or self._bytes > self.max_bytes):
            oldest = next(iter(self._entries))
            self._drop(oldest)

    def _drop(self, key: str) -> None:
        entry = self._entries.pop(key)
        self._bytes -= len(entry[3])


def _cacheable_request(request: httpx.Request) -> bool:
    # Event streams (Findok search) are read incrementally and may stay open: never buffer them.
    return (request.method == "GET"
            and "authorization" not in request.headers
            and "cookie" not in request.headers
            and "text/event-stream" not in request.headers.get("accept", ""))


def _key(request: httpx.Request) -> str:
    return f"{request.method} {request.url!s} accept={request.headers.get('accept', '')}"


def _build(value, request: httpx.Request) -> httpx.Response:
    status, headers, body = value
    return httpx.Response(status, headers=list(headers), content=body, request=request)


def from_env(inner: httpx.AsyncBaseTransport) -> httpx.AsyncBaseTransport:
    """LEXNAV_RESPONSE_CACHE_TTL (seconds, default 600; 0 disables) and
    LEXNAV_RESPONSE_CACHE_MB (default 64) configure the cache; disabled returns ``inner``."""
    ttl = float(os.environ.get("LEXNAV_RESPONSE_CACHE_TTL", "600"))
    if ttl <= 0:
        return inner
    megabytes = float(os.environ.get("LEXNAV_RESPONSE_CACHE_MB", "64"))
    return ResponseCache(inner, ttl=ttl, max_bytes=int(megabytes * 1024 * 1024))
