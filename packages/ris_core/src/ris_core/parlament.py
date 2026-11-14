"""Austrian Parliament open data – Regierungsvorlagen with exact citation (GP + d.B. number).

  POST /Filter/api/filter/data/101?js=eval&showAll=true  {"GP_CODE":[gp],"VHG":["RV"],"DOKTYP":["RV"]}
       -> list of all RVs of a legislative period (header + rows)
  GET  /gegenstand/{gp}/I/{nr}?json=true  -> metadata + document links (Gesetzestext, Erläuterungen, …)
"""

from __future__ import annotations

import re

import httpx

from .models import Hit, Kind
from .useragent import USER_AGENT

BASE = "https://www.parlament.gv.at"
HEADERS = {"User-Agent": USER_AGENT}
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
                        (f" · {status}" if status and not str(status).isdigit() else ""),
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


# ---------------------------------------------------------------------- affected laws / overview
TAGS = re.compile(r"<[^>]+>")
_ART = r"(?:das|die|der|den|ein|eine|einen)"
_SPLIT = re.compile(rf",\s+(?={_ART}\s)|\s+(?:und|sowie)\s+(?={_ART}\s)")
_TAIL = re.compile(r"\s+(?:geändert|erlassen|aufgehoben|novelliert)(?:\s+(?:wird|werden))?\s*$")
_ACTION = re.compile(r"\b(geändert|erlassen|aufgehoben)\b")


def strip_html(s: str | None) -> str:
    s = re.sub(r"<br\s*/?>", "\n", s or "", flags=re.I)
    return re.sub(r"[ \t]+", " ", TAGS.sub("", s)).replace("\xa0", " ").strip()


def affected_laws(description: str | None) -> list[tuple[str, str]]:
    """'Bundesgesetz, mit dem das ABGB und das KSchG geändert werden (…)' ->
    [('ABGB', 'geändert'), ('KSchG', 'geändert')]. New laws ('ein Bundesgesetz über … (Name)')
    come back under their short name with action 'erlassen'."""
    d = (description or "").replace("\xa0", " ").strip()
    m = re.search(r"\bmit\s+de[mr]\s+(.+)$", d, re.S)
    if not m:
        return []
    body = m.group(1).strip()
    # the RV's own short title at the very end: "(Kartell- … 2021 – KaWeRÄG 2021)"
    body = re.sub(r"\s*\((?:[^()]|\([^()]*\))*\)\s*$", "", body) if body.endswith(")") else body
    out: list[tuple[str, str]] = []
    # "… erlassen wird sowie das X geändert werden": each action applies to the items before it
    pieces = re.split(r"\s+(erlassen|geändert|aufgehoben)(?:\s+(?:wird|werden))?\s*,?\s+(?:sowie|und)\s+(?=" + _ART
                      + r"\s)", body)
    chunks: list[tuple[str, str]] = []
    for i in range(0, len(pieces), 2):
        text = pieces[i]
        if i + 1 < len(pieces):
            action = pieces[i + 1]
        else:
            acts = _ACTION.findall(text)
            action = acts[-1] if acts else "geändert"
        chunks.append((text, action))
    for chunk, action in chunks:
        chunk = _TAIL.sub("", chunk.strip().rstrip(",;."))
        for item in _SPLIT.split(chunk):
            item = item.strip().rstrip(",;.")
            item = re.sub(rf"^{_ART}\s+", "", item)
            item = _TAIL.sub("", item)
            if re.match(r"^Bundes(?:verfassungs)?gesetz\b", item) and "(" in item:
                inner = re.findall(r"\(([^()]+)\)", item)
                if inner:
                    name = inner[-1]
                    if " – " in name or " - " in name:
                        name = re.split(r"\s[–-]\s", name)[-1]
                    out.append((name.strip(), action))
                    continue
            if item and len(item) < 120:
                out.append((item, action))
    seen: set[str] = set()
    uniq = []
    for name, action in out:
        if name.lower() not in seen:
            seen.add(name.lower())
            uniq.append((name, action))
    return uniq


def bgbl_refs(content: dict) -> list[str]:
    """['bgbl i 150/2021', …] – where the RV was promulgated (if already in force)."""
    out = []
    for b in ((content.get("status") or {}).get("bgbllinks") or []):
        m = re.search(r"Bundesgesetzblatt\s+(I{1,3})\s+Nr\.\s*(\d+)/(\d{4})", b.get("title") or "")
        if m:
            out.append(f"bgbl {m.group(1).lower()} {m.group(2)}/{m.group(3)}")
    return out


def overview_blocks(content: dict):
    """A synthetic first 'document' of an RV session: title, Schwerpunkte, status, procedure."""
    from .htmlblocks import html_blocks
    from .models import Block

    b: list[Block] = [Block("h1", content.get("title") or "Regierungsvorlage")]
    z = content.get("zitation") or ""
    gp = content.get("gp_code") or ""
    meta = [f"{z} {gp}. GP".strip(), content.get("type") or ""]
    if e := (content.get("einlangen") or "")[:10]:
        meta.append(f"eingelangt {e[8:10]}.{e[5:7]}.{e[:4]}")
    names = [n.get("ltext") or n.get("name") for n in content.get("names") or [] if n.get("ltext") or n.get("name")]
    if names:
        meta.append(names[0])
    b.append(Block("meta", " · ".join(x for x in meta if x)))
    if desc := content.get("description"):
        b.append(Block("abs", desc))
    si = content.get("shortinfo") or {}
    teil = "".join(si.get(k) or "" for k in ("teil1", "teil2", "teil3"))
    if teil:
        b.append(Block("h2", strip_html(si.get("titel")) or "Schwerpunkte"))
        b.extend(html_blocks(teil))
    laws = affected_laws(content.get("description"))
    if laws:
        b.append(Block("h2", "Betroffene Gesetze"))
        for name, action in laws:
            b.append(Block("li", f"• {name} ({action})", 1))
        b.append(Block("note", "r: zu einem betroffenen Gesetz / zum BGBl springen"))
    st = content.get("status") or {}
    if st.get("description"):
        b.append(Block("h2", "Stand"))
        for line in strip_html(st["description"]).split("\n"):
            if line.strip():
                b.append(Block("abs", line.strip()))
        for ref in bgbl_refs(content):
            b.append(Block("li", "• " + ref.replace("bgbl", "BGBl.").replace(" i ", " I Nr. ")
                           .replace(" ii ", " II Nr. "), 1))
    stages = [(s.get("date") or "", strip_html(s.get("text"))) for p in content.get("phase") or []
              for s in p.get("stages") or []]
    if stages:
        b.append(Block("h2", "Verfahren"))
        for date, text in stages:
            b.append(Block("li", f"{date}  {text}", 1))
    docs = [g.get("title") for g in content.get("documents") or [] if g.get("title")]
    if docs:
        b.append(Block("h2", "Dokumente"))
        b.append(Block("abs", " · ".join(docs) + "   (n: nächstes Dokument)"))
    return b
