"""Headless TUI checks (Textual Pilot) with a fake navigator – no network."""

from __future__ import annotations

import asyncio

import pytest

from ris_core import Block, Document, Hit, Kind, Navigator, Query, Store
from ris_core.service import Outcome
from ris_tui.app import RisApp
from ris_tui.screens import HelpScreen, HighlightsScreen, ProjectScreen, QuickSearchScreen, ResultsScreen

HITS = [Hit(f"JJT_{i}", Kind.DECISION, f"Entscheidung Nummer {i}", gz=f"{i} Ob {i}/25t",
            date="2025-01-0" + str(i % 9 + 1), court_app="Justiz", doc_type="Text") for i in range(12)]


class FakeNav(Navigator):
    def __init__(self, store: Store):
        super().__init__(store)
        self.mode = "hits"
        self.llm = type("NoAI", (), {"available": False, "error": None})()

    async def search(self, text: str, use_ai: bool = True, context=None) -> Outcome:
        await asyncio.sleep(0)
        q = Query(Kind.SEARCH, text=text, note="Volltext")
        if self.mode == "boom":
            raise RuntimeError("Netz weg")
        if self.mode == "slow":
            await asyncio.sleep(30)
        if self.mode == "none":
            return Outcome(q, message="Keine Treffer.")
        self.store.history_add(text, q.label())
        return Outcome(q, hits=list(HITS))

    async def promote(self, hit: Hit) -> Hit:
        return hit

    async def document(self, hit: Hit) -> Document:
        if hit.doc_id == "JJT_broken":
            raise RuntimeError("kaputt")
        return Document(hit.doc_id, hit.kind, hit.title,
                        [Block("h1", hit.title), Block("abs", "Text der Entscheidung. " * 40)], hit)

    async def summary(self, hit):
        from ris_core import shrinkwrap
        return shrinkwrap.Summary(False, message="offline")


def make_app(size=(80, 24)):
    store = Store(":memory:")
    store.set_setting("start_search", "0")
    return RisApp(store, nav=FakeNav(store)), size


@pytest.mark.parametrize("size", [(80, 24), (160, 48)])
async def test_quick_search_overlay_flow(size):
    app, _ = make_app()
    async with app.run_test(size=size) as pilot:
        await pilot.press("slash")
        await pilot.pause()
        assert isinstance(app.screen, QuickSearchScreen)
        await pilot.press(*"533 abgb")
        await pilot.pause()
        und = str(app.screen.query_one("#understood").render())
        assert "Gesetz" in und and "§ 533 ABGB" in und
        await pilot.press("enter")
        await pilot.pause(0.3)
        assert isinstance(app.screen, ResultsScreen)
        # typing in the list filters
        await pilot.press("1", "1")
        await pilot.pause()
        assert app.screen._shown == [11]
        await pilot.press("escape")
        await pilot.pause()
        assert not isinstance(app.screen, (ResultsScreen, QuickSearchScreen))
        # history now offered
        await pilot.press("ctrl+k")
        await pilot.pause()
        assert app.screen._shown == ["533 abgb"]
        await pilot.press("escape")
        await pilot.pause()
        assert not isinstance(app.screen, QuickSearchScreen)


async def test_quick_search_error_keeps_overlay_open():
    app, size = make_app()
    app.nav.mode = "boom"
    async with app.run_test(size=size) as pilot:
        await pilot.press("slash", *"xyz", "enter")
        await pilot.pause(0.3)
        assert isinstance(app.screen, QuickSearchScreen)
        assert "Netz weg" in str(app.screen.query_one("#error").render())
        app.nav.mode = "none"
        await pilot.press("enter")
        await pilot.pause(0.3)
        assert "Keine Treffer" in str(app.screen.query_one("#error").render())
        await pilot.press("escape")
        await pilot.pause()
        assert not isinstance(app.screen, QuickSearchScreen)


async def test_quick_search_esc_cancels_running_search():
    app, size = make_app()
    app.nav.mode = "slow"
    async with app.run_test(size=size) as pilot:
        await pilot.press("slash", *"abc", "enter")
        await pilot.pause(0.2)
        assert app.screen.query_one("#spinner").display
        await pilot.press("escape")
        await pilot.pause()
        assert not isinstance(app.screen, QuickSearchScreen)


async def test_results_open_and_error_doc_does_not_crash():
    app, size = make_app()
    async with app.run_test(size=size) as pilot:
        await pilot.press("slash", *"ob", "enter")
        await pilot.pause(0.3)
        assert isinstance(app.screen, ResultsScreen)
        await pilot.press("down", "enter")
        await pilot.pause(0.3)
        assert app.single is not None and app.single.doc_id == "JJT_1"
        await app.open_hit(Hit("JJT_broken", Kind.DECISION, "x"))   # error -> notification only
        await pilot.pause()
        assert app.single.doc_id == "JJT_1"


