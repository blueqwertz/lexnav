"""Modal screens: result picker, projects, highlights overview, help."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from rich.text import Text
from textual import work
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Vertical
from textual.screen import ModalScreen
from textual.widgets import Input, Label, OptionList, Static
from textual.widgets.option_list import Option

from ris_core import Document, Hit, LawSession
from ris_core.service import LawRef, TocEntry

MODAL_CSS = """
.modal { width: 90; max-width: 95%; height: auto; max-height: 85%; border: thick $accent;
         background: $surface; padding: 0 1; }
.modal OptionList { height: auto; max-height: 30; border: none; }
.modal Label.title { text-style: bold; padding: 0 0 1 0; }
.modal Input { margin: 1 0 0 0; border: none; height: 1; padding: 0 1; background: $panel; }
.modal Input:focus { border: none; background: $accent 16%; }
"""

@dataclass(frozen=True)
class LawTarget:
    doc_id: str
    block: int = 0
    offset: int = 0
    pattern: re.Pattern[str] | None = None


def section_key(value: str) -> str:
    value = re.sub(r"\s+", "", value.casefold()).rstrip(".")
    return re.sub(r"^(?:artikel|art\.?)(?=[\divxlcdm])", "art", value)


class LawNavigationScreen(ModalScreen[LawTarget | None]):
    CSS = MODAL_CSS + """
    LawNavigationScreen { align: center middle; }
    LawNavigationScreen .modal { border: none; padding: 1 2; max-width: 96%; }
    LawNavigationScreen Input { margin: 0 0 1 0; }
    LawNavigationScreen OptionList { max-height: 50vh; text-wrap: nowrap; text-overflow: ellipsis; }
    #law-progress { height: 1; color: $text-muted; text-wrap: nowrap; text-overflow: ellipsis; }
    """
    BINDINGS = [Binding("escape", "dismiss(None)", "Schließen")]

    def __init__(self, session: LawSession, ensure_index: Callable[[], Awaitable[None]],
                 load_document: Callable[[int], Awaitable[Document]], current: str | None,
                 *, jump: bool, initial_query: str = "") -> None:
        super().__init__()
        self.session = session
        self.ensure_index = ensure_index
        self.load_document = load_document
        self.current = current
        self.jump = jump
        self.initial_query = initial_query
        self.query_in_progress: str | None = None
        self.targets: list[LawTarget] = []

    def compose(self) -> ComposeResult:
        title = "Zu einer Bestimmung springen" if self.jump else "Im Gesetz suchen"
        placeholder = "z. B. 1295 · § 5a · Art. 7" if self.jump else "Suchtext eingeben und Enter drücken"
        with Vertical(classes="modal"):
            yield Label(f"{title} · {self.session.law.label}", classes="title", markup=False)
            self.field = Input(self.initial_query, placeholder=placeholder, compact=True, id="law-query")
            self.results = OptionList(markup=False, compact=True, id="law-results")
            self.progress = Static("", id="law-progress", markup=False)
            yield self.field
            yield self.results
            yield self.progress

    def on_mount(self) -> None:
        self.field.focus()
        if self.jump:
            self.filter_sections()
            if not self.session.complete:
                self.load_index()

    @work
    async def load_index(self) -> None:
        await self.ensure_index()
        self.filter_sections()

    def add_result(self, target: LawTarget, label: str | Text) -> None:
        index = len(self.targets)
        self.targets.append(target)
        self.results.add_option(Option(label, id=str(index)))
        if index == 0:
            self.results.highlighted = 0

    def clear_results(self) -> None:
        self.targets.clear()
        self.results.clear_options()

    def filter_sections(self) -> None:
        value = self.field.value.strip()
        query = section_key(value)
        matches: list[tuple[int, TocEntry]] = []
        for entry in self.session.entries:
            section = section_key(entry.section)
            keys = {section, section_key(entry.section_num or ""),
                    re.sub(r"^(?:§|art)(?=[\divxlcdm])", "", section)}
            if not value or query in keys:
                matches.append((0, entry))
            elif any(key.startswith(query) for key in keys) or value.casefold() in entry.label.casefold():
                matches.append((1, entry))
        matches.sort(key=lambda match: match[0])
        self.clear_results()
        self.targets.extend(LawTarget(entry.doc_id) for _, entry in matches)
        self.results.add_options(Option(entry.label, id=str(i)) for i, (_, entry) in enumerate(matches))
        if matches:
            self.results.highlighted = 0
        suffix = "" if self.session.complete else " · Inhaltsverzeichnis unvollständig"
        self.progress.update(f"{len(matches)} Bestimmungen{suffix}")

    def on_input_changed(self, event: Input.Changed) -> None:
        if self.jump:
            self.filter_sections()
        elif event.value.strip() != self.query_in_progress:
            self.workers.cancel_group(self, "law-text")
            self.query_in_progress = None
            self.clear_results()
            self.progress.update("")

    def on_input_submitted(self, event: Input.Submitted) -> None:
        value = event.value.strip()
        if self.jump or value == self.query_in_progress:
            self.select_result()
        elif value:
            self.query_in_progress = value
            self.clear_results()
            self.search_text(value)

    def on_key(self, event) -> None:
        if self.focused is self.field and self.targets and event.key in ("up", "down"):
            event.stop()
            if event.key == "up":
                self.results.action_cursor_up()
            else:
                self.results.action_cursor_down()

    def select_result(self) -> None:
        if (index := self.results.highlighted) is not None:
            self.dismiss(self.targets[index])

    def on_option_list_option_selected(self, event: OptionList.OptionSelected) -> None:
        self.dismiss(self.targets[int(event.option.id)])

    @work(exclusive=True, group="law-text")
    async def search_text(self, value: str) -> None:
        pattern = re.compile(r"\s+".join(re.escape(word) for word in value.split()), re.IGNORECASE)
        self.progress.update("Inhaltsverzeichnis wird geladen …")
        await self.ensure_index()
        count = len(self.session.entries)
        start = self.session.index_of(self.current) if self.current is not None else None
        start = start or 0
        indices = list(range(start, count)) + list(range(start))
        failed = 0
        suffix = "" if self.session.complete else " · Inhaltsverzeichnis unvollständig"
        for base in range(0, count, 6):
            self.progress.update(f"Suche · {base}/{count} Bestimmungen{suffix}")
            docs = await asyncio.gather(*(self.load_document(i) for i in indices[base:base + 6]),
                                        return_exceptions=True)
            for doc in docs:
                if isinstance(doc, BaseException):
                    failed += 1
                    continue
                for block, content in enumerate(doc.blocks):
                    if match := pattern.search(content.text):
                        left, right = max(0, match.start() - 24), match.end() + 54
                        before = re.sub(r"\s+", " ", content.text[left:match.start()])
                        after = re.sub(r"\s+", " ", content.text[match.end():right])
                        label = Text(doc.title + "  ", style="bold", no_wrap=True, overflow="ellipsis")
                        label.append(("…" if left else "") + before)
                        label.append(re.sub(r"\s+", " ", match.group()), style="reverse")
                        label.append(after + ("…" if right < len(content.text) else ""))
                        self.add_result(LawTarget(doc.doc_id, block, match.start(), pattern), label)
                        break
            await asyncio.sleep(0)
        suffix += f" · {failed} nicht lesbar" if failed else ""
        self.progress.update(f"{len(self.targets)} Bestimmungen mit Treffern{suffix}")


class ResultsScreen(ModalScreen):
    CSS = MODAL_CSS
    BINDINGS = [Binding("escape", "dismiss(None)", "Abbrechen")]

    def __init__(self, title: str, hits: list[Hit] | None = None, laws: list[LawRef] | None = None):
        super().__init__()
        self.title_text = title
        self.items: list[object] = list(laws or []) + list(hits or [])

    def compose(self) -> ComposeResult:
        with Vertical(classes="modal"):
            yield Label(self.title_text, classes="title")
            opts = []
            for i, it in enumerate(self.items):
                t = Text(no_wrap=True, overflow="ellipsis")
                if isinstance(it, LawRef):
                    t.append(f"{it.abbr or '':<10} ", style="bold")
                    t.append(it.title or "")
                    t.append(f"  [{it.typ or ''}]", style="dim")
                else:
                    if it.section:
                        t.append(f"{it.section} {it.abbr or ''}  ", style="bold")
                    t.append(it.title[:140])
                    if it.subtitle and not it.section:
                        t.append(f"  {it.subtitle}", style="dim")
                opts.append(Option(t, id=str(i)))
            if not opts:
                opts = [Option("Keine Treffer", disabled=True)]
            yield OptionList(*opts)

    def on_option_list_option_selected(self, ev: OptionList.OptionSelected) -> None:
        self.dismiss(self.items[int(ev.option.id)])


class ProjectScreen(ModalScreen):
    CSS = MODAL_CSS
    BINDINGS = [Binding("escape", "dismiss(None)", "Abbrechen"),
                Binding("delete,ctrl+d", "delete", "Projekt löschen")]

    def __init__(self, projects: list, current: int | None):
        super().__init__()
        self.projects = projects
        self.current = current

    def compose(self) -> ComposeResult:
        with Vertical(classes="modal"):
            yield Label("Projekte  (Enter: öffnen · Entf: löschen)", classes="title")
            opts = [Option(Text(("● " if p["id"] == self.current else "  ") + p["name"]), id=str(p["id"]))
                    for p in self.projects]
            yield OptionList(*opts, id="plist")
            yield Input(placeholder="Neues Projekt: Name eingeben + Enter", id="pname")

    def on_option_list_option_selected(self, ev: OptionList.OptionSelected) -> None:
        self.dismiss(("open", int(ev.option.id)))

    def on_input_submitted(self, ev: Input.Submitted) -> None:
        name = ev.value.strip()
        if name:
            self.dismiss(("new", name))

    def action_delete(self) -> None:
        ol = self.query_one("#plist", OptionList)
        if ol.highlighted is not None and self.focused is ol:
            self.dismiss(("delete", int(ol.get_option_at_index(ol.highlighted).id)))


class HighlightsScreen(ModalScreen):
    CSS = MODAL_CSS
    BINDINGS = [Binding("escape", "dismiss(None)", "Schließen")]

    def __init__(self, rows: list, labels: dict[str, str]):
        super().__init__()
        self.rows = rows
        self.labels = labels

    def compose(self) -> ComposeResult:
        from .reader import HL_STYLES
        with Vertical(classes="modal"):
            yield Label(f"Markierungen ({len(self.rows)})", classes="title")
            opts = []
            for r in self.rows:
                t = Text(no_wrap=True, overflow="ellipsis")
                t.append("  ", style=HL_STYLES.get(r["color"], HL_STYLES[1]))
                where = r["section"] or ""
                if r["gesetzesnummer"]:
                    where += " " + self.labels.get(r["gesetzesnummer"], "")
                t.append(f" {where.strip() or r['doc_id']:<16} ", style="bold")
                t.append(r["text"].replace("\n", " "))
                opts.append(Option(t, id=str(r["id"])))
            if not opts:
                opts = [Option("Noch keine Markierungen. Im Text: v (Auswahl) → 1-4", disabled=True)]
            yield OptionList(*opts)

    def on_option_list_option_selected(self, ev: OptionList.OptionSelected) -> None:
        rid = int(ev.option.id)
        self.dismiss(next(r for r in self.rows if r["id"] == rid))


HELP = """\
[b]Quick Search[/b]  /  oder  Strg+K
  533 abgb · § 1295 ff ABGB · art 7 b-vg · abgb (ganzes Gesetz)
  4 Ob 8/25t · Ra 2020/01/0001 · G 123/2020 · RS0014510 · ECLI:AT:…
  bgbl i 87/2015 · jud zu 879 abgb
  RV: rv 958 xxvii · 958 d.B. 27. GP · rv erbrechts-änderungsgesetz
  Findok: estr rz 102 · lrl 2012 · RV/3100783/2020 (BFG) · findok liebhaberei
  sonst: KI-Interpretation (falls konfiguriert) bzw. Volltextsuche

