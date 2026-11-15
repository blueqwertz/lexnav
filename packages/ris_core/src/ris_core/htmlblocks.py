"""Convert HTML (Findok volltext, Parlament documents) into the shared Block model."""

from __future__ import annotations

import re
from html.parser import HTMLParser

from .models import Block

BLOCK_TAGS = {"p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "dd", "dt",
              "section", "article", "table", "ul", "ol", "dl", "pre", "caption"}
HEADINGS = {"h1": "h1", "h2": "h2", "h3": "h3", "h4": "h3", "h5": "h3", "h6": "h3"}
SKIP = {"script", "style", "head", "title", "noscript", "button", "svg", "img"}
WS = re.compile(r"[ \t\r\n   ]+")


class _Parser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.blocks: list[Block] = []
        self.buf: list[str] = []
        self.style = "abs"
        self.indent = 0
        self.list_depth = 0
        self.skip = 0
        self.cells: list[str] | None = None
        self.cell: list[str] | None = None
        self.stack: list[tuple[str, str]] = []   # (tag, style) for block elements

    # ------------------------------------------------------------------ helpers
    def flush(self) -> None:
        txt = WS.sub(" ", "".join(self.buf)).strip()
        self.buf = []
        if txt:
            self.blocks.append(Block(self.style, txt, self.indent))

    @staticmethod
    def _style_for(tag: str, cls: str) -> str | None:
        c = cls.lower()
        if tag in HEADINGS:
            return HEADINGS[tag]
        if "randzahl" in c:
            return "rz"
        if "berschr" in c or "heading" in c or "titel" in c:
            return "h3"
        if "zitat" in c or tag == "blockquote":
            return "quote"
        if "fussnote" in c or "footnote" in c or "anm" == c:
            return "small"
        return None

    # ------------------------------------------------------------------ parser API
    def handle_starttag(self, tag, attrs):
        if tag in SKIP:
            self.skip += 1
            return
        if self.skip:
            return
        a = dict(attrs)
        if tag == "br":
            self.buf.append("\n")
            return
        if tag in ("ul", "ol"):
            self.flush()
            self.list_depth += 1
            return
        if tag == "tr":
            self.flush()
            self.cells = []
            return
        if tag in ("td", "th") and self.cells is not None:
            self.cell = []
            return
        if tag in BLOCK_TAGS:
            self.flush()
            style = self._style_for(tag, a.get("class") or "")
            prev = self.stack[-1][1] if self.stack else "abs"
            new = style or ("li" if tag == "li" else prev if tag == "div" else "abs")
            self.stack.append((tag, new))
            self.style = new
            self.indent = self.list_depth if tag == "li" else 0

    def handle_endtag(self, tag):
        if tag in SKIP:
            self.skip = max(0, self.skip - 1)
            return
        if self.skip:
            return
        if tag in ("td", "th") and self.cell is not None and self.cells is not None:
            self.cells.append(WS.sub(" ", "".join(self.cell)).strip())
            self.cell = None
            return
        if tag == "tr" and self.cells is not None:
            cells = [c for c in self.cells]
            self.cells = None
            if any(cells):
                self.blocks.append(Block("table", " │ ".join(cells)))
            return
        if tag in ("ul", "ol"):
            self.flush()
            self.list_depth = max(0, self.list_depth - 1)
            return
        if tag in BLOCK_TAGS:
            self.flush()
            while self.stack:
                t, _ = self.stack.pop()
                if t == tag:
                    break
            self.style = self.stack[-1][1] if self.stack else "abs"
            self.indent = 0

    def handle_data(self, data):
        if self.skip:
            return
        if self.cell is not None:
            self.cell.append(data)
        else:
            self.buf.append(data)

    def close(self):
        super().close()
        self.flush()


def html_blocks(html: str) -> list[Block]:
    p = _Parser()
    p.feed(html)
    p.close()
    out: list[Block] = []
    for b in p.blocks:
        txt = "\n".join(x.strip() for x in b.text.split("\n")).strip()
        if not txt:
            continue
        if b.style == "rz":
            m = re.match(r"\d+[a-z]?", txt)
            txt = f"Rz {m.group()}" if m else txt
        out.append(Block(b.style, txt, b.indent))
    # drop empty-looking headings duplicated directly after each other
    dedup: list[Block] = []
    for b in out:
        if dedup and b.style.startswith("h") and dedup[-1].style == b.style and dedup[-1].text == b.text:
            continue
        dedup.append(b)
    return dedup
