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


async def test_ris_norm_history_and_old_bgbl(nav):
    """§ 879 ABGB: last change BGBl. Nr. 275/1992 (PDF archive), history from BrKons."""
    from ris_core import history as hist
    out = await nav.search("879 abgb", use_ai=False)
    s = await nav.open_law(out.law, out.open_hit)
    doc = await nav.law_document(s, s.index_of(out.open_hit.doc_id))
    assert hist.changed_of(doc)["last"]["label"] == "BGBl. Nr. 275/1992"
    assert hist.citation(doc) == "§ 879 ABGB idF BGBl 1992/275"
    versions = await hist.norm_history(nav, doc)
    assert versions and any(v.current for v in versions)
    bgbl = await nav.search("bgbl 275/1992", use_ai=False)
    assert bgbl.open_hit and bgbl.open_hit.doc_id == "1992_275_0"
    d = await nav.document(bgbl.open_hit)
    assert any("Fortpflanzungsmedizin" in b.text for b in d.blocks)


async def test_ris_estg_33_many_versions_and_diff(nav):
    from ris_core import history as hist
    out = await nav.search("33 estg", use_ai=False)
    s = await nav.open_law(out.law, out.open_hit)
    doc = await nav.law_document(s, s.index_of(out.open_hit.doc_id))
    versions = await hist.norm_history(nav, doc)
    assert len(versions) > 50
    a, b = versions[-3], versions[-2]
    da = await hist.version_document(nav, Hit_from(a))
    db = await hist.version_document(nav, Hit_from(b))
    d = hist.diff_docs(da, db)
    assert d["added"] + d["removed"] > 0


def Hit_from(v):
    from ris_core.bridge import hit_from
    return hit_from(v.hit)


async def test_ris_mrg_1_side_by_side_against_geltend(nav):
    from ris_core import history as hist
    out = await nav.search("1 mrg", use_ai=False)
    s = await nav.open_law(out.law, out.open_hit)
    doc = await nav.law_document(s, s.index_of(out.open_hit.doc_id))
    versions = await hist.norm_history(nav, doc)
    cur = next(v for v in versions if v.current)
    da = await hist.version_document(nav, Hit_from(versions[0]))
    db = await hist.version_document(nav, Hit_from(cur))
    rows = hist.side_by_side(da, db)["rows"]
    assert [r["new"].text for r in rows if r["new"]] == [b.text for b in db.blocks]
    assert any(r["op"] == "+" and r["new"].text.startswith("1a.") for r in rows)


async def test_abgb_load_is_limited_per_host(nav, caplog):
    """Plan 4.3: opening the ABGB (TOC + prefetch) never has more than 4 requests in flight
    per host; the log shows every request with its in-flight count."""
    import logging

    from ris_core import net
    net.reset()
    caplog.set_level(logging.INFO, logger="ris_core.net")
    out = await nav.search("abgb", use_ai=False)
    s = await nav.open_law(out.law, out.open_hit)
    await nav.load_toc(s)
    import asyncio
    await asyncio.gather(*[nav.law_document(s, i) for i in range(min(40, len(s.entries)))])
    st = net.status()["RIS"]
    assert st["requests"] > 10 and st["peak"] <= net.MAX_PER_HOST
    lines = [r.getMessage() for r in caplog.records if "in flight" in r.getMessage()]
    assert len(lines) >= st["requests"] and all(int(x.rsplit(" ", 1)[1].rstrip(")")) < net.MAX_PER_HOST for x in lines)


async def test_canary_url():
    """Plan 4.1: the daily interface watch fails (→ issue) if LEXNAV_CANARY_URL is unreachable.
    Without the variable the test checks the RIS API endpoint itself."""
    import os

    import httpx

    from ris_core.net import make_client
    url = os.environ.get("LEXNAV_CANARY_URL") or "https://data.bka.gv.at/ris/api/v2.6/Bundesrecht?Applikation=BrKons&Titel=ABGB"
    async with make_client("LexNav-watch") as c:
        r = await c.get(url)
    assert r.status_code == 200, f"{url} → HTTP {r.status_code}"
