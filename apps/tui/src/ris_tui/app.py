"""ris-navigator – terminal app."""

from __future__ import annotations

import asyncio
import json
import webbrowser

from textual import on, work
from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal
from textual.events import Resize
from textual.widgets import Footer, Input, OptionList, Static
from textual.worker import Worker, WorkerCancelled

from ris_core import Document, Hit, Kind, LawSession, Navigator, Store
from ris_core.service import LawRef, Outcome

from .reader import Part, Reader
from .screens import (
    HelpScreen, HighlightsScreen, LawNavigationScreen, LawTarget, ProjectScreen, ResultsScreen,
)
from .widgets import Griffband, SummaryPanel, TocPanel

BATCH = 4  # §§ loaded per extension of the reading stream


class RisApp(App):
    TITLE = "ris-navigator"
    CSS = """
    Screen { layout: vertical; }
    #top { height: 1; background: $panel; }
    #search-label { width: auto; padding: 0 1; color: $text-muted; }
    #search { width: 1fr; height: 1; border: none; background: $panel; padding: 0 1; }
    #search:focus { border: none; background: $accent 16%; }
    #status { height: 1; padding: 0 1; color: $text-muted;
              text-wrap: nowrap; text-overflow: ellipsis; }
    #main { height: 1fr; }
    Griffband, TocPanel { border-right: solid $panel-lighten-1; }
    Griffband:focus, TocPanel:focus { border-right: solid $accent; }
    #toc.hidden, #toc.narrow, #griff.narrow { display: none; }
    #toc.narrow.show-narrow { display: block; }
    #summary.narrow { width: 40%; }
    Reader { width: 1fr; height: 1fr; }
    """
    BINDINGS = [
        Binding("slash", "focus_search", "Suche"),
        Binding("ctrl+k", "focus_search", "Suche", show=False, priority=True),
        Binding("ctrl+f", "law_navigation(False)", "Im Gesetz", priority=True),
        Binding("ctrl+g", "law_navigation(True)", "Springen", priority=True),
        Binding("ctrl+p", "projects", "Projekte"),
        Binding("plus", "add_to_project", "+Projekt"),
        Binding("s", "toggle_summary", "Zusammenf.", show=False),
        Binding("m", "highlights", "Markierungen"),
        Binding("o", "open_browser", "RIS-Web", show=False),
        Binding("ctrl+b", "toggle_toc", "Inhalt ein/aus", show=False),
        Binding("question_mark,f1", "help", "Hilfe"),
        Binding("q,ctrl+q", "quit", "Ende"),
        *[Binding(f"alt+{i}", f"griff({i})", show=False) for i in range(1, 10)],
    ]

    def __init__(self, store: Store | None = None) -> None:
        super().__init__()
        self.store = store or Store()
        self.nav = Navigator(self.store)
        self.session: LawSession | None = None
        self.single: Document | None = None
        self._extensions: set[tuple[int, int]] = set()
        self._toc_worker: Worker[None] | None = None
        self._law_query = ""
        self.project_id: int | None = None

    # ------------------------------------------------------------------ layout
    def compose(self) -> ComposeResult:
        with Horizontal(id="top"):
            yield Static("Quick Search /", id="search-label")
            yield Input(placeholder="533 abgb · 4 Ob 8/25t · bgbl i 87/2015 · rv …",
                        id="search", compact=True)
        yield (status := Static("", id="status", markup=False))
        self._status_widget = status
        with Horizontal(id="main"):
            self._griff = Griffband(id="griff")
            self._toc = TocPanel(id="toc")
            self._reader = Reader(id="reader")
            self._summary = SummaryPanel(id="summary")
            yield self._griff
            yield self._toc
            yield self._reader
            yield self._summary
        yield Footer()

    @property
    def reader(self) -> Reader:
        return self._reader

    @property
    def toc(self) -> TocPanel:
        return self._toc

    @property
    def griff(self) -> Griffband:
        return self._griff

    def on_mount(self) -> None:
        r = self.reader
        r.mode = self.store.setting("mode", "kodex")
        r.col_width = int(self.store.setting("col_width", "46"))
        r.ris_width = int(self.store.setting("ris_width", "96"))
        pid = self.store.setting("project")
        if pid is None or not any(p["id"] == int(pid) for p in self.store.projects()):
            pid = self.store.project_create("Allgemein")
        self.project_id = int(pid)
        self.refresh_griffband()
        self.toc.set_items([], "Inhalt")
        self.query_one("#search", Input).focus()
        if not self.nav.llm.available:
            self.set_status("KI-Fallback aus – Regeln + Volltext aktiv")

    def save_view_settings(self) -> None:
        r = self.reader
        self.store.set_setting("mode", r.mode)
        self.store.set_setting("col_width", str(r.col_width))
        self.store.set_setting("ris_width", str(r.ris_width))

    async def action_quit(self) -> None:
        self.save_view_settings()
        self.exit()

    async def on_unmount(self) -> None:
        await self.nav.aclose()

    def set_status(self, text: str) -> None:
        self._status_widget.update(text)

    def on_resize(self, event: Resize) -> None:
        width = event.size.width
        self.griff.set_class(width < 70, "narrow")
        self.toc.set_class(width < 88, "narrow")
        self._summary.set_class(width < 134, "narrow")

    def update_status(self) -> None:
        r = self.reader
        part = r.current_part()
        where = ""
        if part:
            d = part.doc
            where = d.title + (f" – {d.heading}" if d.heading else "")
        self.set_status(" · ".join(x for x in (where, r.status()) if x))

    # ------------------------------------------------------------------ search
    def action_focus_search(self) -> None:
        inp = self.query_one("#search", Input)
        inp.focus()
        inp.select_all()

    def check_action(self, action: str, parameters: tuple[object, ...]) -> bool | None:
        if action in ("focus_search", "law_navigation") and len(self.screen_stack) > 1:
            return False
        if action == "law_navigation" and not self.session:
            return False
        return True

    @on(Input.Submitted, "#search")
    def search_submitted(self, ev: Input.Submitted) -> None:
        text = ev.value.strip()
        if text:
            self.do_search(text)

    @work(exclusive=True, group="search")
    async def do_search(self, text: str) -> None:
        self.set_status(f"suche „{text}“ …")
        try:
            out = await self.nav.search(text)
            await self.handle_outcome(out)
        except Exception as e:
            self.notify(f"Suche fehlgeschlagen: {e}", severity="error")
        finally:
            self.update_status()

    async def handle_outcome(self, out: Outcome) -> None:
        q = out.query
        note = f"{q.label()} · {q.note}" if q.note else q.label()
        if out.open_hit and out.law:
            await self.open_law(out.law, focus=out.open_hit)
            self.notify(note, timeout=2)
        elif out.open_hit:
            await self.open_hit(out.open_hit)
            self.notify(note, timeout=2)
        elif out.law and not out.laws and not out.hits:
            await self.open_law(out.law)
            if out.message:
                self.notify(out.message, severity="warning")
        elif out.laws or out.hits:
            title = f"{note} – {len(out.laws) + len(out.hits)} Treffer"
            if out.message:
                title += f" · {out.message}"
            choice = await self.push_screen_wait(ResultsScreen(title, out.hits, out.laws))
            if isinstance(choice, LawRef):
                if q.kind is Kind.NORM:
                    self.store.law_put("".join(ch for ch in (q.law or "").lower() if ch.isalnum()),
                                       choice.gesetzesnummer, choice.abbr, choice.title, choice.typ)
                    out2 = await self.nav.run(q)
                    await self.handle_outcome(out2)
                else:
                    await self.open_law(choice)
            elif isinstance(choice, Hit):
                await self.open_hit(choice)
        else:
            self.set_status("")
            self.notify(out.message or "Nichts gefunden", severity="warning")

    # ------------------------------------------------------------------ opening
    async def open_hit(self, hit: Hit) -> None:
        hit = await self.nav.promote(hit)
        if hit.gesetzesnummer and hit.kind is not Kind.DECISION:
            await self.open_law(LawRef(hit.gesetzesnummer, hit.abbr, hit.title), focus=hit)
            return
        self.set_status(f"lade {hit.title[:50]} …")
        try:
            doc = await self.nav.document(hit)
        except Exception as e:  # noqa: BLE001 – show any network/parse error
            self.notify(f"Fehler: {e}", severity="error")
            self.update_status()
            return
        self.set_session(None)
        self.single = doc
        part = Part(doc)
        self.load_highlights(part)
        self.reader.set_parts([part])
        self.griff.set_active(doc.doc_id)
        # outline of the document as TOC
        items = []
        for fb, f in enumerate(self.reader.flat):
            if f.b.style in ("h1", "h2"):
                items.append((f"block:{fb}", f.b.text))
        self.toc.set_items(items, "Gliederung")
        summary = self._summary
        if hit.kind is Kind.DECISION:
            summary.add_class("visible")
            summary.show_loading()
            self.load_summary(hit)
        else:
            summary.remove_class("visible")
        self.reader.focus()
        self.update_status()

    @work(exclusive=True, group="summary")
    async def load_summary(self, hit: Hit) -> None:
        s = await self.nav.summary(hit)
        if self.single and self.single.doc_id == hit.doc_id:
            self._summary.show_summary(s)

    async def open_law(self, law: LawRef, focus: Hit | None = None, resume: bool = False) -> None:
        self.set_status(f"öffne {law.label} …")
        try:
            session = await self.nav.open_law(law, focus)
        except Exception as e:
            self.notify(f"{law.label}: {e}", severity="error")
            self.update_status()
            return
        if not session.entries:
            self.notify(f"{law.label}: keine Bestimmungen gefunden", severity="error")
            self.update_status()
            return
        idx = 0
        if focus is not None:
            idx = session.index_of(focus.doc_id) or 0
        elif resume and (doc_id := self.store.setting(f"pos:{law.gesetzesnummer}")):
            idx = session.index_of(doc_id) or 0
        part = await self.load_law_part(session, idx)
        if part is None:
            self.update_status()
            return
        self.set_session(session)
        self.single = None
        self._summary.remove_class("visible")
        self.reader.set_parts([part])
        self.refresh_toc()
        self.griff.set_active(law.gesetzesnummer)
        self.reader.focus()
        self.update_status()
        if not session.complete:
            self._toc_worker = self.load_full_toc(session)

    def set_session(self, session: LawSession | None) -> None:
        self.workers.cancel_group(self, "toc")
        self.workers.cancel_group(self, "extend")
        self._extensions.clear()
        self._toc_worker = None
        self._law_query = ""
        self.session = session

    async def load_law_part(self, session: LawSession, idx: int) -> Part | None:
        section = session.entries[idx].section
        try:
            part = Part(await self.nav.law_document(session, idx))
        except Exception as e:
            self.notify(f"{section}: {e}", severity="error")
            return None
        self.load_highlights(part)
        return part

    @work(group="toc", exclusive=True)
    async def load_full_toc(self, session: LawSession) -> None:
        try:
            await self.nav.load_toc(session)
        except Exception as e:  # noqa: BLE001
            self.notify(f"Inhaltsverzeichnis unvollständig: {e}", severity="warning")
            return
        if self.session is session:
            self.refresh_toc()
            self.reader.request_neighbours()

    async def ensure_index(self, session: LawSession) -> None:
        if self.session is session and not session.complete:
            if self._toc_worker is None or self._toc_worker.is_finished:
                self._toc_worker = self.load_full_toc(session)
            try:
                await asyncio.shield(self._toc_worker.wait())
            except WorkerCancelled:
                return

    def refresh_toc(self) -> None:
        s = self.session
        if not s:
            return
        cur = self.reader.current_part()
        items = [(e.doc_id, "  " * e.depth + e.label) for e in s.entries]
        title = f"{s.law.label} · {len(s.entries)}"
        self.toc.set_items(items, title, current=cur.doc.doc_id if cur else None, complete=s.complete)

    # ------------------------------------------------------------------ reader events
    @on(Reader.PartChanged)
    def part_changed(self, ev: Reader.PartChanged) -> None:
        current = self.reader.current_part()
        if ev.part is not current:
            return
        if current is not None and self.session:
            self.toc.set_current(current.doc.doc_id)
            self.store.set_setting(f"pos:{self.session.law.gesetzesnummer}", current.doc.doc_id)
        self.update_status()

    @on(Reader.ViewChanged)
    def view_changed(self) -> None:
        self.update_status()

    @on(Reader.NeedMore)
    def need_more(self, ev: Reader.NeedMore) -> None:
        session, parts = self.session, self.reader.parts
        if not session or not parts:
            return
        direction = ev.direction
        key = id(parts), direction
        if key in self._extensions:
            return
        edge = parts[-1] if direction > 0 else parts[0]
        index = session.index_of(edge.doc.doc_id)
        if index is None or not 0 <= index + direction < len(session.entries):
            return
        stop = min(index + 1 + BATCH, len(session.entries)) if direction > 0 else max(-1, index - 1 - BATCH)
        indices = range(index + direction, stop, direction)
        self._extensions.add(key)
        self.extend(session, parts, indices, direction)

    @work(group="extend")
    async def extend(self, session: LawSession, parts: list[Part], indices: range, direction: int) -> None:
        snapshot = LawSession(session.law, session.entries, session.complete)
        key = id(parts), direction
        try:
            docs = await asyncio.gather(*(self.nav.law_document(snapshot, i) for i in indices),
                                        return_exceptions=True)
            if self.session is not session or self.reader.parts is not parts or snapshot.entries is not session.entries:
                return
            new = []
            for doc in docs:
                if isinstance(doc, BaseException):
                    break
                part = Part(doc)
                self.load_highlights(part)
                new.append(part)
            if direction > 0:
                self.reader.append_parts(new)
            else:
                self.reader.prepend_parts(new[::-1])
            if new:
                self.refresh_toc()
                self.update_status()
        finally:
            self._extensions.discard(key)
            if self.session is session and self.reader.parts is parts and snapshot.entries is not session.entries:
                self.reader.request_neighbours()

    @on(Reader.PartStep)
    def step_part(self, ev: Reader.PartStep) -> None:
        if self.session and (part := self.reader.cursor_part()):
            self.open_law_target(self.session, LawTarget(part.doc.doc_id), step=ev.direction)

    @on(OptionList.OptionSelected, "#toc")
    def toc_selected(self, ev: OptionList.OptionSelected) -> None:
        key = ev.option.id
        if key is None:
            return
        if self.session:
            self.open_law_target(self.session, LawTarget(key))
        elif key.startswith("block:"):
            self.reader.scroll_to_block(int(key.partition(":")[2]))
            self.reader.focus()

    @work(exclusive=True, group="law-dialog")
    async def action_law_navigation(self, jump: bool) -> None:
        session = self.session
        if session is None:
            return
        self.workers.cancel_group(self, "search")
        self.update_status()
        current = self.reader.current_part()
        screen = LawNavigationScreen(
            session, lambda: self.ensure_index(session),
            lambda index: self.nav.law_document(session, index),
            current.doc.doc_id if current else None, jump=jump,
            initial_query="" if jump else self._law_query,
        )
        target = await self.push_screen_wait(screen)
        if self.session is session and target is not None:
            if not jump:
                self._law_query = screen.query_in_progress or ""
            self.open_law_target(session, target)

    @work(exclusive=True, group="search")
    async def open_law_target(self, session: LawSession, target: LawTarget, step: int = 0) -> None:
        if self.session is not session:
            return
        index = session.index_of(target.doc_id)
        if step:
            if not session.complete and (index is None or not 0 <= index + step < len(session.entries)):
                await self.ensure_index(session)
                index = session.index_of(target.doc_id)
            if index is None or not 0 <= index + step < len(session.entries):
                return
            index += step
            target = LawTarget(session.entries[index].doc_id)
        elif index is None:
            return
        for pos, part in enumerate(self.reader.parts):
            if part.doc.doc_id == target.doc_id:
                self.reader.scroll_to_part(
                    pos, target.block, target.offset, target.pattern, keep_selection=bool(step),
                )
                break
        else:
            self.set_status(f"lade {session.entries[index].section} …")
            part = await self.load_law_part(session, index)
            if self.session is not session:
                return
            if part is None:
                self.update_status()
                return
            self.workers.cancel_group(self, "extend")
            self._extensions.clear()
            self.reader.set_parts([part], block=target.block, offset=target.offset, pattern=target.pattern)
            self.refresh_toc()
        self.reader.focus()
        self.update_status()

    # ------------------------------------------------------------------ highlights
    def load_highlights(self, part: Part) -> None:
        d = part.doc
        gnr = d.hit.gesetzesnummer if d.hit else None
        sec = d.hit.section if d.hit else None
        hls = self.store.highlights_for(d.doc_id, gnr, sec)
        out = []
        for h in hls:
            if h.doc_id != d.doc_id or h.block >= len(d.blocks) or \
                    d.blocks[h.block].text[h.start:h.end] != h.text:
                # re-anchor (new version of the § after an amendment): find the text again
                found = False
                for bi, b in enumerate(d.blocks):
                    pos = b.text.find(h.text)
                    if pos >= 0:
                        h.block, h.start, h.end = bi, pos, pos + len(h.text)
                        found = True
                        break
                if not found:
                    continue
            out.append(h)
        part.highlights = out

    @on(Reader.MarkRequest)
    def mark(self, ev: Reader.MarkRequest) -> None:
        d = ev.part.doc
        gnr = d.hit.gesetzesnummer if d.hit else None
        sec = d.hit.section if d.hit else None
        self.store.highlight_add(d.doc_id, gnr, sec, ev.block, ev.start, ev.end, ev.color, ev.text)
        self.load_highlights(ev.part)
        self.reader.refresh()

    @on(Reader.UnmarkRequest)
    def unmark(self, ev: Reader.UnmarkRequest) -> None:
        for i in ev.hl_ids:
            self.store.highlight_delete(i)
        self.load_highlights(ev.part)
        self.reader.refresh()
        self.notify("Markierung entfernt", timeout=1.5)

    @work
    async def action_highlights(self) -> None:
        rows = self.store.highlights_all()
        labels = {}
        for r in rows:
            g = r["gesetzesnummer"]
            if g and g not in labels:
                m = self.store.toc_meta(g)
                labels[g] = (m["abbr"] if m else None) or ""
        row = await self.push_screen_wait(HighlightsScreen(rows, labels))
        if not row:
            return
        if row["gesetzesnummer"]:
            m = self.store.toc_meta(row["gesetzesnummer"])
            law = LawRef(row["gesetzesnummer"], m["abbr"] if m else None, m["title"] if m else None)
            session = self.nav.cached_session(law)
            idx = session.index_of(row["doc_id"]) if session else None
            if session and idx is not None:
                e = session.entries[idx]
                focus = Hit(e.doc_id, Kind.NORM, law.title or "", e.section, xml_url=e.xml_url,
                            gesetzesnummer=law.gesetzesnummer, abbr=law.abbr, section=e.section,
                            section_num=e.section_num)
                await self.open_law(law, focus=focus)
                return
            await self.open_law(law)
        else:
            self.notify("Dokument über Quick Search öffnen (Markierung bleibt erhalten)")

    # ------------------------------------------------------------------ projects / griffband
    def refresh_griffband(self) -> None:
        name = next((p["name"] for p in self.store.projects() if p["id"] == self.project_id), "")
        self.griff.set_items(self.store.project_items(self.project_id), name)

    @work
    async def action_projects(self) -> None:
        res = await self.push_screen_wait(ProjectScreen(self.store.projects(), self.project_id))
        if not res:
            return
        op, val = res
        if op == "new":
            self.project_id = self.store.project_create(val)
        elif op == "open":
            self.project_id = val
        elif op == "delete":
            self.store.project_delete(val)
            if val == self.project_id:
                self.project_id = self.store.project_create("Allgemein")
        self.store.set_setting("project", str(self.project_id))
        self.refresh_griffband()

    def action_add_to_project(self) -> None:
        if self.session:
            law = self.session.law
            self.store.project_add(self.project_id, "law", law.gesetzesnummer, law.label, law.title)
            self.notify(f"{law.label} → Griffband")
        elif self.single and self.single.hit:
            h = self.single.hit
            info = json.dumps({"xml_url": h.xml_url, "court_app": h.court_app, "kind": h.kind.value,
                               "title": h.title, "web_url": h.web_url, "gz": h.gz})
            label = (h.gz or h.title)[:12]
            self.store.project_add(self.project_id, "doc", h.doc_id, label, info)
            self.notify(f"{label} → Griffband")
        else:
            return
        self.refresh_griffband()
        self.griff.set_active(self.session.law.gesetzesnummer if self.session else self.single.doc_id)

    @on(OptionList.OptionSelected, "#griff")
    def griff_selected(self, ev: OptionList.OptionSelected) -> None:
        if ev.option.id and ev.option.id.startswith("item:"):
            iid = int(ev.option.id.split(":")[1])
            item = next((i for i in self.griff.items if i.id == iid), None)
            if item:
                self.open_item(item)

    def action_griff(self, n: int) -> None:
        items = self.griff.items
        if 0 < n <= len(items):
            self.open_item(items[n - 1])

    @work(exclusive=True, group="search")
    async def open_item(self, item) -> None:
        if item.kind == "law":
            await self.open_law(LawRef(item.ref, item.label, item.title), resume=True)
        else:
            info = json.loads(item.title or "{}")
            hit = Hit(item.ref, Kind(info.get("kind", "decision")), info.get("title", item.label),
                      xml_url=info.get("xml_url"), web_url=info.get("web_url"),
                      court_app=info.get("court_app"), gz=info.get("gz"))
            await self.open_hit(hit)

    def on_key(self, event) -> None:
        # Entf im Griffband: Register entfernen
        if event.key == "delete" and self.focused is self.griff:
            hl = self.griff.highlighted
            if hl is not None and hl < len(self.griff.items):
                self.store.project_remove(self.griff.items[hl].id)
                self.refresh_griffband()
                event.stop()

    # ------------------------------------------------------------------ misc
    def action_toggle_summary(self) -> None:
        self._summary.toggle_class("visible")

    def action_toggle_toc(self) -> None:
        visible = self.toc.display
        self.toc.set_class(visible, "hidden")
        self.toc.set_class(not visible, "show-narrow")

    def action_open_browser(self) -> None:
        part = self.reader.current_part()
        url = part.doc.hit.web_url if part and part.doc.hit else None
        if not url and part:
            url = f"https://www.ris.bka.gv.at/Dokument.wxe?Dokumentnummer={part.doc.doc_id}"
        if url:
            webbrowser.open(url)

    def action_help(self) -> None:
        self.push_screen(HelpScreen())

    def on_descendant_focus(self, event) -> None:
        self.update_status() if self.reader.parts else None


def main() -> None:
    RisApp().run()


if __name__ == "__main__":
    main()
