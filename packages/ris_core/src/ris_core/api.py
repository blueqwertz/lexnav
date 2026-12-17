"""Async client for the RIS OGD API v2.6 (https://data.bka.gv.at/ris/api/v2.6/)."""

from __future__ import annotations

import asyncio
import re
import datetime as dt
from typing import Any

import httpx

from .models import Hit, Kind
from .net import SourceUnavailable, make_client
from .useragent import USER_AGENT

BASE = "https://data.bka.gv.at/ris/api/v2.6"
DOC_BASE = "https://ogd.ris.bka.gv.at/Dokumente"
PAGE_SIZES = {10: "Ten", 20: "Twenty", 50: "Fifty", 100: "OneHundred"}


def norm_xml_url(doc_id: str) -> str:
    return f"{DOC_BASE}/Bundesnormen/{doc_id}/{doc_id}.xml"


def _as_list(x: Any) -> list:
    if x is None:
        return []
    return x if isinstance(x, list) else [x]


def _items(x: Any) -> list[str]:
    """RIS wraps repeated values as {"item": v | [v...]}."""
    if isinstance(x, dict):
        x = x.get("item")
    return [str(i) for i in _as_list(x) if i]


def _urls(data: dict) -> dict[str, str]:
    out: dict[str, str] = {}
    dl = data.get("Dokumentliste")
    refs = _as_list(dl.get("ContentReference")) if isinstance(dl, dict) else []
    main = next((r for r in refs if r.get("ContentType") == "MainDocument"), refs[0] if refs else None)
    if main:
        for u in _as_list(main.get("Urls", {}).get("ContentUrl")):
            out.setdefault(u.get("DataType", ""), u.get("Url", ""))
    return out


def today() -> str:
    return dt.date.today().isoformat()


class RisError(RuntimeError):
    pass


