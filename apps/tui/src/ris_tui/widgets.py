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
    Griffband { width: 12; border: none; padding: 0; background: $panel; }
    Griffband > .option-list--option { padding: 0; }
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
            label = (it.label or "?")[:9]
            t = Text()
            t.append("▌", style=color)
            t.append(f"{label:<9}", style=f"bold black on {color}" if active else f"bold {color}")
            if i < 9:
                t.append(f"{i + 1}", style="dim")
            opts.append(Option(t, id=f"item:{it.id}"))
        if not opts:
            opts.append(Option(Text(" + Gesetz\n   hinzu-\n   fügen", style="dim"), id="empty",
                               disabled=True))
        self.add_options(opts)
        if hl is not None and hl < len(opts):
            self.highlighted = hl


class TocPanel(OptionList):
    DEFAULT_CSS = """
    TocPanel { width: 34; border: none; padding: 0; }
    """

    def __init__(self, **kw) -> None:
        super().__init__(**kw)
        self.payloads: list[object] = []
        self._current: int | None = None

    def set_items(self, items: list[tuple[str, object]], title: str, current: int | None = None,
                  complete: bool = True) -> None:
        self.payloads = [p for _, p in items]
        self.border_title = title + ("" if complete else " …")
        self.clear_options()
        opts = []
        w = max(10, (self.size.width or 34) - 2)
        for i, (label, _) in enumerate(items):
            if len(label) > w:
                label = label[: w - 1] + "…"
            opts.append(Option(Text(label, no_wrap=True), id=str(i)))
        self.add_options(opts)
        self._current = None
        if current is not None:
            self.call_after_refresh(self.set_current, current)

    def set_current(self, idx: int | None) -> None:
        if idx is None or idx == self._current or not (0 <= idx < len(self.payloads)):
            return
        self._current = idx
        self.highlighted = idx
        self.center_current()

    def center_current(self) -> None:
        """Keep the active entry in the middle of the panel (labels are single-line)."""
        if self._current is None:
            return
        h = self.scrollable_content_region.height or self.size.height or 1
        self.scroll_to(y=max(0, self._current - h // 2), animate=False, force=True)

    def on_resize(self) -> None:
        self.call_after_refresh(self.center_current)

    def index_of_payload(self, payload: object) -> int | None:
        try:
            return self.payloads.index(payload)
        except ValueError:
            return None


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
