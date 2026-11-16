"""ris-navigator – terminal app."""

from __future__ import annotations

import asyncio
import json
import os
import webbrowser

from textual import on, work
from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal
from textual.widgets import Footer, OptionList, Static

from ris_core import Block, Document, Hit, Kind, LawSession, Navigator, Store
from ris_core.service import LawRef, Outcome

from . import theme as th
from .reader import Part, Reader
from .screens import HelpScreen, HighlightsScreen, ProjectScreen, QuickSearchScreen, ResultsScreen
from .widgets import Griffband, SummaryPanel, TocPanel

BATCH = 4  # §§ loaded per extension of the reading stream


def hit_info(h: Hit) -> str:
    """Everything needed to reopen a single document later (Griffband, Markierungen)."""
    meta = {k: v for k, v in h.meta.items() if k in ("findok", "register", "celex", "badge", "eu_type")}
    return json.dumps({"xml_url": h.xml_url, "court_app": h.court_app, "kind": h.kind.value,
                       "title": h.title, "subtitle": h.subtitle, "web_url": h.web_url, "gz": h.gz,
                       "date": h.date, "doc_type": h.doc_type, "meta": meta}, ensure_ascii=False)


def hit_from_info(doc_id: str, info: str, label: str = "") -> Hit:
    d = json.loads(info or "{}")
    try:
        kind = Kind(d.get("kind", "decision"))
    except ValueError:
        kind = Kind.DECISION
    return Hit(doc_id, kind, d.get("title") or label, d.get("subtitle") or "",
               xml_url=d.get("xml_url"), web_url=d.get("web_url"), court_app=d.get("court_app"),
               gz=d.get("gz"), date=d.get("date"), doc_type=d.get("doc_type"), meta=d.get("meta") or {})


