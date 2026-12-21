import json

import httpx
import pytest

from ris_core import Navigator, Store, findok

LIST = [{"id": "g", "konsehs": [
    {"abkuerzung": None, "titel": "EStR 2000, Einkommensteuerrichtlinien 2000"},
    {"abkuerzung": None, "titel": "VPR 2010, Verrechnungspreisrichtlinien 2010"},
    {"abkuerzung": None, "titel": "VPR 2021, Verrechnungspreisrichtlinien 2021"},
    {"abkuerzung": "GMSR", "titel": "GMSR, Mindestbesteuerung"},
    "kaputt", {"titel": None},
]}, None, {"konsehs": "kaputt"}]
ESTR = {"konsehId": "k1", "titel": "EStR 2000, Einkommensteuerrichtlinien 2000",
        "inhaltsdokumentData": {"ueberschriften": [
            {"segmentId": "s1", "linkText": "2.2 Liebhaberei", "randzahlen": "(Rz 100 - 110)"}]}}


@pytest.mark.parametrize("name, want", [
    ("EStR", "EStR 2000"), ("estr", "EStR 2000"), ("EStR 2000", "EStR 2000"), ("VPR", "VPR 2021"),
    ("gmsr", "GMSR"), ("EStR 1988", None), ("ESt", None), ("", None), ("  ", None),
])
def test_match_richtlinie(name, want):
    abbrs = ["EStR 2000", "VPR 2010", "VPR 2021", "GMSR"]
    assert findok.match_richtlinie(name, abbrs) == want


@pytest.fixture
async def nav():
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        path, params = request.url.path, request.url.params
        calls.append(path + ("?" + params["abkz"] if "abkz" in params else ""))
        if path.endswith("/richtlinien/materieGruppe"):
            return httpx.Response(200, json=LIST)
        if path.endswith("/volltext/abkz") and params["abkz"] == "EStR 2000":
            return httpx.Response(200, content=json.dumps(ESTR).encode())
        return httpx.Response(404)          # /api/dokumente is down, unknown abbreviations

    store = Store(":memory:")
    nav = Navigator(store)
    await nav.http.aclose()
    nav.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    nav.calls = calls
    yield nav
    await nav.aclose()
    store.db.close()


async def test_richtlinie_resolves_without_search(nav):
    o = await nav.search("EStR Rz 102", use_ai=False)
    assert o.open_hit and o.open_hit.doc_id == "s1" and o.law.abbr == "EStR 2000"
    assert "/findok/api/richtlinien/materieGruppe" in nav.calls
    nav.calls.clear()
    o = await nav.search("estr rz 105", use_ai=False)
    assert o.open_hit and o.open_hit.doc_id == "s1"
    assert "/findok/api/richtlinien/materieGruppe" not in nav.calls


async def test_unknown_richtlinie_says_so(nav):
    o = await nav.search("GrEStR Rz 1", use_ai=False)
    assert not o.open_hit and o.message == "Richtlinie 'GrEStR' nicht in Findok gefunden"
