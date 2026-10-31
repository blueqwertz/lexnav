"""The reader: renders a stream of documents in Kodex (multi-column, paged) or RIS (one
column, scrolling) style, with a text cursor, selection and persistent highlights."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import lru_cache

from rich.cells import cell_len
from rich.style import Style
from rich.table import Table
from rich.text import Text
from textual import events
from textual.binding import Binding
from textual.message import Message
from textual.widget import Widget

from ris_core import Block, Document

HL_STYLES = {
    1: Style(color="black", bgcolor="#ffe066"),   # gelb
    2: Style(color="black", bgcolor="#8ce99a"),   # grün
    3: Style(color="black", bgcolor="#74c0fc"),   # blau
    4: Style(color="black", bgcolor="#faa2c1"),   # rosa
}
HL_NAMES = {1: "gelb", 2: "grün", 3: "blau", 4: "rosa"}
BLOCK_STYLES = {
    "h1": Style(bold=True, underline=True),
    "h2": Style(bold=True),
    "h3": Style(bold=True, italic=True),
    "ptitle": Style(bold=True),
    "meta": Style(dim=True),
    "small": Style(dim=True),
    "table": Style(dim=True),
    "note": Style(italic=True, color="yellow"),
    "quote": Style(italic=True),
    "partsep": Style(dim=True),
    "rz": Style(bold=True, color="#e8590c"),
}
CENTERED = {"h1", "h2", "ptitle"}
RE_LEAD = re.compile(r"^(§\s*\d+[a-z]*\.|Artikel\s+[\dIVXL]+[a-z]*\.|Art\.\s*\d+[a-z]*\.)|^\(\d+[a-z]?\)",
                     re.I)
RE_ABS = re.compile(r"(?<=\s)\(\d+[a-z]?\)(?=\s)")
GAP = 3


@dataclass
class Part:
    doc: Document
    highlights: list = field(default_factory=list)   # store.Highlight (re-anchored)


@dataclass
class FlatBlock:
    part: int
    block: int
    b: Block


@dataclass
class Line:
    fb: int          # flat block index (-1: spacer)
    start: int
    end: int
    prefix: str


@dataclass(order=True)
class Pos:
    fb: int
    off: int


@lru_cache(maxsize=4096)
def wrap_offsets(text: str, width: int, first_pad: int, rest_pad: int) -> list[tuple[int, int, int]]:
    """Greedy word wrap keeping char offsets: returns (start, end, pad) per line.
    The very first line gets first_pad, all following lines rest_pad (hanging indent)."""
    out: list[tuple[int, int, int]] = []
    base = 0
    for para in text.split("\n"):
        n = len(para)
        i = 0
        if n == 0:
            out.append((base, base, first_pad if not out else rest_pad))
        while i < n:
            pad = first_pad if not out else rest_pad
            avail = max(1, width - pad)
            limit = min(n, i + avail)
            while limit > i + 1 and cell_len(para[i:limit]) > avail:
                limit -= 1
            if limit == n:
                out.append((base + i, base + n, pad))
                break
            cut = para.rfind(" ", i, limit + 1)
            if cut <= i:
                cut = limit
                out.append((base + i, base + cut, pad))
                i = cut
            else:
                out.append((base + i, base + cut, pad))
                i = cut + 1
        base += n + 1
    return out


class Reader(Widget, can_focus=True):
    DEFAULT_CSS = """
    Reader { padding: 0 1; }
    """

    BINDINGS = [
        Binding("j,down", "move(1)", "Zeile ↓", show=False),
        Binding("k,up", "move(-1)", "Zeile ↑", show=False),
        Binding("l,right", "char(1)", show=False),
        Binding("h,left", "char(-1)", show=False),
        Binding("w", "word(1)", show=False),
        Binding("b", "word(-1)", show=False),
        Binding("space,pagedown", "page(1)", "Seite ↓"),
        Binding("shift+space,pageup", "page(-1)", "Seite ↑", show=False),
        Binding("n", "part(1)", "nächster §"),
        Binding("p", "part(-1)", "voriger §"),
        Binding("g,home", "edge(-1)", show=False),
        Binding("G,end", "edge(1)", show=False),
        Binding("v", "select", "Auswahl"),
        Binding("1", "mark(1)", "Marker 1-4"),
        Binding("2", "mark(2)", show=False),
        Binding("3", "mark(3)", show=False),
        Binding("4", "mark(4)", show=False),
        Binding("x", "unmark", "Marker weg"),
        Binding("c", "copy", "Kopieren", show=False),
        Binding("t", "toggle_mode", "Kodex/RIS"),
        Binding("[", "width(-4)", show=False),
        Binding("]", "width(4)", show=False),
        Binding("escape", "clear_selection", show=False),
    ]

    # ------------------------------------------------------------------ messages
    class PartChanged(Message):
        def __init__(self, part: Part | None) -> None:
            super().__init__()
            self.part = part

    class ViewChanged(Message):
        """Refresh the status after changing the viewport or selection."""

    class NeedMore(Message):
        """Ask the app to extend a law stream (direction +1 / -1)."""

        def __init__(self, direction: int) -> None:
            super().__init__()
            self.direction = direction

    class PartStep(Message):
        """Advance to the adjacent provision in the law's index."""

        def __init__(self, direction: int) -> None:
            super().__init__()
            self.direction = direction

    class MarkRequest(Message):
        def __init__(self, part: Part, block: int, start: int, end: int, color: int, text: str) -> None:
            super().__init__()
            self.part, self.block, self.start, self.end = part, block, start, end
            self.color, self.text = color, text

    class UnmarkRequest(Message):
        def __init__(self, part: Part, hl_ids: list[int]) -> None:
            super().__init__()
            self.part, self.hl_ids = part, hl_ids

    # ------------------------------------------------------------------ state
    def __init__(self, **kw) -> None:
        super().__init__(**kw)
        self.parts: list[Part] = []
        self.flat: list[FlatBlock] = []
        self.lines: list[Line] = []
        self._block_starts: list[int] = []
        self._line_ranges: list[range] = []
        self.mode = "kodex"
        self.col_width = 46
        self.ris_width = 96
        self.top = 0
        self.cursor = Pos(0, 0)
        self.anchor: Pos | None = None
        self.search_pattern: re.Pattern[str] | None = None
        self._layout_key = None
        self._want_col: int | None = None
        self._mouse_down = False
        self.placeholder = "Strg+K / '/' → Quick Search  (z.B. 533 abgb · 4 Ob 8/25t · bgbl i 87/2015)"
        self._last_part: Part | None = None

    # ------------------------------------------------------------------ content API
    def set_parts(self, parts: list[Part], *, block: int = 0, offset: int = 0,
                  pattern: re.Pattern[str] | None = None) -> None:
        self.parts = parts
        self._rebuild_flat()
        self._relayout(force=True)
        self.scroll_to_part(0, block, offset, pattern)

    def append_parts(self, parts: list[Part]) -> None:
        if not parts:
            return
        self.parts.extend(parts)
        self._rebuild_flat()
        self._relayout(force=True)
        self.refresh()

    def prepend_parts(self, parts: list[Part]) -> None:
        if not parts:
            return
        old_lines = len(self.lines)
        old_flat = len(self.flat)
        self.parts[:0] = parts
        self._rebuild_flat()
        shift = len(self.flat) - old_flat
        self.cursor = Pos(self.cursor.fb + shift, self.cursor.off)
        if self.anchor:
            self.anchor = Pos(self.anchor.fb + shift, self.anchor.off)
        self._relayout(force=True)
        self.top += len(self.lines) - old_lines
        self.refresh()

    def current_part(self) -> Part | None:
        position = self._first_visible_pos()
        return self.parts[self.flat[position.fb].part] if position is not None else self.cursor_part()

    def cursor_part(self) -> Part | None:
        if 0 <= self.cursor.fb < len(self.flat):
            return self.parts[self.flat[self.cursor.fb].part]
        return None

    def scroll_to_part(self, idx: int, block: int = 0, offset: int = 0,
                       pattern: re.Pattern[str] | None = None, *, keep_selection: bool = False) -> None:
        if not keep_selection:
            self.search_pattern = pattern
        fb = self._block_starts[idx] + block if self.parts else 0
        self.scroll_to_block(fb, offset, keep_selection=keep_selection)

    def scroll_to_block(self, fb: int, offset: int = 0, *, keep_selection: bool = False) -> None:
        if not keep_selection:
            self.anchor = None
        self._want_col = None
        fb = max(0, min(fb, len(self.flat) - 1))
        self.cursor = Pos(fb, min(offset, len(self.flat[fb].b.text)) if self.flat else 0)
        self.top = self._line_of(self.cursor)
        self._snap_top()
        self._notify_part()
        self.refresh()

    # ------------------------------------------------------------------ layout
    def _rebuild_flat(self) -> None:
        self.flat = []
        self._block_starts = []
        for pi, p in enumerate(self.parts):
            self._block_starts.append(len(self.flat))
            for bi, b in enumerate(p.doc.blocks):
                self.flat.append(FlatBlock(pi, bi, b))

    @property
    def text_width(self) -> int:
        preferred = self.col_width if self.mode == "kodex" else self.ris_width
        return min(preferred, self.content_size.width or preferred)

    @property
    def n_cols(self) -> int:
        if self.mode != "kodex":
            return 1
        w = self.content_size.width or 80
        return max(1, (w + GAP) // (self.col_width + GAP))

    @property
    def page_lines(self) -> int:
        return max(1, self.content_size.height) * self.n_cols

    def _relayout(self, force: bool = False) -> None:
        key = (self.text_width, len(self.flat), self.mode)
        if not force and key == self._layout_key:
            return
        self._layout_key = key
        width = self.text_width
        lines: list[Line] = []
        ranges: list[range] = []
        last_part = None
        for i, f in enumerate(self.flat):
            if last_part is not None and f.part != last_part:
                lines.append(Line(-1, 0, 0, ""))
            elif lines and f.b.style in ("h1", "h2", "h3", "ptitle") and lines[-1].fb != -1:
                lines.append(Line(-1, 0, 0, ""))
            last_part = f.part
            b = f.b
            first_pad = rest_pad = 0
            if b.style == "li":
                lvl = max(1, b.indent)
                sym = len(b.text.split(" ", 1)[0]) + 1
                first_pad = 2 * (lvl - 1) + 1
                rest_pad = first_pad + min(sym, 6)
            elif b.indent:
                first_pad = rest_pad = 2 * b.indent
            first_pad, rest_pad = min(first_pad, width // 2), min(rest_pad, width // 2)
            start = len(lines)
            for s, e, pad in wrap_offsets(b.text, width, first_pad, rest_pad):
                if b.style in CENTERED:
                    pad = max(0, (width - cell_len(b.text[s:e])) // 2)
                lines.append(Line(i, s, e, " " * pad))
            ranges.append(range(start, len(lines)))
            if b.style in ("h1", "h2") or (b.style == "meta" and i + 1 < len(self.flat)
                                           and self.flat[i + 1].b.style != "meta"):
                lines.append(Line(-1, 0, 0, ""))
        self.lines = lines
        self._line_ranges = ranges

    def _first_visible_pos(self) -> Pos | None:
        for index in range(self.top, len(self.lines)):
            line = self.lines[index]
            if line.fb >= 0:
                return Pos(line.fb, line.start)
        return None

    def on_resize(self, event: events.Resize) -> None:
        visible = self._first_visible_pos()
        self._relayout()
        if visible is not None:
            self.top = self._line_of(visible)
        self.request_neighbours()
        self._notify_part()
        self.post_message(self.ViewChanged())
        self.refresh()

    def _line_of(self, pos: Pos) -> int:
        if not 0 <= pos.fb < len(self._line_ranges):
            return 0
        best = self._line_ranges[pos.fb].start
        for i in self._line_ranges[pos.fb]:
            ln = self.lines[i]
            if pos.off < ln.start:
                break
            best = i
        return best

    def _snap_top(self) -> None:
        n = len(self.lines)
        cl = self._line_of(self.cursor)
        if self.mode == "kodex":
            # page flips: top only moves in whole pages when the cursor leaves the page
            pl = self.page_lines
            while cl < self.top:
                self.top = max(0, self.top - pl)
            while cl >= self.top + pl:
                self.top += pl
        else:
            h = max(1, self.content_size.height)
            if cl < self.top:
                self.top = max(0, cl - 2)
            elif cl >= self.top + h:
                self.top = cl - h + 1
        self.top = max(0, min(self.top, max(0, n - 1)))
        self.request_neighbours()

    def request_neighbours(self) -> None:
        n = len(self.lines)
        if n and self.top + 2 * self.page_lines >= n:
            self.post_message(self.NeedMore(1))
        if self.top < self.page_lines:
            self.post_message(self.NeedMore(-1))

    def _notify_part(self) -> None:
        cp = self.current_part()
        if cp is not self._last_part:
            self._last_part = cp
            self.post_message(self.PartChanged(cp))

    # ------------------------------------------------------------------ rendering
    def _sel_range(self) -> tuple[Pos, Pos] | None:
        if self.anchor is None:
            return None
        a, b = sorted([self.anchor, self.cursor])
        return a, b

    def _line_text(self, ln: Line, sel, show_cursor: bool) -> Text:
        if ln.fb < 0:
            return Text("")
        f = self.flat[ln.fb]
        b = f.b
        raw = b.text[ln.start:ln.end]
        t = Text(ln.prefix + raw, no_wrap=True, overflow="crop")
        base = BLOCK_STYLES.get(b.style)
        p = len(ln.prefix)
        if base:
            t.stylize(base, p, p + len(raw))
        if ln.start == 0 and b.style in ("abs", "li"):
            m = RE_LEAD.match(b.text)
            if m and m.end() > 0:
                t.stylize(Style(bold=True), p, p + min(m.end(), len(raw)))
        for m in RE_ABS.finditer(raw):
            t.stylize(Style(bold=True), p + m.start(), p + m.end())
        part = self.parts[f.part]
        for hl in part.highlights:
            if hl.block == f.block:
                s, e = max(hl.start, ln.start), min(hl.end, ln.end)
                if s < e:
                    t.stylize(HL_STYLES.get(hl.color, HL_STYLES[1]), p + s - ln.start, p + e - ln.start)
        if self.search_pattern is not None:
            for match in self.search_pattern.finditer(b.text):
                s, e = max(match.start(), ln.start), min(match.end(), ln.end)
                if s < e:
                    t.stylize(Style(bold=True, underline=True, reverse=True),
                              p + s - ln.start, p + e - ln.start)
        if sel:
            a, z = sel
            if a.fb <= ln.fb <= z.fb:
                s = a.off if ln.fb == a.fb else 0
                e = z.off if ln.fb == z.fb else len(b.text)
                s, e = max(s, ln.start), min(e, ln.end)
                if s < e:
                    t.stylize(Style(reverse=True, underline=True), p + s - ln.start, p + e - ln.start)
        if show_cursor and ln.fb == self.cursor.fb and ln.start <= self.cursor.off <= ln.end:
            c = p + self.cursor.off - ln.start
            if c >= len(t):
                t.append(" ")
            t.stylize(Style(reverse=True, blink=False), c, c + 1)
        return t

    def render(self):
        if not self.parts:
            return Text(self.placeholder, style="dim")
        self._relayout()
        h = max(1, self.content_size.height)
        sel = self._sel_range()
        show_cursor = self.has_focus
        cl = self._line_of(self.cursor)
        cols: list[Text] = []
        for c in range(self.n_cols):
            col = Text(no_wrap=True, overflow="crop")
            for r in range(h):
                i = self.top + c * h + r
                if i < len(self.lines):
                    col.append_text(self._line_text(self.lines[i], sel, show_cursor and i == cl))
                if r < h - 1:
                    col.append("\n")
            cols.append(col)
        if self.n_cols == 1:
            return cols[0]
        grid = Table.grid(padding=(0, 0))
        for c in range(self.n_cols):
            grid.add_column(width=self.col_width, no_wrap=True, overflow="crop")
            if c < self.n_cols - 1:
                grid.add_column(width=GAP, no_wrap=True)
        row = []
        for c, col in enumerate(cols):
            row.append(col)
            if c < self.n_cols - 1:
                row.append("")
        grid.add_row(*row)
        return grid

    # ------------------------------------------------------------------ status
    def status(self) -> str:
        if not self.lines:
            return ""
        pl = self.page_lines
        page = self.top // pl + 1
        pages = max(1, (len(self.lines) + pl - 1) // pl)
        mode = f"Kodex {self.n_cols}×{self.text_width}" if self.mode == "kodex" else "RIS"
        position = f" · S. {page}/{pages} (geladen)" if self.mode == "kodex" else ""
        selection = " · Auswahl aktiv" if self.anchor is not None else ""
        return mode + position + selection

    # ------------------------------------------------------------------ actions
    def _set_cursor(self, pos: Pos) -> None:
        if not self.flat:
            return
        fb = max(0, min(pos.fb, len(self.flat) - 1))
        off = max(0, min(pos.off, len(self.flat[fb].b.text)))
        self.cursor = Pos(fb, off)
        self._snap_top()
        self._notify_part()
        self.refresh()

    def action_move(self, d: int) -> None:
        if not self.lines:
            return
        cl = self._line_of(self.cursor)
        cur = self.lines[cl]
        col = self._want_col if self._want_col is not None else self.cursor.off - cur.start
        i = cl + d
        while 0 <= i < len(self.lines) and self.lines[i].fb < 0:
            i += d
        if not (0 <= i < len(self.lines)):
            return
        ln = self.lines[i]
        self._set_cursor(Pos(ln.fb, min(ln.start + col, ln.end)))
        self._want_col = col

    def action_char(self, d: int) -> None:
        self._want_col = None
        if not self.flat:
            return
        fb, off = self.cursor.fb, self.cursor.off + d
        n = len(self.flat[fb].b.text)
        if off > n and fb + 1 < len(self.flat):
            fb, off = fb + 1, 0
        elif off < 0 and fb > 0:
            fb, off = fb - 1, len(self.flat[fb - 1].b.text)
        self._set_cursor(Pos(fb, off))

    def action_word(self, d: int) -> None:
        self._want_col = None
        if not self.flat:
            return
        fb, off = self.cursor.fb, self.cursor.off
        text = self.flat[fb].b.text
        if d > 0:
            m = re.compile(r"\W*\w+").match(text, off)
            nxt = re.compile(r"\s+").match(text, m.end()) if m else None
            if m and m.end() < len(text):
                off = nxt.end() if nxt else m.end()
            elif fb + 1 < len(self.flat):
                fb, off = fb + 1, 0
            else:
                off = len(text)
        else:
            if off == 0 and fb > 0:
                fb, off = fb - 1, len(self.flat[fb - 1].b.text)
            else:
                starts = [m.start() for m in re.finditer(r"\S+", text[:off])]
                off = starts[-1] if starts and starts[-1] < off else 0
        self._set_cursor(Pos(fb, off))

    def action_page(self, d: int) -> None:
        if not self.lines:
            return
        if self.mode == "ris":
            self._scroll_lines(d * max(1, self.content_size.height - 2))
            return
        new_top = max(0, self.top + d * self.page_lines)
        last_line = self._line_ranges[-1].stop - 1 if self._line_ranges else -1
        if new_top == self.top or new_top > last_line:
            self.post_message(self.NeedMore(d))
            return
        self.top = new_top
        self._viewport_moved()

    def action_part(self, d: int) -> None:
        if not self.flat:
            return
        self.post_message(self.PartStep(d))

    def action_edge(self, d: int) -> None:
        if not self.flat:
            return
        self._set_cursor(Pos(0, 0) if d < 0 else Pos(len(self.flat) - 1, 0))

    def action_select(self) -> None:
        self.anchor = None if self.anchor else Pos(self.cursor.fb, self.cursor.off)
        self.post_message(self.ViewChanged())
        self.refresh()

    def action_clear_selection(self) -> None:
        if self.anchor is not None:
            self.anchor = None
        else:
            self.search_pattern = None
        self.post_message(self.ViewChanged())
        self.refresh()

    def _selection_spans(self) -> list[tuple[int, int, int]]:
        """(fb, start, end) per block of the current selection, or the cursor's block."""
        rng = self._sel_range()
        if rng is None:
            if not self.flat:
                return []
            fb = self.cursor.fb
            return [(fb, 0, len(self.flat[fb].b.text))]
        a, z = rng
        spans = []
        for fb in range(a.fb, z.fb + 1):
            text = self.flat[fb].b.text
            s = a.off if fb == a.fb else 0
            e = z.off if fb == z.fb else len(text)
            if s < e:
                spans.append((fb, s, e))
        return spans

    def action_mark(self, color: int) -> None:
        spans = self._selection_spans()
        for fb, s, e in spans:
            f = self.flat[fb]
            text = f.b.text
            # trim whitespace at the edges
            while s < e and text[s].isspace():
                s += 1
            while e > s and text[e - 1].isspace():
                e -= 1
            if s < e:
                self.post_message(self.MarkRequest(self.parts[f.part], f.block, s, e, color, text[s:e]))
        self.anchor = None
        self.post_message(self.ViewChanged())
        self.refresh()

    def action_unmark(self) -> None:
        if not self.flat:
            return
        f = self.flat[self.cursor.fb]
        part = self.parts[f.part]
        ids = [h.id for h in part.highlights
               if h.block == f.block and h.start <= self.cursor.off <= h.end]
        if not ids:
            ids = [h.id for h in part.highlights if h.block == f.block]
        if ids:
            self.post_message(self.UnmarkRequest(part, ids))

    def selected_text(self) -> str:
        out = []
        for fb, s, e in self._selection_spans():
            out.append(self.flat[fb].b.text[s:e])
        return "\n".join(out)

    def action_copy(self) -> None:
        txt = self.selected_text()
        if txt:
            self.app.copy_to_clipboard(txt)
            self.app.notify("In Zwischenablage kopiert")

    def action_toggle_mode(self) -> None:
        self.mode = "ris" if self.mode == "kodex" else "kodex"
        self._relayout(force=True)
        self.top = self._line_of(self.cursor)
        self._snap_top()
        self._notify_part()
        self.post_message(self.ViewChanged())
        self.refresh()

    def action_width(self, d: int) -> None:
        if self.mode == "kodex":
            self.col_width = max(28, min(90, self.col_width + d))
        else:
            self.ris_width = max(40, min(160, self.ris_width + 2 * d))
        self._relayout(force=True)
        self.top = self._line_of(self.cursor)
        self._snap_top()
        self._notify_part()
        self.post_message(self.ViewChanged())
        self.refresh()

    # ------------------------------------------------------------------ mouse
    def _pos_at(self, x: int, y: int) -> Pos | None:
        if not self.lines:
            return None
        h = max(1, self.content_size.height)
        x -= 1  # padding
        if x < 0 or not 0 <= y < h:
            return None
        if self.mode == "kodex":
            c, xin = divmod(x, self.text_width + GAP)
        else:
            c, xin = 0, x
        if c >= self.n_cols or xin >= self.text_width:
            return None
        i = self.top + c * h + y
        if not (0 <= i < len(self.lines)):
            return None
        ln = self.lines[i]
        if ln.fb < 0:
            return None
        cell = len(ln.prefix)
        text = self.flat[ln.fb].b.text
        for offset in range(ln.start, ln.end):
            cell += cell_len(text[offset])
            if xin < cell:
                return Pos(ln.fb, offset)
        return Pos(ln.fb, ln.end)

    def on_mouse_down(self, event: events.MouseDown) -> None:
        self.focus()
        pos = self._pos_at(event.x, event.y)
        if pos is None:
            return
        self._mouse_down = True
        self.capture_mouse()
        self.cursor = pos
        self.anchor = Pos(pos.fb, pos.off)
        self._notify_part()
        self.refresh()

    def on_mouse_move(self, event: events.MouseMove) -> None:
        if not self._mouse_down:
            return
        pos = self._pos_at(event.x, event.y)
        if pos is not None:
            self.cursor = pos
            self.refresh()

    def on_mouse_up(self, event: events.MouseUp) -> None:
        if not self._mouse_down:
            return
        self._mouse_down = False
        self.release_mouse()
        if self.anchor == self.cursor:
            self.anchor = None
        self.post_message(self.ViewChanged())
        self.refresh()

    def on_mouse_scroll_down(self, event: events.MouseScrollDown) -> None:
        if self.mode == "kodex":
            self.action_page(1)
        else:
            self._scroll_lines(3)

    def on_mouse_scroll_up(self, event: events.MouseScrollUp) -> None:
        if self.mode == "kodex":
            self.action_page(-1)
        else:
            self._scroll_lines(-3)

    def _scroll_lines(self, d: int) -> None:
        last_top = max(self.top, len(self.lines) - max(1, self.content_size.height))
        new_top = max(0, min(self.top + d, last_top))
        if new_top == self.top:
            self.post_message(self.NeedMore(1 if d > 0 else -1))
            return
        self.top = new_top
        self._viewport_moved()

    def _viewport_moved(self) -> None:
        if (position := self._first_visible_pos()) is not None:
            self.cursor = position
        self._want_col = None
        self.request_neighbours()
        self._notify_part()
        self.post_message(self.ViewChanged())
        self.refresh()

    def on_focus(self) -> None:
        self.refresh()

    def on_blur(self) -> None:
        self.refresh()
