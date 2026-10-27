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