class RisClient:
    def __init__(self, client: httpx.AsyncClient | None = None, max_parallel: int = 6):
        self._own = client is None
        self.http = client or make_client(USER_AGENT)
        self._sem = asyncio.Semaphore(max_parallel)

    async def aclose(self) -> None:
        if self._own:
            await self.http.aclose()

    # ---------------------------------------------------------------- low level
    async def _get_json(self, endpoint: str, params: dict[str, Any]) -> dict:
        params = {k: v for k, v in params.items() if v not in (None, "")}
        async with self._sem:
            for attempt in range(3):
                try:
                    r = await self.http.get(f"{BASE}/{endpoint}", params=params)
                    r.raise_for_status()
                    return r.json()
                except SourceUnavailable as e:
                    # 429/503 were already retried with backoff in the transport
                    if attempt == 2 or e.detail.startswith("HTTP"):
                        raise
                    await asyncio.sleep(0.6 * (attempt + 1))
                except (httpx.TransportError, httpx.HTTPStatusError) as e:
                    if attempt == 2:
                        raise RisError(f"RIS nicht erreichbar: {e}") from e
                    await asyncio.sleep(0.6 * (attempt + 1))
        raise AssertionError("unreachable")

    async def search(self, endpoint: str, params: dict[str, Any], page: int = 1,
                     size: int = 100) -> tuple[int, list[dict]]:
        params = dict(params, Seitennummer=page, DokumenteProSeite=PAGE_SIZES[size])
        d = (await self._get_json(endpoint, params)).get("OgdSearchResult", {})
        if "Error" in d:
            raise RisError(str(d["Error"].get("Message", d["Error"])))
        res = d.get("OgdDocumentResults", {})
        total = int(res.get("Hits", {}).get("#text", 0) or 0)
        return total, [r["Data"] for r in _as_list(res.get("OgdDocumentReference"))]

    async def fetch_text(self, url: str) -> str:
        async with self._sem:
            for attempt in range(3):
                try:
                    r = await self.http.get(url)
                    r.raise_for_status()
                    return r.text
                except SourceUnavailable as e:
                    if attempt == 2 or e.detail.startswith("HTTP"):
                        raise
                    await asyncio.sleep(0.6 * (attempt + 1))
                except (httpx.TransportError, httpx.HTTPStatusError) as e:
                    if attempt == 2:
                        raise RisError(f"Dokument nicht ladbar: {url}: {e}") from e
                    await asyncio.sleep(0.6 * (attempt + 1))
        raise AssertionError("unreachable")

    async def fetch_json(self, url: str, timeout: float = 20.0) -> dict | None:
        async with self._sem:
            r = await self.http.get(url, timeout=timeout)
        if r.status_code == 404:
            return None
        r.raise_for_status()
        return r.json()

    # ---------------------------------------------------------------- Bundesrecht
    async def find_laws(self, title: str, fassung: str | None = None) -> list[Hit]:
        """Search consolidated federal law by title/abbreviation; returns one hit per law."""
        _, rows = await self.search("Bundesrecht", {
            "Applikation": "BrKons", "Titel": title,
            "Fassung.FassungVom": fassung or today(),
        }, size=100)
        seen: dict[str, Hit] = {}
        for d in rows:
            h = parse_brkons(d)
            if h.gesetzesnummer and h.gesetzesnummer not in seen:
                seen[h.gesetzesnummer] = h
        return list(seen.values())

    async def norms(self, gesetzesnummer: str, von: str | None = None, bis: str | None = None,
                    typ: str | None = None, fassung: str | None = None, page: int = 1,
                    size: int = 100) -> tuple[int, list[Hit]]:
        total, rows = await self.search("Bundesrecht", {
            "Applikation": "BrKons", "Gesetzesnummer": gesetzesnummer,
            "Abschnitt.Von": von, "Abschnitt.Bis": bis,
            "Abschnitt.Typ": typ if (von or bis) else None,
            "Fassung.FassungVom": fassung or today(),
        }, page=page, size=size)
        return total, [parse_brkons(d) for d in rows]

    async def law_toc(self, gesetzesnummer: str, fassung: str | None = None) -> list[Hit]:
        """All provisions of a law in RIS order (paged, pages fetched in parallel)."""
        total, first = await self.norms(gesetzesnummer, fassung=fassung, page=1)
        pages = (total + 99) // 100
        rest = await asyncio.gather(*[
            self.norms(gesetzesnummer, fassung=fassung, page=p) for p in range(2, pages + 1)
        ])
        out = list(first)
        for _, hits in rest:
            out.extend(hits)
        return out

    # ---------------------------------------------------------------- BGBl / RV
    async def bgbl(self, teil: str, nr: str, jahr: str) -> list[Hit]:
        if int(jahr) < 2004:
            return await self.bgbl_pdf(teil, nr, jahr)
        app = "BgblAuth"
        _, rows = await self.search("Bundesrecht", {
            "Applikation": app, "Bgblnummer": f"{nr}/{jahr}",
            "Teil": {"I": "1", "II": "2", "III": "3"}.get(teil, teil),
        }, size=20)
        hits = [parse_generic(d, Kind.BGBL) for d in rows]
        want = f"_{jahr}_{teil}_{nr}"
        exact = [h for h in hits if h.doc_id.endswith(want)]
        return exact or hits

    async def bgbl_pdf(self, teil: str, nr: str, jahr: str) -> list[Hit]:
        """BGBl 1945–2003 (BgblPdf, ID '1992_275_0' – Teil 0 before 1997). The OGD search
        ignores the number for these applications, so the document is addressed directly."""
        y = int(jahr)
        t = {"I": "1", "II": "2", "III": "3", "1": "1", "2": "2", "3": "3"}.get(teil or "", "1") if y >= 1997 else "0"
        doc_id = f"{y}_{int(nr)}_{t}"
        xml = f"{DOC_BASE}/BgblPdf/{doc_id}/{doc_id}.xml"
        async with self._sem:
            try:
                r = await self.http.get(xml)
            except SourceUnavailable:
                raise
            except httpx.TransportError as e:
                raise RisError(f"RIS nicht erreichbar: {e}") from e
        if r.status_code == 404:
            return []
        r.raise_for_status()
        label = f"BGBl. {'' if t == '0' else ('I' * int(t)) + ' '}Nr. {int(nr)}/{y}"
        return [Hit(doc_id, Kind.BGBL, label, "Bundesgesetzblatt (PDF-Archiv 1945–2003)", xml_url=xml,
                    web_url=f"https://www.ris.bka.gv.at/Dokument.wxe?Abfrage=BgblPdf&Dokumentnummer={doc_id}",
                    date=jahr, meta={"Bgblnummer": label})]

    async def norm_versions(self, gesetzesnummer: str, num: str, typ: str | None = None) -> list[Hit]:
        """Every version (Fassung) the OGD has of a § / Artikel: no Fassung filter."""
        params = {"Applikation": "BrKons", "Gesetzesnummer": gesetzesnummer,
                  "Abschnitt.Von": num, "Abschnitt.Bis": num, "Abschnitt.Typ": typ or "Paragraph"}
        total, rows = await self.search("Bundesrecht", params, page=1, size=100)
        pages = (total + 99) // 100
        rest = await asyncio.gather(*[self.search("Bundesrecht", params, page=p, size=100)
                                      for p in range(2, min(pages, 10) + 1)])
        for _, more in rest:
            rows.extend(more)
        return [parse_brkons(d) for d in rows]

    async def regv(self, titel: str | None = None, suchworte: str | None = None) -> list[Hit]:
        _, rows = await self.search("Bundesrecht", {
            "Applikation": "RegV", "Titel": titel, "Suchworte": suchworte,
            "Sortierung.SortDirection": "Descending",
            "Sortierung.SortedByColumn": "Beschlussdatum",
        }, size=50)
        return [parse_generic(d, Kind.REGV) for d in rows]

    async def fulltext(self, words: str) -> list[Hit]:
        _, rows = await self.search("Bundesrecht", {
            "Applikation": "BrKons", "Suchworte": words, "Fassung.FassungVom": today(),
        }, size=50)
        return [parse_brkons(d) for d in rows]

    # ---------------------------------------------------------------- Judikatur
    async def judikatur(self, app: str = "Justiz", gz: str | None = None, rs: str | None = None,
                        suchworte: str | None = None, norm: str | None = None,
                        texte: bool = True, rechtssaetze: bool = False,
                        size: int = 50) -> list[Hit]:
        params = {
            "Applikation": app, "Geschaeftszahl": gz, "Rechtssatznummer": rs,
            "Suchworte": suchworte, "Norm": norm,
        }
        if texte and not rs:
            params["Dokumenttyp.SucheInEntscheidungstexten"] = "true"
        if rechtssaetze:
            params["Dokumenttyp.SucheInRechtssaetzen"] = "true"
        _, rows = await self.search("Judikatur", params, size=size)
        hits = [parse_judikatur(d) for d in rows]
        if gz:
            # Rechtssätze list dozens of GZ; put documents that *are* this GZ first
            key = _norm_gz(gz)
            hits.sort(key=lambda h: (_norm_gz(h.gz or "") != key, h.doc_type != "Text"))
        return hits

    # ---------------------------------------------------------------- Neu (start page)
    async def recent(self, source: str, page: int = 1, size: int = 20) -> tuple[int, list[tuple[Hit, dict]]]:
        """Newest documents of one source, date descending: (total, [(hit, row)])."""
        endpoint, params = RECENT[source]
        params = dict(params)
        if endpoint == "Judikatur":
            params.update({"Dokumenttyp.SucheInEntscheidungstexten": "true", "ImRisSeit": "EinemMonat",
                           "Sortierung.SortedByColumn": "Datum"})
        else:
            params["Sortierung.SortedByColumn"] = "Kundmachungsdatum"
        params["Sortierung.SortDirection"] = "Descending"
        total, rows = await self.search(endpoint, params, page=page, size=size)
        out = []
        for d in rows:
            if endpoint == "Judikatur":
                hit = parse_judikatur(d)
                out.append((hit, recent_decision_row(d, hit, source)))
            else:
                hit = parse_generic(d, Kind.BGBL)
                out.append((hit, recent_bgbl_row(d, hit)))
        return total, out


