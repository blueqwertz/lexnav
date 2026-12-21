"""Findok (BMF, https://findok.bmf.gv.at) – the public JSON/SSE API behind the web app.

Endpoints (reverse-engineered from the Angular client, all GET, no auth):
  /findok/api/dokumente?…           search; Server-Sent Events, one event per register (BMF, BFG)
  /findok/api/volltext?dokumentId=…&konsehId=…&segmentId=…&indexName=…   one document/segment
  /findok/api/volltext/abkz?abkz=EStR 2000                                Richtlinie incl. TOC
  /findok/api/volltext/gz?gz=RV/3100783/2020                              BFG decision by GZ
"""

from __future__ import annotations

import datetime as dt
import json
import re
from dataclasses import dataclass

import httpx

from .models import Hit, Kind
from .useragent import USER_AGENT

BASE = "https://findok.bmf.gv.at/findok"
WEB = "https://findok.bmf.gv.at/findok/volltext"
HEADERS = {"User-Agent": USER_AGENT, "Accept": "application/json"}
TAG = re.compile(r"<[^>]+>")


def strip_tags(s: str | None) -> str:
    return re.sub(r"\s+", " ", TAG.sub("", s or "")).replace(" ", " ").strip()


def clean_title(t: str | None) -> str | None:
    """'EStR 2000, Einkommensteuerrichtlinien 2000 - Inhaltsverzeichnis' -> without the suffix."""
    if not t:
        return t
    t = t.replace("\xa0", " ")
    return re.sub(r"\s*(?:,|-|–)\s*Inhaltsverzeichnis\s*$", "", t).strip()


@dataclass
class TocItem:
    segment_id: str
    label: str
    depth: int
    rz: str          # "(Rz 1 - 4)" or ""


def rz_range(s: str) -> tuple[int, int] | None:
    nums = [int(n) for n in re.findall(r"\d+", s or "")]
    if not nums:
        return None
    return min(nums), max(nums)


def _hit(r: dict, register: str) -> Hit:
    title = strip_tags(r.get("title"))
    ids = {k: r.get(k) for k in ("dokumentId", "segmentId", "konsehId", "indexName", "recordId")}
    return Hit(
        doc_id=r.get("segmentId") or r.get("dokumentId") or "", kind=Kind.FINDOK,
        title=title, subtitle=strip_tags(r.get("dokumenttyp")) + (
            f" · {r['gueltigAbString']}" if r.get("gueltigAbString") else ""),
        web_url=web_url(ids), court_app="Bfg" if register == "BFG" else "Findok",
        meta={"findok": ids, "register": register, "snippet": strip_tags(r.get("snippet"))},
    )


def web_url(ids: dict) -> str:
    q = "&".join(f"{k}={v}" for k, v in ids.items() if v and k != "recordId")
    return f"{WEB}?{q}"


async def search(http: httpx.AsyncClient, text: str | None = None, titel: str | None = None,
                 gz: str | None = None, typen: tuple[str, ...] = ("BMF", "BFG"),
                 size: int = 20) -> dict[str, tuple[int, list[Hit]]]:
    """Returns {register: (total, hits)}."""
    today = dt.date.today()
    params = {
        "page": 1, "size": size, "inklVerweise": "true", "inklUfs": "false",
        "nurAmtlVeroeff": "false", "inklThesaurus": "true", "typen": ",".join(typen),
        "rv": "1997", "gueltigkeitRequest.datum": today.isoformat(),
        "gueltigkeitRequest.jahr": today.year, "gueltigkeitRequest.gueltigkeit": "GUELTIG_AM",
        "sort.value": 1,
    }
    if text:
        params["suchbegriff"] = text
    if titel:
        params["titel"] = titel
    if gz:
        params["gz"] = gz
    out: dict[str, tuple[int, list[Hit]]] = {}
    async with http.stream("GET", f"{BASE}/api/dokumente", params=params, timeout=30.0,
                           headers={**HEADERS, "Accept": "text/event-stream"}) as r:
        if r.status_code == 404:
            return out
        r.raise_for_status()
        expected = None
        async for line in r.aiter_lines():
            if not line.startswith("data:"):
                continue
            ev = json.loads(line[5:])
            if expected is None:
                expected = sum(len(t.get("registerNamen") or []) for t in ev.get("tabStruct") or [])
            reg = ev.get("registerName") or "?"
            pr = ev.get("pageResults") or {}
            out[reg] = (int(pr.get("totalSize") or 0),
                        [_hit(x, reg) for x in pr.get("searchResults") or []])
            if expected and len(out) >= expected:
                break
    return out


