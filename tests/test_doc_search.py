"""Strg+F in every document type the reader opens – real documents (tests/fixtures/docs,
regenerate with scripts/dump_doc_fixtures.py), offline."""

import json
from pathlib import Path

import pytest

from ris_core import Block, Document, Hit, Kind, LawRef, LawSession, Navigator, Store, TocEntry
from ris_core.bridge import Bridge

FIX = Path(__file__).parent / "fixtures" / "docs"


def load_doc(d: dict) -> Document:
    h = d.get("hit")
    hit = None
    if h:
        hit = Hit(**{k: v for k, v in h.items() if k != "kind"}, kind=Kind(h["kind"]))
    return Document(d["doc_id"], Kind(d["kind"]), d["title"], [Block(**b) for b in d["blocks"]], hit,
                    d.get("heading"), [tuple(x) for x in d.get("meta") or []])


def bridge() -> Bridge:
    b = Bridge(Navigator(Store(":memory:")))
    b.units = "codepoint"
    return b


async def doc_hits(name: str, query: str) -> tuple[Document, list[dict]]:
    data = json.loads((FIX / f"{name}.json").read_text())
    b = bridge()
    doc = load_doc(data["doc"])
    b.remember_doc(doc)
    events = []
    done = await b.dispatch("doc_search", {"doc_id": doc.doc_id, "text": query}, events.append)
    hits = [m for e in events for m in e]
    assert done["matches"] == len(hits)
    await b.nav.aclose()
    return doc, hits


def kinds(hits):
    return [(h["kind"], h["kind_label"]) for h in hits]


def hit_text(doc, h):
    return doc.blocks[h["block"]].text[h["start"]:h["end"]]


@pytest.mark.parametrize("name,heading,text", [
    ("ogh_text", "Rechtliche Beurteilung", "Revisionsrekurs"),
    ("ogh_rs", "Entscheidungstexte", "Beschäftigung"),
    ("vfgh", "Begründung", "Einkommensteuergesetz"),
    ("vwgh", "Begründung", "Revisionswerber"),
    ("bvwg", "Spruch", "Bundesverwaltungsgericht"),
    ("bfg", "Entscheidungsgründe", "Beschwerde"),
    ("eugh", "Rechtlicher Rahmen", "Vorabentscheidungsersuchen"),
    ("bgbl_auth", "Zivilrechtliches", "Konsumentenschutzgesetz"),
])
async def test_single_documents_headings_and_text(name, heading, text):
    doc, hits = await doc_hits(name, heading)
    hs = [h for h in hits if h["kind"] == "heading"]
    assert hs and hs[0]["kind_label"] == "Überschrift"
    assert doc.blocks[hs[0]["block"]].style in ("h1", "h2", "h3", "ptitle")
    assert hit_text(doc, hs[0]).lower() == heading.lower()
    doc, hits = await doc_hits(name, text)
    ts = [h for h in hits if h["kind"] == "text"]
    assert ts and all(hit_text(doc, h).lower() == text.lower() for h in ts)
    assert all(h["index"] == -1 for h in hits)
    # positions ascend (Enter = next hit after the cursor relies on reading order)
    pos = [(h["block"], h["start"]) for h in hits]
    assert pos == sorted(pos)
    # the column shows the heading the hit is under, the excerpt marks the hit
    h = ts[0]
    assert h["entry"]["section"] and h["excerpt"][h["excerpt_start"]:h["excerpt_end"]].lower() == text.lower()


async def test_eugh_paragraph_numbers():
    doc, hits = await doc_hits("eugh", "Rn 45")
    (h,) = [x for x in hits if x["kind"] == "section"]
    assert h["kind_label"] == "Rn" and hit_text(doc, h) == "45"
    assert doc.blocks[h["block"]].text.startswith("45")
    doc, bare = await doc_hits("eugh", "45")                       # bare number: also the Rn
    assert any(x["kind"] == "section" and x["block"] == h["block"] for x in bare)
    assert any(x["kind"] == "text" for x in bare)                  # '45' elsewhere in the text


async def test_vwgh_single_space_paragraph_numbers():
    doc, hits = await doc_hits("vwgh", "Rn 1")
    (h,) = [x for x in hits if x["kind"] == "section"]
    assert doc.blocks[h["block"]].text.startswith("1 Der Revisionswerber")


async def test_bgbl_pdf_paragraph_lines_in_one_block():
    doc, hits = await doc_hits("bgbl_pdf", "§ 2")
    secs = [h for h in hits if h["kind"] == "section"]
    assert secs and all(h["kind_label"] == "§" for h in secs)
    t = doc.blocks[secs[0]["block"]].text
    assert t[secs[0]["start"]:secs[0]["end"]] == "§ 2"
    assert t[secs[0]["end"]] == "."                                # '§ 2.' – not '§ 20'
    assert not any(h["kind"] == "text" and h["block"] == secs[0]["block"] and h["start"] == secs[0]["start"]
                   for h in hits)                                  # not repeated as text
    _, art = await doc_hits("bgbl_pdf", "Artikel I")
    assert art and art[0]["kind_label"] == "Art."


