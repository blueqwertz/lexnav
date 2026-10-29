"""Type badges (Gesetz, Entsch., BGBl, RV, Findok, EU …) for result lists and previews."""

from __future__ import annotations

from rich.text import Text

from ris_core import Hit, Kind, Query

from .theme import color

WIDTH = 9
# badge label -> theme variable ($badge-*)
COLORS = {
    "Gesetz": "badge-law", "§": "badge-law", "Entsch.": "badge-dec", "RS": "badge-rs",
    "BGBl": "badge-bgbl", "RV": "badge-rv", "Findok": "badge-findok", "BFG": "badge-bfg",
    "Richtl.": "badge-findok", "EU": "badge-eu", "EU-VO": "badge-eu", "EU-RL": "badge-eu",
    "Beschl.": "badge-eu", "EU-Vtr": "badge-eu", "EU-Empf": "badge-eu", "EU-kons": "badge-eu",
    "EuGH": "badge-eucase", "EuG": "badge-eucase", "GA": "badge-ga", "COM": "badge-com",
    "Volltext": "badge-text", "Projekt": "badge-project",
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
    bg = color(COLORS.get(label, "badge-text"))
    return Text(f" {label[:WIDTH - 2]:<{WIDTH - 2}} ", style=f"bold {color('badge-fg')} on {bg}")


def hit_badge(hit: Hit) -> Text:
    return badge(label_for_hit(hit))


def query_badge(q: Query) -> Text:
    return badge(label_for_query(q))