async def test_modal_keys_do_not_leak_to_app():
    app, size = make_app()
    async with app.run_test(size=size) as pilot:
        await pilot.press("ctrl+p")
        await pilot.pause()
        assert isinstance(app.screen, ProjectScreen)
        await pilot.press("m", "q")        # must not open highlights / quit
        await pilot.pause()
        assert isinstance(app.screen, ProjectScreen)
        await pilot.press("tab", *"Neu", "enter")
        await pilot.pause(0.2)
        assert not isinstance(app.screen, ProjectScreen)
        assert any(p["name"] == "Neu" for p in app.store.projects())
        await pilot.press("question_mark")
        await pilot.pause()
        assert isinstance(app.screen, HelpScreen)
        await pilot.press("escape")
        await pilot.pause()
        await pilot.press("m")
        await pilot.pause(0.2)
        assert isinstance(app.screen, HighlightsScreen)
        await pilot.press("escape")
        await pilot.pause()
        assert not isinstance(app.screen, HighlightsScreen)


async def test_highlight_delete_in_overview():
    app, size = make_app()
    app.store.highlight_add("D1", None, None, 0, 0, 4, 2, "Test")
    async with app.run_test(size=size) as pilot:
        await pilot.press("m")
        await pilot.pause(0.2)
        assert isinstance(app.screen, HighlightsScreen)
        await pilot.press("delete")
        await pilot.pause()
        assert app.store.highlights_all() == []


# ---------------------------------------------------------------- Findok Richtlinie (fixtures)
RL = {"titel": "EStR 2000, Einkommensteuerrichtlinien 2000 - Inhaltsverzeichnis", "dokumentId": "D",
      "konsehId": "K", "indexName": "findok-bmf",
      "inhaltsdokumentData": {"ueberschriften": [
          {"segmentId": "s1", "linkText": "1 Steuerpflicht", "randzahlen": "(Rz 1 - 99)",
           "childrenUeberschrifte": [{"segmentId": "s2", "linkText": "2.2 Liebhaberei",
                                      "randzahlen": "(Rz 100 - 110)"}]},
          {"segmentId": "s3", "linkText": "3 Einkünfte", "randzahlen": "(Rz 111 - 200)"}]}}


def rl_html(seg: str) -> str:
    rz = {"s1": range(1, 4), "s2": range(100, 104), "s3": range(111, 113)}[seg]
    body = "".join(f'<div class="randzahl">{n}</div><p>Absatz zu Randzahl {n}. ' + "Text " * 60 + "</p>"
                   for n in rz)
    return f"<h2>Abschnitt {seg}</h2>{body}"


class FindokNav(FakeNav):
    async def _findok_rl(self, abkz):
        return RL if abkz.lower().startswith("estr") else None

    async def _findok_html(self, ids):
        seg = ids.get("segmentId")
        return rl_html(seg), {"titel": RL["titel"], "inkraft": "gültig ab 2025", "doktitel": "RL"}

    async def search(self, text, use_ai=True, context=None):
        return await self.run(__import__("ris_core").parse(text)[0])


async def test_findok_richtlinie_rz_jump_highlight_and_griffband():
    store = Store(":memory:")
    store.set_setting("start_search", "0")
    app = RisApp(store, nav=FindokNav(store))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.press("slash", *"estr rz 102", "enter")
        await pilot.pause(0.5)
        s = app.session
        assert s is not None and s.law.gesetzesnummer == "findok:EStR 2000"
        assert s.law.title == "EStR 2000, Einkommensteuerrichtlinien 2000"
        assert [e.doc_id for e in s.entries] == ["s1", "s2", "s3"]
        r = app.reader
        assert r.flat[r.cursor.fb].b.text == "Rz 102"
        assert r.cursor_part().doc.doc_id == "s2"
        # mark the paragraph under the cursor (yellow) -> stored with Richtlinie + section
        await pilot.press("j", "1")
        await pilot.pause()
        hl = app.store.highlights_all()
        assert len(hl) == 1 and hl[0]["gesetzesnummer"] == "findok:EStR 2000"
        assert hl[0]["section"] == "2.2 Liebhaberei"
        # n -> next section
        await pilot.press("n")
        await pilot.pause(0.3)
        assert r.cursor_part().doc.doc_id == "s3"
        # into the Griffband, reopen via alt+1 resumes at last position
        await pilot.press("plus")
        await pilot.pause()
        assert app.griff.items[0].ref == "findok:EStR 2000"
        app.session = None
        await pilot.press("alt+1")
        await pilot.pause(0.5)
        assert app.session is not None and r.cursor_part().doc.doc_id == "s3"
        # highlight overview reopens the marked section
        await pilot.press("m")
        await pilot.pause(0.2)
        await pilot.press("enter")
        await pilot.pause(0.5)
        assert r.cursor_part().doc.doc_id == "s2"
        assert r.cursor_part().highlights


