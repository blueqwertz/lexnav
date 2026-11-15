"""Plain data types shared by core and UIs."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum


class Kind(str, Enum):
    NORM = "norm"            # one § / Artikel of a law
    LAW = "law"              # a whole law (opens TOC)
    DECISION = "decision"    # Entscheidungstext or Rechtssatz
    BGBL = "bgbl"            # Bundesgesetzblatt
    REGV = "regv"            # Regierungsvorlage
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
            return f"RV: {self.text}"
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

    style: str          # h1..h4 (headings), para-title, abs, z1, z2, lit, meta, small, note, table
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
