"""Austrian Parliament open data – Regierungsvorlagen with exact citation (GP + d.B. number).

  POST /Filter/api/filter/data/101?js=eval&showAll=true  {"GP_CODE":[gp],"VHG":["RV"],"DOKTYP":["RV"]}
       -> list of all RVs of a legislative period (header + rows)
  GET  /gegenstand/{gp}/I/{nr}?json=true  -> metadata + document links (Gesetzestext, Erläuterungen, …)
"""

from __future__ import annotations

import re

import httpx

from .models import Hit, Kind

BASE = "https://www.parlament.gv.at"
HEADERS = {"User-Agent": "Mozilla/5.0 (ris-navigator)"}
ROMAN = {1: "I", 4: "IV", 5: "V", 9: "IX", 10: "X", 40: "XL", 50: "L"}
CURRENT_GP = "XXVIII"


def to_roman(n: int) -> str:
    out = ""
    for v in sorted(ROMAN, reverse=True):
        while n >= v:
            out += ROMAN[v]
            n -= v
    return out


def from_roman(s: str) -> int:
    vals = {"I": 1, "V": 5, "X": 10, "L": 50}
    s = s.upper()
    total = 0
    for i, c in enumerate(s):
        v = vals.get(c, 0)
        total += -v if i + 1 < len(s) and vals.get(s[i + 1], 0) > v else v
    return total


def norm_gp(gp: str | None) -> str | None:
    if not gp:
        return None
    gp = gp.strip().rstrip(".").upper()
    if gp.isdigit():
        return to_roman(int(gp))
    return gp if re.fullmatch(r"[IVXL]+", gp) else None


def previous_gps(gp: str = CURRENT_GP, n: int = 3) -> list[str]:
    k = from_roman(gp)
    return [to_roman(k - i) for i in range(n) if k - i > 0]


def doc_key(gp: str, nr: str | int) -> str:
    return f"parl:{gp}:I:{nr}"


def hit_for(gp: str, nr: str | int, title: str, date: str | None = None, status: str = "") -> Hit:
    key = doc_key(gp, nr)
    return Hit(doc_id=key, kind=Kind.REGV, title=title,
               subtitle=f"RV {nr} d.B. {gp}. GP" + (f" · {date}" if date else "") +
                        (f" · {status}" if status else ""),
               web_url=f"{BASE}/gegenstand/{gp}/I/{nr}", gesetzesnummer=key, abbr=f"RV {nr}/{gp}",
               date=date, meta={"gp": gp, "nr": str(nr)})


async def rv_list(http: httpx.AsyncClient, gp: str) -> list[dict]:
    r = await http.post(f"{BASE}/Filter/api/filter/data/101", params={"js": "eval", "showAll": "true"},
                        json={"GP_CODE": [gp], "VHG": ["RV"], "DOKTYP": ["RV"]},
                        headers=HEADERS, timeout=40.0)
    r.raise_for_status()
    d = r.json()
    cols = d.get("header") or []
    names = [c.get("label") if isinstance(c, dict) else c for c in cols]
    out = []
    for row in d.get("rows") or []:
        rec = dict(zip(names, row))
        out.append({"gp": rec.get("GP_CODE") or gp, "nr": str(rec.get("INR") or ""),
                    "title": rec.get("Betreff") or "", "date": rec.get("Datum") or "",
                    "status": rec.get("Abstimmung 3. Lesung") or ""})
    return out


async def gegenstand(http: httpx.AsyncClient, gp: str, nr: str | int) -> dict | None:
    r = await http.get(f"{BASE}/gegenstand/{gp}/I/{nr}", params={"json": "true"}, headers=HEADERS,
                       timeout=30.0)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    try:
        return r.json().get("content")
    except ValueError:
        return None


def documents(content: dict) -> list[tuple[str, str]]:
    """[(title, html_url)] in parliamentary order, HTML only."""
    out = []
    for g in content.get("documents") or []:
        html = next((d["link"] for d in g.get("documents") or [] if d.get("type") == "HTML"), None)
        if html:
            out.append((g.get("title") or "Dokument", BASE + html))
    return out


async def fetch_html(http: httpx.AsyncClient, url: str) -> str:
    r = await http.get(url, headers=HEADERS, timeout=40.0)
    r.raise_for_status()
    return r.text