# ---------------------------------------------------------------- Regierungsvorlage (fixtures)
GEG = {"title": "KaWeRÄG 2021", "zitation": "951 d.B.", "gp_code": "XXVII", "type": "Regierungsvorlage",
       "einlangen": "2021-06-16T00:00:00",
       "description": "Bundesgesetz, mit dem das Kartellgesetz 2005 und das Wettbewerbsgesetz geändert werden",
       "status": {"description": "Beschlossen", "bgbllinks": [{"title": "Bundesgesetzblatt I Nr. 176/2021"}]},
       "documents": [{"title": "Gesetzestext", "documents": [{"type": "HTML", "link": "/g.html"}]},
                     {"title": "Erläuterungen", "documents": [{"type": "HTML", "link": "/e.html"}]}]}


class RvNav(FakeNav):
    opened: list[str] = []

    async def _gegenstand(self, gp, nr):
        return GEG if (gp, nr) == ("XXVII", "951") else None

    async def _text(self, key, fetch):
        return "<p>Artikel 1</p><p>Änderung des Kartellgesetzes 2005</p>" + "<p>Text</p>" * 30

    async def search(self, text, use_ai=True, context=None):
        return await self.run(__import__("ris_core").parse(text)[0])

    async def open_law_name(self, name):
        self.opened.append(name)
        return Outcome(Query(Kind.LAW, law=name), message="offline")


async def test_rv_overview_documents_and_references():
    store = Store(":memory:")
    store.set_setting("start_search", "0")
    app = RisApp(store, nav=RvNav(store))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.press("slash", *"rv 951 xxvii", "enter")
        await pilot.pause(0.5)
        s = app.session
        assert s and s.law.gesetzesnummer == "parl:XXVII:I:951"
        assert [e.section for e in s.entries] == ["Überblick", "Gesetzestext", "Erläuterungen"]
        r = app.reader
        texts = [f.b.text for f in r.flat if f.part == 0]
        assert "• Kartellgesetz 2005 (geändert)" in texts
        await pilot.press("n")
        await pilot.pause(0.3)
        assert r.cursor_part().doc.doc_id.endswith("#0")
        await pilot.press("r")
        await pilot.pause(0.3)
        assert isinstance(app.screen, ResultsScreen)
        assert [h.title for h in app.screen.items] == ["Kartellgesetz 2005", "Wettbewerbsgesetz",
                                                      "BGBl. I Nr. 176/2021"]
        await pilot.press("enter")
        await pilot.pause(0.3)
        assert app.nav.opened == ["Kartellgesetz 2005"]


# ---------------------------------------------------------------- EU law (fixtures, real service logic)
from pathlib import Path  # noqa: E402

EUFIX = Path(__file__).parent / "fixtures" / "eu"
EU_META = {"32016R0679": {"title": "Verordnung (EU) 2016/679 (Datenschutz-Grundverordnung)", "date": "2016-04-27"},
           "62018CJ0311": {"title": "Urteil des Gerichtshofs vom 16. Juli 2020.#Facebook Ireland und Schrems",
                           "date": "2020-07-16", "ecli": "ECLI:EU:C:2020:559"},
           "62018CC0311": {"title": "Schlussanträge des Generalanwalts", "date": "2019-12-19"}}


class EuNav(FakeNav):
    fetched: list[str] = []
    document = Navigator.document       # the real EU document path

    async def search(self, text, use_ai=True, context=None):
        return await self.run(__import__("ris_core").parse(text)[0])

    async def _eu_meta(self, celexes):
        return {c: dict(EU_META[c]) for c in celexes if c in EU_META}

    async def _eu_consolidated(self, celex):
        return ["02016R0679-20160504"] if celex == "32016R0679" else []

    async def _eu_html(self, celex):
        self.fetched.append(celex)
        f = EUFIX / f"{celex}.html"
        if not f.exists():          # other treaty articles
            if celex.startswith("12016E"):
                n = int(celex[6:])
                return (f'<html><body><p class="ti-art">Artikel {n}</p><p class="sti-art">Titel {n}</p>'
                        f'<p class="normal">Text von Artikel {n}.</p></body></html>', "deu")
            raise __import__("ris_core.eurlex", fromlist=["x"]).EurLexError("fehlt")
        return f.read_text(encoding="utf-8"), "deu"


