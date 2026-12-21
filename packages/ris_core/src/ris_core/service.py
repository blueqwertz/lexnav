"""Facade used by the UIs: quick search, opening documents, law sessions with prefetch."""

from __future__ import annotations

import asyncio
import json
import os
import re
from dataclasses import dataclass, field

import httpx

from . import eurlex, findok, parlament, shrinkwrap
from .api import RisClient, RisError, norm_xml_url
from .htmlblocks import html_blocks
from . import jev
from .llm import Interpreter
from .models import Block, Document, Hit, Kind, Query
from .net import make_client, wants_fresh_source
from .query import ARTIKEL_LAWS, parse
from .store import Store
from .useragent import USER_AGENT
from .xmlparse import decision_blocks, generic_blocks, law_blocks, parse_risdok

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

    @property
    def source(self) -> str:
        """ris | findok | parl | eu – encoded in the key so projects/highlights keep working."""
        g = self.gesetzesnummer
        for src in ("findok", "parl", "eu"):
            if g.startswith(src + ":"):
                return src
        return "ris"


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
    depth: int = 0

    @property
    def label(self) -> str:
        return self.section + (f"  {self.heading}" if self.heading else "")


@dataclass
class LawSession:
    law: LawRef
    entries: list[TocEntry]
    complete: bool = False
    info: dict = field(default_factory=dict)      # source specific (EU: CELEX version used)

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


class _NoAI:
    available = False
    error = "KI-Fallback aus (RIS_NAVIGATOR_AI=off)"
    name = None


def make_interpreter(store):
    """RIS_NAVIGATOR_AI = jev (default) | claude | off."""
    mode = (os.environ.get("RIS_NAVIGATOR_AI") or "jev").strip().lower()
    if mode == "claude":
        it = Interpreter()
        it.name = "Claude"
        return it
    if mode in ("off", "none", "0"):
        return _NoAI()
    return jev.Interpreter(store)


