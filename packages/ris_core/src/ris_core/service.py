"""Facade used by the UIs: quick search, opening documents, law sessions with prefetch."""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field

import httpx

from . import shrinkwrap
from .api import DOC_BASE, RisClient, RisError
from .llm import Interpreter
from .models import Block, Document, Hit, Kind, Query
from .query import ARTIKEL_LAWS, parse
from .store import Store
from .xmlparse import decision_blocks, generic_blocks, law_blocks

TOC_MAX_AGE = 7 * 24 * 3600


def _key(s: str) -> str:
    return re.sub(r"[^a-z0-9äöüß]", "", s.lower())


@dataclass
class LawRef:
    gesetzesnummer: str
    abbr: str | None
    title: str | None
    typ: str | None = None

    @property
    def label(self) -> str:
        return self.abbr or (self.title or self.gesetzesnummer)[:12]


@dataclass
class Outcome:
    query: Query
    hits: list[Hit] = field(default_factory=list)
    open_hit: Hit | None = None          # open directly
    law: LawRef | None = None            # law context for NORM/LAW
    laws: list[LawRef] = field(default_factory=list)   # ambiguous law names
    message: str = ""

    @property
    def ok(self) -> bool:
        return bool(self.open_hit or self.hits or self.law or self.laws)


@dataclass
class TocEntry:
    doc_id: str
    section: str
    section_num: str | None
    heading: str | None = None
    xml_url: str | None = None

    @property
    def label(self) -> str:
        return self.section + (f"  {self.heading}" if self.heading else "")


@dataclass
class LawSession:
    law: LawRef
    entries: list[TocEntry]
    complete: bool = False

    def index_of(self, doc_id: str) -> int | None:
        for i, e in enumerate(self.entries):
            if e.doc_id == doc_id:
                return i
        return None

    def find_section(self, section: str) -> int | None:
        s = section.lower().replace(" ", "")
        for i, e in enumerate(self.entries):
            if (e.section_num or "").lower() == s or e.section.lower().replace(" ", "").lstrip("§art.") == s:
                return i
        return None


def _xml_url(doc_id: str) -> str:
    return f"{DOC_BASE}/Bundesnormen/{doc_id}/{doc_id}.xml"


def _ecli_to_gz(ecli: str) -> tuple[str, str | None]:
    """ECLI:AT:OGH0002:2025:0040OB00008.25T.0522.000 -> (Justiz, 4Ob8/25t)."""
    parts = ecli.upper().split(":")
    if len(parts) < 5:
        return "Justiz", None
    court, ident = parts[2], parts[4]
    app = ("Vfgh" if court.startswith("VFGH") else "Vwgh" if court.startswith("VWGH")
           else "Bvwg" if court.startswith("BVWG") else "Justiz")
    if app == "Justiz":
        m = re.match(r"^0*(\d+)([A-Z]+)0*(\d+)\.(\d{2})([A-Z]?)", ident)
        if m:
            senat, reg, nr, jahr, chk = m.groups()
            return app, f"{senat}{reg.capitalize()}{nr}/{jahr}{chk.lower()}"
    return app, None