async def _get(http: httpx.AsyncClient, path: str, params: dict) -> dict | None:
    r = await http.get(f"{BASE}/api/{path}", params=params, headers=HEADERS, timeout=30.0)
    if r.status_code in (204, 404, 500) or not r.content:
        return None
    r.raise_for_status()
    try:
        return r.json()
    except ValueError:
        return None


async def volltext(http: httpx.AsyncClient, ids: dict) -> dict | None:
    params = {k: v for k, v in ids.items() if v and k in ("dokumentId", "konsehId", "segmentId",
                                                             "indexName", "recordId")}
    return await _get(http, "volltext", params)


async def by_abkz(http: httpx.AsyncClient, abkz: str) -> dict | None:
    d = await _get(http, "volltext/abkz", {"abkz": abkz})
    return d if d and d.get("konsehId") else None


async def richtlinien(http: httpx.AsyncClient) -> list[str]:
    """Abbreviations of every Richtlinie Findok lists, e.g. 'EStR 2000', 'GMSR', 'AH-2062'."""
    data = await _get(http, "richtlinien/materieGruppe", {})
    out: list[str] = []
    for group in data if isinstance(data, list) else []:
        for k in (group.get("konsehs") or []) if isinstance(group, dict) else []:
            if not isinstance(k, dict):
                continue
            abk = strip_tags(k.get("abkuerzung") or str(k.get("titel") or "").split(",")[0])
            if abk and abk not in out:
                out.append(abk)
    return out


def match_richtlinie(name: str, abbrs: list[str]) -> str | None:
    """'EStR' -> 'EStR 2000': exact abbreviation first, then the one whose name without the year
    matches; with several editions the most recent one."""
    want = re.sub(r"\s+", " ", name or "").strip().lower()
    if not want:
        return None
    for a in abbrs:
        if a.lower() == want:
            return a
    found = [a for a in abbrs if re.sub(r"\s+(?:19|20)\d{2}$", "", a).lower() == want]
    return max(found, key=lambda a: a[-4:] if a[-4:].isdigit() else "") if found else None


async def by_gz(http: httpx.AsyncClient, gz: str) -> dict | None:
    d = await _get(http, "volltext/gz", {"gz": gz})
    return d if d and d.get("dokumentId") else None


def toc(d: dict) -> list[TocItem]:
    """Flatten the Richtlinie outline; one item per heading (several may share a segment)."""
    out: list[TocItem] = []

    def walk(items, depth):
        for u in items or []:
            if not u.get("deleted"):
                out.append(TocItem(u.get("segmentId") or "", strip_tags(u.get("linkText")), depth,
                                   (u.get("randzahlen") or "").strip()))
            walk(u.get("childrenUeberschrifte"), depth + 1)

    walk(((d.get("inhaltsdokumentData") or {}).get("ueberschriften")), 0)
    return [t for t in out if t.segment_id]


def find_rz(items: list[TocItem], rz: int) -> TocItem | None:
    best = None
    for t in items:
        r = rz_range(t.rz)
        if r and r[0] <= rz <= r[1]:
            if best is None or t.depth >= best.depth:
                best = t
    if best is None:   # gap in the outline: last heading starting before rz
        starts = [(r[0], t) for t in items if (r := rz_range(t.rz)) and r[0] <= rz]
        if starts:
            best = max(starts, key=lambda x: x[0])[1]
    return best
