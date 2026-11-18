"""Plain data types shared by core and UIs."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum


class Kind(str, Enum):
    NORM = "norm"            # one § / Artikel of a law
    LAW = "law"              # a whole law (opens TOC)
    DECISION = "decision"    # Entscheidungstext or Rechtssatz
    BGBL = "bgbl"            # Bundesgesetzblatt
    REGV = "regv"            # Regierungsvorlage (Parlament)
    FINDOK = "findok"        # BMF Findok: Richtlinien, BFG, Erlässe
    EU = "eu"                # EU law (EUR-Lex / Cellar): acts, treaties, case law, COM
    SEARCH = "search"        # full-text fallback


@dataclass
class Query:
    """A precise request derived from the user's quick-search input."""

    kind: Kind
    # norm / law
    law: str | None = None              # abbreviation as typed (e.g. "ABGB")
    section: str | None = None          # "533", "17a"
    section_type: str = "Paragraph"     # Paragraph | Artikel | Anlage
    # decisions
    court: str | None = None            # RIS Applikation: Justiz, Vfgh, Vwgh, Bvwg, ...
    gz: str | None = None               # Geschäftszahl
    rs: str | None = None               # Rechtssatznummer
    ecli: str | None = None
    # bgbl
    bgbl_teil: str | None = None        # I | II | III
    bgbl_nr: str | None = None
    bgbl_jahr: str | None = None
    # Regierungsvorlage (Parlament) / Findok Richtlinie
    gp: str | None = None               # Gesetzgebungsperiode "XXVII"
    doc_nr: str | None = None           # d.B.-Nummer
    # EU (EUR-Lex)
    celex: str | None = None            # "32016R0679", "12016E", "62018CJ0311"
    case: str | None = None             # "C-311/18"
    badge: str | None = None            # "EU-VO", "EuGH", … (type shown in lists)
    # free text
    text: str | None = None
    note: str = ""                      # how it was understood (shown to user)

    def label(self) -> str:
        k = self.kind
        if k is Kind.NORM:
            sym = "Art" if self.section_type == "Artikel" else "§"
            return f"{sym} {self.section} {self.law}"
        if k is Kind.LAW:
            return f"{self.law} (Gesetz)"
        if k is Kind.DECISION:
            return self.rs or self.gz or self.ecli or f"Judikatur: {self.text}"
        if k is Kind.BGBL:
            return f"BGBl. {self.bgbl_teil} Nr. {self.bgbl_nr}/{self.bgbl_jahr}"
        if k is Kind.REGV:
            if self.doc_nr:
                return f"RV {self.doc_nr} d.B. {self.gp or ''}. GP".replace(" . GP", "")
            return f"RV: {self.text}"
        if k is Kind.EU:
            if self.section:
                sym = "ErwG" if self.section_type == "Erwägungsgrund" else "Art"
                return f"{sym} {self.section} {self.law or self.celex}"
            if self.case:
                return self.case + (" (Schlussanträge)" if self.badge == "GA" else "")
            if self.ecli:
                return self.ecli
            if self.law:
                return self.law
            if self.celex:
                return f"CELEX {self.celex}"
            return f"EU: {self.text}"
        if k is Kind.FINDOK:
            if self.law:
                return f"{self.law}" + (f" Rz {self.section}" if self.section else "")
            if self.gz:
                return f"Findok GZ {self.gz}"
            return f"Findok: {self.text}"
        return f"Suche: {self.text}"


@dataclass
class Hit:
    """One document reference from a RIS search."""

    doc_id: str
    kind: Kind
    title: str
    subtitle: str = ""
    xml_url: str | None = None
    html_url: str | None = None
    web_url: str | None = None
    # laws
    gesetzesnummer: str | None = None
    abbr: str | None = None
    section: str | None = None          # "§ 533"
    section_num: str | None = None      # "533"
    # decisions
    court_app: str | None = None        # Justiz / Vfgh / ...
    gz: str | None = None
    date: str | None = None
    doc_type: str | None = None         # Text | Rechtssatz
    meta: dict = field(default_factory=dict)


@dataclass
class Block:
    """A renderable unit of a document."""

    style: str          # h1..h3, ptitle, abs, li, meta, small, note, table, quote, rz (Randzahl)
    text: str
    indent: int = 0


@dataclass
class Document:
    doc_id: str
    kind: Kind
    title: str
    blocks: list[Block]
    hit: Hit | None = None
    heading: str | None = None          # § title (Paragraphenüberschrift) if any
    meta: list[tuple[str, str]] = field(default_factory=list)   # extra info lines for UIs
    pdf_url: str | None = None          # scanned original (BGBl 1945–2003): UIs may show it