class Navigator:
    def __init__(self, store: Store | None = None, http: httpx.AsyncClient | None = None):
        self.store = store or Store()
        self.http = http or httpx.AsyncClient(
            timeout=httpx.Timeout(30.0, connect=10.0),
            headers={"User-Agent": "ris-navigator/0.1"}, follow_redirects=True)
        self.ris = RisClient(self.http)
        self.llm = Interpreter()
        self._doc_locks: dict[str, asyncio.Lock] = {}

    async def aclose(self) -> None:
        await self.http.aclose()

    # ================================================================ quick search
    async def search(self, text: str, use_ai: bool = True) -> Outcome:
        queries = parse(text)
        last: Outcome | None = None
        fuzzy: Outcome | None = None     # law-name candidates without an exact match
        for q in queries:
            if q.kind is Kind.SEARCH and use_ai and self.llm.available:
                ai = await self.llm.interpret(text)
                if ai is not None:
                    out = await self.run(ai)
                    if out.ok:
                        self.store.history_add(text, ai.label())
                        return out
            out = await self.run(q)
            last = out
            if q.kind is Kind.LAW and out.laws and len(queries) > 1:
                fuzzy = out
                continue
            if out.ok:
                self.store.history_add(text, q.label())
                return out
        if fuzzy is not None and not (last and last.ok):
            return fuzzy
        if last is not None and last.ok:
            return last
        if last is None:
            last = Outcome(Query(Kind.SEARCH, text=text), message="Nichts erkannt.")
        if not last.message:
            last.message = "Keine Treffer."
            if self.llm.error and use_ai:
                last.message += f" (KI aus: {self.llm.error})"
        return last

    async def run(self, q: Query) -> Outcome:
        try:
            if q.kind is Kind.NORM:
                return await self._run_norm(q)
            if q.kind is Kind.LAW:
                laws = await self.resolve_law(q.law or "")
                if len(laws) == 1:
                    return Outcome(q, law=laws[0])
                return Outcome(q, laws=laws, message="" if laws else f"Gesetz '{q.law}' nicht gefunden")
            if q.kind is Kind.DECISION:
                return await self._run_decision(q)
            if q.kind is Kind.BGBL:
                hits = await self.ris.bgbl(q.bgbl_teil or "I", q.bgbl_nr or "", q.bgbl_jahr or "")
                return Outcome(q, hits=hits, open_hit=hits[0] if len(hits) == 1 else None)
            if q.kind is Kind.REGV:
                hits = await self.ris.regv(titel=q.text) or await self.ris.regv(suchworte=q.text)
                return Outcome(q, hits=hits, open_hit=hits[0] if len(hits) == 1 else None)
            hits = await self.ris.fulltext(q.text or "")
            return Outcome(q, hits=hits)
        except (RisError, httpx.HTTPError) as e:
            return Outcome(q, message=str(e))

    async def _run_norm(self, q: Query) -> Outcome:
        laws = await self.resolve_law(q.law or "")
        if not laws:
            return Outcome(q, message=f"Gesetz '{q.law}' nicht gefunden")
        if len(laws) > 1:
            return Outcome(q, laws=laws, message="Mehrere Gesetze – bitte wählen")
        law = laws[0]
        types = [q.section_type]
        other = "Artikel" if q.section_type == "Paragraph" else "Paragraph"
        if q.section_type != "Anlage":
            types.append(other)
        if (law.abbr or "").lower() in ARTIKEL_LAWS or "Vertrag" in (law.typ or ""):
            types.sort(key=lambda t: t != "Artikel")
        for typ in types:
            _, hits = await self.ris.norms(law.gesetzesnummer, q.section, q.section, typ, size=20)
            exact = [h for h in hits if (h.section_num or "").lower() == (q.section or "").lower()]
            hit = (exact or hits or [None])[0]
            if hit:
                if not law.abbr and hit.abbr:
                    law.abbr = hit.abbr
                return Outcome(q, open_hit=hit, law=law)
        return Outcome(q, law=law, message=f"{q.section} nicht in {law.label} gefunden – Inhaltsverzeichnis geöffnet")

    async def _run_decision(self, q: Query) -> Outcome:
        app = q.court or "Justiz"
        gz = q.gz
        if q.ecli:
            app, gz = _ecli_to_gz(q.ecli)
            if not gz:
                hits = await self.ris.judikatur(app, suchworte=f'"{q.ecli}"')
                return Outcome(q, hits=hits, open_hit=hits[0] if len(hits) == 1 else None)
        if q.rs:
            hits = await self.ris.judikatur(app, rs=q.rs, texte=False)
            return Outcome(q, hits=hits, open_hit=hits[0] if len(hits) == 1 else None)
        if gz:
            hits = await self.ris.judikatur(app, gz=gz)
            if not hits and " " in gz:
                hits = await self.ris.judikatur(app, gz=gz.replace(" ", ""))
            key = "".join(gz.split()).lower()
            texts = [h for h in hits if "".join((h.gz or "").split()).lower() == key
                     and h.doc_type == "Text"]
            return Outcome(q, hits=hits, open_hit=texts[0] if len(texts) == 1 else
                           (hits[0] if len(hits) == 1 else None))
        if q.text:
            norm_like = re.match(r"^\S+\s+\S+$", q.text) and re.search(r"\d", q.text)
            if norm_like:
                sec, law = q.text.split(" ", 1)
                hits = await self.ris.judikatur(app, norm=f"{law} §{sec}", rechtssaetze=True,
                                                size=100)
                hits.sort(key=lambda h: h.date or "", reverse=True)
            else:
                hits = await self.ris.judikatur(app, suchworte=q.text)
            return Outcome(q, hits=hits)
        return Outcome(q, message="Keine Entscheidungsdaten erkannt")

    # ================================================================ laws
    async def resolve_law(self, name: str) -> list[LawRef]:
        key = _key(name)
        if not key:
            return []
        if r := self.store.law_get(key):
            return [LawRef(r["gesetzesnummer"], r["abbr"], r["title"], r["typ"])]
        cands: list[LawRef] = []
        try:
            rows = await shrinkwrap.laws(self.http, name, limit=10)
            for r in rows:
                abbrs = [a for a in r.get("abkuerzungen") or []]
                ref = LawRef(r["gesetzesnummer"], abbrs[0] if abbrs else None, r.get("kurztitel"),
                             r.get("typ"))
                if any(_key(a) == key for a in abbrs) or _key(r.get("kurztitel") or "") == key:
                    self.store.law_put(key, ref.gesetzesnummer, ref.abbr, ref.title, ref.typ)
                    return [ref]
                cands.append(ref)
        except (httpx.HTTPError, ValueError):
            pass
        # fallback: RIS title search
        try:
            hits = await self.ris.find_laws(name)
        except RisError:
            hits = []
        for h in hits:
            ref = LawRef(h.gesetzesnummer or "", h.abbr, h.title, h.meta.get("typ"))
            if _key(h.abbr or "") == key:
                self.store.law_put(key, ref.gesetzesnummer, ref.abbr, ref.title, ref.typ)
                return [ref]
            if all(c.gesetzesnummer != ref.gesetzesnummer for c in cands):
                cands.append(ref)
        return cands[:15]

    def cached_session(self, law: LawRef) -> LawSession | None:
        meta = self.store.toc_meta(law.gesetzesnummer)
        rows = self.store.toc_rows(law.gesetzesnummer)
        if not rows:
            return None
        import time
        fresh = bool(meta and meta["complete"] and time.time() - meta["fetched"] < TOC_MAX_AGE)
        if meta and not law.abbr:
            law.abbr = meta["abbr"]
        return LawSession(law, [TocEntry(r["doc_id"], r["section"], r["section_num"], r["heading"],
                                         r["xml_url"]) for r in rows], complete=fresh)

    async def open_law(self, law: LawRef, focus: Hit | None = None) -> LawSession:
        """Fast start: cached TOC, or a provisional TOC around `focus` (full TOC: load_toc)."""
        if s := self.cached_session(law):
            if focus is None or s.index_of(focus.doc_id) is not None:
                return s
        entries: list[TocEntry] = []
        if focus is not None:
            n = int(re.match(r"\d*", focus.section_num or "").group() or 0)
            typ = "Artikel" if (focus.section or "").startswith("Art") else "Paragraph"
            try:
                _, hits = await self.ris.norms(law.gesetzesnummer, str(max(0, n - 8)), str(n + 8), typ)
            except RisError:
                hits = [focus]
            entries = [TocEntry(h.doc_id, h.section or "", h.section_num, None, h.xml_url) for h in hits]
            if all(e.doc_id != focus.doc_id for e in entries):
                entries.insert(0, TocEntry(focus.doc_id, focus.section or "", focus.section_num, None,
                                           focus.xml_url))
        else:
            try:
                _, hits = await self.ris.norms(law.gesetzesnummer, size=100)
            except RisError:
                hits = []
            entries = [TocEntry(h.doc_id, h.section or "", h.section_num, None, h.xml_url) for h in hits]
            if hits and not law.abbr:
                law.abbr = hits[0].abbr
        return LawSession(law, entries, complete=False)

    async def load_toc(self, session: LawSession) -> LawSession:
        hits = await self.ris.law_toc(session.law.gesetzesnummer)
        if not hits:
            return session
        if not session.law.abbr:
            session.law.abbr = hits[0].abbr
        if not session.law.title:
            session.law.title = hits[0].title
        old = {e.doc_id: e.heading for e in session.entries}
        cached = {r["doc_id"]: r["heading"] for r in self.store.toc_rows(session.law.gesetzesnummer)}
        rows = [{"doc_id": h.doc_id, "section": h.section or "", "section_num": h.section_num,
                 "heading": old.get(h.doc_id) or cached.get(h.doc_id), "xml_url": h.xml_url}
                for h in hits]
        self.store.toc_save(session.law.gesetzesnummer, rows, session.law.title, session.law.abbr)
        session.entries = [TocEntry(r["doc_id"], r["section"], r["section_num"], r["heading"],
                                    r["xml_url"]) for r in rows]
        session.complete = True
        return session

    async def law_document(self, session: LawSession, idx: int) -> Document:
        e = session.entries[idx]
        xml = await self._xml(e.doc_id, e.xml_url or _xml_url(e.doc_id))
        blocks, meta, heading = law_blocks(xml)
        if heading and heading != e.heading:
            e.heading = heading
            self.store.toc_set_heading(e.doc_id, heading)
        hit = Hit(e.doc_id, Kind.NORM, session.law.title or "", e.section, xml_url=e.xml_url,
                  gesetzesnummer=session.law.gesetzesnummer, abbr=session.law.abbr,
                  section=e.section, section_num=e.section_num, meta=meta)
        return Document(e.doc_id, Kind.NORM, f"{e.section} {session.law.label}", blocks, hit, heading)

    async def prefetch(self, session: LawSession, idx: int, radius: int = 6) -> None:
        """Fetch neighbours in reading order: idx+1, idx-1, idx+2, … (cached → no-op)."""
        order = []
        for d in range(1, radius + 1):
            order += [idx + d, idx - d]
        for i in order:
            if 0 <= i < len(session.entries):
                try:
                    await self.law_document(session, i)
                except (RisError, httpx.HTTPError, ValueError):
                    pass

    # ================================================================ documents
    async def _xml(self, doc_id: str, url: str) -> str:
        key = f"xml:{doc_id}"
        if (v := self.store.cache_get(key)) is not None:
            return v
        lock = self._doc_locks.setdefault(doc_id, asyncio.Lock())
        async with lock:
            if (v := self.store.cache_get(key)) is not None:
                return v
            v = await self.ris.fetch_text(url)
            self.store.cache_put(key, v)
            return v

    async def document(self, hit: Hit) -> Document:
        if not hit.xml_url:
            return Document(hit.doc_id, hit.kind, hit.title,
                            [Block("note", "Kein XML-Dokument verfügbar."),
                             Block("meta", hit.web_url or "")], hit)
        xml = await self._xml(hit.doc_id, hit.xml_url)
        if hit.kind is Kind.NORM:
            blocks, meta, heading = law_blocks(xml)
            hit.meta.update(meta)
            return Document(hit.doc_id, hit.kind, f"{hit.section} {hit.abbr or ''}".strip(),
                            blocks, hit, heading)
        if hit.kind is Kind.DECISION:
            return Document(hit.doc_id, hit.kind, hit.title, decision_blocks(xml), hit)
        return Document(hit.doc_id, hit.kind, hit.title, generic_blocks(xml), hit)

    async def summary(self, hit: Hit) -> shrinkwrap.Summary:
        if not shrinkwrap.supported(hit.court_app, hit.doc_id):
            return shrinkwrap.Summary(False, message="Für Rechtssätze gibt es keine Zusammenfassung.")
        key = f"sw:{hit.doc_id}"
        data = self.store.cache_get_json(key, max_age=7 * 24 * 3600)
        if data is None:
            try:
                data = await shrinkwrap.fetch(self.http, hit.court_app or "Justiz", hit.doc_id)
            except httpx.HTTPError as e:
                return shrinkwrap.Summary(False, message=f"shrinkwrap.legal nicht erreichbar: {e}")
            if data and data.get("summary"):
                self.store.cache_put_json(key, data)
        return shrinkwrap.to_summary(data)
