"""Side panels: Griffband (project tabs), table of contents, decision summary."""

from __future__ import annotations

from rich.text import Text
from textual.containers import VerticalScroll
from textual.widgets import OptionList, Static
from textual.widgets.option_list import Option

from ris_core.store import ProjectItem

TAB_COLORS = ["#e03131", "#1971c2", "#2f9e44", "#f08c00", "#9c36b5", "#0c8599", "#e8590c",
              "#5c940d", "#c2255c", "#3b5bdb"]


class Griffband(OptionList):
    """Kodex-style register tabs: one coloured tab per project item."""

    DEFAULT_CSS = """
    Griffband { width: 16; border: none; padding: 0; background: $panel;
                scrollbar-size-vertical: 1; text-wrap: nowrap; text-overflow: ellipsis; }
    Griffband > .option-list--option { padding: 0 1; }
    """

    def __init__(self, **kw) -> None:
        super().__init__(**kw)
        self.items: list[ProjectItem] = []
        self.active_ref: str | None = None

    def set_items(self, items: list[ProjectItem], project_name: str) -> None:
        self.items = items
        self.border_title = project_name
        self._render_items()

    def set_active(self, ref: str | None) -> None:
        self.active_ref = ref
        self._render_items()

    def _render_items(self) -> None:
        hl = self.highlighted
        self.clear_options()
        opts = []
        for i, it in enumerate(self.items):
            color = TAB_COLORS[i % len(TAB_COLORS)]
            active = it.ref == self.active_ref
            label = it.label or "?"
            t = Text(no_wrap=True, overflow="ellipsis")
            t.append(f"{i + 1} " if i < 9 else "  ", style="dim")
            t.append(label, style=f"bold black on {color}" if active else f"bold {color}")
            opts.append(Option(t, id=f"item:{it.id}"))
        if not opts:
            opts.append(Option(Text("+ Hinzufügen", style="dim"), id="empty",
                               disabled=True))
        self.add_options(opts)
        if hl is not None and hl < len(opts):
            self.highlighted = hl


class TocPanel(OptionList):
    DEFAULT_CSS = """
    TocPanel { width: 28; border: none; padding: 0; scrollbar-size-vertical: 1;
               text-wrap: nowrap; text-overflow: ellipsis; }
    """

    def __init__(self, **kw) -> None:
        super().__init__(**kw)
        self._labels: dict[str, str] = {}
        self._current: str | None = None

    def set_items(self, items: list[tuple[str, str]], title: str, current: str | None = None,
                  complete: bool = True) -> None:
        self.border_title = title + ("" if complete else " …")
        labels = dict(items)
        if list(labels) != list(self._labels):
            highlighted = self.highlighted
            previous = self.get_option_at_index(highlighted).id if highlighted is not None else None
            self.clear_options()
            self.add_options(
                Option(Text(label, no_wrap=True, overflow="ellipsis"), id=key)
                for key, label in labels.items()
            )
            self._current = current
            target = previous if self.has_focus and previous in labels else current
            if target in labels:
                self.highlighted = self.get_option_index(target)
        else:
            for key, label in labels.items():
                if label != self._labels[key]:
                    self.replace_option_prompt(key, Text(label, no_wrap=True, overflow="ellipsis"))
        self._labels = labels
        self.set_current(current)

    def set_current(self, key: str | None) -> None:
        if key == self._current:
            return
        self._current = key
        if key in self._labels and not self.has_focus:
            self.highlighted = self.get_option_index(key)


class SummaryPanel(VerticalScroll):
    DEFAULT_CSS = """
    SummaryPanel { width: 56; border-left: tall $accent; padding: 0 1; display: none; }
    SummaryPanel.visible { display: block; }
    SummaryPanel > Static { width: 1fr; }
    """

    def compose(self):
        yield Static(id="summary-body")

    def show_text(self, renderable) -> None:
        self.query_one("#summary-body", Static).update(renderable)
        self.scroll_home(animate=False)

    def show_loading(self) -> None:
        self.show_text(Text("shrinkwrap.legal-Zusammenfassung wird geladen …", style="dim italic"))

    def show_summary(self, s) -> None:
        t = Text()
        t.append("shrinkwrap.legal", style="bold")
        t.append("  KI-generiert · ohne Gewähr\n\n", style="dim")
        if not s.available:
            t.append(s.message or "Keine Zusammenfassung.", style="italic")
            self.show_text(t)
            return
        for label, value in s.sections:
            t.append(label + "\n", style="bold underline")
            if isinstance(value, list):
                for v in value:
                    t.append(f"• {v}\n")
            else:
                t.append(f"{value}\n")
            t.append("\n")
        self.show_text(t)
