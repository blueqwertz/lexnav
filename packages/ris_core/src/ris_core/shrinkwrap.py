"""AI summaries of court decisions from shrinkwrap.legal (public API, no auth).

GET https://api.shrinkwrap.legal/api/case-law/shrinkwrap/{court}/{docNumber}

Paused by default: the shrinkwrap.legal terms only allow use through their browser
extensions (no API access without asking first). Nothing is requested unless
RIS_NAVIGATOR_SHRINKWRAP=1 is set.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field

import httpx

API = "https://api.shrinkwrap.legal/api"
ENABLED = os.environ.get("RIS_NAVIGATOR_SHRINKWRAP", "").strip() == "1"
PAUSED = "shrinkwrap.legal-Zusammenfassungen sind pausiert."
COURT = {"Justiz": "Justiz", "Vwgh": "VwGH", "Vfgh": "VfGH", "Bvwg": "BVwG", "Lvwg": "LVwG",
         "Dsk": "DSB", "Gbk": "GBK"}

# field -> label, in display order
FIELDS = [
    ("zeitungstitel_rechtszeitschrift", "Titel"),
    ("zusammenfassung_3_saetze", "Kurz"),
    ("sachverhalt", "Sachverhalt"),
    ("begehren", "Begehren"),
    ("gegenvorbringen", "Gegenvorbringen"),
    ("entscheidung_gericht", "Entscheidung"),
    ("schlussfolgerungen", "Rechtssätze / Schlussfolgerungen"),
    ("wichtige_normen", "Normen"),
    ("hauptrechtsgebiete", "Rechtsgebiete"),
    ("unterrechtsgebiete", "Stichworte"),
    ("zusammenfassung_3_absaetze", "Zusammenfassung"),
]


@dataclass
class Summary:
    available: bool
    sections: list[tuple[str, str | list[str]]] = field(default_factory=list)
    meta: dict = field(default_factory=dict)
    raw: dict | None = None
    message: str = ""


def supported(court_app: str | None, doc_id: str) -> bool:
    # summaries exist for decision texts, not for Rechtssätze (JJR_…)
    return bool(court_app in COURT and not doc_id.startswith("JJR_"))


async def fetch(http: httpx.AsyncClient, court_app: str, doc_id: str) -> dict | None:
    if not ENABLED:
        return None
    url = f"{API}/case-law/shrinkwrap/{COURT[court_app]}/{doc_id}"
    r = await http.get(url, timeout=25.0)
    if r.status_code in (404, 204):
        return None
    r.raise_for_status()
    return r.json()


def to_summary(data: dict | None) -> Summary:
    if not data:
        return Summary(False, message="Keine shrinkwrap.legal-Zusammenfassung verfügbar.")
    s = data.get("summary") or {}
    if not s:
        return Summary(False, meta=data.get("metadata") or {}, raw=data,
                       message="Zusammenfassung (noch) nicht verfügbar.")
    out: list[tuple[str, str | list[str]]] = []
    for key, label in FIELDS:
        v = s.get(key)
        if v in (None, "", []):
            continue
        out.append((label, v))
    art = " · ".join(x for x in (s.get("art"), s.get("ausgang"), s.get("rechtsmittel")) if x)
    if art:
        out.insert(0, ("Art", art))
    return Summary(True, out, data.get("metadata") or {}, data)


async def laws(http: httpx.AsyncClient, query: str, limit: int = 10) -> list[dict]:
    """Law lookup by abbreviation/short title (federal: jurisdiction AT)."""
    if not ENABLED:
        return []
    r = await http.get(f"{API}/norm/laws", params={"jurisdiction": "AT", "query": query,
                                                    "limit": limit}, timeout=15.0)
    r.raise_for_status()
    return r.json()