async def test_eu_act_article_session(monkeypatch):
    from ris_core import eurlex

    async def cases(http, celex, limit=60):
        return [{"celex": "62018CJ0311", "ecli": "ECLI:EU:C:2020:559", "date": "2020-07-16",
                 "title": "Urteil#Schrems"}]
    monkeypatch.setattr(eurlex, "interpreting_cases", cases)
    store = Store(":memory:")
    store.set_setting("start_search", "0")
    app = RisApp(store, nav=EuNav(store))
    async with app.run_test(size=(120, 36)) as pilot:
        await pilot.press("slash", *"art 6 dsgvo")
        await pilot.pause()
        assert "EU-VO" in str(app.screen.query_one("#understood").render())
        await pilot.press("enter")
        await pilot.pause(0.6)
        s = app.session
        assert s and s.law.gesetzesnummer == "eu:32016R0679" and s.info["used"] == "02016R0679-20160504"
        assert [e.section for e in s.entries] == ["Titel", "Art 5", "Art 6", "Art 7"]
        r = app.reader
        part = r.cursor_part()
        assert part.doc.doc_id == "eu:32016R0679#art6" and part.doc.heading == "Rechtmäßigkeit der Verarbeitung"
        await pilot.press("j", "j", "2")        # mark paragraph (1)
        await pilot.pause()
        hl = app.store.highlights_all()
        assert hl and hl[0]["gesetzesnummer"] == "eu:32016R0679" and hl[0]["section"] == "Art 6"
        await pilot.press("n")
        await pilot.pause(0.3)
        assert r.cursor_part().doc.doc_id == "eu:32016R0679#art7"
        # references: consolidated versions, OJ text, interpreting case law
        await pilot.press("r")
        await pilot.pause(0.4)
        assert isinstance(app.screen, ResultsScreen)
        titles = [h.title for h in app.screen.items]
        assert titles[0] == "Konsolidierte Fassung 04.05.2016"
        assert "Amtsblatt-Fassung (Originaltext)" in titles and "Urteil – Schrems" in titles
        await pilot.press("escape")
        await pilot.pause()
        await pilot.press("plus")
        await pilot.pause()
        assert app.griff.items[-1].ref == "eu:32016R0679" and app.griff.items[-1].label == "DSGVO"


async def test_eu_treaty_and_case_law():
    store = Store(":memory:")
    store.set_setting("start_search", "0")
    app = RisApp(store, nav=EuNav(store))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.press("slash", *"aeuv 267", "enter")
        await pilot.pause(0.6)
        s = app.session
        assert s.law.gesetzesnummer == "eu:12016E" and len(s.entries) == 358
        assert app.reader.cursor_part().doc.doc_id == "eu:12016E267"
        assert s.entries[266].heading == "(ex-Artikel 234 EGV)"
        await pilot.press("n")
        await pilot.pause(0.4)
        assert app.reader.cursor_part().doc.doc_id == "eu:12016E268"
        # case law: judgment opens as a single document
        await pilot.press("slash", *"C-311/18", "enter")
        await pilot.pause(0.6)
        assert app.session is None and app.single.doc_id == "eu:62018CJ0311"
        assert app.single.title.startswith("Urteil des Gerichtshofs vom 16. Juli 2020. – Facebook")
        assert app.single.blocks[0].style == "meta" and "ECLI:EU:C:2020:559" in app.single.blocks[0].text
        # judgment -> opinion via references
        await pilot.press("r")
        await pilot.pause(0.4)
        assert [h.meta["celex"] for h in app.screen.items] == ["62018CC0311"]
        await pilot.press("escape")
        await pilot.pause()
        # Griffband keeps EU single documents reopenable
        await pilot.press("plus")
        await pilot.pause()
        item = app.griff.items[-1]
        assert item.ref == "eu:62018CJ0311" and item.label == "C-311/18"
        app.single = None
        await pilot.press(f"alt+{len(app.griff.items)}")
        await pilot.pause(0.5)
        assert app.single and app.single.doc_id == "eu:62018CJ0311"


async def test_eu_recital_opens_oj_text():
    store = Store(":memory:")
    store.set_setting("start_search", "0")
    app = RisApp(store, nav=EuNav(store))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.press("slash", *"erwg 1 dsgvo", "enter")
        await pilot.pause(0.6)
        s = app.session
        assert s.info["used"] == "32016R0679"
        r = app.reader
        assert r.flat[r.cursor.fb].b.text.startswith("(1)")