async def test_bgbl_auth_artikel():
    doc, hits = await doc_hits("bgbl_auth", "Art. 1")
    (h,) = [x for x in hits if x["kind"] == "section"]           # the heading 'Artikel 1'
    assert h["kind_label"] == "Art." and doc.blocks[h["block"]].text == "Artikel 1"
    assert not any(x["kind"] == "heading" and x["block"] == h["block"] for x in hits)


# ---------------------------------------------------------------------- sessions
async def session_hits(name: str, query: str, start: str | None = None):
    data = json.loads((FIX / f"{name}.json").read_text())
    b = bridge()
    law = LawRef(data["law"]["gesetzesnummer"], data["law"]["abbr"], data["law"]["title"])
    entries = [TocEntry(**e) for e in data["entries"]]
    session = LawSession(law, entries, complete=True)
    loaded = {d["index"]: load_doc(d["doc"]) for d in data["docs"]}

    async def open_law(law_, focus=None):
        return session

    async def law_document(s, idx):   # §§ outside the fixture: just their heading
        if idx in loaded:
            return loaded[idx]
        e = s.entries[idx]
        return Document(e.doc_id, Kind.NORM, e.section, [Block("h2", e.section)], None)

    b.nav.open_law = open_law
    b.nav.law_document = law_document
    await b.session_open(law)
    events = []
    await b.dispatch("session_search", {"key": law.gesetzesnummer, "text": query, "start": start}, events.append)
    await b.nav.aclose()
    return entries, loaded, [m for e in events if isinstance(e, list) for m in e]


async def test_findok_randzahl_and_sections():
    entries, loaded, hits = await session_hits("findok_estr", "Rz 102")
    (h,) = [x for x in hits if x["kind"] == "section"]
    assert h["kind_label"] == "Rz" and h["block"] >= 0
    assert loaded[h["index"]].blocks[h["block"]].text == "Rz 102"
    _, _, hits = await session_hits("findok_estr", "liebhaberei")
    toc = [x for x in hits if x["block"] == -1]
    assert toc and toc[0]["kind_label"] == "Gliederung" and "Liebhaberei" in toc[0]["entry"]["section"]
    # the section's own h2 is not listed twice
    assert not any(x["block"] >= 0 and x["kind"] == "heading" and x["index"] == toc[0]["index"]
                   and loaded.get(x["index"]) and loaded[x["index"]].blocks[x["block"]].text == "2.2 Liebhaberei"
                   for x in hits)
    assert any(x["kind"] == "text" for x in hits)


async def test_regierungsvorlage_documents_and_text():
    entries, loaded, hits = await session_hits("rv", "erläuterungen")
    toc = [x for x in hits if x["block"] == -1]
    assert toc and toc[0]["entry"]["section"] == "Erläuterungen" and toc[0]["kind_label"] == "Gliederung"
    _, _, hits = await session_hits("rv", "Handelsstatistisch")
    assert any(x["kind"] in ("heading", "text") and x["block"] >= 0 for x in hits)


async def test_eu_act_articles_headings_text():
    entries, loaded, hits = await session_hits("eu_dsgvo", "Art. 6")
    assert hits[0]["kind"] == "section" and hits[0]["entry"]["section"] == "Art 6"
    assert hits[0]["kind_label"] == "Art."
    _, _, hits = await session_hits("eu_dsgvo", "Rechtmäßigkeit")
    kinds_ = {x["kind"] for x in hits}
    assert "heading" in kinds_ and "text" in kinds_


# ---------------------------------------------------------------------- recordings for go test
# apps/tui replays these bridge answers (fixture document + query → hits), so the Go flow tests
# per document type use exactly what the core returns. REGEN=1 uv run pytest tests/test_doc_search.py
CASES = {
    "ogh_text": "Revisionsrekurs", "ogh_rs": "Beschäftigung", "vfgh": "Einkommensteuergesetz",
    "vwgh": "Revision", "bvwg": "Bundesverwaltungsgericht", "bfg": "Beschwerde", "eugh": "Rn 45",
    "bgbl_auth": "Art. 1", "bgbl_pdf": "§ 2",
    "findok_estr": "Rz 102", "rv": "Handelsstatistisch", "eu_dsgvo": "Rechtmäßigkeit",
}
REC = FIX / "hits"


@pytest.mark.parametrize("name", sorted(CASES))
async def test_recorded_hits_up_to_date(name):
    import os
    data = json.loads((FIX / f"{name}.json").read_text())
    if data["kind"] == "doc":
        _, hits = await doc_hits(name, CASES[name])
    else:
        _, _, hits = await session_hits(name, CASES[name])
    assert hits, f"{name}: no hits for {CASES[name]!r}"
    path = REC / f"{name}.json"
    rec = dict(query=CASES[name], hits=hits)
    if os.environ.get("REGEN"):
        REC.mkdir(exist_ok=True)
        path.write_text(json.dumps(rec, ensure_ascii=False, indent=1))
    assert json.loads(path.read_text()) == json.loads(json.dumps(rec)), f"{path} outdated – REGEN=1"
