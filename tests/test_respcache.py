import asyncio
import gzip
import json

import httpx
import pytest

from ris_core.respcache import ResponseCache, from_env


def _client(handler, **kwargs) -> tuple[httpx.AsyncClient, ResponseCache, list]:
    calls: list[httpx.Request] = []

    async def counting(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return await handler(request, len(calls))

    cache = ResponseCache(httpx.MockTransport(counting), **kwargs)
    return httpx.AsyncClient(transport=cache), cache, calls


async def _ok(request, n):
    return httpx.Response(200, json={"n": n}, headers={"content-type": "application/json"})


async def test_second_identical_get_is_a_hit():
    client, cache, calls = _client(_ok)
    first = await client.get("https://example.test/api?q=a")
    second = await client.get("https://example.test/api?q=a")
    assert first.json() == second.json() == {"n": 1}
    assert len(calls) == 1
    assert (cache.hits, cache.misses) == (1, 1)


async def test_different_url_or_accept_is_a_miss():
    client, _, calls = _client(_ok)
    await client.get("https://example.test/api?q=a")
    await client.get("https://example.test/api?q=b")
    await client.get("https://example.test/api?q=a", headers={"Accept": "text/html"})
    assert len(calls) == 3


async def test_ttl_expiry_with_fake_clock():
    now = [0.0]
    client, _, calls = _client(_ok, ttl=10, clock=lambda: now[0])
    await client.get("https://example.test/a")
    now[0] = 9.0
    await client.get("https://example.test/a")
    assert len(calls) == 1
    now[0] = 11.0
    response = await client.get("https://example.test/a")
    assert len(calls) == 2
    assert response.json() == {"n": 2}


async def test_post_is_not_cached():
    client, _, calls = _client(_ok)
    await client.post("https://example.test/a", json={"x": 1})
    await client.post("https://example.test/a", json={"x": 1})
    assert len(calls) == 2


async def test_request_with_authorization_or_cookie_is_not_cached():
    client, _, calls = _client(_ok)
    await client.get("https://example.test/a", headers={"Authorization": "Bearer t"})
    await client.get("https://example.test/a", headers={"Authorization": "Bearer t"})
    await client.get("https://example.test/a", headers={"Cookie": "s=1"})
    await client.get("https://example.test/a", headers={"Cookie": "s=1"})
    assert len(calls) == 4


async def test_non_200_is_not_cached():
    async def handler(request, n):
        return httpx.Response(503, text="busy")

    client, _, calls = _client(handler)
    assert (await client.get("https://example.test/a")).status_code == 503
    assert (await client.get("https://example.test/a")).status_code == 503
    assert len(calls) == 2


async def test_set_cookie_is_not_cached():
    async def handler(request, n):
        return httpx.Response(200, text=f"n={n}", headers={"Set-Cookie": "sid=1"})

    client, _, calls = _client(handler)
    await client.get("https://example.test/a")
    await client.get("https://example.test/a")
    assert len(calls) == 2


async def test_no_store_and_private_are_not_cached():
    async def handler(request, n):
        cc = "no-store" if request.url.path == "/ns" else "private, max-age=60"
        return httpx.Response(200, text="x", headers={"Cache-Control": cc})

    client, _, calls = _client(handler)
    await client.get("https://example.test/ns")
    await client.get("https://example.test/ns")
    await client.get("https://example.test/private")
    await client.get("https://example.test/private")
    assert len(calls) == 4


async def test_lru_eviction_by_entries():
    client, _, calls = _client(_ok, max_entries=2)
    await client.get("https://example.test/a")  # a
    await client.get("https://example.test/b")  # a, b
    await client.get("https://example.test/c")  # b, c (a evicted)
    assert len(calls) == 3
    await client.get("https://example.test/a")  # miss, evicts b
    assert len(calls) == 4
    await client.get("https://example.test/c")  # still cached
    assert len(calls) == 4


async def test_lru_eviction_by_bytes():
    async def handler(request, n):
        return httpx.Response(200, content=b"x" * 6)

    client, cache, calls = _client(handler, max_bytes=10)
    await client.get("https://example.test/a")
    await client.get("https://example.test/b")  # 12 bytes total -> a evicted
    assert cache._bytes == 6
    await client.get("https://example.test/a")
    assert len(calls) == 3


async def test_oversized_body_is_not_cached():
    async def handler(request, n):
        return httpx.Response(200, content=b"x" * 100)

    client, cache, calls = _client(handler, max_body=50)
    await client.get("https://example.test/a")
    await client.get("https://example.test/a")
    assert len(calls) == 2
    assert cache._bytes == 0


async def test_concurrent_identical_gets_are_coalesced():
    entered = asyncio.Event()
    release = asyncio.Event()

    async def handler(request, n):
        entered.set()
        await release.wait()
        return httpx.Response(200, json={"n": n})

    client, cache, calls = _client(handler)
    leader = asyncio.create_task(client.get("https://example.test/slow"))
    await entered.wait()
    waiters = [asyncio.create_task(client.get("https://example.test/slow")) for _ in range(4)]
    for _ in range(3):
        await asyncio.sleep(0)
    assert cache.coalesced == 4
    release.set()
    responses = await asyncio.wait_for(asyncio.gather(leader, *waiters), timeout=5)
    assert len(calls) == 1
    assert all(r.json() == {"n": 1} for r in responses)


async def test_in_flight_failure_propagates_without_hanging():
    entered = asyncio.Event()
    release = asyncio.Event()

    async def handler(request, n):
        if n == 1:
            entered.set()
            await release.wait()
            raise httpx.ConnectError("boom")
        return httpx.Response(200, json={"n": n})

    client, cache, calls = _client(handler)
    leader = asyncio.create_task(client.get("https://example.test/flaky"))
    await entered.wait()
    waiters = [asyncio.create_task(client.get("https://example.test/flaky")) for _ in range(3)]
    for _ in range(3):
        await asyncio.sleep(0)
    release.set()
    results = await asyncio.wait_for(asyncio.gather(leader, *waiters, return_exceptions=True), timeout=5)
    assert isinstance(results[0], httpx.ConnectError)
    # Waiters retry themselves: one of them leads the second upstream call, the rest coalesce on it.
    assert all(isinstance(r, httpx.Response) and r.json() == {"n": 2} for r in results[1:])
    assert len(calls) == 2
    assert cache._inflight == {}


async def test_gzip_upstream_is_decoded_for_every_caller():
    payload = {"treffer": list(range(50))}

    async def handler(request, n):
        return httpx.Response(200, content=gzip.compress(json.dumps(payload).encode()),
                              headers={"Content-Encoding": "gzip", "Content-Type": "application/json"})

    client, _, calls = _client(handler)
    first = await client.get("https://example.test/gz")
    second = await client.get("https://example.test/gz")
    assert first.json() == second.json() == payload
    assert second.headers.get("content-encoding") is None
    assert len(calls) == 1


async def test_aclose_closes_inner():
    closed = []

    class Inner(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            return httpx.Response(200)

        async def aclose(self):
            closed.append(True)

    await ResponseCache(Inner()).aclose()
    assert closed == [True]


def test_from_env_ttl_zero_returns_inner(monkeypatch):
    inner = httpx.MockTransport(lambda request: httpx.Response(200))
    monkeypatch.setenv("LEXNAV_RESPONSE_CACHE_TTL", "0")
    assert from_env(inner) is inner


def test_from_env_enabled_by_default(monkeypatch):
    monkeypatch.delenv("LEXNAV_RESPONSE_CACHE_TTL", raising=False)
    monkeypatch.setenv("LEXNAV_RESPONSE_CACHE_MB", "2")
    inner = httpx.MockTransport(lambda request: httpx.Response(200))
    cache = from_env(inner)
    assert isinstance(cache, ResponseCache)
    assert cache.ttl == 600.0
    assert cache.max_bytes == 2 * 1024 * 1024


async def test_event_streams_bypass_the_cache():
    calls = 0

    async def handler(request):
        nonlocal calls
        calls += 1
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, content=b"data: {}\n\n")

    cache = ResponseCache(httpx.MockTransport(handler))
    async with httpx.AsyncClient(transport=cache) as client:
        for _ in range(2):
            await client.get("https://example.test/sse", headers={"Accept": "text/event-stream"})
        for _ in range(2):
            await client.get("https://example.test/sse2")
    assert calls == 4