[b]Lesen[/b]
  Strg+F           Volltext im offenen Gesetz suchen
  Strg+G           zu § / Artikel springen
  Leertaste/Bild↓  Seite vor       Shift+Leertaste/Bild↑  zurück
  n / p            nächster / voriger §      g / G  Anfang / Ende
  j k h l, Pfeile  Cursor          w / b  Wort vor / zurück
  t                Kodex-Spalten ↔ RIS-Ansicht     [ ]  Spaltenbreite
  o                im Browser (RIS) öffnen

[b]Markieren[/b]
  v                Auswahl starten/beenden (oder mit der Maus ziehen)
  1 2 3 4          Auswahl färben (gelb, grün, blau, rosa); ohne Auswahl: ganzer Absatz
  x                Markierung unter dem Cursor entfernen
  c                Auswahl kopieren        m  alle Markierungen

[b]Projekte / Griffband[/b]
  Strg+P           Projekt wählen / anlegen
  +                aktuelles Gesetz / Entscheidung ins Projekt
  Alt+1 … Alt+9    Register im Griffband   (Griffband fokussiert: Entf = entfernen)

[b]Sonst[/b]
  Tab              Fokus wechseln (Griffband → Inhalt → Text)
  s                Zusammenfassung ein/aus (Entscheidungen)
  q                Beenden
"""


class HelpScreen(ModalScreen):
    CSS = MODAL_CSS
    BINDINGS = [Binding("escape,q,question_mark", "dismiss(None)", "Schließen")]

    def compose(self) -> ComposeResult:
        with Vertical(classes="modal"):
            yield Static(HELP)