# source key -> (endpoint, parameters) of the "Neu" list on the start page
RECENT: dict[str, tuple[str, dict[str, str]]] = {
    "vfgh": ("Judikatur", {"Applikation": "Vfgh"}),
    "vwgh": ("Judikatur", {"Applikation": "Vwgh"}),
    "ogh": ("Judikatur", {"Applikation": "Justiz", "Gericht": "OGH"}),
    "bvwg": ("Judikatur", {"Applikation": "Bvwg"}),
    "bgbl": ("Bundesrecht", {"Applikation": "BgblAuth"}),
}
RECENT_ORGANS = {"vfgh": "VfGH", "vwgh": "VwGH", "ogh": "OGH", "bvwg": "BVwG"}
BGBL_PARTS = {"Teil1": "I", "Teil2": "II", "Teil3": "III"}


def _clip(s: str, n: int = 180) -> str:
    s = " ".join(s.split())
    return s if len(s) <= n else s[:n - 1].rstrip(" ,;") + "…"


def recent_decision_row(d: dict, hit: Hit, source: str) -> dict:
    m = d["Metadaten"]
    j = m.get("Judikatur", {})
    app = m["Technisch"].get("Applikation", "")
    sub = j.get(app, {}) if isinstance(j.get(app), dict) else {}
    gzs = _items(j.get("Geschaeftszahl"))
    words = str(j.get("Schlagworte") or "").strip()
    if words.lower().startswith("auswertung in arbeit"):
        words = ""
    title = (words or "; ".join(_items(j.get("Normen"))[:4])
             or ", ".join(_items(sub.get("Fachgebiete")) or _items(sub.get("Rechtsgebiete"))) or hit.title)
    return dict(art=str(sub.get("Entscheidungsart") or "Entscheidung"), organ=RECENT_ORGANS[source],
                date=j.get("Entscheidungsdatum") or "", number=gzs[0].strip() if gzs else (hit.gz or ""),
                title=_clip(title))


