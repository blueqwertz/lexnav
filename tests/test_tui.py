import asyncio

from textual.widgets import Input

from ris_core import Block, Document, Kind, LawRef, LawSession, Store, TocEntry
from ris_tui.app import RisApp
from ris_tui.screens import LawNavigationScreen


async def test_law_jump_and_full_text_search(monkeypatch):
    app = RisApp(Store(":memory:"))
    law = LawRef("1", "TEST", "Testgesetz")
    entries = [TocEntry(str(i), f"§ {i}", str(i)) for i in range(1, 25)]
    entries.extend([TocEntry("25a", "§ 25a", "25a"), TocEntry("A7", "Artikel 7", "7")])
    session = LawSession(law, entries[:5])
    allow_index = asyncio.Event()
    allow_search = asyncio.Event()

    async def open_law(*args):
        return session

    async def load_toc(active_session):
        await allow_index.wait()
        active_session.entries = entries
        active_session.complete = True

    async def law_document(active_session, index):
        entry = active_session.entries[index]
        if entry.doc_id == "11":
            await allow_search.wait()
        text = "Text mit Vertrag und Frist." if entry.doc_id in ("4", "20") else "Sonstiger Text."
        return Document(entry.doc_id, Kind.NORM, entry.section,
                        [Block("h2", entry.section), Block("abs", text)])

    monkeypatch.setattr(app.nav, "open_law", open_law)
    monkeypatch.setattr(app.nav, "load_toc", load_toc)
    monkeypatch.setattr(app.nav, "law_document", law_document)

    async with app.run_test(size=(105, 27)) as pilot:
        await app.open_law(law)
        await pilot.press("ctrl+g")
        assert isinstance(app.screen, LawNavigationScreen)
        app.screen.field.value = "§ 25 a"
        await pilot.pause()
        assert not app.screen.targets
        await pilot.press("escape")
        assert not app._toc_worker.is_finished
        await pilot.press("ctrl+g")
        app.screen.field.value = "§ 25 a"
        allow_index.set()
        await pilot.pause()
        assert app.screen.targets[0].doc_id == "25a"
        await pilot.press("enter")
        assert app.reader.current_part().doc.doc_id == "25a"

        await pilot.press("ctrl+g")
        app.screen.field.value = "Art. 7"
        await pilot.press("enter")
        assert app.reader.current_part().doc.doc_id == "A7"

        await pilot.press("ctrl+f")
        await pilot.press(*"VERTRAG", "enter")
        await pilot.pause()
        assert [target.doc_id for target in app.screen.targets] == ["4"]
        allow_search.set()
        await pilot.pause()
        assert [target.doc_id for target in app.screen.targets] == ["4", "20"]
        await pilot.press("down", "enter")
        assert app.reader.current_part().doc.doc_id == "20"
        assert app.reader.search_pattern is not None
        assert app.reader.cursor.off == 9
        await pilot.press("escape", "n", "p")
        assert app.reader.current_part().doc.doc_id == "20"
        assert app.reader.search_pattern is None

        await pilot.resize_terminal(52, 16)
        assert app.reader.current_part().doc.doc_id == "20"
        assert not app.griff.display and not app.toc.display
        await pilot.press("ctrl+b")
        assert app.toc.display
        await pilot.press("ctrl+k")
        assert app.focused is app.query_one("#search", Input)
        await pilot.press("slash")
        assert app.focused.value == "/"


async def test_open_law_displays_target_while_neighbours_load(monkeypatch):
    app = RisApp(Store(":memory:"))
    law = LawRef("1", "TEST", None)
    session = LawSession(law, [TocEntry(str(i), f"§ {i}", str(i)) for i in range(3)], complete=True)
    allow_neighbours = asyncio.Event()

    async def open_law(*args):
        return session

    async def law_document(active_session, index):
        if index:
            await allow_neighbours.wait()
        entry = active_session.entries[index]
        return Document(entry.doc_id, Kind.NORM, entry.section, [Block("abs", entry.section)])

    monkeypatch.setattr(app.nav, "open_law", open_law)
    monkeypatch.setattr(app.nav, "law_document", law_document)

    async with app.run_test() as pilot:
        await asyncio.wait_for(app.open_law(law), timeout=1)
        assert app.reader.current_part().doc.doc_id == "0"
        assert len(app.reader.parts) == 1
        allow_neighbours.set()
        await pilot.pause()
        assert [part.doc.doc_id for part in app.reader.parts] == ["0", "1", "2"]


async def test_griffband_renders_each_register_on_one_row():
    app = RisApp(Store(":memory:"))
    async with app.run_test(size=(100, 20)) as pilot:
        app.store.project_add(app.project_id, "law", "1", "UVP-G 2000", None)
        app.store.project_add(app.project_id, "law", "2", "ABGB", None)
        app.refresh_griffband()
        await pilot.pause()
        rows = [strip.text for strip in app.screen._compositor.render_strips()]
        assert "1 UVP-G 2000" in rows[2]
        assert "2 ABGB" in rows[3]