def law_name_variants(name: str) -> list[str]:
    """Spelling variants of a law name as it appears inside a sentence (nominative after an
    article, genitive in 'Änderung des …'), most specific first."""
    n = re.sub(r"\s+", " ", name).strip()
    out = [n]
    adj = re.sub(r"\b(\w+)e (Gesetz|Bundesgesetz)\b", r"\1es \2", n)       # Handelsstatistische Gesetz
    gen = re.sub(r"\b(\w+)(?:es|s)\b$", r"\1", re.sub(r"\b(\w+)en (\w+gesetz)", r"\1e \2", n))
    for v in (adj, gen):
        if v not in out:
            out.append(v)
    no_year = [re.sub(r"\s+(?:19|20)\d{2}$", "", v) for v in list(out)]
    for v in no_year:
        if v and v not in out:
            out.append(v)
    return out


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
        self.http = http or make_client(USER_AGENT)
        self.ris = RisClient(self.http)
        self.llm = make_interpreter(self.store)
        self._doc_locks: dict[str, asyncio.Lock] = {}

    async def reset_ai(self) -> None:
        """Rebuild the AI fallback (after the API key changed in the settings)."""
        old, self.llm = self.llm, make_interpreter(self.store)
        if hasattr(old, "aclose"):
            try:
                await old.aclose()
            except Exception:  # noqa: BLE001
                pass

    async def aclose(self) -> None:
        if hasattr(self.llm, "aclose"):
            try:
                await self.llm.aclose()
            except Exception:  # noqa: BLE001
                pass
        await self.http.aclose()

    # ================================================================ quick search
    async def search(self, text: str, use_ai: bool = True, context: dict | None = None) -> Outcome:
        queries = parse(text)
        last: Outcome | None = None
        fuzzy: Outcome | None = None     # law-name candidates without an exact match
        ai_tried = False
        for q in queries:
            if q.kind is Kind.SEARCH and use_ai and self.llm.available:
                ai_tried = True
                out = await self._ai(text, context)
                if out is not None and out.ok:
                    self.store.history_add(text, history_label(out))
                    return out
            out = await self.run(q)
            last = out
            if q.kind is Kind.LAW and out.laws and len(queries) > 1:
                fuzzy = out
                continue
            if out.ok:
                self.store.history_add(text, history_label(out))
                return out
        # rules produced something (e.g. 'was ist notwehr nach § 3' as a norm of a law called
        # 'was ist notwehr nach') that found nothing: let the AI try before giving up
        if not ai_tried and use_ai and self.llm.available and not (last and last.ok) and \
                queries and queries[0].kind in (Kind.NORM, Kind.LAW):
            out = await self._ai(text, context)
            if out is not None and out.ok:
                self.store.history_add(text, history_label(out))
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

    async def _ai(self, text: str, context: dict | None) -> Outcome | None:
        """AI fallback for input the rules don't understand. Jev: route by probability."""
        if isinstance(self.llm, jev.Interpreter):
            res = await self.llm.interpret(text, context, self._jev_extra_laws())
            if res is None or res.best is None or res.route == "fulltext":
                return None
            if res.route == "open":
                out = await self.run(res.best.query)
                if out.ok:
                    out.query.note = res.summary
                    return out
                return None
            hits = []
            for i, c in enumerate(res.candidates):
                if c.query.kind is Kind.SEARCH:
                    continue
                hits.append(Hit(f"jev:{i}", c.query.kind, c.query.label(),
                                f"Vorschlag von Jev · Wahrscheinlichkeit {c.p:.2f}",
                                meta={"jev_query": c.query, "badge": c.query.badge}))
            hits.append(Hit("jev:fulltext", Kind.SEARCH, f"Volltextsuche: {text}", "ohne Jev",
                            meta={"jev_query": Query(Kind.SEARCH, text=text, note="Volltext")}))
            q = Query(Kind.SEARCH, text=text, note=res.summary + " – unsicher, bitte wählen")
            return Outcome(q, hits=hits)
        ai = await self.llm.interpret(text)
        if ai is None:
            return None
        return await self.run(ai)

    def _jev_extra_laws(self) -> list:
        """Laws the user actually opened (resolved cache) widen the Jev candidate list."""
        from .lawcatalog import LawInfo
        rows = self.store.db.execute(
            "SELECT DISTINCT abbr, title FROM laws WHERE abbr IS NOT NULL LIMIT 200").fetchall()
        return [LawInfo(r["abbr"], r["title"] or r["abbr"], "geöffnet") for r in rows]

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
                return await self._run_regv(q)
            if q.kind is Kind.FINDOK:
                return await self._run_findok(q)
            if q.kind is Kind.EU:
                return await self._run_eu(q)
            hits = await self.ris.fulltext(q.text or "")
            return Outcome(q, hits=hits)
        except (RisError, eurlex.EurLexError, httpx.HTTPError) as e:
            return Outcome(q, message=str(e) or e.__class__.__name__)

    # ================================================================ Regierungsvorlagen
    async def _rv_list(self, gp: str) -> list[dict]:
        key = f"parl:rvlist:{gp}"
        if (v := self.store.cache_get_json(key, max_age=24 * 3600)) is not None:
            return v
        v = await parlament.rv_list(self.http, gp)
        self.store.cache_put_json(key, v)
        return v

    async def _gegenstand(self, gp: str, nr: str) -> dict | None:
        key = f"parl:geg:{gp}:{nr}"
        if not wants_fresh_source() and (v := self.store.cache_get_json(key, max_age=3 * 24 * 3600)) is not None:
            return v
        v = await parlament.gegenstand(self.http, gp, nr)
        if v:
            self.store.cache_put_json(key, v)
        return v

    async def _run_regv(self, q: Query) -> Outcome:
        if q.doc_nr:
            for gp in ([q.gp] if q.gp else parlament.previous_gps(n=2)):
                c = await self._gegenstand(gp, q.doc_nr)
                if c:
                    hit = parlament.hit_for(gp, q.doc_nr, c.get("title") or "", (c.get("einlangen") or "")[:10],
                                            c.get("type") or "")
                    law = LawRef(hit.doc_id, hit.abbr, hit.title, c.get("type"))
                    return Outcome(q, open_hit=hit, law=law)
            return Outcome(q, message=f"RV {q.doc_nr} nicht gefunden")
        words = [w for w in re.split(r"\s+", (q.text or "").lower()) if w]
        hits = []
        for gp in parlament.previous_gps(n=4):
            try:
                rows = await self._rv_list(gp)
            except httpx.HTTPError:
                continue
            for r in rows:
                t = r["title"].lower()
                if all(w in t for w in words):
                    hits.append(parlament.hit_for(r["gp"], r["nr"], r["title"], r["date"], r["status"]))
        if not hits:   # older periods: RIS RegV
            hits = await self.ris.regv(titel=q.text) or await self.ris.regv(suchworte=q.text)
        return Outcome(q, hits=hits[:60], open_hit=hits[0] if len(hits) == 1 else None)

    # ================================================================ EU (EUR-Lex / Cellar)
    async def _eu_meta(self, celexes: list[str]) -> dict[str, dict]:
        out, missing = {}, []
        for c in celexes:
            if (v := self.store.cache_get_json(f"eu:meta:{c}", max_age=14 * 24 * 3600)) is not None:
                if v:
                    out[c] = v
            else:
                missing.append(c)
        if missing:
            got = await eurlex.metadata(self.http, missing)
            for c in missing:
                self.store.cache_put_json(f"eu:meta:{c}", got.get(c) or {})
                if got.get(c):
                    out[c] = got[c]
        return out

    async def _eu_consolidated(self, celex: str) -> list[str]:
        key = f"eu:kons:{celex}"
        if (v := self.store.cache_get_json(key, max_age=3 * 24 * 3600)) is not None:
            return v
        try:
            v = await eurlex.consolidated_versions(self.http, celex)
        except (httpx.HTTPError, eurlex.EurLexError):
            return []
        self.store.cache_put_json(key, v)
        return v

    async def _eu_html(self, celex: str) -> tuple[str, str]:
        async def fetch():
            html, lang = await eurlex.fetch_html(self.http, celex, ("deu", "eng", "fra"))
            return json.dumps({"html": html, "lang": lang}, ensure_ascii=False)

        v = json.loads(await self._text(f"eu:html:{celex}", fetch))
        return v["html"], v["lang"]

    async def _eu_sections(self, celex: str) -> tuple[list[eurlex.Section], str]:
        key = f"eu:sec:{celex}"
        if not wants_fresh_source() and (v := self.store.cache_get_json(key, max_age=30 * 24 * 3600)) is not None:
            secs = [eurlex.Section(x["key"], x["label"], x["num"], x["heading"],
                                   [Block(*b) for b in x["blocks"]]) for x in v["sections"]]
            return secs, v["lang"]
        html, lang = await self._eu_html(celex)
        secs = eurlex.sections(eurlex.eu_blocks(html))
        self.store.cache_put_json(key, {"lang": lang, "sections": [
            {"key": x.key, "label": x.label, "num": x.num, "heading": x.heading,
             "blocks": [[b.style, b.text, b.indent] for b in x.blocks]} for x in secs]})
        return secs, lang

    def _eu_law(self, celex: str, label: str | None, title: str | None) -> LawRef:
        return LawRef(f"eu:{celex}", label or eurlex.label_for(celex), eurlex.clean_title(title) or None,
                      eurlex.doc_type_name(celex))

    async def _run_eu(self, q: Query) -> Outcome:
        # ---- free text: SPARQL title search (DE)
        if q.text and not (q.celex or q.case):
            rows = await eurlex.search_titles(self.http, q.text, case_law=q.court == "C")
            if q.badge == "EU-RL":
                # the directive itself before its corrections and amendments
                rows = sorted((r for r in rows if eurlex.kind_of(r["celex"]) == "EU-RL"),
                              key=lambda r: not r["title"].startswith("Richtlinie"))
            hits = [eurlex.hit_for(r["celex"], r["title"], r["date"]) for r in rows]
            return Outcome(q, hits=hits, message="" if hits else "Keine EUR-Lex-Treffer")
        # ---- case law by number / ECLI
        if q.case or q.ecli:
            if q.ecli:
                cands = await eurlex.by_ecli(self.http, q.ecli)
            else:
                court, nr, yy = q.court or "C", int(q.gz or 0), q.text or "00"
                cands = eurlex.case_candidates(court, nr, yy)
            meta = await self._eu_meta(cands)
            for md in meta.values():
                md["title"] = eurlex.clean_title(md.get("title"))
            hits = [eurlex.hit_for(c, meta[c].get("title", ""), meta[c].get("date", ""), meta[c].get("ecli", ""))
                    for c in cands if c in meta]
            if not hits:
                return Outcome(q, message=f"{q.case or q.ecli} nicht in EUR-Lex gefunden")
            want = "GA" if q.badge == "GA" else None
            pref = [h for h in hits if (h.meta["badge"] == "GA") == (want == "GA")]
            judg = [h for h in pref if h.meta["celex"][6:7] == "J"] or pref
            return Outcome(q, hits=hits, open_hit=judg[0] if len(judg) == 1 or len(hits) == 1 else None)
        celex = (q.celex or "").upper()
        if not celex:
            return Outcome(q, message="Nichts erkannt")
        # ---- single documents: case law, COM, other non-act documents
        if celex[:1] in ("6", "5") or (celex[:1] not in ("0", "1", "3") and not q.section):
            meta = await self._eu_meta([celex])
            m = meta.get(celex) or {}
            if celex[:1] == "5":
                law = self._eu_law(celex, q.law, m.get("title"))
                return Outcome(q, law=law)
            return Outcome(q, open_hit=eurlex.hit_for(celex, m.get("title", ""), m.get("date", ""),
                                                      m.get("ecli", "")))
        # ---- treaties (one Cellar work per article: 12016E267)
        if tm := re.match(r"^(12016[EMP])(\d{3})$", celex):
            celex, q.section = tm.group(1), str(int(tm.group(2)))
        treaty = next((t for t, (b, _, _) in eurlex.TREATIES.items() if b == celex), None)
        if treaty:
            base, title, _ = eurlex.TREATIES[treaty]
            law = LawRef(f"eu:{base}", treaty, title, "Vertrag")
            if q.section:
                n = int(re.match(r"\d+", q.section).group())
                hit = Hit(f"eu:{base}{n:03d}", Kind.EU, title, f"Art {n}", gesetzesnummer=law.gesetzesnummer,
                          abbr=treaty, section=f"Art {n}", section_num=str(n),
                          meta={"celex": f"{base}{n:03d}", "badge": "EU-Vtr"})
                return Outcome(q, open_hit=hit, law=law)
            return Outcome(q, law=law)
        # ---- acts (and explicit consolidated versions)
        meta = await self._eu_meta([celex])
        if celex not in meta:
            return Outcome(q, message=f"CELEX {celex} nicht in EUR-Lex gefunden")
        law = self._eu_law(celex, q.law, meta[celex].get("title"))
        if q.section:
            if q.section_type == "Erwägungsgrund":
                hit = Hit(f"eu:{celex}#pre", Kind.EU, law.title or "", "Titel", gesetzesnummer=law.gesetzesnummer,
                          abbr=law.abbr, section="Titel",
                          meta={"celex": celex, "badge": eurlex.kind_of(celex), "anchor": f"({q.section})",
                                "oj": True})
            else:
                num = q.section.lower()
                hit = Hit(f"eu:{celex}#art{num}", Kind.EU, law.title or "", f"Art {q.section}",
                          gesetzesnummer=law.gesetzesnummer, abbr=law.abbr, section=f"Art {q.section}",
                          section_num=q.section, meta={"celex": celex, "badge": eurlex.kind_of(celex)})
            return Outcome(q, open_hit=hit, law=law)
        return Outcome(q, law=law)

    async def _open_eu(self, law: LawRef, prefer_oj: bool = False) -> LawSession:
        celex = law.gesetzesnummer.split(":", 1)[1]
        treaty = next((t for t, (b, _, _) in eurlex.TREATIES.items() if b == celex), None)
        if treaty:
            base, title, count = eurlex.TREATIES[treaty]
            law.abbr, law.title = law.abbr or treaty, law.title or title
            rows = self.store.toc_rows(law.gesetzesnummer)
            if len(rows) != count:
                self.store.toc_save(law.gesetzesnummer, [
                    {"doc_id": f"eu:{base}{n:03d}", "section": f"Art {n}", "section_num": str(n),
                     "heading": None, "xml_url": f"celex:{base}{n:03d}"} for n in range(1, count + 1)],
                    title, treaty)
                rows = self.store.toc_rows(law.gesetzesnummer)
            entries = [TocEntry(r["doc_id"], r["section"], r["section_num"], r["heading"], r["xml_url"])
                       for r in rows]
            return LawSession(law, entries, complete=True, info={"celex": celex, "treaty": treaty})
        # basic act: newest consolidated version if there is one (explicit '0…' CELEX: as given)
        used, note = celex, "Amtsblatt-Fassung (ursprünglicher Text)"
        if celex[:1] == "3" and not prefer_oj:
            versions = await self._eu_consolidated(celex)
            if versions:
                used = versions[0]
                d = used.rsplit("-", 1)[-1]
                note = f"Konsolidierte Fassung vom {d[6:8]}.{d[4:6]}.{d[:4]} (ohne Gewähr, nur das ABl. ist verbindlich)"
        elif celex[:1] == "0":
            d = celex.rsplit("-", 1)[-1]
            note = f"Konsolidierte Fassung vom {d[6:8]}.{d[4:6]}.{d[:4]}"
        try:
            secs, lang = await self._eu_sections(used)
        except eurlex.EurLexError:
            if used == celex:
                raise
            used, note = celex, "Amtsblatt-Fassung (konsolidierte Fassung nicht ladbar)"
            secs, lang = await self._eu_sections(used)
        if not law.title:
            m = (await self._eu_meta([celex])).get(celex) or {}
            law.title = m.get("title")
        if lang != "deu":
            note += f" · keine deutsche Fassung, Sprache: {lang.upper()}"
        entries = [TocEntry(f"{law.gesetzesnummer}#{x.key}", x.label, x.num, x.heading, f"sec:{i}")
                   for i, x in enumerate(secs)]
        return LawSession(law, entries, complete=True, info={"celex": celex, "used": used, "note": note})

    async def _eu_law_document(self, session: LawSession, e: TocEntry) -> Document:
        law = session.law
        if (e.xml_url or "").startswith("celex:"):          # treaty article
            celex = e.xml_url.split(":", 1)[1]
            secs, lang = await self._eu_sections(celex)
            art = next((x for x in secs if x.num), None)
            blocks = art.blocks if art else [b for x in secs for b in x.blocks]
            heading = art.heading if art else None
            if heading and heading != e.heading:
                e.heading = heading
                self.store.toc_set_heading(e.doc_id, heading)
            web = eurlex.web_url(celex)
        else:
            used = session.info.get("used") or law.gesetzesnummer.split(":", 1)[1]
            secs, _ = await self._eu_sections(used)
            idx = int((e.xml_url or "sec:0").split(":")[1])
            x = secs[idx] if idx < len(secs) else None
            blocks = list(x.blocks) if x else [Block("note", "Abschnitt nicht gefunden")]
            heading = x.heading if x else None
            if idx == 0 and session.info.get("note"):
                blocks = [Block("meta", session.info["note"] + f" · CELEX {used}")] + blocks
            web = eurlex.web_url(used)
        celex = law.gesetzesnummer.split(":", 1)[1]
        hit = Hit(e.doc_id, Kind.EU, law.title or "", e.section, gesetzesnummer=law.gesetzesnummer,
                  abbr=law.abbr, section=e.section, section_num=e.section_num, web_url=web,
                  meta={"celex": celex, "badge": "EU-Vtr" if celex[:1] == "1" else eurlex.kind_of(celex)})
        return Document(e.doc_id, Kind.EU, f"{e.section} {law.label}", blocks, hit, heading)

    async def _eu_document(self, hit: Hit) -> Document:
        celex = hit.meta.get("celex") or hit.doc_id.split(":", 1)[1]
        html, lang = await self._eu_html(celex)
        blocks = eurlex.eu_blocks(html)
        info = [x for x in (eurlex.doc_type_name(celex), hit.gz, hit.meta.get("ecli"), hit.date,
                            f"CELEX {celex}") if x]
        if lang != "deu":
            info.append(f"keine deutsche Fassung, Sprache: {lang.upper()}")
        blocks.insert(0, Block("meta", " · ".join(info)))
        return Document(hit.doc_id, Kind.EU, hit.title or eurlex.label_for(celex), blocks, hit)

    async def _eu_references(self, law: LawRef | None, doc: Document | None) -> list[Hit]:
        out: list[Hit] = []
        celex = None
        if law and law.source == "eu":
            celex = law.gesetzesnummer.split(":", 1)[1]
        elif doc and doc.hit and doc.hit.meta.get("celex"):
            celex = doc.hit.meta["celex"]
        if not celex:
            return out
        if celex[:1] == "6":                                  # judgment <-> opinion, same case
            m = re.match(r"^6(\d{4})([CTF])[A-Z](\d{4})", celex)
            if m:
                cands = [f"6{m.group(1)}{m.group(2)}{d}{m.group(3)}" for d in "JCO"]
                meta = await self._eu_meta([c for c in cands if c != celex])
                for c, md in meta.items():
                    h = eurlex.hit_for(c, md.get("title", ""), md.get("date", ""), md.get("ecli", ""))
                    h.meta["query"] = f"celex {c}"
                    out.append(h)
            return out
        if celex[:1] == "1":
            return out
        base = eurlex.base_of_consolidated(celex)
        for v in (await self._eu_consolidated(base))[:12]:
            d = v.rsplit("-", 1)[-1]
            out.append(Hit(f"q:{v}", Kind.EU, f"Konsolidierte Fassung {d[6:8]}.{d[4:6]}.{d[:4]}", v,
                           meta={"query": f"celex {v}", "badge": "EU-kons"}))
        if celex[:1] == "0" or out:
            out.append(Hit(f"q:{base}", Kind.EU, "Amtsblatt-Fassung (Originaltext)", base,
                           meta={"query": f"celex {base}", "badge": eurlex.kind_of(base)}))
        try:
            cases = await eurlex.interpreting_cases(self.http, base)
        except (httpx.HTTPError, eurlex.EurLexError):
            cases = []
        for c in cases:
            h = eurlex.hit_for(c["celex"], c["title"], c["date"], c["ecli"])
            h.meta["query"] = f"celex {c['celex']}"
            out.append(h)
        return out

    # ================================================================ Findok
    async def _findok_rl(self, abkz: str) -> dict | None:
        key = f"findok:abkz:{abkz.lower()}"
        if (v := self.store.cache_get_json(key, max_age=7 * 24 * 3600)) is not None:
            return v
        v = await findok.by_abkz(self.http, abkz)
        if v:
            self.store.cache_put_json(key, v)
        return v

    async def resolve_richtlinie(self, name: str) -> dict | None:
        """'EStR' -> 'EStR 2000' (exact abkz first, then via title search)."""
        if (d := await self._findok_rl(name)) is not None:
            return d
        cached = self.store.law_get("findok:" + _key(name))
        if cached and (d := await self._findok_rl(cached["abbr"])):
            return d
        res = await findok.search(self.http, titel=name, typen=("BMF",), size=10)
        for _, hits in res.values():
            for h in hits:
                abk = h.title.split(",")[0].strip()
                if abk.lower().startswith(name.lower()) and (d := await self._findok_rl(abk)):
                    self.store.law_put("findok:" + _key(name), "findok:" + abk, abk, d.get("titel"), "RL")
                    return d
        # The list of all Richtlinien also works when the search does not (e.g. HTTP 404).
        abbrs = self.store.cache_get_json("findok:richtlinien", max_age=7 * 24 * 3600)
        if not isinstance(abbrs, list) or not abbrs:
            abbrs = await findok.richtlinien(self.http)
            if abbrs:
                self.store.cache_put_json("findok:richtlinien", abbrs)
        abk = findok.match_richtlinie(name, abbrs)
        if abk and abk.lower() != name.lower() and (d := await self._findok_rl(abk)):
            self.store.law_put("findok:" + _key(name), "findok:" + abk, abk, d.get("titel"), "RL")
            return d
        return None

    async def _run_findok(self, q: Query) -> Outcome:
        if q.law:
            d = await self.resolve_richtlinie(q.law)
            if not d:
                return Outcome(q, message=f"Richtlinie '{q.law}' nicht in Findok gefunden")
            abk = (d.get("titel") or q.law).split(",")[0].strip()
            law = LawRef("findok:" + abk, abk, findok.clean_title(d.get("titel")), "Richtlinie")
            if q.section:
                items = findok.toc(d)
                rz = int(re.match(r"\d+", q.section).group())
                t = findok.find_rz(items, rz)
                if t:
                    hit = Hit(t.segment_id, Kind.FINDOK, law.title or abk, t.label,
                              gesetzesnummer=law.gesetzesnummer, abbr=abk, section=t.label,
                              meta={"anchor": f"Rz {q.section}"})
                    return Outcome(q, open_hit=hit, law=law)
                return Outcome(q, law=law, message=f"Rz {q.section} nicht gefunden – Inhaltsverzeichnis")
            return Outcome(q, law=law)
        if q.gz and q.court == "BMF":
            res = await findok.search(self.http, gz=q.gz, size=30)
            hits = [h for _, hs in res.values() for h in hs]
            return Outcome(q, hits=hits, open_hit=hits[0] if len(hits) == 1 else None,
                           message="" if hits else f"GZ {q.gz} nicht in Findok gefunden")
        if q.gz:
            d = await findok.by_gz(self.http, q.gz)
            if d:
                ids = {k: d.get(k) for k in ("dokumentId", "segmentId", "konsehId", "indexName")}
                hit = Hit(d.get("segmentId") or d["dokumentId"], Kind.FINDOK,
                          findok.strip_tags(d.get("titel")) or q.gz,
                          findok.strip_tags((d.get("dokumentTitel") or {}).get("titel")),
                          web_url=findok.web_url(ids), court_app="Bfg", gz=q.gz,
                          meta={"findok": ids})
                return Outcome(q, open_hit=hit)
            res = await findok.search(self.http, gz=q.gz, size=30)
            hits = [h for _, hs in res.values() for h in hs]
            if hits:
                return Outcome(q, hits=hits, open_hit=hits[0] if len(hits) == 1 else None)
        typen = (q.court,) if q.court else ("BMF", "BFG")
        res = await findok.search(self.http, text=q.text or q.gz, typen=typen, size=30)
        hits = [h for _, hs in res.values() for h in hs]
        return Outcome(q, hits=hits, message="" if hits else "Keine Findok-Treffer")

    async def _run_norm(self, q: Query, law: LawRef | None = None) -> Outcome:
        if law is None:
            laws = await self.resolve_law(q.law or "")
            if not laws:
                return Outcome(q, message=f"Gesetz '{q.law}' nicht gefunden")
            if len(laws) > 1:
                return Outcome(q, laws=laws, message="Mehrere Gesetze – bitte wählen")
            law = laws[0]
        return await self.norm_in_law(q, law)

    async def norm_in_law(self, q: Query, law: LawRef) -> Outcome:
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
        """Name/abbreviation -> law(s). Exact abbreviation wins; a short name without year
        ('EStG') takes the one *current* federal law it abbreviates ('EStG 1988'). Repealed
        laws and regulations that only carry the name in their title are listed last."""
        key = _key(name)
        if not key:
            return []
        if r := self.store.law_get(key):
            return [LawRef(r["gesetzesnummer"], r["abbr"], r["title"], r["typ"])]
        cands: list[tuple[LawRef, bool, list[str]]] = []      # (law, repealed, names)
        try:   # RIS title search (only laws in force today)
            hits = await self.ris.find_laws(name)
        except RisError:
            hits = []
        for h in hits:
            ref = LawRef(h.gesetzesnummer or "", h.abbr, h.title, h.meta.get("typ"))
            if _key(h.abbr or "") == key:
                self.store.law_put(key, ref.gesetzesnummer, ref.abbr, ref.title, ref.typ)
                return [ref]
            if all(c[0].gesetzesnummer != ref.gesetzesnummer for c in cands):
                cands.append((ref, False, [h.abbr or "", h.title or ""]))
        return self._rank_laws(key, cands)

    def _rank_laws(self, key: str, cands: list[tuple[LawRef, bool, list[str]]]) -> list[LawRef]:
        def base(s: str) -> str:            # 'EStG 1988' -> 'estg'
            return _key(re.sub(r"\s+(?:19|20)\d{2}$", "", s or ""))

        def is_law(ref: LawRef) -> bool:
            return (ref.typ or "BG").upper() in ("BG", "BVG", "BVG.", "")

        base_hits = [ref for ref, rep, names in cands if not rep and is_law(ref)
                     and any(base(n) == key for n in names if n)]
        if len(base_hits) > 1:      # 'UStG 1994' and 'UStG 1994 – Anhang (Binnenmarkt)'
            main = [r for r in base_hits if not re.search(r"\b(Anhang|Anlage|Anlagen)\b", r.title or "")]
            if len(main) == 1:
                base_hits = main
        if len(base_hits) == 1:
            ref = base_hits[0]
            self.store.law_put(key, ref.gesetzesnummer, ref.abbr, ref.title, ref.typ)
            return [ref]
        out = []
        for ref, rep, names in sorted(cands, key=lambda c: (c[1], not is_law(c[0]),
                                                            not any(base(n) == key for n in c[2] if n))):
            if rep:
                ref.typ = f"{ref.typ or 'BG'} · aufgehoben"
            elif not is_law(ref):
                ref.typ = {"V": "Verordnung"}.get((ref.typ or "").upper(), ref.typ)
            out.append(ref)
        return out[:15]

    async def run_norm_in(self, q: Query, law: LawRef) -> Outcome:
        """A norm query with the law the user picked from a list (nothing cached yet)."""
        return await self._run_norm(q, law)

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

    async def _open_other(self, law: LawRef, focus: Hit | None = None) -> LawSession:
        if law.source == "eu":
            # recitals exist only in the OJ text, consolidated versions omit them
            return await self._open_eu(law, prefer_oj=bool(focus and focus.meta.get("oj")))
        if law.source == "findok":
            d = await self._findok_rl(law.gesetzesnummer.split(":", 1)[1])
            if not d:
                return LawSession(law, [], complete=True)
            law.title = law.title or findok.clean_title(d.get("titel"))
            ids = {"dokumentId": d.get("dokumentId"), "konsehId": d.get("konsehId"),
                   "indexName": d.get("indexName")}
            seen: dict[str, TocEntry] = {}
            for t in findok.toc(d):
                if t.segment_id not in seen:
                    seen[t.segment_id] = TocEntry(t.segment_id, t.label, None, t.rz or None,
                                                  json.dumps(ids), t.depth)
            return LawSession(law, list(seen.values()), complete=True)
        _, gp, _, nr = law.gesetzesnummer.split(":")
        c = await self._gegenstand(gp, nr)
        if not c:
            return LawSession(law, [], complete=True)
        law.title = law.title or c.get("title")
        entries = [TocEntry(f"{law.gesetzesnummer}#info", "Überblick", None, None, "info")]
        entries += [TocEntry(f"{law.gesetzesnummer}#{i}", title, None, None, url)
                    for i, (title, url) in enumerate(parlament.documents(c))]
        return LawSession(law, entries, complete=True)

    async def open_law(self, law: LawRef, focus: Hit | None = None) -> LawSession:
        """Fast start: cached TOC, or a provisional TOC around `focus` (full TOC: load_toc)."""
        if law.source != "ris":
            return await self._open_other(law, focus)
        if s := self.cached_session(law):
            if focus is None or s.index_of(focus.doc_id) is not None:
                return s
        entries: list[TocEntry] = []
        if focus is not None:
            # Articles carry no Paragraphnummer in the RIS: take the number from "Art. 94".
            digits = (re.match(r"\d*", focus.section_num or "").group()
                      or next(iter(re.findall(r"\d+", focus.section or "")), ""))
            n = int(digits or 0)
            typ = ("Artikel" if (focus.section or "").startswith("Art")
                   else "Anlage" if (focus.section or "").startswith("Anl") else "Paragraph")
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
        if session.law.source != "ris":
            session.complete = True
            return session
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

    async def _text(self, key: str, fetch) -> str:
        if not wants_fresh_source() and (v := self.store.cache_get(key, max_age=30 * 24 * 3600)) is not None:
            return v
        lock = self._doc_locks.setdefault(key, asyncio.Lock())
        async with lock:
            if not wants_fresh_source() and (v := self.store.cache_get(key, max_age=30 * 24 * 3600)) is not None:
                return v
            v = await fetch()
            self.store.cache_put(key, v)
            return v

    async def _findok_html(self, ids: dict) -> tuple[str, dict]:
        key = "findok:vt:" + (ids.get("segmentId") or ids.get("dokumentId") or "")

        async def fetch():
            d = await findok.volltext(self.http, ids)
            if not d:
                raise RisError("Findok-Dokument nicht ladbar")
            meta = {"titel": d.get("titel"), "doktitel": (d.get("dokumentTitel") or {}).get("titel"),
                    "inkraft": d.get("inkraftString"),
                    "hasToc": bool((d.get("segmentData") or {}).get("hasInhaltsverzeichnis")),
                    "indexName": d.get("indexName"), "segmentId": d.get("segmentId"),
                    "dokumentId": d.get("dokumentId"), "konsehId": d.get("konsehId")}
            return json.dumps({"html": d.get("content") or "", "meta": meta}, ensure_ascii=False)

        v = json.loads(await self._text(key, fetch))
        return v["html"], v["meta"]

    async def law_document(self, session: LawSession, idx: int) -> Document:
        e = session.entries[idx]
        src = session.law.source
        if src == "eu":
            return await self._eu_law_document(session, e)
        if src == "findok":
            ids = dict(json.loads(e.xml_url or "{}"), segmentId=e.doc_id)
            html, meta = await self._findok_html(ids)
            hit = Hit(e.doc_id, Kind.FINDOK, session.law.title or "", e.section,
                      gesetzesnummer=session.law.gesetzesnummer, abbr=session.law.abbr,
                      section=e.section, web_url=findok.web_url(ids))
            return Document(e.doc_id, Kind.FINDOK, f"{session.law.label} · {e.section}",
                            html_blocks(html), hit, None,
                            [("Gültig", meta.get("inkraft") or ""), ("Dokument", meta.get("doktitel") or "")])
        if src == "parl" and e.xml_url == "info":
            _, gp, _, nr = session.law.gesetzesnummer.split(":")
            c = await self._gegenstand(gp, nr)
            if not c and wants_fresh_source():
                raise RisError("Parlamentsdokument nicht ladbar")
            c = c or {}
            hit = Hit(e.doc_id, Kind.REGV, session.law.title or "", e.section,
                      gesetzesnummer=session.law.gesetzesnummer, abbr=session.law.abbr,
                      section=e.section, web_url=f"{parlament.BASE}/gegenstand/{gp}/I/{nr}")
            return Document(e.doc_id, Kind.REGV, f"{session.law.label} · Überblick",
                            parlament.overview_blocks(c), hit)
        if src == "parl":
            html = await self._text("parl:html:" + (e.xml_url or ""),
                                    lambda: parlament.fetch_html(self.http, e.xml_url or ""))
            hit = Hit(e.doc_id, Kind.REGV, session.law.title or "", e.section,
                      gesetzesnummer=session.law.gesetzesnummer, abbr=session.law.abbr,
                      section=e.section, web_url=e.xml_url)
            return Document(e.doc_id, Kind.REGV, f"{session.law.label} · {e.section}",
                            html_blocks(html), hit)
        xml = await self._xml(e.doc_id, e.xml_url or norm_xml_url(e.doc_id))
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
                except (RisError, eurlex.EurLexError, httpx.HTTPError, ValueError):
                    pass

    async def open_law_name(self, name: str) -> Outcome:
        """Resolve a law by its (possibly inflected) name, e.g. from an RV description:
        'Handelsstatistische Gesetz 1995' -> 'Handelsstatistisches Gesetz 1995'."""
        q = Query(Kind.LAW, law=name, note="betroffenes Gesetz")
        best: Outcome | None = None
        for variant in law_name_variants(name):
            try:
                laws = await self.resolve_law(variant)
            except (RisError, httpx.HTTPError):
                continue
            if len(laws) == 1:
                return Outcome(q, law=laws[0])
            if laws and best is None:
                best = Outcome(q, laws=laws, message="Mehrere Gesetze – bitte wählen")
        return best or Outcome(q, message=f"Gesetz '{name}' nicht gefunden")

    # ================================================================ references ("r")
    async def references(self, law: LawRef | None, doc: Document | None = None) -> list[Hit]:
        """Jump targets from the current document: for an RV the affected laws and the BGBl,
        for a § the case law citing it. Each Hit carries meta['query'] for a quick search."""
        out: list[Hit] = []
        src = law.source if law else None
        if src == "eu" or (doc is not None and doc.kind is Kind.EU):
            return await self._eu_references(law, doc)
        if law and src == "parl":
            _, gp, _, nr = law.gesetzesnummer.split(":")
            c = await self._gegenstand(gp, nr) or {}
            for name, action in parlament.affected_laws(c.get("description")):
                out.append(Hit(f"q:{name}", Kind.LAW, name, f"Gesetz – {action}", meta={"law_name": name}))
            for ref in parlament.bgbl_refs(c):
                q = parse(ref)[0]
                out.append(Hit(f"q:{ref}", Kind.BGBL, q.label(), "Kundmachung", meta={"query": ref}))
        elif doc is not None and doc.kind is Kind.BGBL and doc.hit:
            m = doc.hit.meta or {}
            gp = m.get("Gesetzgebungsperiode")
            for nr in [x.strip() for x in (m.get("Regierungsvorlage") or "").split(",") if x.strip()]:
                if gp:
                    out.append(Hit(f"q:rv {nr} {gp}", Kind.REGV, f"RV {nr} d.B. {gp}. GP",
                                   "Regierungsvorlage (Materialien)", meta={"query": f"rv {nr} {gp.lower()}"}))
            for nr in [x.strip() for x in (m.get("AusschussberichtNationalrat") or "").split(",") if x.strip()]:
                if gp:
                    out.append(Hit(f"ab:{nr}", Kind.REGV, f"AB {nr} d.B. {gp}. GP", "Ausschussbericht Nationalrat",
                                   web_url=f"https://www.parlament.gv.at/gegenstand/{gp}/I/{nr}",
                                   meta={"badge": "RV"}))
        elif law and src == "ris" and doc is not None and doc.hit and doc.hit.section_num:
            sec = doc.hit.section_num
            name = law.abbr or law.title or ""
            sym = "Art" if (doc.hit.section or "").startswith("Art") else "§"
            out.append(Hit(f"q:jud {sec} {name}", Kind.DECISION, f"Judikatur zu {sym} {sec} {name}",
                           "Rechtssätze + Entscheidungen, neueste zuerst",
                           meta={"query": f"jud zu {sec} {name}"}))
            out.extend(await self._amendment_refs(doc))
        return out

    async def _bgbl_meta(self, teil: str, nr: str, jahr: str) -> dict:
        """OGD metadata of a BGBl (GP, RV, AB, …), cached; {} if unknown."""
        key = f"bgblmeta:{teil}:{nr}:{jahr}"
        if (v := self.store.cache_get_json(key)) is not None:
            return v
        try:
            hits = await self.ris.bgbl(teil or "I", nr, jahr)
        except (RisError, httpx.HTTPError):
            return {}
        m = dict(hits[0].meta, titel=hits[0].meta.get("titel") or hits[0].title) if hits else {}
        self.store.cache_put_json(key, m)
        return m

    async def _amendment_refs(self, doc: Document, limit: int = 12) -> list[Hit]:
        """The BGBl that created/changed this § (all its Fassungen), newest first – each as the
        Regierungsvorlage behind it when the RIS knows one (BGBl from 2004), else the BGBl itself."""
        from .history import norm_history
        try:
            versions = await norm_history(self, doc)
        except (RisError, httpx.HTTPError):
            return []
        refs: list[dict] = []
        for v in sorted(versions, key=lambda v: v.valid_from, reverse=True):
            c = v.change
            if c and c.get("query") and all(r["query"] != c["query"] for r in refs):
                refs.append(c)
        refs = refs[:limit]

        async def one(r: dict) -> list[Hit]:
            label = r.get("label") or r["query"]
            m = await self._bgbl_meta(r.get("teil") or "", r.get("nr") or "", r.get("jahr") or "") \
                if r.get("organ", "").startswith("BGBl") and int(r.get("jahr") or 0) >= 2004 else {}
            gp = m.get("Gesetzgebungsperiode")
            rvs = [x.strip() for x in (m.get("Regierungsvorlage") or "").split(",") if x.strip()]
            title = short_title(m.get("titel") or "")
            if gp and rvs:
                return [Hit(f"q:rv {nr} {gp}", Kind.REGV, f"RV {nr} d.B. {gp}. GP",
                            f"{label} · {title}".rstrip(" ·"), meta={"query": f"rv {nr} {gp.lower()}"})
                        for nr in rvs]
            return [Hit(f"q:{r['query']}", Kind.BGBL, label,
                        title or ("ohne Regierungsvorlage" if gp else "Novelle – Materialien im RIS erst ab 2004"), meta={"query": r["query"]})]

        return [h for hs in await asyncio.gather(*[one(r) for r in refs]) for h in hs]

    # ================================================================ documents
    async def _xml(self, doc_id: str, url: str) -> str:
        key = f"xml:{doc_id}"
        if not wants_fresh_source() and (v := self.store.cache_get(key)) is not None:
            return v
        lock = self._doc_locks.setdefault(doc_id, asyncio.Lock())
        async with lock:
            if not wants_fresh_source() and (v := self.store.cache_get(key)) is not None:
                return v
            v = await self.ris.fetch_text(url)
            if wants_fresh_source():
                parse_risdok(v)
            self.store.cache_put(key, v)
            return v

    async def promote(self, hit: Hit) -> Hit:
        """A Findok search hit that belongs to a Richtlinie opens as a session (TOC + paging)."""
        if hit.kind is not Kind.FINDOK or hit.gesetzesnummer or not hit.meta.get("findok"):
            return hit
        try:
            _, meta = await self._findok_html(hit.meta["findok"])
        except (RisError, httpx.HTTPError):
            return hit
        if meta.get("indexName") == "findok-bmf" and meta.get("titel"):
            abk = re.split(r"\s+-\s+|,", meta["titel"])[0].strip()
            if re.search(r"\d{4}$", abk) and (d := await self._findok_rl(abk)):
                hit.gesetzesnummer = "findok:" + abk
                hit.abbr = abk
                hit.title = findok.clean_title(d.get("titel")) or hit.title
                hit.doc_id = meta.get("segmentId") or hit.doc_id
        return hit

    async def document(self, hit: Hit) -> Document:
        if hit.kind is Kind.EU:
            return await self._eu_document(hit)
        if hit.kind is Kind.FINDOK and hit.meta.get("findok"):
            html, meta = await self._findok_html(hit.meta["findok"])
            if not hit.gz and (m := re.search(r"\b([A-Z]{2,4}/\d{7}/\d{4}|[A-Z]{2,4}/\d{4}-[A-Z]/\d{2})\b",
                                              meta.get("doktitel") or "")):
                hit.gz = m.group(1)
            return Document(hit.doc_id, hit.kind, meta.get("titel") or hit.title, html_blocks(html), hit,
                            None, [("Dokument", meta.get("doktitel") or ""),
                                   ("Gültig", meta.get("inkraft") or "")])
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
        if hit.kind is Kind.BGBL:
            pdf = hit.xml_url[:-4] + ".pdf" if "/BgblPdf/" in hit.xml_url and hit.xml_url.endswith(".xml") else None
            return Document(hit.doc_id, hit.kind, hit.title, bgbl_head(hit) + generic_blocks(xml), hit, pdf_url=pdf)
        return Document(hit.doc_id, hit.kind, hit.title, generic_blocks(xml), hit)

    def document_fetched_at(self, doc: Document, session: LawSession | None = None) -> float | None:
        hit = doc.hit
        if not hit:
            return None
        entry = next((e for e in session.entries if e.doc_id == doc.doc_id), None) if session else None
        if doc.kind is Kind.EU:
            celex = hit.meta.get("celex") or hit.doc_id.removeprefix("eu:")
            if entry and session:
                url = entry.xml_url or ""
                celex = url.removeprefix("celex:") if url.startswith("celex:") else session.info.get("used") or celex
            return self.store.cache_fetched_at(f"eu:html:{celex}")
        if doc.kind is Kind.FINDOK:
            ids = hit.meta.get("findok") or {}
            key = doc.doc_id if entry else ids.get("segmentId") or ids.get("dokumentId") or ""
            return self.store.cache_fetched_at(f"findok:vt:{key}")
        if doc.kind is Kind.REGV and entry and session:
            if entry.xml_url == "info":
                _, gp, _, nr = session.law.gesetzesnummer.split(":")
                return self.store.cache_fetched_at(f"parl:geg:{gp}:{nr}")
            return self.store.cache_fetched_at(f"parl:html:{entry.xml_url or ''}")
        return self.store.cache_fetched_at(f"xml:{doc.doc_id}")

    def can_summarize(self, hit: Hit | None) -> bool:
        return bool(shrinkwrap.ENABLED and hit and hit.kind is Kind.DECISION
                    and shrinkwrap.supported(hit.court_app, hit.doc_id))

    async def summary(self, hit: Hit) -> shrinkwrap.Summary:
        if not shrinkwrap.ENABLED:
            return shrinkwrap.Summary(False, message=shrinkwrap.PAUSED)
        if not self.can_summarize(hit):
            return shrinkwrap.Summary(False, message="Für dieses Dokument gibt es keine Zusammenfassung.")
        key = f"sw:{hit.doc_id}"
        data = self.store.cache_get_json(key, max_age=7 * 24 * 3600)
        if data is None:
            try:
                data = await shrinkwrap.fetch(self.http, hit.court_app or "Justiz", hit.doc_id)
            except (httpx.HTTPError, ValueError):
                return shrinkwrap.Summary(False, message="shrinkwrap.legal ist derzeit nicht erreichbar.")
            if data and data.get("summary"):
                self.store.cache_put_json(key, data)
        return shrinkwrap.to_summary(data)


