"""Overlays: quick search, result picker, projects, highlights overview, help.

All overlays share one frame (``Overlay``): centred box, title in the top border, key hints in
the bottom border, Esc always closes, the filter/search field and the list share arrow keys
(↑/↓/Bild↑/Bild↓ move the list while typing, Enter picks), Tab switches focus.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from rich.console import Group
from rich.text import Text
from textual import events, on
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Vertical, VerticalScroll
from textual.screen import ModalScreen
from textual.widgets import Input, LoadingIndicator, OptionList, Static
from textual.widgets.option_list import Option

from ris_core import Hit, Query, parse
from ris_core.service import LawRef, Outcome

from .badges import badge, hit_badge, label_for_query, query_badge
from .theme import color

SEARCH_TIMEOUT = 60.0
WIDE = 110          # from this terminal width on, previews sit to the right of the list

OVERLAY_CSS = """
#frame {
    width: 100; max-width: 96%; min-width: 50; height: auto; max-height: 92%;
    margin-top: 2; border: round $accent; background: $surface; padding: 0 1;
    border-title-color: $text; border-title-style: bold; border-subtitle-color: $text-muted;
}
#frame.short { margin-top: 0; max-height: 100%; }
#frame.short Input, #frame.short Input:focus { border: none; height: 1; padding: 0 1; background: $boost; }
#frame Input { border: tall $panel-lighten-2; margin: 0; }
#frame Input:focus { border: tall $accent; }
#frame OptionList { height: auto; max-height: 60vh; border: none; padding: 0; background: $surface; }
#frame.short OptionList { max-height: 50vh; }
#frame OptionList:focus { background: $surface; }
#frame OptionList { text-wrap: nowrap; text-overflow: ellipsis; }
#frame .hint { color: $text-muted; height: auto; }
#frame .error { color: $error; height: auto; }
#frame .section { color: $text-muted; text-style: bold; padding: 1 0 0 0; height: auto; }
#frame.short .section { padding: 0; }
#frame #body { height: auto; }
#frame #preview { height: auto; max-height: 8; padding: 0 0 0 1; border-top: solid $panel-lighten-1; }
#frame.wide { width: 140; }
#frame.wide #body { layout: horizontal; }
#frame.wide #body > OptionList { width: 3fr; }
#frame.wide #preview { width: 2fr; max-height: 60vh; border-top: none; border-left: solid $panel-lighten-1; }
#frame LoadingIndicator { height: 1; }
#frame #helpscroll { height: auto; max-height: 80vh; }
#frame.short #helpscroll { max-height: 90vh; }
"""


class Overlay(ModalScreen):
    """Common frame + keyboard behaviour for all overlays."""

    CSS = OVERLAY_CSS
    BINDINGS = [Binding("escape", "close", "Schließen", show=False)]
    TITLE = ""
    HINTS = "Esc schließen"

    def frame(self) -> Vertical:
        v = Vertical(id="frame")
        v.border_title = self.TITLE
        v.border_subtitle = self.HINTS
        return v

    def set_hints(self, text: str) -> None:
        self.query_one("#frame").border_subtitle = text

    def set_title(self, text: str) -> None:
        self.query_one("#frame").border_title = text

    def action_close(self) -> None:
        self.dismiss(None)

    def on_mount(self) -> None:
        self._apply_size(self.app.size.width, self.app.size.height)

    def on_resize(self, event: events.Resize) -> None:
        self._apply_size(event.size.width, event.size.height)

    def _apply_size(self, w: int, h: int) -> None:
        self.styles.align = ("center", "top")
        f = self.query_one("#frame")
        f.set_class(w >= WIDE, "wide")
        f.set_class(h < 30, "short")

    # list navigation while the text field has focus
    def _list(self) -> OptionList | None:
        try:
            return self.query_one("#list", OptionList)
        except Exception:  # noqa: BLE001
            return None

    def on_key(self, event: events.Key) -> None:
        ol = self._list()
        if ol is None or not isinstance(self.focused, Input):
            return
        moves = {"down": ol.action_cursor_down, "up": ol.action_cursor_up,
                 "pagedown": ol.action_page_down, "pageup": ol.action_page_up}
        if event.key in moves and ol.option_count:
            if ol.highlighted is None:
                ol.highlighted = 0 if event.key in ("down", "pagedown") else ol.option_count - 1
            else:
                moves[event.key]()
            event.stop()
            event.prevent_default()


# ====================================================================== quick search
def describe(q: Query) -> Text:
    t = Text()
    t.append_text(query_badge(q))
    t.append(" ")
    t.append(q.label(), style="bold")
    if q.note:
        t.append(f"  · {q.note}", style="dim")
    return t


class QuickSearchScreen(Overlay):
    """`/` or Ctrl+K. Shows how the input is understood (live, offline), the recent searches,
    runs the search with a spinner and keeps the overlay open on errors / no results.
    Dismisses with the Outcome (or None)."""

    TITLE = "Quick Search"
    HINTS = "Enter suchen · ↑↓ Verlauf · Tab Fokus · Esc schließen"

    def __init__(self, search: Callable[[str], Awaitable[Outcome]], history: list[tuple[str, str]],
                 initial: str = "", ai_name: str | None = None) -> None:
        super().__init__()
        self.ai_name = ai_name
        self._search = search
        self.history = history          # [(query, label)] newest first
        self.initial = initial
        self._shown: list[str] = []
        self._busy = False

    def compose(self) -> ComposeResult:
        with self.frame():
            yield Input(value=self.initial, id="q",
                        placeholder="533 abgb · 4 Ob 8/25t · rv 951 xxvii · estr rz 102 · art 6 dsgvo · C-311/18")
            yield Static("", id="understood", classes="hint")
            yield LoadingIndicator(id="spinner")
            yield Static("", id="error", classes="error")
            yield Static("Zuletzt gesucht", id="hist-title", classes="section")
            yield OptionList(id="list")

    def on_mount(self) -> None:
        super().on_mount()
        self.query_one("#spinner").display = False
        self.query_one("#error").display = False
        self._update(self.initial)
        self.query_one("#q", Input).focus()

    @on(Input.Changed, "#q")
    def _changed(self, ev: Input.Changed) -> None:
        self._update(ev.value)
        self._error("")

    def _update(self, text: str) -> None:
        und = self.query_one("#understood", Static)
        qs = parse(text) if text.strip() else []
        if qs:
            t = Text("→ ", style="dim")
            t.append_text(describe(qs[0]))
            if len(qs) > 1:
                t.append(f"  (sonst: {label_for_query(qs[1])})", style="dim")
            if qs[-1].kind.value == "search" and self.ai_name:
                t.append(f"  · {self.ai_name} versucht es genauer", style="dim")
            und.update(t)
        else:
            und.update(Text("Tippe ein Zitat, eine Geschäftszahl oder Stichworte.", style="dim"))
        low = text.strip().lower()
        rows = [h for h in self.history if not low or low in h[0].lower() or low in (h[1] or "").lower()]
        rows = rows[:12]
        self._shown = [r[0] for r in rows]
        ol = self.query_one("#list", OptionList)
        ol.clear_options()
        for qtext, label in rows:
            t = Text(no_wrap=True, overflow="ellipsis")
            q = (parse(qtext) or [None])[0]
            if q is not None:
                t.append_text(query_badge(q))
                t.append(" ")
            t.append(qtext, style="bold")
            if label and label.lower() != qtext.lower():
                t.append(f"  {label}", style="dim")
            ol.add_option(Option(t))
        self.query_one("#hist-title").display = bool(rows)
        ol.display = bool(rows)
        ol.highlighted = None

    def _error(self, msg: str) -> None:
        e = self.query_one("#error", Static)
        e.update(msg)
        e.display = bool(msg)

    @on(Input.Submitted, "#q")
    def _submitted(self, ev: Input.Submitted) -> None:
        ol = self.query_one("#list", OptionList)
        text = ev.value.strip()
        if ol.highlighted is not None and ol.display:
            text = self._shown[ol.highlighted]
            self.query_one("#q", Input).value = text
        if text:
            self.start(text)

    @on(OptionList.OptionSelected, "#list")
    def _picked(self, ev: OptionList.OptionSelected) -> None:
        text = self._shown[ev.option_index]
        self.query_one("#q", Input).value = text
        self.start(text)

    def start(self, text: str) -> None:
        if self._busy:
            return
        self._busy = True
        self._error("")
        self.query_one("#spinner").display = True
        self.set_hints("sucht … · Esc abbrechen")
        self.run_worker(self._run(text), exclusive=True, group="qs", exit_on_error=False)

    async def _run(self, text: str) -> None:
        try:
            out = await asyncio.wait_for(self._search(text), SEARCH_TIMEOUT)
        except asyncio.TimeoutError:
            self._fail(f"Zeitüberschreitung nach {SEARCH_TIMEOUT:.0f} s – Server antwortet nicht.")
            return
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001 – any network/parse error is shown, never hangs
            self._fail(f"Fehler: {e.__class__.__name__}: {e}")
            return
        if out.ok:
            self.dismiss(out)
        else:
            self._fail(out.message or "Keine Treffer.")

    def _fail(self, msg: str) -> None:
        self._busy = False
        self.query_one("#spinner").display = False
        self.set_hints(self.HINTS)
        self._error(msg)
        self.query_one("#q", Input).focus()

    def action_close(self) -> None:
        self.workers.cancel_group(self, "qs")
        self.dismiss(None)


# ====================================================================== results
def hit_line(it: object) -> Text:
    t = Text(no_wrap=True, overflow="ellipsis")
    if isinstance(it, LawRef):
        t.append_text(badge("Gesetz"))
        t.append(f" {it.abbr or '':<10} ", style="bold")
        t.append(it.title or "")
        if it.typ:
            t.append(f"  [{it.typ}]", style="dim")
        return t
    h: Hit = it  # type: ignore[assignment]
    t.append_text(hit_badge(h))
    t.append(" ")
    if h.section:
        t.append(f"{h.section} {h.abbr or ''}  ", style="bold")
    elif h.gz:
        t.append(f"{h.gz}  ", style="bold")
    t.append(h.title[:160])
    if h.date and not h.section:
        t.append(f"  {h.date}", style="dim")
    return t


def hit_preview(it: object) -> Group | Text:
    if it is None:
        return Text("")
    t = Text()
    if isinstance(it, LawRef):
        t.append_text(badge("Gesetz"))
        t.append(f" {it.abbr or ''}\n", style="bold")
        t.append((it.title or "") + "\n")
        if it.typ:
            t.append(f"{it.typ}\n", style="dim")
        t.append(f"Gesetzesnummer {it.gesetzesnummer}", style="dim")
        return t
    h: Hit = it  # type: ignore[assignment]
    t.append_text(hit_badge(h))
    head = " ".join(x for x in (h.section, h.abbr) if x) or h.gz or ""
    if head:
        t.append(f" {head}", style="bold")
    t.append("\n" + h.title + "\n")
    for k, v in (("", h.subtitle), ("GZ ", h.gz if h.gz and h.gz != head else None), ("Datum ", h.date),
                 ("", h.meta.get("snippet") if isinstance(h.meta.get("snippet"), str) else None)):
        if v:
            t.append(f"{k}{v}\n", style="dim")
    if h.web_url:
        t.append(h.web_url, style="dim underline")
    return t


class ResultsScreen(Overlay):
    """Pick one of several hits / laws. Typing filters, the highlighted item is previewed."""

    HINTS = "Enter öffnen · ↑↓ wählen · tippen filtert · Esc schließen"

    def __init__(self, title: str, hits: list[Hit] | None = None, laws: list[LawRef] | None = None):
        super().__init__()
        self.title_text = title
        self.items: list[object] = list(laws or []) + list(hits or [])
        self._shown: list[int] = []

    def compose(self) -> ComposeResult:
        with self.frame():
            yield Input(placeholder="filtern …", id="filter")
            with Vertical(id="body"):
                yield OptionList(id="list")
                yield Static("", id="preview")

    def on_mount(self) -> None:
        super().on_mount()
        self.set_title(self.title_text)
        self._fill("")
        self.query_one("#filter").display = len(self.items) > 6
        (self.query_one("#filter") if len(self.items) > 6 else self.query_one("#list")).focus()

    @staticmethod
    def _haystack(it: object) -> str:
        if isinstance(it, LawRef):
            return f"{it.abbr} {it.title} {it.typ}".lower()
        return f"{it.section} {it.abbr} {it.gz} {it.title} {it.subtitle} {it.date}".lower()

    def _fill(self, needle: str) -> None:
        words = needle.lower().split()
        self._shown = [i for i, it in enumerate(self.items)
                       if all(w in self._haystack(it) for w in words)]
        ol = self.query_one("#list", OptionList)
        ol.clear_options()
        if self._shown:
            ol.add_options([Option(hit_line(self.items[i])) for i in self._shown])
            ol.highlighted = 0
        else:
            ol.add_option(Option(Text("Keine Treffer" + (" für den Filter" if words else ""),
                                      style="dim italic"), disabled=True))
        self._preview(0 if self._shown else None)

    def _preview(self, idx: int | None) -> None:
        p = self.query_one("#preview", Static)
        if idx is None or idx >= len(self._shown):
            p.update("")
            return
        p.update(hit_preview(self.items[self._shown[idx]]))

    @on(Input.Changed, "#filter")
    def _filter(self, ev: Input.Changed) -> None:
        self._fill(ev.value)

    @on(Input.Submitted, "#filter")
    def _enter(self, ev: Input.Submitted) -> None:
        ol = self.query_one("#list", OptionList)
        if ol.highlighted is not None and self._shown:
            self.dismiss(self.items[self._shown[ol.highlighted]])

    @on(OptionList.OptionHighlighted, "#list")
    def _hl(self, ev: OptionList.OptionHighlighted) -> None:
        self._preview(ev.option_index)

    @on(OptionList.OptionSelected, "#list")
    def _sel(self, ev: OptionList.OptionSelected) -> None:
        if self._shown:
            self.dismiss(self.items[self._shown[ev.option_index]])

    def on_key(self, event: events.Key) -> None:
        # typing while the list has focus goes to the filter
        if isinstance(self.focused, OptionList) and event.is_printable and event.character \
                and event.character not in (" ",):
            f = self.query_one("#filter", Input)
            f.display = True
            f.focus()
            f.insert_text_at_cursor(event.character)
            event.stop()
            return
        super().on_key(event)


# ====================================================================== projects
class ProjectScreen(Overlay):
    TITLE = "Projekte"
    HINTS = "Enter öffnen · Entf löschen · Tab → neues Projekt · Esc schließen"

    def __init__(self, projects: list, current: int | None, counts: dict[int, int] | None = None):
        super().__init__()
        self.projects = list(projects)
        self.current = current
        self.counts = counts or {}
        self._confirm: int | None = None

    def compose(self) -> ComposeResult:
        with self.frame():
            yield OptionList(id="list")
            yield Static("", id="msg", classes="hint")
            yield Input(placeholder="Neues Projekt: Name eingeben + Enter", id="pname")

    def on_mount(self) -> None:
        super().on_mount()
        ol = self.query_one("#list", OptionList)
        for p in self.projects:
            t = Text(no_wrap=True, overflow="ellipsis")
            cur = p["id"] == self.current
            t.append("● " if cur else "  ", style=f"bold {color('accent-text')}" if cur else "")
            t.append(p["name"], style="bold" if cur else "")
            n = self.counts.get(p["id"])
            if n is not None:
                t.append(f"  {n} Register", style="dim")
            ol.add_option(Option(t, id=str(p["id"])))
        idx = next((i for i, p in enumerate(self.projects) if p["id"] == self.current), 0)
        if self.projects:
            ol.highlighted = idx
        ol.focus()
        self.query_one("#msg").display = False

    @on(OptionList.OptionSelected, "#list")
    def _open(self, ev: OptionList.OptionSelected) -> None:
        self.dismiss(("open", int(ev.option.id)))

    @on(OptionList.OptionHighlighted, "#list")
    def _moved(self, ev: OptionList.OptionHighlighted) -> None:
        self._confirm = None
        self.query_one("#msg").display = False

    @on(Input.Submitted, "#pname")
    def _new(self, ev: Input.Submitted) -> None:
        name = ev.value.strip()
        if name:
            self.dismiss(("new", name))

    def on_key(self, event: events.Key) -> None:
        if event.key in ("delete", "ctrl+d") and isinstance(self.focused, OptionList):
            ol = self.query_one("#list", OptionList)
            if ol.highlighted is None:
                return
            pid = int(ol.get_option_at_index(ol.highlighted).id)
            event.stop()
            if self._confirm == pid:
                self.dismiss(("delete", pid))
                return
            self._confirm = pid
            name = self.projects[ol.highlighted]["name"]
            msg = self.query_one("#msg", Static)
            msg.update(Text(f"„{name}“ löschen? Nochmal Entf drücken.", style=f"bold {color('rz')}"))
            msg.display = True


# ====================================================================== highlights
class HighlightsScreen(Overlay):
    HINTS = "Enter öffnen · Entf löschen · tippen filtert · Esc schließen"

    def __init__(self, rows: list, labels: dict[str, str],
                 delete: Callable[[int], None] | None = None):
        super().__init__()
        self.rows = list(rows)
        self.labels = labels
        self._delete = delete
        self._shown: list[int] = []

    def compose(self) -> ComposeResult:
        with self.frame():
            yield Input(placeholder="filtern …", id="filter")
            with Vertical(id="body"):
                yield OptionList(id="list")
                yield Static("", id="preview")

    def on_mount(self) -> None:
        super().on_mount()
        self._fill("")
        self.query_one("#filter").display = len(self.rows) > 6
        self.query_one("#list").focus()

    def _where(self, r) -> str:
        where = r["section"] or ""
        if r["gesetzesnummer"]:
            where += " " + self.labels.get(r["gesetzesnummer"], "")
        return where.strip() or r["doc_id"]

    def _fill(self, needle: str) -> None:
        from .reader import HL_STYLES
        self.set_title(f"Markierungen ({len(self.rows)})")
        words = needle.lower().split()
        self._shown = [i for i, r in enumerate(self.rows)
                       if all(w in f"{self._where(r)} {r['text']}".lower() for w in words)]
        ol = self.query_one("#list", OptionList)
        ol.clear_options()
        for i in self._shown:
            r = self.rows[i]
            t = Text(no_wrap=True, overflow="ellipsis")
            t.append("  ", style=HL_STYLES.get(r["color"], HL_STYLES[1]))
            t.append(f" {self._where(r)[:18]:<18} ", style="bold")
            t.append(r["text"].replace("\n", " "))
            ol.add_option(Option(t))
        if not self._shown:
            ol.add_option(Option(Text("Noch keine Markierungen. Im Text: v (Auswahl) → 1-4"
                                      if not self.rows else "Kein Treffer für den Filter",
                                      style="dim italic"), disabled=True))
        else:
            ol.highlighted = 0
        self._preview(0 if self._shown else None)

    def _preview(self, idx: int | None) -> None:
        from .reader import HL_NAMES, HL_STYLES
        p = self.query_one("#preview", Static)
        if idx is None or idx >= len(self._shown):
            p.update("")
            return
        r = self.rows[self._shown[idx]]
        t = Text()
        t.append(f" {HL_NAMES.get(r['color'], '')} ", style=HL_STYLES.get(r["color"], HL_STYLES[1]))
        t.append(f"  {self._where(r)}\n", style="bold")
        t.append(r["text"])
        if r["note"]:
            t.append(f"\n\n{r['note']}", style="italic")
        p.update(t)

    @on(Input.Changed, "#filter")
    def _filter(self, ev: Input.Changed) -> None:
        self._fill(ev.value)

    @on(Input.Submitted, "#filter")
    def _enter(self, ev: Input.Submitted) -> None:
        ol = self.query_one("#list", OptionList)
        if ol.highlighted is not None and self._shown:
            self.dismiss(self.rows[self._shown[ol.highlighted]])

    @on(OptionList.OptionHighlighted, "#list")
    def _hl(self, ev: OptionList.OptionHighlighted) -> None:
        self._preview(ev.option_index)

    @on(OptionList.OptionSelected, "#list")
    def _sel(self, ev: OptionList.OptionSelected) -> None:
        if self._shown:
            self.dismiss(self.rows[self._shown[ev.option_index]])

    def on_key(self, event: events.Key) -> None:
        ol = self.query_one("#list", OptionList)
        if event.key == "delete" and self._shown and ol.highlighted is not None and self._delete:
            i = self._shown[ol.highlighted]
            self._delete(self.rows[i]["id"])
            del self.rows[i]
            keep = ol.highlighted
            self._fill(self.query_one("#filter", Input).value)
            if self._shown:
                ol.highlighted = min(keep, len(self._shown) - 1)
            event.stop()
            return
        if isinstance(self.focused, OptionList) and event.is_printable and event.character \
                and event.character != " ":
            f = self.query_one("#filter", Input)
            f.display = True
            f.focus()
            f.insert_text_at_cursor(event.character)
            event.stop()
            return
        super().on_key(event)


# ====================================================================== help
HELP = """\
[b]Quick Search[/b]  /  oder  Strg+K    Enter sucht · ↑↓ Verlauf
 [b]RIS[/b]      533 abgb · § 1295 ff ABGB · art 7 b-vg · abgb
          4 Ob 8/25t · Ra 2020/01/0001 · G 123/2020 · RS0014510
          ECLI:AT:… · bgbl i 87/2015 · jud zu 879 abgb
 [b]RV[/b]       rv 958 xxvii · 958 d.B. 27. GP · rv erbrechts-änderung
 [b]Findok[/b]   estr rz 102 · lstr · RV/3100783/2020 (BFG)
          findok liebhaberei · bfg vermietung
 [b]EU[/b]       art 6 dsgvo · dsa · ai act · aeuv 267 · art 47 grc
          vo 2016/679 · rl 2019/1937 · beschluss 2020/1234
          C-311/18 · sa C-311/18 · T-604/18 · ECLI:EU:C:2020:559
          32016R0679 · COM(2020) 825 · erwg 26 dsgvo · eu <Stichwort>
 sonst    Jev (TypeSafe) wählt Art/Gesetz/§ aus, falls TYPESAFE_API_KEY
          gesetzt ist – sicher: öffnen, unsicher: Vorschläge, sonst Volltext

