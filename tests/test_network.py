"""Smoke tests against the real services. Not run by default: `uv run pytest -m network`."""

from __future__ import annotations

import pytest

from ris_core import Kind, Navigator, Store

pytestmark = pytest.mark.network


@pytest.fixture
async def nav():
    n = Navigator(Store(":memory:"))
    n.llm = type("NoAI", (), {"available": False, "error": None})()
    yield n
    await n.aclose()


async def test_findok_richtlinie_rz(nav):
    out = await nav.search("estr rz 102", use_ai=False)
    assert out.law and out.law.gesetzesnummer.startswith("findok:EStR")
    s = await nav.open_law(out.law, out.open_hit)
    d = await nav.law_document(s, s.index_of(out.open_hit.doc_id))
    assert any(b.text == "Rz 102" for b in d.blocks)


async def test_findok_bfg_gz(nav):
    out = await nav.search("RV/3100783/2020", use_ai=False)
    assert out.open_hit is not None
    d = await nav.document(out.open_hit)
    assert d.blocks and out.open_hit.gz == "RV/3100783/2020"


async def test_findok_bmf_gz(nav):
    out = await nav.search("BMF-010203/0252-VI/6/2013", use_ai=False)
    assert out.hits and all(h.kind is Kind.FINDOK for h in out.hits)


async def test_findok_promote_richtlinie_toc_hit(nav):
    out = await nav.search("findok liebhaberei", use_ai=False)
    toc = next(h for h in out.hits if h.title.startswith("LRL 2012") and "Inhalt" in h.title)
    h = await nav.promote(toc)
    assert h.gesetzesnummer == "findok:LRL 2012"


async def test_rv_by_number_overview_and_references(nav):
    out = await nav.search("rv 951 xxvii", use_ai=False)
    assert out.law and out.law.source == "parl"
    s = await nav.open_law(out.law, out.open_hit)
    assert s.entries[0].section == "Überblick" and any("Erläuterungen" in e.section for e in s.entries)
    d = await nav.law_document(s, 0)
    assert any("Kartellgesetz 2005" in b.text for b in d.blocks)
    refs = await nav.references(s.law, d)
    assert [r.meta.get("law_name") for r in refs][:2] == ["Kartellgesetz 2005", "Wettbewerbsgesetz"]
    o = await nav.open_law_name("Handelsstatistische Gesetz 1995")
    assert o.law and o.law.abbr == "HStG 1995"


async def test_rv_title_search(nav):
    out = await nav.search("rv kartell", use_ai=False)
    assert any("951 d.B. XXVII" in h.subtitle for h in out.hits)


async def test_eu_article_consolidated(nav):
    out = await nav.search("art 6 dsgvo", use_ai=False)
    s = await nav.open_law(out.law, out.open_hit)
    assert s.info["used"].startswith("02016R0679-")
    d = await nav.law_document(s, s.index_of(out.open_hit.doc_id))
    assert d.heading == "Rechtmäßigkeit der Verarbeitung"
    assert any(b.style == "li" and b.text.startswith("a) ") for b in d.blocks)


async def test_eu_treaty_article(nav):
    out = await nav.search("art 47 grc", use_ai=False)
    s = await nav.open_law(out.law, out.open_hit)
    d = await nav.law_document(s, s.index_of(out.open_hit.doc_id))
    assert d.heading and "Rechtsbehelf" in d.heading


async def test_eu_case_and_ecli(nav):
    out = await nav.search("C-311/18", use_ai=False)
    assert out.open_hit.meta["celex"] == "62018CJ0311"
    out = await nav.search("ECLI:EU:C:2020:559", use_ai=False)
    assert out.open_hit.meta["celex"] == "62018CJ0311"
    d = await nav.document(out.open_hit)
    assert any(b.text.startswith("1  ") for b in d.blocks)


async def test_eu_search_and_references(nav):
    out = await nav.search("eu datenschutz-grundverordnung", use_ai=False)
    assert any(h.meta["celex"] == "32016R0679" for h in out.hits)
    refs = await nav.references(nav._eu_law("32016R0679", "DSGVO", None), None)
    assert any(h.meta.get("badge") == "EuGH" for h in refs)


@pytest.mark.parametrize("text,abbr,section", [
    ("27 estg", "EStG 1988", "§ 27"), ("6 ustg", "UStG 1994", "§ 6"), ("11 kstg 1988", "KStG 1988", "§ 11"),
    ("3 stgb", "StGB", "§ 3"), ("4 asvg", "ASVG", "§ 4"), ("1 bao", "BAO", "§ 1"),
])
async def test_short_names_resolve_to_current_law(nav, text, abbr, section):
    out = await nav.search(text, use_ai=False)
    assert out.law and out.law.abbr == abbr and not out.laws
    assert out.open_hit and out.open_hit.section == section
    s = await nav.open_law(out.law, out.open_hit)
    d = await nav.law_document(s, s.index_of(out.open_hit.doc_id))     # must not raise (ebene 0.5)
    assert d.blocks