class RisApp(App):
    TITLE = "ris-navigator"
    COMMAND_PALETTE_BINDING = "f2"   # Strg+P = Projekte
    CSS = """
    Screen { layout: vertical; }
    #top { height: 1; padding: 0 1; background: $panel; }
    #search { width: auto; color: $text-muted; padding: 0 2 0 0; }
    #search:hover { color: $text; text-style: underline; }
    #status { width: 1fr; color: $text; text-overflow: ellipsis; text-wrap: nowrap; }
    #main { height: 1fr; }
    Griffband, TocPanel { border-right: tall $panel-lighten-1; }
    Griffband:focus, TocPanel:focus { border-right: tall $accent; }
    #toc.hidden { display: none; }
    .narrow #toc { width: 24; }
    .narrow #summary { width: 40; }
    Reader { width: 1fr; height: 1fr; }
    """
    BINDINGS = [
        Binding("slash,ctrl+k", "focus_search", "Suche"),
        Binding("ctrl+p", "projects", "Projekte"),
        Binding("plus", "add_to_project", "+Projekt"),
        Binding("s", "toggle_summary", "Zusammenf.", show=False),
        Binding("m", "highlights", "Markierungen"),
        Binding("r", "references", "Verweise"),
        Binding("o", "open_browser", "RIS-Web", show=False),
        Binding("ctrl+b", "toggle_toc", "Inhalt ein/aus", show=False),
        Binding("question_mark,f1", "help", "Hilfe"),
        Binding("ctrl+t", "toggle_theme", "hell/dunkel", show=False),
        Binding("q,ctrl+q", "quit", "Ende"),
        *[Binding(f"alt+{i}", f"griff({i})", show=False) for i in range(1, 10)],
    ]

    def __init__(self, store: Store | None = None, nav: Navigator | None = None,
                 detected: str | None = None) -> None:
        super().__init__()
        self.store = store or Store()
        self.nav = nav or Navigator(self.store)
        self.detected = detected               # terminal background found at start (OSC 11)
        for t in th.THEMES.values():
            self.register_theme(t)
        self._theme_ready = False
        mode, self.theme_source = th.resolve_mode(os.environ.get("RIS_NAVIGATOR_THEME"),
                                                   self.store.setting("theme"), lambda: detected)
        self.theme = th.THEMES[mode].name
        self._theme_ready = True
        self.session: LawSession | None = None
        self.single: Document | None = None
        self._extending = False
        self._doc_errors: set[tuple[str, str]] = set()
        self.project_id: int | None = None

    # ------------------------------------------------------------------ layout
    def compose(self) -> ComposeResult:
        with Horizontal(id="top"):
            yield Static("⌕ Suche [b]/[/b]", id="search")
            yield (status := Static("", id="status"))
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
        self.reader.focus()
        if not self.nav.llm.available:
            self.set_status(f"KI-Fallback aus ({self.nav.llm.error}) – Regeln + Volltext aktiv")
        if self.store.setting("start_search", "1") == "1":
            self.call_after_refresh(self.action_focus_search)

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

    def update_status(self) -> None:
        r = self.reader
        part = r.current_part()
        where = ""
        if part:
            d = part.doc
            where = d.title + (f" – {d.heading}" if d.heading else "")
        self.set_status(" · ".join(x for x in (where, r.status()) if x))

    # ------------------------------------------------------------------ search
    def on_click(self, event) -> None:
        if getattr(event.widget, "id", None) == "search":
            self.action_focus_search()

    def action_focus_search(self, initial: str = "") -> None:
        if isinstance(self.screen, QuickSearchScreen):
            return
        hist = [(r["query"], r["label"] or "") for r in self.store.history(30)]
        ai = getattr(self.nav.llm, "name", None) if self.nav.llm.available else None
        self.push_screen(QuickSearchScreen(lambda t: self.nav.search(t, context=self.search_context()),
                                           hist, initial, ai_name=ai), self._search_done)

    def search_context(self) -> dict:
        """Compact context for the AI fallback: open document, Griffband, recent laws."""
        ctx: dict = {}
        part = self.reader.cursor_part() or self.reader.current_part()
        if self.session:
            ctx["offenes_gesetz"] = self.session.law.abbr or self.session.law.label
            if part:
                ctx["offenes_dokument"] = part.doc.title + (f" – {part.doc.heading}" if part.doc.heading else "")
        elif self.single:
            ctx["offenes_dokument"] = self.single.title[:120]
        ctx["griffband"] = [i.label for i in self.griff.items if i.kind == "law"][:12]
        recent = []
        for r in self.store.history(20):
            lab = (r["label"] or "").split(" (")[0]
            m = lab.rsplit(" ", 1)
            if lab.startswith(("§", "Art")) and len(m) == 2 and m[1] not in recent:
                recent.append(m[1])
        ctx["zuletzt_gesetze"] = recent[:8]
        return {k: v for k, v in ctx.items() if v}

    def _search_done(self, out: Outcome | None) -> None:
        if out is not None:
            self.show_outcome(out)

    @work(exclusive=True, group="search", exit_on_error=False)
    async def do_search(self, text: str) -> None:
        """Search without the overlay (used by tests / programmatic calls)."""
        self.set_status(f"suche „{text}“ …")
        out = await self.nav.search(text)
        await self.guarded(self.handle_outcome(out))

    @work(exclusive=True, group="search", exit_on_error=False)
    async def show_outcome(self, out: Outcome) -> None:
        await self.guarded(self.handle_outcome(out))

    async def guarded(self, coro) -> None:
        """Run an opening step; network/parse errors become a notification, never a crash/hang."""
        self.reader.loading = True
        try:
            await coro
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            self.notify(f"{e.__class__.__name__}: {e}", title="Fehler beim Laden", severity="error",
                        timeout=8)
            self.update_status()
        finally:
            if self.is_running and self.reader.is_attached:
                self.reader.loading = False

    async def handle_outcome(self, out: Outcome) -> bool:
        """Open what the search found; True if a document/law is now in the reader."""
        q = out.query
        note = f"{q.label()} · {q.note}" if q.note else q.label()
        if out.open_hit and out.law:
            ok = await self.open_law(out.law, focus=out.open_hit)
            if ok:
                self.notify(note, timeout=2)
            return ok
        if out.open_hit:
            ok = await self.open_hit(out.open_hit)
            if ok:
                self.notify(note, timeout=2)
            return ok
        if out.law and not out.laws and not out.hits:
            ok = await self.open_law(out.law)
            if ok and out.message:
                self.notify(out.message, severity="warning")
            return ok
        if out.laws or out.hits:
            laws = list(out.laws)
            while True:
                title = f"{note} – {len(laws) + len(out.hits)} Treffer"
                if out.message:
                    title += f" · {out.message}"
                choice = await self.push_screen_wait(ResultsScreen(title, out.hits, laws))
                if isinstance(choice, LawRef):
                    if q.kind is Kind.NORM:
                        ok = await self.handle_outcome(await self.nav.run_norm_in(q, choice))
                    else:
                        ok = await self.open_law(choice)
                    if ok:
                        if q.kind is Kind.NORM:      # remember the pick only once it worked
                            self.store.law_put("".join(ch for ch in (q.law or "").lower() if ch.isalnum()),
                                               choice.gesetzesnummer, choice.abbr, choice.title, choice.typ)
                        return True
                    laws = [x for x in laws if x.gesetzesnummer != choice.gesetzesnummer]
                    if not laws and not out.hits:
                        return False
                    continue                        # back to the list, without the empty law
                if isinstance(choice, Hit) and choice.meta.get("jev_query") is not None:
                    return await self.handle_outcome(await self.nav.run(choice.meta["jev_query"]))
                if isinstance(choice, Hit):
                    return await self.open_hit(choice)
                return False
        self.update_status()
        self.notify(out.message or "Nichts gefunden", severity="warning")
        return False

    # ------------------------------------------------------------------ opening
    async def open_hit(self, hit: Hit) -> bool:
        hit = await self.nav.promote(hit)
        if hit.gesetzesnummer and hit.kind is not Kind.DECISION:
            return await self.open_law(LawRef(hit.gesetzesnummer, hit.abbr, hit.title), focus=hit)
        self.set_status(f"lade {hit.title[:50]} …")
        try:
            doc = await self.nav.document(hit)
        except Exception as e:  # noqa: BLE001 – show any network/parse error
            self.notify(f"Fehler: {e}", severity="error")
            return False
        self.session = None
        self.single = doc
        self.store.set_setting(f"doc:{doc.doc_id}", hit_info(hit))
        part = Part(doc)
        self.load_highlights(part)
        self.reader.set_parts([part])
        self.griff.set_active(doc.doc_id)
        # outline of the document as TOC
        items = []
        for fb, f in enumerate(self.reader.flat):
            if f.b.style in ("h1", "h2"):
                items.append((f.b.text[:60], ("fb", fb)))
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
        return True

    @work(exclusive=True, group="summary")
    async def load_summary(self, hit: Hit) -> None:
        s = await self.nav.summary(hit)
        if self.single and self.single.doc_id == hit.doc_id:
            self._summary.show_summary(s)

    async def open_law(self, law: LawRef, focus: Hit | None = None, resume: bool = False,
                       focus_doc: str | None = None) -> bool:
        self.set_status(f"öffne {law.label} …")
        self._summary.remove_class("visible")
        session = await self.nav.open_law(law, focus)
        if not session.entries:
            self.notify(f"{law.label}: keine geltenden Bestimmungen (aufgehoben?) – bitte anderes "
                        "Gesetz wählen", severity="error")
            self.update_status()
            return False
        idx = 0
        if focus is not None:
            idx = session.index_of(focus.doc_id) or 0
        elif focus_doc is not None:
            idx = session.index_of(focus_doc) or 0
        elif resume and (doc_id := self.store.setting(f"pos:{law.gesetzesnummer}")):
            idx = session.index_of(doc_id) or 0
        self.session = session
        self.single = None
        lo, hi = max(0, idx - 1), min(len(session.entries), idx + BATCH)
        docs = await self._law_docs(session, range(lo, hi))
        parts = [Part(d, key=i) for i, d in docs]
        for p in parts:
            self.load_highlights(p)
        focus_part = next((n for n, p in enumerate(parts) if p.key == idx), 0)
        self.reader.set_parts(parts, focus_part=focus_part)
        anchor = focus.meta.get("anchor") if focus is not None else None
        if anchor:
            self.reader.goto_text(anchor, focus_part)
        self.refresh_toc()
        self.griff.set_active(law.gesetzesnummer)
        self.reader.focus()
        self.update_status()
        if not session.complete:
            self.load_full_toc(session)
        self.prefetch(session, idx)
        return True

    async def _law_docs(self, session: LawSession, idxs) -> list[tuple[int, Document]]:
        idxs = list(idxs)
        res = await asyncio.gather(*[self.nav.law_document(session, i) for i in idxs],
                                   return_exceptions=True)
        out = []
        new_errors: list[str] = []
        for i, d in zip(idxs, res):
            if isinstance(d, Exception):
                d = self._error_doc(session, i, d, new_errors)
            out.append((i, d))
        if new_errors:   # one toast per batch, each § only once per session
            more = f" (+{len(new_errors) - 1} weitere)" if len(new_errors) > 1 else ""
            self.notify(new_errors[0] + more, title="Bestimmung nicht ladbar", severity="error", timeout=6)
        return out

    def _error_doc(self, session: LawSession, i: int, err: Exception, new_errors: list[str]) -> Document:
        """A failing § becomes a placeholder in the stream (so paging moves past it instead of
        retrying it forever); the reason is shown in the text, the toast only once."""
        e = session.entries[i]
        msg = f"{err.__class__.__name__}: {err}"
        key = (session.law.gesetzesnummer, e.doc_id)
        same = (session.law.gesetzesnummer, msg)           # identical error already reported
        if key not in self._doc_errors and same not in self._doc_errors:
            new_errors.append(f"{e.section}: {msg}")
        self._doc_errors.update({key, same})
        hit = Hit(e.doc_id, Kind.NORM, session.law.title or "", e.section, xml_url=e.xml_url,
                  gesetzesnummer=session.law.gesetzesnummer, abbr=session.law.abbr, section=e.section,
                  section_num=e.section_num)
        return Document(e.doc_id, Kind.NORM, f"{e.section} {session.law.label}",
                        [Block("ptitle", e.section),
                         Block("note", f"Diese Bestimmung konnte nicht geladen werden ({msg}). "
                                       "o öffnet sie im Browser.")], hit)

    @work(group="toc")
    async def load_full_toc(self, session: LawSession) -> None:
        try:
            await self.nav.load_toc(session)
        except Exception as e:  # noqa: BLE001
            self.notify(f"Inhaltsverzeichnis unvollständig: {e}", severity="warning")
            return
        if self.session is not session:
            return
        for p in self.reader.parts:     # TOC indices changed: re-key loaded parts
            p.key = session.index_of(p.doc.doc_id)
        self.refresh_toc()
        self.prefetch_headings(session)

    @work(group="prefetch", exclusive=True)
    async def prefetch(self, session: LawSession, idx: int) -> None:
        await self.nav.prefetch(session, idx, radius=8)
        if self.session is session:
            self.refresh_toc()

    @work(group="headings", exclusive=True)
    async def prefetch_headings(self, session: LawSession) -> None:
        """Slowly fill § headings into the TOC (cached forever, so this pays off once)."""
        missing = [i for i, e in enumerate(session.entries) if e.heading is None]
        cur = self.reader.current_part()
        start = cur.key if cur and isinstance(cur.key, int) else 0
        missing.sort(key=lambda i: abs(i - start))
        for n in range(0, min(len(missing), 400), 8):
            if self.session is not session:
                return
            await asyncio.gather(*[self.nav.law_document(session, i) for i in missing[n:n + 8]],
                                 return_exceptions=True)
            if n % 40 == 0:
                self.refresh_toc()
        self.refresh_toc()

    def refresh_toc(self) -> None:
        s = self.session
        if not s:
            return
        cur = self.reader.current_part()
        items = [("  " * e.depth + e.label, ("law", i)) for i, e in enumerate(s.entries)]
        title = f"{s.law.label} · {len(s.entries)}"
        self.toc.set_items(items, title, current=cur.key if cur else None, complete=s.complete)

    # ------------------------------------------------------------------ reader events
    @on(Reader.PartChanged)
    def part_changed(self, ev: Reader.PartChanged) -> None:
        if ev.part is not None and self.session and isinstance(ev.part.key, int):
            self.toc.set_current(ev.part.key)
            self.store.set_setting(f"pos:{self.session.law.gesetzesnummer}", ev.part.doc.doc_id)
        self.update_status()

    @on(Reader.NeedMore)
    def need_more(self, ev: Reader.NeedMore) -> None:
        if self.session and not self._extending:
            self.extend(ev.direction)

    @work(group="extend")
    async def extend(self, direction: int) -> None:
        s = self.session
        parts = self.reader.parts
        keys = [p.key for p in parts if isinstance(p.key, int)]
        if not s or not keys:
            return
        self._extending = True
        try:
            if direction > 0:
                hi = max(keys) + 1
                idxs = range(hi, min(len(s.entries), hi + BATCH))
            else:
                lo = min(keys)
                idxs = range(max(0, lo - BATCH), lo)
            if not idxs:
                return
            docs = await self._law_docs(s, idxs)
            if self.session is not s:
                return
            new = [Part(d, key=i) for i, d in docs]
            for p in new:
                self.load_highlights(p)
            if direction > 0:
                self.reader.append_parts(new)
            else:
                self.reader.prepend_parts(new)
            self.prefetch(s, idxs[-1] if direction > 0 else idxs[0])
        finally:
            self._extending = False
        self.update_status()

    @on(OptionList.OptionSelected, "#toc")
    async def toc_selected(self, ev: OptionList.OptionSelected) -> None:
        payload = self.toc.payloads[int(ev.option.id)]
        kind, val = payload
        if kind == "fb":
            r = self.reader
            from .reader import Pos
            r.cursor = Pos(val, 0)
            r.top = r._line_of(r.cursor)
            r.refresh()
            return
        if kind == "law" and self.session:
            for n, p in enumerate(self.reader.parts):
                if p.key == val:
                    self.reader.scroll_to_part(n)
                    self.reader.focus()
                    return
            s = self.session
            lo, hi = max(0, val - 1), min(len(s.entries), val + BATCH)
            docs = await self._law_docs(s, range(lo, hi))
            parts = [Part(d, key=i) for i, d in docs]
            for p in parts:
                self.load_highlights(p)
            fp = next((n for n, p in enumerate(parts) if p.key == val), 0)
            self.reader.set_parts(parts, focus_part=fp)
            self.reader.focus()
            self.prefetch(s, val)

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
        self.reader.refresh_part(ev.part)

    @on(Reader.UnmarkRequest)
    def unmark(self, ev: Reader.UnmarkRequest) -> None:
        for i in ev.hl_ids:
            self.store.highlight_delete(i)
        self.load_highlights(ev.part)
        self.reader.refresh_part(ev.part)
        self.notify("Markierung entfernt", timeout=1.5)

    @work
    async def action_highlights(self) -> None:
        rows = self.store.highlights_all()
        labels = self.law_labels(r["gesetzesnummer"] for r in rows)

        def delete(hid: int) -> None:
            self.store.highlight_delete(hid)
            for p in self.reader.parts:
                if any(h.id == hid for h in p.highlights):
                    self.load_highlights(p)
                    self.reader.refresh_part(p)

        row = await self.push_screen_wait(HighlightsScreen(rows, labels, delete))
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
                await self.guarded(self.open_law(law, focus=focus))
                return
            await self.guarded(self.open_law(law, focus_doc=row["doc_id"]))
        elif info := self.store.setting(f"doc:{row['doc_id']}"):
            await self.guarded(self.open_hit(hit_from_info(row["doc_id"], info)))
        else:
            self.notify("Dokument über Quick Search öffnen (Markierung bleibt erhalten)")

    # ------------------------------------------------------------------ projects / griffband
    def refresh_griffband(self) -> None:
        name = next((p["name"] for p in self.store.projects() if p["id"] == self.project_id), "")
        self.griff.set_items(self.store.project_items(self.project_id), name)

    @work
    async def action_projects(self) -> None:
        projects = self.store.projects()
        counts = {p["id"]: len(self.store.project_items(p["id"])) for p in projects}
        res = await self.push_screen_wait(ProjectScreen(projects, self.project_id, counts))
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
            label = (h.gz or h.abbr or h.title)[:12]
            self.store.project_add(self.project_id, "doc", h.doc_id, label, hit_info(h))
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

    @work(exclusive=True, group="search", exit_on_error=False)
    async def open_item(self, item) -> None:
        await self.guarded(self._open_item(item))

    async def _open_item(self, item) -> None:
        if item.kind == "law":
            await self.open_law(LawRef(item.ref, item.label, item.title), resume=True)
        else:
            await self.open_hit(hit_from_info(item.ref, item.title or "{}", item.label))

    def on_key(self, event) -> None:
        # Entf im Griffband: Register entfernen
        if event.key == "delete" and self.focused is self.griff:
            hl = self.griff.highlighted
            if hl is not None and hl < len(self.griff.items):
                self.store.project_remove(self.griff.items[hl].id)
                self.refresh_griffband()
                event.stop()

    # ------------------------------------------------------------------ misc
    @work(exclusive=True, group="search", exit_on_error=False)
    async def action_references(self) -> None:
        law = self.session.law if self.session else None
        part = self.reader.cursor_part() or self.reader.current_part()
        try:
            hits = await self.nav.references(law, part.doc if part else None)
        except Exception as e:  # noqa: BLE001
            self.notify(f"Verweise nicht ladbar: {e}", severity="error")
            return
        if not hits:
            self.notify("Keine Verweise für dieses Dokument", severity="warning", timeout=3)
            return
        what = law.label if law else (part.doc.title if part else "")
        choice = await self.push_screen_wait(ResultsScreen(f"Verweise · {what}", hits))
        if not isinstance(choice, Hit):
            return
        if name := choice.meta.get("law_name"):
            self.set_status(f"suche Gesetz „{name}“ …")
            await self.guarded(self._open_law_name(name))
        elif q := choice.meta.get("query"):
            self.set_status(f"suche „{q}“ …")
            await self.guarded(self._search_and_open(q))

    async def _open_law_name(self, name: str) -> None:
        await self.handle_outcome(await self.nav.open_law_name(name))

    async def _search_and_open(self, q: str) -> None:
        await self.handle_outcome(await self.nav.search(q))

    # ------------------------------------------------------------------ theme
    def watch_theme(self, name: str) -> None:
        t = self.get_theme(name)
        if t is None:
            return
        th.set_palette(t.variables, t.dark)
        if not getattr(self, "_theme_ready", False) or not self.is_running or not self.screen_stack:
            return
        self.reader.refresh_part(None)
        self.griff.restyle()
        if self.single or self.session:
            self.update_status()

    def set_mode(self, mode: str, remember: bool = True) -> None:
        """mode: dark | light | auto"""
        if remember:
            self.store.set_setting("theme", mode)
        if mode == "auto":
            mode, self.theme_source = th.resolve_mode(None, None, lambda: self.detected)
        self.theme = th.THEMES[mode].name
        self.notify(f"Darstellung: {'hell' if mode == 'light' else 'dunkel'}", timeout=1.5)

    def action_toggle_theme(self) -> None:
        cur = self.get_theme(self.theme)
        self.set_mode("dark" if cur is not None and not cur.dark else "light")

    def get_system_commands(self, screen):
        from textual.app import SystemCommand
        yield SystemCommand("Darstellung: hell", "helles Theme (gespeichert)", lambda: self.set_mode("light"))
        yield SystemCommand("Darstellung: dunkel", "dunkles Theme (gespeichert)", lambda: self.set_mode("dark"))
        yield SystemCommand("Darstellung: automatisch", "nach Terminal-Hintergrund",
                            lambda: self.set_mode("auto"))
        yield SystemCommand("Projekte", "Projekt wählen / anlegen", self.action_projects)
        yield SystemCommand("Markierungen", "alle Markierungen", self.action_highlights)
        yield SystemCommand("Hilfe", "alle Tasten", self.action_help)
        yield SystemCommand("Beenden", "ris-navigator schließen", self.action_quit)

    def action_toggle_summary(self) -> None:
        self._summary.toggle_class("visible")

    def action_toggle_toc(self) -> None:
        self.toc.toggle_class("hidden")

    def action_open_browser(self) -> None:
        part = self.reader.current_part()
        url = part.doc.hit.web_url if part and part.doc.hit else None
        if not url and part:
            url = f"https://www.ris.bka.gv.at/Dokument.wxe?Dokumentnummer={part.doc.doc_id}"
        if url:
            webbrowser.open(url)

    def action_help(self) -> None:
        if not isinstance(self.screen, HelpScreen):
            self.push_screen(HelpScreen())

    def law_labels(self, gnrs) -> dict[str, str]:
        out: dict[str, str] = {}
        for g in gnrs:
            if g and g not in out:
                m = self.store.toc_meta(g)
                lab = m["abbr"] if m else None
                if not lab:
                    r = self.store.db.execute("SELECT label FROM project_items WHERE ref=? LIMIT 1",
                                              (g,)).fetchone()
                    lab = r["label"] if r else None
                if not lab and ":" in g:
                    lab = g.split(":", 1)[1].split(":")[0]
                out[g] = lab or ""
        return out

    def on_resize(self, event) -> None:
        self.screen.set_class(event.size.width < 110, "narrow")

    def on_descendant_focus(self, event) -> None:
        self.update_status() if self.reader.parts else None


def main() -> None:
    env = (os.environ.get("RIS_NAVIGATOR_THEME") or "").lower()
    detected = None
    if env not in ("dark", "light"):
        try:
            detected = th.query_osc11()
        except Exception:  # noqa: BLE001 – detection is best effort
            detected = None
    RisApp(detected=detected).run()


if __name__ == "__main__":
    main()