[b]Lesen[/b]
 Leertaste Bild↓  Seite vor     Shift+Leertaste Bild↑  zurück
 n / p            nächster / voriger § · Artikel · Abschnitt
 g / G            Anfang / Ende
 j k h l Pfeile   Cursor        w / b  Wort vor / zurück
 t                Kodex-Spalten ↔ RIS-Ansicht   [ ]  Breite
 o                im Browser öffnen (RIS/Findok/Parlament)
 r                Verweise: RV → betroffene Gesetze + BGBl,
                  § → Judikatur, EU-Rechtsakt → Fassungen
 Strg+B           Inhaltsverzeichnis ein/aus

[b]Markieren[/b]
 v                Auswahl starten/beenden (oder Maus ziehen)
 1 2 3 4          färben: gelb grün blau rosa
                  (ohne Auswahl: ganzer Absatz)
 x                Markierung unter dem Cursor entfernen
 c                Auswahl kopieren
 m                alle Markierungen (Entf löscht)

[b]Projekte / Griffband[/b]
 Strg+P           Projekt wählen / anlegen (Entf 2×: löschen)
 +                aktuelles Gesetz / Dokument ins Projekt
 Alt+1 … Alt+9    Register öffnen (Griffband: Entf entfernt)

[b]Sonst[/b]
 Tab              Fokus: Griffband → Inhalt → Text
 s                Zusammenfassung ein/aus (Entscheidungen)
 Strg+T           hell ↔ dunkel   F2  Befehle (Theme …)
 ?  F1            diese Hilfe        q  Beenden

[b]Overlays[/b]  Esc schließt immer · ↑↓ Bild↑↓ wählen
          Enter öffnet · Tab wechselt Fokus · tippen filtert
"""


class HelpScreen(Overlay):
    TITLE = "Hilfe"
    HINTS = "↑↓ scrollen · Esc / q / ? schließen"
    BINDINGS = [Binding("escape,q,question_mark,f1", "close", "Schließen", show=False)]

    def compose(self) -> ComposeResult:
        with self.frame():
            with VerticalScroll(id="helpscroll"):
                yield Static(HELP, id="helptext")

    def on_mount(self) -> None:
        super().on_mount()
        self.query_one("#helpscroll").focus()
