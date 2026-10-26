"""Type badges (Gesetz, Entsch., BGBl, RV, Findok, EU …) for result lists and previews."""

from __future__ import annotations

from rich.text import Text

from ris_core import Hit, Kind, Query

WIDTH = 9
COLORS = {
    "Gesetz": "#1971c2", "§": "#1971c2", "Entsch.": "#2f9e44", "RS": "#5c940d", "BGBl": "#f08c00",
    "RV": "#9c36b5", "Findok": "#0c8599", "BFG": "#0b7285", "Richtl.": "#0c8599", "EU": "#3b5bdb",
    "EU-VO": "#3b5bdb", "EU-RL": "#3b5bdb", "Beschl.": "#3b5bdb", "EU-Vtr": "#364fc7",
    "EuGH": "#4c6ef5", "EuG": "#4c6ef5", "GA": "#748ffc", "COM": "#5f3dc4", "EU-Empf": "#3b5bdb",
    "EU-kons": "#364fc7", "Volltext": "#868e96", "Projekt": "#e8590c",
}

KIND_LABEL = {
    Kind.NORM: "Gesetz", Kind.LAW: "Gesetz", Kind.DECISION: "Entsch.", Kind.BGBL: "BGBl",
    Kind.REGV: "RV", Kind.FINDOK: "Findok", Kind.SEARCH: "Volltext",
}


def _eu_kind() -> Kind | None:
    return getattr(Kind, "EU", None)


def label_for_hit(hit: Hit) -> str:
    if hit.kind is _eu_kind():
        return hit.meta.get("badge") or "EU"
    if hit.kind is Kind.DECISION and hit.doc_type == "Rechtssatz":
        return "RS"
    if hit.kind is Kind.FINDOK:
        if hit.court_app == "Bfg" or hit.meta.get("register") == "BFG":
            return "BFG"
        return "Richtl." if hit.gesetzesnummer else "Findok"
    return KIND_LABEL.get(hit.kind, "Dok")


def label_for_query(q: Query) -> str:
    if q.kind is _eu_kind():
        return getattr(q, "badge", None) or "EU"
    if q.kind is Kind.FINDOK and q.court == "BFG":
        return "BFG"
    if q.kind is Kind.DECISION and q.rs:
        return "RS"
    return KIND_LABEL.get(q.kind, "Dok")


def badge(label: str) -> Text:
    color = COLORS.get(label, "#495057")
    return Text(f" {label[:WIDTH - 2]:<{WIDTH - 2}} ", style=f"bold white on {color}")


def hit_badge(hit: Hit) -> Text:
    return badge(label_for_hit(hit))


def query_badge(q: Query) -> Text:
    return badge(label_for_query(q))
