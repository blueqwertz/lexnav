"""BGBl of the last amendment, versions (Fassungen), diff, Judikatur, watchlist – offline."""

import json
from pathlib import Path

import httpx
import pytest

from ris_core import Block, Document, Hit, Kind, LawRef, LawSession, Navigator, Store, TocEntry
from ris_core import history as hist
from ris_core.api import RisClient
from ris_core.bridge import Bridge
from ris_core.xmlparse import law_blocks

FIX = Path(__file__).parent / "fixtures" / "ris"


@pytest.mark.parametrize("text,stamm,last", [
    ("JGS Nr. 946/1811 zuletzt geändert durch BGBl. Nr. 275/1992", "JGS Nr. 946/1811", "BGBl. Nr. 275/1992"),
    ("JGS Nr. 946/1811 zuletzt geändert durch BGBl. I Nr. 110/2025 ", "JGS Nr. 946/1811", "BGBl. I Nr. 110/2025"),
    ("BGBl. Nr. 400/1988 zuletzt geändert durch BGBl. I Nr. 163/2022", "BGBl. Nr. 400/1988", "BGBl. I Nr. 163/2022"),
    ("RGBl. Nr. 113/1895 zuletzt geändert durch BGBl. II Nr. 5/2024", "RGBl. Nr. 113/1895", "BGBl. II Nr. 5/2024"),
    ("StGBl. Nr. 4/1945", "StGBl. Nr. 4/1945", None),
    ("BGBl. I Nr. 100/2005", "BGBl. I Nr. 100/2005", None),
    ("BGBl. III Nr. 12/2019 zuletzt geändert durch BGBl. III Nr. 7/2023", "BGBl. III Nr. 12/2019", "BGBl. III Nr. 7/2023"),
])
def test_parse_kundmachung(text, stamm, last):
    k = hist.parse_kundmachung(text)
    assert k.stamm.label == stamm
    assert (k.last.label if k.last else None) == last


def test_parse_kundmachung_rejects_garbage():
    assert hist.parse_kundmachung("") is None
    assert hist.parse_kundmachung("siehe Anmerkung") is None


def test_refs_query_and_cite():
    k = hist.parse_kundmachung("BGBl. Nr. 400/1988 zuletzt geändert durch BGBl. I Nr. 32/2018")
    assert k.last.query == "bgbl i 32/2018" and k.last.cite == "BGBl I 2018/32"
    assert k.stamm.cite == "BGBl 1988/400"
    assert hist.parse_kundmachung("JGS Nr. 946/1811").stamm.query is None     # no BGBl document


def norm_doc(xml_name: str, abbr: str, section: str, doc_id="NOR1") -> Document:
    blocks, meta, heading = law_blocks((FIX / xml_name).read_text())
    hit = Hit(doc_id, Kind.NORM, abbr, section, gesetzesnummer="10004569", abbr=abbr, section=section,
              section_num=section.split()[-1], meta=meta)
    return Document(doc_id, Kind.NORM, f"{section} {abbr}", blocks, hit, heading)


def test_change_line_citation_and_refs_from_real_xml():
    doc = norm_doc("kstg_12.xml", "KStG 1988", "§ 12")
    ch = hist.changed_of(doc)
    assert ch["text"] == "geändert durch BGBl. I Nr. 99/2025 (in Kraft 01.01.2026)"
    assert ch["last"]["query"] == "bgbl i 99/2025"
    assert hist.citation(doc) == "§ 12 KStG 1988 idF BGBl I 2025/99"
    refs = hist.change_hits(doc)
    assert refs[0].title == "geändert durch BGBl. I Nr. 99/2025" and refs[0].meta["query"] == "bgbl i 99/2025"
    assert refs[0].subtitle.startswith("in Kraft 01.01.2026")
    assert refs[1].meta["history"] == "NOR1"


def fixture_hits(name):
    return hist.parse_versions_fixture(json.loads((FIX / "history" / name).read_text()))


