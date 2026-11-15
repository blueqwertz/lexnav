"""Per-host load limit, backoff on 429/503 and outage messages per source (plan 4.1, 4.3)."""

import asyncio
import json

import httpx
import pytest

from ris_core import Navigator, Store, net
from ris_core.api import RisClient
from ris_core.bridge import Bridge, serve
from ris_core.net import LimitedTransport, SourceUnavailable, make_client


@pytest.fixture(autouse=True)
def _reset():
    net.reset()
    yield
    net.reset()


class Slow(httpx.AsyncBaseTransport):
    """Counts concurrent requests per host; answers after a short delay."""

    def __init__(self, status=200, delay=0.01, script=None):
        self.active: dict[str, int] = {}
        self.peak: dict[str, int] = {}
        self.calls = 0
        self.status = status
        self.delay = delay
        self.script = list(script or [])

    async def handle_async_request(self, request):
        h = request.url.host
        self.calls += 1
        self.active[h] = self.active.get(h, 0) + 1
        self.peak[h] = max(self.peak.get(h, 0), self.active[h])
        try:
            await asyncio.sleep(self.delay)
        finally:
            self.active[h] -= 1
        if self.script:
            st, headers = self.script.pop(0)
            return httpx.Response(st, headers=headers, json={})
        if self.status == "down":
            raise httpx.ConnectError("Name or service not known", request=request)
        return httpx.Response(self.status, json={"ok": True})


async def no_sleep(_):
    return None


async def test_at_most_four_per_host_across_clients():
    inner = Slow(delay=0.02)
    a = httpx.AsyncClient(transport=LimitedTransport(inner))
    b = httpx.AsyncClient(transport=LimitedTransport(inner))   # second "user" on the server
    urls = [f"https://data.bka.gv.at/x/{i}" for i in range(20)] + \
           [f"https://findok.bmf.gv.at/y/{i}" for i in range(10)]
    await asyncio.gather(*[(a if i % 2 else b).get(u) for i, u in enumerate(urls)])
    assert inner.peak["data.bka.gv.at"] == net.MAX_PER_HOST == 4
    assert inner.peak["findok.bmf.gv.at"] == 4
    st = net.status()
    assert st["RIS"]["requests"] == 20 and st["RIS"]["peak"] == 4 and not st["RIS"]["down"]
    await a.aclose()
    await b.aclose()


async def test_backoff_on_429_and_503_honours_retry_after():
    waits = []

    async def sleep(s):
        waits.append(s)

    inner = Slow(script=[(429, {"Retry-After": "2"}), (503, {}), (200, {})])
    c = httpx.AsyncClient(transport=LimitedTransport(inner, sleep=sleep))
    r = await c.get("https://data.bka.gv.at/ris/api/v2.6/Bundesrecht")
    assert r.status_code == 200 and inner.calls == 3
    assert waits == [2.0, net.BACKOFF * 2]
    assert net.status()["RIS"]["retries"] == 2
    await c.aclose()


async def test_persistent_503_raises_source_unavailable():
    inner = Slow(status=503)
    c = httpx.AsyncClient(transport=LimitedTransport(inner, sleep=no_sleep))
    with pytest.raises(SourceUnavailable) as ei:
        await c.get("https://findok.bmf.gv.at/findok/api/dokumente")
    assert str(ei.value) == "Findok derzeit nicht erreichbar"
    assert inner.calls == net.RETRIES + 1
    assert net.down_sources() == ["Findok"]


async def test_connect_error_is_targeted_and_recovers():
    inner = Slow(status="down")
    c = httpx.AsyncClient(transport=LimitedTransport(inner, sleep=no_sleep))
    with pytest.raises(SourceUnavailable, match="Parlament derzeit nicht erreichbar"):
        await c.get("https://www.parlament.gv.at/x")
    assert net.down_sources() == ["Parlament"]
    inner.status = 200
    await c.get("https://www.parlament.gv.at/x")
    assert net.down_sources() == []
    await c.aclose()


async def test_ris_client_keeps_targeted_message():
    inner = Slow(status=503)
    ris = RisClient(make_client("test", inner))
    ris.http._transport._sleep = no_sleep
    with pytest.raises(SourceUnavailable, match="^RIS derzeit nicht erreichbar$"):
        await ris.search("Bundesrecht", {"Titel": "ABGB"})
    assert inner.calls == net.RETRIES + 1          # no second retry loop on top
    await ris.http.aclose()


async def test_search_outcome_and_bridge_error_name_the_source():
    inner = Slow(status="down")
    nav = Navigator(Store(":memory:"), http=make_client("test", inner))
    nav.llm = type("NoAI", (), {"available": False, "error": None})()
    out = await nav.search("RV/3100783/2020", use_ai=False)
    assert out.message == "Findok derzeit nicht erreichbar"

    q: asyncio.Queue[str] = asyncio.Queue()
    replies: list[dict] = []
    bridge = Bridge(nav)

    async def boom(data, emit):
        raise SourceUnavailable("EUR-Lex")
    bridge.op_parse = boom      # any op raising the outage
    task = asyncio.create_task(serve(q.get, lambda line: replies.append(json.loads(line)), bridge))
    q.put_nowait(json.dumps({"id": "1", "op": "parse", "data": {}}))
    q.put_nowait(json.dumps({"id": "2", "op": "sources", "data": {}}))
    for _ in range(100):
        if len(replies) >= 2:
            break
        await asyncio.sleep(0.01)
    q.put_nowait("")
    await asyncio.wait_for(task, 3)
    err = next(r for r in replies if r["id"] == "1")
    assert err == {"id": "1", "error": "EUR-Lex derzeit nicht erreichbar",
                   "error_type": "SourceUnavailable", "source": "EUR-Lex"}
    src = next(r for r in replies if r["id"] == "2")["result"]
    assert src["down"] == ["Findok"] and "hits" in src["cache"]