def recent_bgbl_row(d: dict, hit: Hit) -> dict:
    br = d["Metadaten"].get("Bundesrecht", {})
    b = br.get("BgblAuth", {}) if isinstance(br.get("BgblAuth"), dict) else {}
    part = BGBL_PARTS.get(str(b.get("Teil") or ""), "")
    return dict(art=str(b.get("Typ") or "Kundmachung"), organ=f"BGBl. {part}".strip(),
                date=b.get("Ausgabedatum") or "", number=str(b.get("Bgblnummer") or ""),
                title=_clip(str(br.get("Kurztitel") or br.get("Titel") or hit.title)))


def _norm_gz(gz: str) -> str:
    return "".join(gz.split()).lower()


# -------------------------------------------------------------------- parsers
def parse_brkons(d: dict) -> Hit:
    m = d["Metadaten"]
    br = m.get("Bundesrecht", {})
    k = br.get("BrKons", {})
    urls = _urls(d)
    sec = (k.get("ArtikelParagraphAnlage") or "").strip()
    return Hit(
        doc_id=m["Technisch"]["ID"], kind=Kind.NORM,
        title=br.get("Kurztitel", ""), subtitle=sec,
        xml_url=urls.get("Xml"), html_url=urls.get("Html"),
        web_url=m.get("Allgemein", {}).get("DokumentUrl"),
        gesetzesnummer=k.get("Gesetzesnummer"), abbr=k.get("Abkuerzung"),
        section=sec, section_num=k.get("Paragraphnummer"),
        date=k.get("Inkrafttretensdatum"),
        meta={"kundmachung": k.get("Kundmachungsorgan", "").strip(),
              "typ": k.get("Typ"), "dokumenttyp": k.get("Dokumenttyp"),
              "ausser_kraft": k.get("Ausserkrafttretensdatum"),
              "geaendert": m.get("Allgemein", {}).get("Geaendert")},
    )