def test_versions_of_paragraph_33_estg():
    hits = fixture_hits("estg_33_versions.json")
    assert len(hits) == 77                                   # § 33 and § 33a, all Fassungen
    vs = hist.versions_from_hits(hits, "§ 33", current_doc=None, today="2026-11-17")
    assert vs and all(v.section == "§ 33" for v in vs)
    assert len(vs) < len(hits)                               # § 33a filtered out
    assert vs[0].valid_from == "1988-07-30" and vs[0].change["label"] == "BGBl. Nr. 400/1988"
    assert "Stammfassung" in vs[0].label()
    assert vs[1].change["label"] == "BGBl. Nr. 660/1989" and vs[1].valid_to == "1991-12-30"
    assert [v.valid_from for v in vs] == sorted(v.valid_from for v in vs)
    never = [v for v in vs if v.never]
    assert never and all(v.valid_to < v.valid_from for v in never)
    (cur,) = [v for v in vs if v.current]
    assert (cur.doc_id, cur.valid_from, cur.valid_to) == ("NOR40279893", "2026-07-30", "2026-12-31")
    assert vs[-1].future and vs[-1].valid_to is None
    assert vs[-1].label() == "ab 01.01.2027  geändert durch BGBl. I Nr. 62/2026  (künftig)"
    assert "heute" not in vs[-1].label()
    assert cur.label() == "30.07.2026 – 31.12.2026  geändert durch BGBl. I Nr. 62/2026  (geltend)"
    assert vs[-3].span() == "01.01.2026 – 29.07.2026" and not vs[-3].current
    assert sum("heute" in v.label() for v in vs) == 0          # nothing open-ended is in force today
    assert hist.versions_json(vs)[-2]["span"] == "30.07.2026 – 31.12.2026"


def test_versions_879_abgb_current_and_lettered_filtered():
    hits = fixture_hits("abgb_879_versions.json")
    vs = hist.versions_from_hits(hits, "§ 879", current_doc="NOR12018602", today="2026-11-17")
    assert [v.doc_id for v in vs] == ["NOR12018602"] and vs[0].current
    assert vs[0].label() == "01.07.1992 – heute  geändert durch BGBl. Nr. 275/1992  (geltend)"


class FakeRis:
    def __init__(self, hits):
        self.hits = hits
        self.calls = 0

    async def norm_versions(self, gnr, num, typ=None):
        self.calls += 1
        assert (gnr, num, typ) == ("10004570", "33", "Paragraph")
        return self.hits


async def test_norm_history_cached_in_store():
    nav = Navigator(Store(":memory:"))
    nav.ris = FakeRis(fixture_hits("estg_33_versions.json"))
    hit = Hit("NOR40265000", Kind.NORM, "EStG 1988", "§ 33", gesetzesnummer="10004570", abbr="EStG 1988",
              section="§ 33", section_num="33")
    doc = Document("NOR40265000", Kind.NORM, "§ 33 EStG 1988", [], hit)
    a = await hist.norm_history(nav, doc)
    b = await hist.norm_history(nav, doc)
    assert nav.ris.calls == 1 and len(a) == len(b) > 30
    await nav.aclose()


@pytest.mark.parametrize("by_id", [False, True], ids=["version-without-url", "comparison-by-id"])
async def test_history_loads_norm_xml_from_ris_ogd(by_id):
    doc_id = "NOR40273496"
    url = f"https://ogd.ris.bka.gv.at/Dokumente/Bundesnormen/{doc_id}/{doc_id}.xml"

    def fetch(request):
        assert str(request.url) == url
        return httpx.Response(200, text=(FIX / "kstg_12.xml").read_text())

    async with httpx.AsyncClient(transport=httpx.MockTransport(fetch)) as http:
        nav = Navigator(Store(":memory:"), http=http)
        if by_id:
            doc = await hist.document_by_id(nav, doc_id)
        else:
            hit = Hit(doc_id, Kind.NORM, "KStG 1988", "§ 12", date="2026-01-01")
            doc = await hist.version_document(nav, hit)
        assert doc.doc_id == doc_id
        assert doc.blocks


