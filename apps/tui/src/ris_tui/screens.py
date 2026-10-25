"""Modal screens: result picker, projects, highlights overview, help."""

from __future__ import annotations

from rich.text import Text
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Vertical
from textual.screen import ModalScreen
from textual.widgets import Input, Label, OptionList, Static
from textual.widgets.option_list import Option

from ris_core import Hit
from ris_core.service import LawRef

MODAL_CSS = """
.modal { width: 90; max-width: 95%; height: auto; max-height: 85%; border: thick $accent;
         background: $surface; padding: 0 1; }
.modal OptionList { height: auto; max-height: 30; border: none; }
.modal Label.title { text-style: bold; padding: 0 0 1 0; }
.modal Input { margin: 1 0 0 0; }
"""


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
