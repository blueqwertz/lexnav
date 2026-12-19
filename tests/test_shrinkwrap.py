"""Individual summaries are requested explicitly and reused from the cache."""


import httpx

from ris_core import Document, Hit, Kind, Navigator, Store, shrinkwrap
from ris_core.bridge import Bridge


def recorder():
    seen: list[str] = []

    def handler(request: httpx.Request):
        seen.append(str(request.url))
        return httpx.Response(200, json={"summary": {"sachverhalt": "Ein Testfall."}})

    return seen, httpx.AsyncClient(transport=httpx.MockTransport(handler))


def decision() -> Hit:
    return Hit("JJT_20250101_OGH0002_0040OB00008_25T0000_000", Kind.DECISION, "OGH 4 Ob 8/25t",
               court_app="Justiz", doc_type="Text")


async def test_disabled(monkeypatch):
    monkeypatch.setattr(shrinkwrap, "ENABLED", False)
    seen, http = recorder()
    nav = Navigator(Store(":memory:"), http=http)

    async def no_ris(name):
        return []

    monkeypatch.setattr(nav.ris, "find_laws", no_ris)

    assert await shrinkwrap.fetch(http, "Justiz", decision().doc_id) is None
    s = await nav.summary(decision())
    assert not s.available and s.message == shrinkwrap.PAUSED
    assert await nav.resolve_law("ABGB") == []
    assert not any("shrinkwrap" in u for u in seen), seen
    await nav.aclose()


async def test_open_decision_does_not_ask_for_summary(monkeypatch):
    monkeypatch.setattr(shrinkwrap, "ENABLED", True)
    seen, http = recorder()
    bridge = Bridge(Navigator(Store(":memory:"), http=http))

    async def same(hit):
        return hit

    async def document(hit):
        return Document(hit.doc_id, hit.kind, hit.title, [], hit)

    monkeypatch.setattr(bridge.nav, "promote", same)
    monkeypatch.setattr(bridge.nav, "document", document)
    out = await bridge.open_hit_tui(decision())
    assert out["kind"] == "doc" and out["summary"] is True
    assert out["doc"]["summary_available"] is True
    assert not any("shrinkwrap" in u for u in seen), seen
    await bridge.nav.aclose()


async def test_explicit_summary_is_cached_and_law_lookup_stays_on_ris(monkeypatch):
    monkeypatch.setattr(shrinkwrap, "ENABLED", True)
    seen, http = recorder()
    nav = Navigator(Store(":memory:"), http=http)

    async def no_ris(name):
        return []

    monkeypatch.setattr(nav.ris, "find_laws", no_ris)
    try:
        assert await nav.resolve_law("ABGB") == []
        hit = decision()
        for bad_id in ("../norm/laws", "JJR_2025", "a,b"):
            assert await shrinkwrap.fetch(http, "Justiz", bad_id) is None
        assert seen == []
        for _ in range(2):
            result = await nav.summary(hit)
            assert result.available and result.sections == [("Sachverhalt", "Ein Testfall.")]
        assert seen == [f"{shrinkwrap.API}/case-law/shrinkwrap/Justiz/{hit.doc_id}"]
    finally:
        await nav.aclose()