def _german(iso: str | None) -> str:
    if iso and (m := re.match(r"(\d{4})-(\d{2})-(\d{2})", iso)):
        return f"{m.group(3)}.{m.group(2)}.{m.group(1)}"
    return iso or ""


def short_title(t: str, n: int = 90) -> str:
    """'Bundesgesetz, mit dem … geändert werden (Budgetbegleitgesetz 2027-2028)' → the name in
    brackets if there is one, else the start of the title."""
    t = re.sub(r"\s+", " ", t or "").strip()
    if m := re.search(r"\(([^()]{3,80})\)\s*$", t):
        return m.group(1)
    return t if len(t) <= n else t[:n].rsplit(" ", 1)[0] + " …"


def bgbl_head(hit: Hit) -> list[Block]:
    """What the RIS shows above a BGBl (Dokumentinformationen): type, date, legislative period,
    Nationalrat (RV, AB, sitting, resolution), Bundesrat, document number, ELI."""
    m = hit.meta or {}
    if not (m.get("Gesetzgebungsperiode") or m.get("Ausgabedatum")):
        return []
    gp = m.get("Gesetzgebungsperiode")
    split = lambda k: [x.strip() for x in (m.get(k) or "").split(",") if x.strip()]  # noqa: E731
    first = [m.get("Typ"), f"ausgegeben am {_german(m['Ausgabedatum'])}" if m.get("Ausgabedatum") else None,
             f"Gesetzgebungsperiode {gp}" if gp else None]
    nr = [*(f"Regierungsvorlage {x} d.B." for x in split("Regierungsvorlage")),
          *(f"Ausschussbericht {x} d.B." for x in split("AusschussberichtNationalrat")),
          f"Sitzung {m['NummerNationalrat']}" if m.get("NummerNationalrat") else None,
          f"Beschluss {_german(m['DatumNationalrat'])}" if m.get("DatumNationalrat") else None]
    br = [*(f"Änderung im Plenum des Nationalrates {x}" for x in split("Aenderung")),
          *(f"Ausschussbericht {x}" for x in split("AusschussberichtBundesrat")),
          f"Sitzung {m['NummerBundesrat']}" if m.get("NummerBundesrat") else None,
          f"Beschluss {_german(m['DatumBundesrat'])}" if m.get("DatumBundesrat") else None]
    lines = [" · ".join(x for x in first if x)]
    if any(nr):
        lines.append("Nationalrat: " + " · ".join(x for x in nr if x))
    if any(br):
        lines.append("Bundesrat: " + " · ".join(x for x in br if x))
    last = [f"Dokumentnummer {hit.doc_id}"]
    if hit.web_url and "/eli/" in hit.web_url:
        last.append("ELI " + re.sub(r"^https?://ogd\.ris\.bka\.gv\.at", "https://www.ris.bka.gv.at", hit.web_url))
    lines.append(" · ".join(last))
    return [Block("meta", x) for x in lines if x]


