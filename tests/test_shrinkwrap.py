"""shrinkwrap.legal is paused (launch plan 1.1, E9): without RIS_NAVIGATOR_SHRINKWRAP=1 the core
must never send a request to api.shrinkwrap.legal – not for summaries, not for law lookup."""

import httpx

from ris_core import Document, Hit, Kind, Navigator, Store, shrinkwrap
from ris_core.bridge import Bridge


def recorder():
    seen: list[str] = []

    def handler(request: httpx.Request):
        seen.append(str(request.url))
        return httpx.Response(200, json=[])

    return seen, httpx.AsyncClient(transport=httpx.MockTransport(handler))


def decision() -> Hit:
    return Hit("JJT_20250101_OGH0002_0040OB00008_25T0000_000", Kind.DECISION, "OGH 4 Ob 8/25t",
               court_app="Justiz", doc_type="Text")


async def test_paused_by_default(monkeypatch):
    monkeypatch.setattr(shrinkwrap, "ENABLED", False)
    seen, http = recorder()
    nav = Navigator(Store(":memory:"), http=http)

    async def no_ris(name):
        return []

    monkeypatch.setattr(nav.ris, "find_laws", no_ris)

    assert await shrinkwrap.fetch(http, "Justiz", decision().doc_id) is None
    assert await shrinkwrap.laws(http, "ABGB") == []
    s = await nav.summary(decision())
    assert not s.available and s.message == shrinkwrap.PAUSED
    assert await nav.resolve_law("ABGB") == []
    assert not any("shrinkwrap" in u for u in seen), seen
    await nav.aclose()


async def test_open_decision_does_not_ask_for_summary(monkeypatch):
    monkeypatch.setattr(shrinkwrap, "ENABLED", False)
    seen, http = recorder()
    bridge = Bridge(Navigator(Store(":memory:"), http=http))

    async def same(hit):
        return hit

    async def document(hit):
        return Document(hit.doc_id, hit.kind, hit.title, [], hit)

    monkeypatch.setattr(bridge.nav, "promote", same)
    monkeypatch.setattr(bridge.nav, "document", document)
    out = await bridge.open_hit_tui(decision())
    assert out["kind"] == "doc" and out["summary"] is False
    assert not any("shrinkwrap" in u for u in seen), seen
    await bridge.nav.aclose()


async def test_env_switch_turns_it_on(monkeypatch):
    monkeypatch.setattr(shrinkwrap, "ENABLED", True)
    seen, http = recorder()
    await shrinkwrap.laws(http, "ABGB")
    assert seen and "api.shrinkwrap.legal" in seen[0]
    await http.aclose()