def test_word_diff():
    a = Document("A", Kind.NORM, "alt", [Block("ptitle", "§ 1"), Block("abs", "Die Frist beträgt zwei Wochen."),
                                          Block("abs", "Gestrichen.")])
    b = Document("B", Kind.NORM, "neu", [Block("ptitle", "§ 1"), Block("abs", "Die Frist beträgt vier Wochen."),
                                          Block("abs", "Neu eingefügt.")])
    d = hist.diff_docs(a, b)
    segs = d["blocks"][1]["segs"]
    assert {"op": "-", "text": "zwei"} in segs and {"op": "+", "text": "vier"} in segs
    assert d["added"] >= 2 and d["removed"] >= 2
    doc, marks = hist.diff_document(d, "Diff", None)
    text = doc.blocks[1].text
    assert "zwei" in text and "vier" in text
    m = next(m for m in marks if m["op"] == "+" and m["block"] == 1)
    assert text[m["start"]:m["end"]] == "vier"


async def test_watch_norm_and_law():
    store = Store(":memory:")
    nav = Navigator(store)
    doc = norm_doc("kstg_12.xml", "KStG 1988", "§ 12", doc_id="NOR40273496")
    hist.watch_add_norm(store, doc)
    assert hist.watch_find(store, "norm", "10004569", "§ 12")

    class Ris:
        async def norms(self, gnr, von, bis, typ):
            assert (von, typ) == ("12", "Paragraph")
            return 1, [Hit("NOR99999999", Kind.NORM, "KStG", "§ 12", section="§ 12", date="2027-01-01",
                           meta={"kundmachung": "BGBl. Nr. 401/1988 zuletzt geändert durch BGBl. I Nr. 5/2027"})]

        async def law_toc(self, gnr):
            return [Hit("N1", Kind.NORM, "", "§ 1", section="§ 1"), Hit("N3", Kind.NORM, "", "§ 2", section="§ 2")]

    nav.ris = Ris()
    law = LawRef("10004569", "KStG 1988", "KStG")
    hist.watch_add_law(store, law, LawSession(law, [TocEntry("N1", "§ 1", "1"), TocEntry("N2", "§ 2", "2")],
                                                complete=True))
    res = await hist.watch_check(nav, force=True)
    assert res["changed"] == 2
    norm = next(w for w in res["list"] if w["kind"] == "norm")
    assert norm["detail"] == "geändert durch BGBl. I Nr. 5/2027 (in Kraft 01.01.2027)"
    assert (norm["old_doc_id"], norm["new_doc_id"]) == ("NOR40273496", "NOR99999999")
    lw = next(w for w in res["list"] if w["kind"] == "law")
    assert lw["detail"].startswith("1 Bestimmung(en) neu gefasst: § 2")
    hist.watch_seen(store, norm["id"])
    again = await hist.watch_check(nav, force=False)          # checked recently → not refetched
    assert again["checked"] == 0
    assert not next(w for w in again["list"] if w["kind"] == "norm")["changed"]
    await nav.aclose()


async def test_old_bgbl_from_pdf_archive():
    seen = []

    def handler(request: httpx.Request):
        seen.append(str(request.url))
        if "1992_275_0" in str(request.url):
            return httpx.Response(200, text="<risdok/>")
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        ris = RisClient(http)
        (hit,) = await ris.bgbl("I", "275", "1992")
        assert hit.doc_id == "1992_275_0" and hit.title == "BGBl. Nr. 275/1992"
        assert hit.xml_url.endswith("/BgblPdf/1992_275_0/1992_275_0.xml")
        assert await ris.bgbl("I", "146", "2003") == []        # 2003_146_1 → 404 here
        assert seen[-1].endswith("2003_146_1/2003_146_1.xml")


async def test_bgbl_references_lead_to_rv():
    nav = Navigator(Store(":memory:"))
    hit = Hit("BGBLA_2025_I_110", Kind.BGBL, "ZIAG", "", meta={"Gesetzgebungsperiode": "XXVIII",
                                                              "Regierungsvorlage": "279",
                                                              "AusschussberichtNationalrat": "314"})
    refs = await nav.references(None, Document("BGBLA_2025_I_110", Kind.BGBL, "ZIAG", [], hit))
    assert refs[0].title == "RV 279 d.B. XXVIII. GP" and refs[0].meta["query"] == "rv 279 xxviii"
    assert refs[1].web_url == "https://www.parlament.gv.at/gegenstand/XXVIII/I/314"
    await nav.aclose()