def parse_judikatur(d: dict) -> Hit:
    m = d["Metadaten"]
    j = m.get("Judikatur", {})
    app = m["Technisch"].get("Applikation", "Justiz")
    sub = j.get(app, {}) if isinstance(j.get(app), dict) else {}
    gzs = _items(j.get("Geschaeftszahl"))
    gz = gzs[0].split(";")[0].strip() if gzs else ""
    urls = _urls(d)
    doc_type = j.get("Dokumenttyp", "")
    court = sub.get("Gericht") or m["Technisch"].get("Organ", app)
    rs = _items(sub.get("Rechtssatznummern"))
    title = f"{court} {gz}" + (f" ({rs[0]})" if doc_type == "Rechtssatz" and rs else "")
    date = j.get("Entscheidungsdatum")
    subtitle = f"{doc_type} · {date or ''}"
    latest = None
    if doc_type == "Rechtssatz":
        # The top-level "Entscheidungsdatum" of a Rechtssatz is the date it was last amended
        # (RS0038461 to 4 Ob 12/63: 2026-09-30). The decision dates are in Entscheidungstexte;
        # the GZ shown is the first one (Stammentscheidung).
        texts = [t for t in _as_list((sub.get("Entscheidungstexte") or {}).get("item")) if isinstance(t, dict)]
        dates = sorted(t["Entscheidungsdatum"] for t in texts if t.get("Entscheidungsdatum"))
        first = texts[0].get("Entscheidungsdatum") if texts else None
        if not first and (mm := re.match(r"JJR_(\d{4})(\d{2})(\d{2})_", m["Technisch"]["ID"])):
            first = "-".join(mm.groups())
        date = first or (dates[0] if dates else date)
        latest = dates[-1] if dates else None
        subtitle = f"Rechtssatz · {date or ''}" + (f" · zuletzt angewendet {latest}" if latest and latest != date else "")
    return Hit(
        doc_id=m["Technisch"]["ID"], kind=Kind.DECISION,
        title=title, subtitle=subtitle,
        xml_url=urls.get("Xml"), html_url=urls.get("Html"),
        web_url=m.get("Allgemein", {}).get("DokumentUrl"),
        court_app=app, gz=gz, date=date, doc_type=doc_type,
        meta={"normen": _items(j.get("Normen")), "ecli": j.get("EuropeanCaseLawIdentifier"),
              "rechtssaetze": rs, "gericht": court, "zuletzt": latest},
    )


def parse_generic(d: dict, kind: Kind) -> Hit:
    m = d["Metadaten"]
    br = m.get("Bundesrecht", {})
    urls = _urls(d)
    sub = next((v for v in br.values() if isinstance(v, dict)), {})
    return Hit(
        doc_id=m["Technisch"]["ID"], kind=kind,
        title=br.get("Kurztitel") or br.get("Titel", ""),
        subtitle=" · ".join(str(x) for x in (sub.get("Abkuerzung"), sub.get("Beschlussdatum"),
                                             sub.get("Ausgabedatum"), m["Technisch"].get("Organ"))
                            if x),
        xml_url=urls.get("Xml"), html_url=urls.get("Html"),
        web_url=m.get("Allgemein", {}).get("DokumentUrl"),
        date=sub.get("Beschlussdatum") or sub.get("Ausgabedatum"),
        meta={"titel": br.get("Titel", ""), **{k: v for k, v in sub.items() if isinstance(v, str)},
              **{k: ", ".join(_items(v)) for k, v in sub.items() if isinstance(v, dict) and "item" in v}},
    )