def history_label(out: Outcome) -> str:
    """How a search is listed under 'Zuletzt gesucht': the resolved result, not the typed text –
    '§ 35 GmbHG (GmbH-Gesetz)' for '35 gmbhg'. Text before ' (' stays '<§> <Abkürzung>' (context)."""
    q = out.query
    if q.kind is Kind.NORM and out.law:
        sym = "Art" if q.section_type == "Artikel" else "§"
        h = out.open_hit
        sec = (h.section if h and h.section else f"{sym} {q.section}").strip()
        abbr = out.law.abbr or (h.abbr if h else None) or q.law or ""
        title = (out.law.title or "").strip()
        return f"{sec} {abbr}" + (f" ({title})" if title and title.lower() != abbr.lower() else "")
    if q.kind is Kind.LAW and out.law:
        return f"{out.law.abbr} ({out.law.title})" if out.law.abbr and out.law.title else out.law.label
    if out.open_hit is not None:
        h = out.open_hit
        if h.kind is Kind.DECISION and h.gz:
            return h.gz + (f" ({h.date})" if h.date else "")
        if h.kind is Kind.BGBL and (h.meta or {}).get("Bgblnummer"):
            t = short_title((h.meta or {}).get("titel") or "")
            return h.meta["Bgblnummer"] + (f" ({t})" if t else "")
        return h.title or q.label()
    return q.label()