async def test_bridge_history_ops(monkeypatch):
    b = Bridge(Navigator(Store(":memory:")))
    b.units = "codepoint"
    doc = norm_doc("kstg_12.xml", "KStG 1988", "§ 12", doc_id="NOR40273496")
    ser = b.ser_doc(doc)
    assert ser["changed"]["text"].startswith("geändert durch BGBl. I Nr. 99/2025")
    assert ser["citation"] == "§ 12 KStG 1988 idF BGBl I 2025/99"
    refs = await b.dispatch("references", {"doc_id": "NOR40273496"}, None)
    assert refs[0]["badge_label"] == "BGBl" and refs[1]["badge_label"] == "Fassung"
    r = await b.dispatch("watch_toggle", {"doc_id": "NOR40273496"}, None)
    assert r["watching"] and r["label"] == "§ 12 KStG 1988"
    r = await b.dispatch("watch_toggle", {"doc_id": "NOR40273496"}, None)
    assert not r["watching"] and r["list"] == []

    old = Document("OLD", Kind.NORM, "§ 12 alt", [Block("abs", "Die Frist beträgt zwei Wochen.")], doc.hit)
    b.remember_doc(old)
    new = Document("NEW", Kind.NORM, "§ 12 neu", [Block("abs", "Die Frist beträgt vier Wochen.")], doc.hit)
    b.remember_doc(new)
    d = await b.dispatch("norm_diff", {"a": "OLD", "b": "NEW"}, None)
    text = d["blocks"][0]["text"]
    marks = d["diff"]["marks"]
    assert {text[m["start"]:m["end"]] for m in marks} == {"zwei", "vier"}

    async def judikatur(app, norm=None, rechtssaetze=False, size=50, **kw):
        assert norm == "KStG 1988 §12"
        return [Hit(f"{app}1", Kind.DECISION, f"{app} 1", "", date="2024-01-0" + str(len(app) % 9), court_app=app)]

    monkeypatch.setattr(b.nav.ris, "judikatur", judikatur)
    events = []
    j = await b.dispatch("judikatur", {"doc_id": "NOR40273496"}, events.append)
    assert j["norm"] == "KStG 1988 §12" and len(j["hits"]) == 4 and len(events) == 4
    assert [h["date"] for h in j["hits"]] == sorted((h["date"] for h in j["hits"]), reverse=True)
    await b.nav.aclose()


def _jud(name):
    from ris_core.api import parse_judikatur
    data = json.loads((FIX / "judikatur" / name).read_text())
    refs = data["OgdSearchResult"]["OgdDocumentResults"]["OgdDocumentReference"]
    return [parse_judikatur(r["Data"]) for r in (refs if isinstance(refs, list) else [refs])]


def test_rechtssatz_date_is_the_decision_not_the_ris_change():
    (rs,) = _jud("rs0038461.json")
    assert rs.gz == "4Ob12/63" and rs.date == "1963-06-04"          # RIS field says 2026-09-30
    assert rs.subtitle.startswith("Rechtssatz · 1963-06-04 · zuletzt angewendet 20")
    (text,) = _jud("4ob144_24s.json")
    assert text.doc_type == "Text" and text.date == "2024-09-10"


async def test_judikatur_sorted_by_decision_date(monkeypatch):
    nav = Navigator(Store(":memory:"))
    (rs,) = _jud("rs0038461.json")
    (text,) = _jud("4ob144_24s.json")

    async def judikatur(app, norm=None, rechtssaetze=False, size=50, **kw):
        return [rs, text] if app == "Justiz" else []

    monkeypatch.setattr(nav.ris, "judikatur", judikatur)
    doc = norm_doc("kstg_12.xml", "ABGB", "§ 879")
    hits = await hist.judikatur(nav, doc)
    assert [h.gz for h in hits] == ["4Ob144/24s", "4Ob12/63"]
    cached = await hist.judikatur(nav, doc)                          # from the store, same order/dates
    assert [(h.gz, h.date) for h in cached] == [("4Ob144/24s", "2024-09-10"), ("4Ob12/63", "1963-06-04")]
    await nav.aclose()
