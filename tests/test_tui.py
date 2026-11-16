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

    async def search(self, text: str, use_ai: bool = True) -> Outcome:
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

    async def search(self, text, use_ai=True):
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

    async def search(self, text, use_ai=True):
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
