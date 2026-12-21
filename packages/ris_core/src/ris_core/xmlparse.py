"""Turn RIS 'risdok' XML into a flat list of Blocks.

The RIS XML is a word-processor export: <nutzdaten><abschnitt> contains a flat-ish
sequence of <ueberschrift typ=…>, <absatz typ=…>, <liste>, <table> … plus metadata sections
introduced by <ueberschrift typ="titel">Label</ueberschrift>.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET

from .models import Block

NS = "{http://www.bka.gv.at}"
INLINE_CHARS = {"gdash": "–", "amp": "&", "tab": " ", "nbsp": " ", "br": "\n",
                "lt": "<", "gt": ">", "quot": '"', "apos": "'", "ndash": "–", "mdash": "—"}
SKIP = {"kzinhalt", "fzinhalt", "layoutdaten", "metadaten", "feld"}
HEADING = {"g1": "h1", "g1min": "h1", "g2": "h2", "g3": "h3", "g4": "h3", "g5": "h3",
           "para": "ptitle", "art": "ptitle", "anlage": "h2"}
LAW_META = {"Inkrafttretensdatum": "In Kraft seit", "Außerkrafttretensdatum": "Außer Kraft",
            "Kundmachungsorgan": "Kundmachung", "Beachte": "Beachte", "Anmerkung": "Anmerkung"}
DECISION_META = {"Gericht", "Entscheidungsdatum", "Geschäftszahl", "European Case Law Identifier (ECLI)",
                 "ECLI", "Rechtssatznummer", "Dokumentnummer", "Dokumenttyp", "Index",
                 "Zuletzt aktualisiert am", "Rechtsgebiet", "Fundstelle", "Gericht", "Organ",
                 "Entscheidungsart", "Sammlungsnummer", "Geschäftszahlen"}
DROP_SECTIONS = {"Kurztitel", "§/Artikel/Anlage", "Gesetzesnummer", "Dokumentnummer",
                 "alte Dokumentnummer", "Zuletzt aktualisiert am", "Typ", "Langtitel"}


def _tag(el: ET.Element) -> str:
    return el.tag.replace(NS, "")


def text_of(el: ET.Element) -> str:
    parts: list[str] = []

    def walk(e: ET.Element) -> None:
        t = _tag(e)
        if t in SKIP:
            if e.tail:
                parts.append(e.tail)
            return
        if t in INLINE_CHARS:
            parts.append(INLINE_CHARS[t])
        elif t == "symbol":
            parts.append((e.text or "") + " ")
            for c in e:
                walk(c)
            if e.tail:
                parts.append(e.tail)
            return
        if e.text:
            parts.append(e.text)
        for c in e:
            walk(c)
        if e.tail:
            parts.append(e.tail)

    if el.text:
        parts.append(el.text)
    for c in el:
        walk(c)
    s = "".join(parts)
    s = re.sub(r"[ \t ]+", " ", s)
    return "\n".join(line.strip() for line in s.split("\n")).strip()


def _blocks_of(el: ET.Element, out: list[tuple[str, Block]], section: list[str]) -> None:
    """Depth-first conversion. Each block is tagged with the current titel section."""
    for c in el:
        t = _tag(c)
        if t in SKIP:
            continue
        typ = c.get("typ", "")
        sec = section[0]
        if t == "ueberschrift":
            txt = text_of(c)
            if typ == "titel":
                section[0] = txt
                continue
            if txt:
                out.append((sec, Block(HEADING.get(typ, "h3"), txt)))
        elif t == "absatz":
            txt = text_of(c)
            if not txt:
                continue
            style = {"abs": "abs", "erltext": "abs", "satz": "abs", "abbtext": "small",
                     "schlussteil": "abs", "zitat": "quote", "ueberschrift": "h3"}.get(typ, "abs")
            out.append((sec, Block(style, txt)))
        elif t in ("liste", "aufzaehlung", "ziffernliste", "literaliste"):
            _blocks_of(c, out, section)
        elif t == "listelem":
            lvl = _level(c)
            # list item text without nested lists
            nested = [x for x in c if _tag(x) in ("aufzaehlung", "liste", "ziffernliste")]
            for n in nested:
                c.remove(n)
            out.append((sec, Block("li", text_of(c), indent=lvl)))
            for n in nested:
                _blocks_of(n, out, section)
        elif t == "schlussteil":
            out.append((sec, Block("abs", text_of(c), indent=_ebene(c.get("ebene"), 0))))
        elif t == "table":
            for row in _table_rows(c):
                cells: list[str] = []
                for td in row:
                    if _tag(td) not in ("td", "th"):
                        continue
                    cells.append(_cell_text(td))
                    # a cell spanning several columns: empty cells keep the columns of all rows aligned
                    cells.extend([""] * (min(_colspan(td), 20) - 1))
                if any(cells):
                    out.append((sec, Block("table", " │ ".join(cells))))
        elif t in ("abschnitt", "nutzdaten", "div", "gruppe", "body"):
            _blocks_of(c, out, section)
        else:
            txt = text_of(c)
            if txt:
                out.append((sec, Block("abs", txt)))


def _table_rows(table: ET.Element) -> list[ET.Element]:
    """The rows of a table, without the rows of tables nested in its cells."""
    out: list[ET.Element] = []
    for c in table:
        t = _tag(c)
        if t == "tr":
            out.append(c)
        elif t in ("thead", "tbody", "tfoot"):
            out.extend(r for r in c if _tag(r) == "tr")
    return out


def _colspan(td: ET.Element) -> int:
    try:
        n = int(td.get("colspan") or "")
    except ValueError:
        return 1
    return n if n > 1 else 1


def _cell_text(td: ET.Element) -> str:
    """Text of a table cell: its paragraphs and list items on lines of their own."""
    lines: list[str] = []

    def walk(el: ET.Element) -> None:
        for c in list(el):
            t = _tag(c)
            if t in SKIP or t == "table":
                continue
            if t in ("absatz", "ueberschrift", "listelem"):
                nested = [x for x in c if re.search(r"(liste|aufzaehlung)$", _tag(x))]
                txt = _text_without(c, nested)
                if txt:
                    lines.append(txt)
                for n in nested:
                    walk(n)
            else:
                walk(c)

    walk(td)
    return "\n".join(lines) if lines else text_of(td)


def _text_without(el: ET.Element, drop: list[ET.Element]) -> str:
    """text_of(el) without the given children (and their tails), leaving el unchanged."""
    if not drop:
        return text_of(el)
    copy = ET.Element(el.tag, el.attrib)
    copy.text = el.text
    copy.extend(c for c in el if c not in drop)
    return text_of(copy)


def _level(li: ET.Element) -> int:
    return _ebene(li.get("ebene"), 1) or 1


def _ebene(value: str | None, default: int) -> int:
    """RIS @ebene is usually '1', '2' … but also '0.5' (KStG 1988 §§ 11, 12) – never crash."""
    try:
        return max(0, round(float((value or "").replace(",", "."))))
    except ValueError:
        return default


def _iter_lists_with_level(root: ET.Element) -> None:
    """Propagate aufzaehlung/@ebene to its listelem children (ElementTree has no parent ptr)."""
    for lst in root.iter():
        if _tag(lst) in ("aufzaehlung", "ziffernliste", "literaliste"):
            lvl = lst.get("ebene", "1")
            for li in lst:
                if _tag(li) == "listelem":
                    li.set("ebene", lvl)


def parse_risdok(xml: str) -> list[tuple[str, Block]]:
    root = ET.fromstring(xml.encode("utf-8") if isinstance(xml, str) else xml)
    _iter_lists_with_level(root)
    nutz = root.find(f"{NS}nutzdaten")
    out: list[tuple[str, Block]] = []
    _blocks_of(nutz if nutz is not None else root, out, [""])
    return out


def law_blocks(xml: str) -> tuple[list[Block], dict[str, str], str | None]:
    """Blocks of a § document: text part + small meta dict + § heading."""
    pairs = parse_risdok(xml)
    meta: dict[str, str] = {}
    blocks: list[Block] = []
    heading = None
    for sec, b in pairs:
        if sec == "Text":
            blocks.append(b)
            if b.style == "ptitle" and heading is None:
                heading = b.text
        elif sec in LAW_META:
            meta[LAW_META[sec]] = (meta.get(LAW_META[sec], "") + " " + b.text).strip()
        elif sec == "Schlagworte":
            meta["Schlagworte"] = b.text
    return blocks, meta, heading


def decision_blocks(xml: str) -> list[Block]:
    pairs = parse_risdok(xml)
    blocks: list[Block] = []
    meta_lines: list[Block] = []
    last_sec = None
    for sec, b in pairs:
        if sec in DROP_SECTIONS:
            continue
        if sec in DECISION_META:
            meta_lines.append(Block("meta", f"{sec}: {b.text}"))
            continue
        if sec != last_sec:
            blocks.append(Block("h2", sec))
            last_sec = sec
        blocks.append(b)
    return meta_lines + blocks


def generic_blocks(xml: str) -> list[Block]:
    """BGBl / RV: drop the technical metadata sections, keep the rest with section headings."""
    pairs = parse_risdok(xml)
    blocks: list[Block] = []
    last_sec = None
    for sec, b in pairs:
        if sec in DROP_SECTIONS:
            continue
        if sec != last_sec and sec not in ("Text", ""):
            blocks.append(Block("h2", sec))
        last_sec = sec
        blocks.append(b)
    return blocks