# ---------------------------------------------------------------- failing §§: no toast flood
async def test_failing_paragraphs_become_placeholders_and_toast_once():
    from ris_core.service import LawRef, LawSession, TocEntry

    class BrokenNav(FakeNav):
        calls: dict[int, int] = {}

        async def open_law(self, law, focus=None):
            return LawSession(law, [TocEntry(f"D{i}", f"§ {i}", str(i)) for i in range(1, 30)], complete=True)

        async def law_document(self, session, idx):
            self.calls[idx] = self.calls.get(idx, 0) + 1
            if idx in (2, 3, 4):
                raise ValueError("invalid literal for int() with base 10: '0.5'")
            e = session.entries[idx]
            return Document(e.doc_id, Kind.NORM, e.section, [Block("abs", f"{e.section}. Text " * 30)])

        async def prefetch(self, session, idx, radius=6):
            return None

    store = Store(":memory:")
    store.set_setting("start_search", "0")
    app = RisApp(store, nav=BrokenNav(store))
    toasts: list[str] = []
    orig = app.notify
    app.notify = lambda msg, **kw: (toasts.append(str(msg)), orig(msg, **kw))[1]
    async with app.run_test(size=(100, 30)) as pilot:
        await app.open_law(LawRef("123", "KStG 1988", "KStG"))
        await pilot.pause(0.3)
        for _ in range(12):
            await pilot.press("n")
            await pilot.pause(0.1)
        errs = [t for t in toasts if "0.5" in t]
        assert len(errs) == 1                                   # one toast for §§ 3–5
        texts = [f.b.text for f in app.reader.flat]
        assert any("konnte nicht geladen werden" in t for t in texts)
        assert app.reader.cursor_part().doc.doc_id not in ("D2", "D3", "D4")   # moved past
        assert max(BrokenNav.calls[i] for i in (2, 3, 4)) <= 2  # no endless retries


# ---------------------------------------------------------------- '27 estg': repealed law picked
async def test_empty_law_returns_to_choice_and_is_not_cached():
    from ris_core.service import LawRef, LawSession, TocEntry
    E72, E88 = LawRef("10004110", "EStG 1972", "Einkommensteuergesetz 1972", "BG · aufgehoben"), \
        LawRef("10004570", "EStG 1988", "Einkommensteuergesetz 1988", "BG")

    class LawNav(FakeNav):
        async def search(self, text, use_ai=True, context=None):
            q = Query(Kind.NORM, law="estg", section="27", note="Normzitat")
            return Outcome(q, laws=[E72, E88], message="Mehrere Gesetze – bitte wählen")

        async def run_norm_in(self, q, law):
            hit = Hit(f"{law.gesetzesnummer}-27", Kind.NORM, law.title, "§ 27", section="§ 27",
                      gesetzesnummer=law.gesetzesnummer, abbr=law.abbr)
            return Outcome(q, law=law, open_hit=hit if law is E88 else None,
                           message="" if law is E88 else "27 nicht in EStG 1972 gefunden")

        async def open_law(self, law, focus=None):
            if law.gesetzesnummer == E72.gesetzesnummer:
                return LawSession(law, [], complete=True)          # repealed: 0 provisions
            return LawSession(law, [TocEntry(f"{law.gesetzesnummer}-27", "§ 27", "27")], complete=True)

        async def law_document(self, session, idx):
            e = session.entries[idx]
            return Document(e.doc_id, Kind.NORM, e.section, [Block("abs", "§ 27. Text")])

        async def prefetch(self, session, idx, radius=6):
            return None

    store = Store(":memory:")
    store.set_setting("start_search", "0")
    app = RisApp(store, nav=LawNav(store))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.press("slash", *"27 estg", "enter")
        await pilot.pause(0.4)
        assert isinstance(app.screen, ResultsScreen)
        await pilot.press("enter")                 # picks EStG 1972 (first) -> empty
        await pilot.pause(0.4)
        assert isinstance(app.screen, ResultsScreen)            # back to the choice …
        assert [x.abbr for x in app.screen.items] == ["EStG 1988"]   # … without the empty law
        assert store.law_get("estg") is None                     # bad pick not cached
        await pilot.press("enter")
        await pilot.pause(0.4)
        assert app.session and app.session.law.abbr == "EStG 1988" and app.reader.parts
        assert store.law_get("estg")["gesetzesnummer"] == "10004570"
