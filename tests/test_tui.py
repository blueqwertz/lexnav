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
