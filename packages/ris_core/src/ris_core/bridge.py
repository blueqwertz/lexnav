"""Line-delimited JSON-RPC between a UI process and ris_core (``python -m ris_core.bridge``).

Protocol (version ``PROTOCOL``), one JSON object per line, UTF-8:

* request       ``{"id": "7", "op": "search", "data": {...}}``  (client → bridge)
* result        ``{"id": "7", "result": ...}``                    (bridge → client, final)
* error         ``{"id": "7", "error": "message", "error_type": "RisError"}``   (final)
* notification  ``{"id": "7", "event": ...}``  progress/streaming for request 7, 0…n times
                before its result
* cancel        ``{"cancel": "7"}``  (client → bridge) – the request ends without a result

Every request runs as its own task, so slow network calls never block others. Ops are listed
in ``Bridge.OPS``; ``hello`` returns the protocol version, the op list and the settings the UI
needs at start.

**Text offsets** (highlight ``start``/``end``, search match positions) are counted per block
text in the unit the client chose with ``hello {"units": …}``: ``"utf16"`` (default) or ``"codepoint"`` (Unicode code points = Go runes = Python ``str`` indices).
Every other field is plain JSON (strings in UTF-8).

The ``session_*``/``marks_*``/… ops are the higher-level ones the Bubble Tea TUI uses, which
keep the orchestration (reading window, error placeholders, highlight re-anchoring, …) in Python.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import os
import re
import sys
import time
from collections import OrderedDict
from dataclasses import asdict
from urllib.parse import urlencode

from . import history as hist
from . import net
from .net import SourceUnavailable, fresh_source
from . import api, jev, shrinkwrap, userdata
from ._version import __version__ as VERSION
from .models import Block, Document, Hit, Kind, Query
from .query import parse
from .service import LawRef, LawSession, Navigator, Outcome, TocEntry
from .store import Store

PROTOCOL = 1
BATCH = 4            # §§ per extension of the reading stream (as in the Textual app)
DOC_CACHE = 600      # documents kept for marks/references/diff


# ---------------------------------------------------------------------- offsets
def utf16_offset(text: str, offset: int) -> int:
    return len(text[:offset].encode("utf-16-le")) // 2


def python_offset(text: str, offset: int) -> int:
    return len(text.encode("utf-16-le")[:offset * 2].decode("utf-16-le", errors="ignore"))


# ---------------------------------------------------------------------- badges
KIND_LABEL = {
    Kind.NORM: "Gesetz", Kind.LAW: "Gesetz", Kind.DECISION: "Entsch.", Kind.BGBL: "BGBl",
    Kind.REGV: "RV", Kind.FINDOK: "Findok", Kind.SEARCH: "Volltext", Kind.EU: "EU",
}


def badge_for_hit(hit: Hit) -> str:
    if hit.kind is Kind.EU:
        return hit.meta.get("badge") or "EU"
    if hit.kind is Kind.DECISION and hit.doc_type == "Rechtssatz":
        return "RS"
    if hit.kind is Kind.FINDOK:
        if hit.court_app == "Bfg" or hit.meta.get("register") == "BFG":
            return "BFG"
        return "Richtl." if hit.gesetzesnummer else "Findok"
    if hit.meta.get("badge"):
        return hit.meta["badge"]
    return KIND_LABEL.get(hit.kind, "Dok")


def badge_for_query(q: Query) -> str:
    if q.kind is Kind.EU:
        return q.badge or "EU"
    if q.kind is Kind.FINDOK and q.court == "BFG":
        return "BFG"
    if q.kind is Kind.DECISION and q.rs:
        return "RS"
    return KIND_LABEL.get(q.kind, "Dok")


# ---------------------------------------------------------------------- (de)serialisation
def _plain(v):
    """asdict() that also turns enums/sets into JSON values."""
    if dataclasses.is_dataclass(v) and not isinstance(v, type):
        return {f.name: _plain(getattr(v, f.name)) for f in dataclasses.fields(v)}
    if isinstance(v, Kind):
        return v.value
    if isinstance(v, dict):
        return {str(k): _plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple, set)):
        return [_plain(x) for x in v]
    return v


def ser_query(q: Query) -> dict:
    return dict(_plain(q), label=q.label(), badge_label=badge_for_query(q))


def ser_hit(h: Hit | None) -> dict | None:
    if h is None:
        return None
    return dict(_plain(h), badge_label=badge_for_hit(h))


def ser_law(law: LawRef | None) -> dict | None:
    if law is None:
        return None
    return dict(_plain(law), label=law.label, source=law.source)


def ser_outcome(out: Outcome) -> dict:
    q = out.query
    note = f"{q.label()} · {q.note}" if q.note else q.label()
    return dict(query=ser_query(q), label=q.label(), note=note, ok=out.ok, message=out.message,
                open_hit=ser_hit(out.open_hit), law=ser_law(out.law),
                laws=[ser_law(x) for x in out.laws], hits=[ser_hit(h) for h in out.hits])


def query_from(d: dict) -> Query:
    names = {f.name for f in dataclasses.fields(Query)}
    return Query(**{k: v for k, v in d.items() if k in names and k != "kind"}, kind=Kind(d["kind"]))


def hit_from(d: dict) -> Hit:
    names = {f.name for f in dataclasses.fields(Hit)}
    data = {k: v for k, v in d.items() if k in names}
    meta = dict(data.get("meta") or {})
    if isinstance(meta.get("jev_query"), dict):
        meta["jev_query"] = query_from(meta["jev_query"])
    data["meta"] = meta
    data["kind"] = Kind(d.get("kind") or "decision")
    return Hit(**data)


def law_from(d: dict) -> LawRef:
    return LawRef(d["gesetzesnummer"], d.get("abbr"), d.get("title"), d.get("typ"))


def hit_info(h: Hit) -> str:
    """Everything needed to reopen a single document later (Griffband, Markierungen).
    Same format as the Textual app, so stored items keep working."""
    meta = {k: v for k, v in h.meta.items() if k in ("findok", "register", "celex", "badge", "eu_type")}
    return json.dumps({"xml_url": h.xml_url, "court_app": h.court_app, "kind": h.kind.value,
                       "title": h.title, "subtitle": h.subtitle, "web_url": h.web_url, "gz": h.gz,
                       "date": h.date, "doc_type": h.doc_type, "meta": meta}, ensure_ascii=False)


def hit_from_info(doc_id: str, info: str, label: str = "") -> Hit:
    d = json.loads(info or "{}")
    try:
        kind = Kind(d.get("kind", "decision"))
    except ValueError:
        kind = Kind.DECISION
    return Hit(doc_id, kind, d.get("title") or label, d.get("subtitle") or "",
               xml_url=d.get("xml_url"), web_url=d.get("web_url"), court_app=d.get("court_app"),
               gz=d.get("gz"), date=d.get("date"), doc_type=d.get("doc_type"), meta=d.get("meta") or {})


def web_url(doc: Document) -> str:
    hit = doc.hit
    url = (hit.web_url or hit.html_url) if hit else None
    return url or "https://www.ris.bka.gv.at/Dokument.wxe?" + urlencode({"Dokumentnummer": doc.doc_id})


def session_key(law: LawRef) -> str:
    return law.gesetzesnummer


class Bridge:
    OPS = (
        # protocol / TUI
        "search", "choose_norm", "summary", "library", "hello", "ping", "parse", "history", "settings", "set_setting", "run_query", "choose_law",
        "open_law_name", "references", "open_doc", "session_open", "session_docs", "session_toc",
        "session_headings", "session_prefetch", "session_find", "session_search",
        "doc_search", "marks_add", "marks_remove", "highlights_all", "highlight_open", "projects",
        "project_add_current", "item_open", "item_move", "item_copy", "context", "remember_law",
        "record_position",
        # BGBl / Fassungen / Judikatur / Watchlist
        "norm_info", "norm_history", "norm_version", "norm_diff", "law_at", "judikatur",
        "watch_add", "watch_remove", "watch_toggle", "watch_list", "watch_check", "watch_seen", "citation",
        # outages / load (4.1, 4.3), export/import (4.5)
        "sources", "data_export", "data_import",
        # start page: newest documents per source
        "recent",
    )

    def __init__(self, nav: Navigator | None = None, store: Store | None = None):
        if nav is None:
            nav = Navigator(store)
        self.nav = nav
        self.store = nav.store
        self.units = "utf16"
        self.document_status = False
        self.sessions: dict[str, LawSession] = {}
        self.docs: OrderedDict[str, Document] = OrderedDict()
        self.doc_errors: set[tuple[str, str]] = set()
        self.side_left: dict[str, Document] = {}  # side-by-side: right doc id → old side

    # ------------------------------------------------------------------ offsets in/out
    def off_out(self, text: str, off: int) -> int:
        return off if self.units == "codepoint" else utf16_offset(text, off)

    def off_in(self, text: str, off: int) -> int:
        return off if self.units == "codepoint" else python_offset(text, off)

    # ------------------------------------------------------------------ documents
    def remember_doc(self, doc: Document) -> None:
        self.docs[doc.doc_id] = doc
        self.docs.move_to_end(doc.doc_id)
        while len(self.docs) > DOC_CACHE:
            self.docs.popitem(last=False)

    def doc(self, doc_id: str) -> Document:
        d = self.docs.get(doc_id)
        if d is None:
            raise KeyError(f"Dokument {doc_id} nicht geladen")
        return d

    def marks(self, doc: Document) -> list[dict]:
        """Stored highlights of `doc`, re-anchored by their text after an amendment."""
        hit = doc.hit
        gnr = hit.gesetzesnummer if hit else None
        section = hit.section if hit else None
        out = []
        for m in self.store.highlights_for(doc.doc_id, gnr, section):
            if (m.doc_id == doc.doc_id and 0 <= m.block < len(doc.blocks)
                    and doc.blocks[m.block].text[m.start:m.end] == m.text):
                block, start = m.block, m.start
            else:
                found = next(((i, b.text.find(m.text)) for i, b in enumerate(doc.blocks)
                              if m.text and m.text in b.text), None)
                if found is None:
                    continue
                block, start = found
            text = doc.blocks[block].text
            out.append(dict(id=m.id, block=block, color=m.color, text=m.text, note=m.note,
                            start=self.off_out(text, start),
                            end=self.off_out(text, start + len(m.text))))
        return out

    def ser_doc(self, doc: Document, session: LawSession | None = None) -> dict:
        self.remember_doc(doc)
        hit = doc.hit
        reference = doc.title
        if hit and hit.kind is Kind.DECISION and hit.date:
            reference += f", {hit.date}"
        result = dict(doc_id=doc.doc_id, kind=doc.kind.value, title=doc.title, heading=doc.heading,
                    blocks=[_plain(b) for b in doc.blocks], meta=[list(x) for x in doc.meta],
                    hit=ser_hit(hit), source=web_url(doc), reference=reference,
                    highlights=self.marks(doc), changed=hist.changed_of(doc), citation=hist.citation(doc),
                    pdf_url=doc.pdf_url)
        if self.document_status:
            result["fetched_at"] = self.nav.document_fetched_at(doc, session)
        if self.nav.can_summarize(hit):
            result["summary_available"] = True
        return result

    # ------------------------------------------------------------------ sessions
    def ser_session(self, s: LawSession) -> dict:
        return dict(key=session_key(s.law), law=ser_law(s.law), complete=s.complete,
                    info=_plain(s.info),
                    entries=[dict(doc_id=e.doc_id, section=e.section, section_num=e.section_num,
                                  heading=e.heading, depth=e.depth, label=e.label)
                             for e in s.entries])

    def session(self, key: str) -> LawSession:
        s = self.sessions.get(key)
        if s is None:
            raise KeyError(f"Sitzung {key} nicht offen")
        return s

    def error_doc(self, s: LawSession, i: int, err: Exception, new_errors: list[str]) -> Document:
        """A failing § becomes a placeholder in the stream (paging moves past it instead of
        retrying forever); the reason is in the text, the UI toasts only new errors."""
        e = s.entries[i]
        msg = str(err) if isinstance(err, SourceUnavailable) else f"{err.__class__.__name__}: {err}"
        key = (s.law.gesetzesnummer, e.doc_id)
        same = (s.law.gesetzesnummer, msg)
        if key not in self.doc_errors and same not in self.doc_errors:
            new_errors.append(f"{e.section}: {msg}")
        self.doc_errors.update({key, same})
        hit = Hit(e.doc_id, Kind.NORM, s.law.title or "", e.section, xml_url=e.xml_url,
                  gesetzesnummer=s.law.gesetzesnummer, abbr=s.law.abbr, section=e.section,
                  section_num=e.section_num)
        return Document(e.doc_id, Kind.NORM, f"{e.section} {s.law.label}",
                        [Block("ptitle", e.section),
                         Block("note", f"Diese Bestimmung konnte nicht geladen werden ({msg}). "
                                       "o öffnet sie im Browser.")], hit)

    async def law_docs(self, s: LawSession, idxs) -> dict:
        idxs = [i for i in idxs if 0 <= i < len(s.entries)]
        res = await asyncio.gather(*[self.nav.law_document(s, i) for i in idxs], return_exceptions=True)
        new_errors: list[str] = []
        docs = []
        for i, d in zip(idxs, res):
            if isinstance(d, asyncio.CancelledError):
                raise d
            if isinstance(d, Exception):
                d = self.error_doc(s, i, d, new_errors)
            docs.append(dict(index=i, doc=self.ser_doc(d, s)))
        return dict(docs=docs, errors=new_errors)

    async def session_open(self, law: LawRef, focus: Hit | None = None, focus_doc: str | None = None,
                           resume: bool = False, fassung: str | None = None,
                           focus_section: str | None = None) -> dict:
        if fassung:
            s = await hist.law_at(self.nav, law, fassung)
        else:
            s = await self.nav.open_law(law, focus)
        if not s.entries:
            return dict(empty=True, message=f"{law.label}: keine geltenden Bestimmungen "
                                            "(aufgehoben?) – bitte anderes Gesetz wählen")
        idx = 0
        if focus is not None:
            idx = s.index_of(focus.doc_id) or 0
        elif focus_doc is not None:
            idx = s.index_of(focus_doc) or 0
        elif resume and (doc_id := self.store.setting(f"pos:{law.gesetzesnummer}")):
            idx = s.index_of(doc_id) or 0
        if focus_section:
            idx = next((i for i, e in enumerate(s.entries) if e.section == focus_section), idx)
        key = session_key(s.law)
        if fassung:
            key = f"{key}@{fassung}"
            s.info["fassung"] = fassung
        self.sessions[key] = s
        window = await self.law_docs(s, range(max(0, idx - 1), min(len(s.entries), idx + BATCH)))
        anchor = focus.meta.get("anchor") if focus is not None else None
        return dict(session=dict(self.ser_session(s), key=key), index=idx, anchor=anchor, **window)

    # ------------------------------------------------------------------ helpers for ops
    async def open_hit_tui(self, hit: Hit) -> dict:
        hit = await self.nav.promote(hit)
        if hit.gesetzesnummer and hit.kind is not Kind.DECISION:
            law = LawRef(hit.gesetzesnummer, hit.abbr, hit.title)
            return dict(kind="law", **await self.session_open(law, focus=hit))
        doc = await self.nav.document(hit)
        self.store.set_setting(f"doc:{doc.doc_id}", hit_info(hit))
        return dict(kind="doc", doc=self.ser_doc(doc), summary=self.nav.can_summarize(hit))

    def library(self) -> dict:
        projects = [dict(row) for row in self.store.projects()]
        if not projects:
            self.store.project_create("Allgemein")
            projects = [dict(row) for row in self.store.projects()]
        active = self.store.setting("project")
        pid = next((p["id"] for p in projects if str(p["id"]) == active), projects[0]["id"])
        for p in projects:
            p["count"] = len(self.store.project_items(p["id"]))
        return dict(projects=projects, active=pid,
                    items=[asdict(item) for item in self.store.project_items(pid)],
                    history=[dict(row) for row in self.store.history(20)])

    def law_labels(self, gnrs) -> dict[str, str]:
        out: dict[str, str] = {}
        for g in gnrs:
            if g and g not in out:
                m = self.store.toc_meta(g)
                lab = m["abbr"] if m else None
                if not lab:
                    r = self.store.db.execute("SELECT label FROM project_items WHERE ref=? LIMIT 1",
                                              (g,)).fetchone()
                    lab = r["label"] if r else None
                if not lab and ":" in g:
                    lab = g.split(":", 1)[1].split(":")[0]
                out[g] = lab or ""
        return out

    def _match(self, i: int, e: TocEntry, kind: str, block: int, text: str, a: int, b: int,
               doc_id: str | None = None, kind_label: str | None = None) -> dict:
        excerpt, hs, he = excerpt_of(text, a, b)
        if kind_label is None:
            kind_label = {"heading": "Überschrift", "text": "Text"}.get(kind) or section_label(e.section)
        return dict(entry=asdict(e), index=i, doc_id=doc_id or e.doc_id, kind=kind, label=e.label,
                    kind_label=kind_label,
                    block=block, start=self.off_out(text, a) if block >= 0 else 0,
                    end=self.off_out(text, b) if block >= 0 else 0, excerpt=excerpt,
                    excerpt_start=self.off_out(excerpt, hs), excerpt_end=self.off_out(excerpt, he))

    async def search_law(self, s: LawSession, start: str | None, text: str, emit,
                         limit: int = 250) -> dict:
        """Search the open law from the reading position on, results in groups. Loads every
        § that is not cached yet: first the § / Artikel / Anlage designations and TOC headings,
        then headings and text of every document; each match has a kind
        ('section' | 'heading' | 'text')."""
        if not s.complete and not s.info.get("fassung"):
            await self.nav.load_toc(s)
        pattern = search_pattern(text)
        first = (s.index_of(start) if start else 0) or 0
        order = list(range(first, len(s.entries))) + list(range(first))
        total = failures = 0
        seen_section: set[int] = set()
        seen_heading: set[tuple[int, str]] = set()
        pos = {i: n for n, i in enumerate(order)}
        toc: list[dict] = []
        for i in sorted(find_designations(s.entries, text), key=lambda i: pos[i]):
            e = s.entries[i]
            seen_section.add(i)
            toc.append(self._match(i, e, "section", -1, e.label, 0, len(e.section)))
        for i in order:
            e = s.entries[i]
            if section_label(e.section) == "Gliederung" and (m := pattern.search(e.section)):
                # Findok '2.2 Liebhaberei', RV 'Erläuterungen', EU 'Titel', Kapitel …
                seen_heading.add((i, e.section))
                toc.append(self._match(i, e, "heading", -1, e.label, m.start(), m.end(),
                                       kind_label="Gliederung"))
                continue
            if e.heading and (m := pattern.search(e.heading)):
                seen_heading.add((i, e.heading))
                lab = e.label
                off = len(lab) - len(e.heading)
                toc.append(self._match(i, e, "heading", -1, lab, off + m.start(), off + m.end()))
        toc = toc[:limit]
        total = len(toc)
        if toc:
            emit(toc)
        if total >= limit:
            return dict(checked=0, total=len(order), failures=0, limited=True, complete=s.complete,
                        matches=total)
        for offset in range(0, len(order), 8):
            batch = order[offset:offset + 8]
            documents = await asyncio.gather(*(self.nav.law_document(s, i) for i in batch),
                                             return_exceptions=True)
            matches = []
            for i, doc in zip(batch, documents):
                if isinstance(doc, asyncio.CancelledError):
                    raise doc
                if isinstance(doc, Exception):
                    failures += 1
                    continue
                # not remember_doc: a search over a whole law (ABGB: 1380 §§) would evict the
                # documents on screen from the cache (references/marks/history then fail);
                # a hit that is opened is loaded (and remembered) by session_docs
                e = s.entries[i]
                for kind, label, block, a, b in block_hits(doc, pattern, text, i in seen_section,
                                                           {h for (j, h) in seen_heading if j == i}):
                    matches.append(self._match(i, e, kind, block, doc.blocks[block].text, a, b,
                                               doc.doc_id, label))
                if total + len(matches) >= limit:
                    matches = matches[:limit - total]
                    emit(matches)
                    return dict(checked=offset + len(batch), total=len(order), failures=failures,
                                limited=True, complete=s.complete, matches=total + len(matches))
            total += len(matches)
            if matches:
                emit(matches)
            emit({"progress": offset + len(batch), "total": len(order)})
        return dict(checked=len(order), total=len(order), failures=failures,
                    limited=False, complete=s.complete, matches=total)

    def search_doc(self, doc: Document, text: str, limit: int = 500) -> list[dict]:
        """Strg+F in a single document (decision, Rechtssatz, BGBl, BFG, EuGH, …): designations
        (Rz/Rn/§/Art. at the start of a line or paragraph), headings, text. index = -1; the
        'section' column is the heading the hit is under."""
        pattern = search_pattern(text)
        out = []
        under = outline_of(doc)
        for kind, label, block, a, b in block_hits(doc, pattern, text, False, set()):
            e = TocEntry(doc.doc_id, under[block], None)
            out.append(self._match(-1, e, kind, block, doc.blocks[block].text, a, b, doc.doc_id, label))
            if len(out) >= limit:
                break
        return out

    # ------------------------------------------------------------------ dispatch
    async def dispatch(self, op: str, data: dict, emit):
        fn = getattr(self, "op_" + op, None)
        if fn is None or op not in self.OPS:
            raise ValueError(f"Unbekannter Befehl: {op}")
        return await fn(data, emit)

    # ---- protocol
    async def op_hello(self, data, emit):
        units = data.get("units") or "utf16"
        if units not in ("utf16", "codepoint"):
            raise ValueError(f"unbekannte Einheit: {units}")
        self.units = units
        self.document_status = data.get("document_status") is True
        llm = self.nav.llm
        st = self.store
        return dict(protocol=PROTOCOL, version=VERSION, units=units, ops=list(self.OPS),
                    ai=dict(available=bool(llm.available), name=getattr(llm, "name", None),
                            error=getattr(llm, "error", None)),
                    settings={k: st.setting(k) for k in
                              ("theme", "ris_width", "project", "start_search", "compare_layout", "split")},
                    db=str(getattr(st, "path", "")))

    async def op_sources(self, data, emit):
        """Sources that failed recently (UI: "Findok derzeit nicht erreichbar") + load counters."""
        return dict(down=net.down_sources(), sources=net.status(),
                    cache=dict(self.store.cache_stats))

    async def op_recent(self, data, emit):
        """Start page "Neu": newest decisions / BGBl of one source, date descending."""
        source = str(data.get("source") or "")
        if source not in api.RECENT:
            raise ValueError(f"unbekannte Quelle: {source}")
        page = int(data.get("page") or 1)
        size = int(data.get("size") or 20)
        if page < 1 or page > 50 or size not in api.PAGE_SIZES:
            raise ValueError("ungültige Seite")
        total, rows = await self.nav.ris.recent(source, page, size)
        return dict(source=source, page=page, size=size, total=total, more=page * size < total,
                    items=[dict(row, hit=ser_hit(hit)) for hit, row in rows])

    async def op_data_export(self, data, emit):
        return userdata.export(self.store, VERSION)

    async def op_data_import(self, data, emit):
        added = userdata.import_(self.store, data.get("data"))
        return dict(added=added, library=self.library(), watchlist=hist.watch_list(self.store))

    async def op_ping(self, data, emit):
        return dict(pong=True, t=time.time())

    async def op_settings(self, data, emit):
        return {k: self.store.setting(k) for k in data.get("keys", [])}

    async def op_set_setting(self, data, emit):
        self.store.set_setting(data["key"], str(data["value"]))
        if data["key"] == jev.KEY_SETTING:
            await self.nav.reset_ai()
        return True

    async def op_parse(self, data, emit):
        return dict(queries=[ser_query(q) for q in parse(data.get("text") or "")])

    async def op_history(self, data, emit):
        """Recent searches, newest first; one entry per result ('35 gmbhg' and '35 GmbHG' are one)."""
        limit = data.get("limit", 30)
        out, seen = [], set()
        for r in self.store.history(limit * 2):
            key = (r["label"] or r["query"]).strip().lower()
            if key in seen:
                continue
            seen.add(key)
            out.append(dict(query=r["query"], label=r["label"] or ""))
        return out[:limit]

    async def op_context(self, data, emit):
        """Search context from the stored history (recent laws); the UI adds what is open."""
        recent: list[str] = []
        for r in self.store.history(20):
            lab = (r["label"] or "").split(" (")[0]
            m = lab.rsplit(" ", 1)
            if lab.startswith(("§", "Art")) and len(m) == 2 and m[1] not in recent:
                recent.append(m[1])
        return dict(zuletzt_gesetze=recent[:8])

    # ---- search (`ai`, result = outcome + label)
    async def op_search(self, data, emit):
        ctx = data.get("context") or None
        if ctx is not None and "zuletzt_gesetze" not in ctx:
            ctx = dict(ctx, **await self.op_context({}, emit))
        out = await self.nav.search(data["text"], use_ai=data.get("ai", True), context=ctx)
        return ser_outcome(out)

    async def op_run_query(self, data, emit):
        return ser_outcome(await self.nav.run(query_from(data["query"])))

    async def op_choose_norm(self, data, emit):
        query = Query(**{k: v for k, v in data["query"].items()
                         if k in {f.name for f in dataclasses.fields(Query)} and k != "kind"},
                      kind=Kind.NORM)
        return ser_outcome(await self.nav.norm_in_law(query, law_from(data["law"])))

    async def op_choose_law(self, data, emit):
        """A law picked from an ambiguous list: norm query → the norm in that law."""
        q = query_from(data["query"])
        law = law_from(data["law"])
        if q.kind is Kind.NORM:
            return ser_outcome(await self.nav.run_norm_in(q, law))
        return ser_outcome(Outcome(q, law=law))

    async def op_remember_law(self, data, emit):
        q = query_from(data["query"])
        law = law_from(data["law"])
        self.store.law_put("".join(ch for ch in (q.law or "").lower() if ch.isalnum()),
                           law.gesetzesnummer, law.abbr, law.title, law.typ)
        return True

    async def op_open_law_name(self, data, emit):
        return ser_outcome(await self.nav.open_law_name(data["name"]))

    async def op_references(self, data, emit):
        s = self.sessions.get(data.get("key") or "")
        doc = self.docs.get(data.get("doc_id") or "")
        law = s.law if s else None
        hits = await self.nav.references(law, doc)
        if doc is not None and doc.kind is Kind.NORM and (law is None or law.source == "ris"):
            hits = hist.change_hits(doc) + hits
        return [ser_hit(h) for h in hits]

    # ---- opening (TUI)
    async def op_open_doc(self, data, emit):
        hit = hit_from(data["hit"])
        if data.get("refresh") is True:
            with fresh_source():
                doc = await self.nav.document(hit)
            return dict(kind="doc", doc=self.ser_doc(doc), summary=self.nav.can_summarize(hit))
        return await self.open_hit_tui(hit)

    async def op_session_open(self, data, emit):
        law = law_from(data["law"])
        focus = hit_from(data["focus"]) if data.get("focus") else None
        return await self.session_open(law, focus=focus, focus_doc=data.get("focus_doc"),
                                       resume=bool(data.get("resume")), fassung=data.get("fassung"))

    async def op_session_docs(self, data, emit):
        session = self.session(data["key"])
        indices = data["indices"]
        if data.get("refresh") is True:
            if len(indices) != 1 or not 0 <= indices[0] < len(session.entries):
                raise ValueError("Zum Neuladen genau einen Abschnitt auswählen.")
            index = indices[0]
            with fresh_source():
                doc = await self.nav.law_document(session, index)
            return dict(docs=[dict(index=index, doc=self.ser_doc(doc, session))], errors=[])
        return await self.law_docs(session, indices)

    async def op_session_toc(self, data, emit):
        s = self.session(data["key"])
        if not s.complete and not s.info.get("fassung"):
            await self.nav.load_toc(s)
        return self.ser_session(s) | dict(key=data["key"])

    async def op_session_headings(self, data, emit):
        """Fill missing § headings near `around` first (≤ 400, cached forever)."""
        s = self.session(data["key"])
        start = int(data.get("around") or 0)
        missing = [i for i, e in enumerate(s.entries) if e.heading is None]
        missing.sort(key=lambda i: abs(i - start))
        missing = missing[:int(data.get("limit", 400))]
        for n in range(0, len(missing), 8):
            batch = missing[n:n + 8]
            await asyncio.gather(*[self.nav.law_document(s, i) for i in batch], return_exceptions=True)
            emit(dict(headings=[dict(index=i, heading=s.entries[i].heading, label=s.entries[i].label)
                                for i in batch if s.entries[i].heading]))
        return dict(done=True)

    async def op_session_prefetch(self, data, emit):
        await self.nav.prefetch(self.session(data["key"]), int(data["index"]), radius=int(data.get("radius", 8)))
        return True

    async def op_session_find(self, data, emit):
        """Strg+G: '1295', '§ 5a', '§ 25 a', 'Art. 7' or words of a heading."""
        s = self.session(data["key"])
        if not s.complete and not s.info.get("fassung"):
            await self.nav.load_toc(s)
        return [dict(index=i, doc_id=s.entries[i].doc_id, label=s.entries[i].label)
                for i in find_sections(s.entries, data.get("text") or "")[:100]]

    async def op_session_search(self, data, emit):
        return await self.search_law(self.session(data["key"]), data.get("start"), data["text"], emit)

    async def op_doc_search(self, data, emit):
        doc = self.doc(data["doc_id"])
        ms = self.search_doc(doc, data["text"])
        left = self.side_left.get(doc.doc_id)
        if left is not None:  # side-by-side comparison: the old version (left) too
            for m in ms:
                m["side"] = "new"
            old = self.search_doc(left, data["text"])
            for m in old:
                m["side"], m["doc_id"] = "old", doc.doc_id
            ms = sorted(ms + old, key=lambda m: (m["block"], m["side"] != "old", m["start"]))[:500]
        if ms:
            emit(ms)
        return dict(checked=1, total=1, failures=0, limited=len(ms) >= 500, complete=True, matches=len(ms))

    async def op_record_position(self, data, emit):
        self.store.set_setting(f"pos:{data['law']}", data["doc_id"])
        return True

    async def op_summary(self, data, emit):
        info = await self.nav.summary(hit_from(data["hit"]))
        sections = [dict(title=label, text="\n".join(map(str, value)) if isinstance(value, list) else str(value),
                         items=[str(v) for v in value] if isinstance(value, list) else None)
                    for label, value in info.sections]
        return dict(available=info.available, sections=sections, message=info.message)

    # ---- highlights (TUI)
    async def op_marks_add(self, data, emit):
        doc = self.doc(data["doc_id"])
        hit = doc.hit
        spans = []
        for sp in data["spans"]:
            text = doc.blocks[sp["block"]].text
            a, b = self.off_in(text, sp["start"]), self.off_in(text, sp["end"])
            while a < b and text[a].isspace():
                a += 1
            while b > a and text[b - 1].isspace():
                b -= 1
            if a < b:
                spans.append((sp["block"], a, b, text[a:b]))
        ids = self.store.highlights_add(doc.doc_id, hit.gesetzesnummer if hit else None,
                                        hit.section if hit else None, int(data["color"]), spans) if spans else []
        return dict(ids=ids, highlights=self.marks(doc))

    async def op_marks_remove(self, data, emit):
        self.store.highlights_delete([int(i) for i in data["ids"]])
        doc = self.docs.get(data.get("doc_id") or "")
        return dict(highlights=self.marks(doc) if doc else [])

    async def op_highlights_all(self, data, emit):
        rows = self.store.highlights_all()
        labels = self.law_labels(r["gesetzesnummer"] for r in rows)
        out = []
        for r in rows:
            where = r["section"] or ""
            if r["gesetzesnummer"]:
                where += " " + labels.get(r["gesetzesnummer"], "")
            out.append(dict(id=r["id"], doc_id=r["doc_id"], gesetzesnummer=r["gesetzesnummer"],
                            section=r["section"], color=r["color"], text=r["text"], note=r["note"],
                            where=where.strip() or r["doc_id"]))
        return out

    async def op_highlight_open(self, data, emit):
        r = self.store.db.execute("SELECT * FROM highlights WHERE id=?", (int(data["id"]),)).fetchone()
        if r is None:
            raise KeyError("Markierung nicht gefunden")
        if r["gesetzesnummer"]:
            m = self.store.toc_meta(r["gesetzesnummer"])
            law = LawRef(r["gesetzesnummer"], m["abbr"] if m else None, m["title"] if m else None)
            s = self.nav.cached_session(law)
            idx = s.index_of(r["doc_id"]) if s else None
            if s and idx is not None:
                e = s.entries[idx]
                focus = Hit(e.doc_id, Kind.NORM, law.title or "", e.section, xml_url=e.xml_url,
                            gesetzesnummer=law.gesetzesnummer, abbr=law.abbr, section=e.section,
                            section_num=e.section_num)
                return dict(kind="law", **await self.session_open(law, focus=focus))
            return dict(kind="law", **await self.session_open(law, focus_doc=r["doc_id"]))
        if info := self.store.setting(f"doc:{r['doc_id']}"):
            return await self.open_hit_tui(hit_from_info(r["doc_id"], info))
        return dict(kind="none", message="Dokument über Quick Search öffnen (Markierung bleibt erhalten)")

    # ---- projects (TUI)
    async def op_library(self, data, emit):
        return self.library()

    async def op_projects(self, data, emit):
        op = data.get("op")
        if op == "new":
            self.store.set_setting("project", str(self.store.project_create(data["name"])))
        elif op == "open":
            self.store.set_setting("project", str(int(data["id"])))
        elif op == "delete":
            pid = int(data["id"])
            self.store.project_delete(pid)
            if self.store.setting("project") == str(pid):
                self.store.set_setting("project", str(self.store.project_create("Allgemein")))
        elif op == "remove_item":
            self.store.project_remove(int(data["id"]))
        return self.library()

    async def op_project_add_current(self, data, emit):
        lib = self.library()
        pid = lib["active"]
        if data.get("key"):
            law = self.session(data["key"]).law
            self.store.project_add(pid, "law", law.gesetzesnummer, law.label, law.title)
            label, ref = law.label, law.gesetzesnummer
        else:
            h = self.doc(data["doc_id"]).hit
            if h is None:
                raise ValueError("Dokument ohne Fundstelle")
            label = (h.gz or h.abbr or h.title)[:12]
            ref = h.doc_id
            self.store.project_add(pid, "doc", h.doc_id, label, hit_info(h))
        return dict(self.library(), added=label, ref=ref)

    async def op_item_open(self, data, emit):
        r = self.store.db.execute("SELECT * FROM project_items WHERE id=?", (int(data["id"]),)).fetchone()
        if r is None:
            raise KeyError("Register nicht gefunden")
        if r["kind"] == "law":
            return dict(kind="law", **await self.session_open(LawRef(r["ref"], r["label"], r["title"]),
                                                              resume=True))
        return await self.open_hit_tui(hit_from_info(r["ref"], r["title"] or "{}", r["label"]))

    async def op_item_move(self, data, emit):
        self.store.project_move(int(data["id"]), int(data["delta"]))
        return self.library()

    async def op_item_copy(self, data, emit):
        """Griffband → another project (desktop context menu): copy the register, with
        move=true also remove it here. The active project stays."""
        r = self.store.db.execute("SELECT * FROM project_items WHERE id=?", (int(data["id"]),)).fetchone()
        if r is None:
            raise KeyError("Register nicht gefunden")
        pid = int(data["project"])
        if not self.store.db.execute("SELECT 1 FROM projects WHERE id=?", (pid,)).fetchone():
            raise KeyError("Projekt nicht gefunden")
        self.store.project_add(pid, r["kind"], r["ref"], r["label"], r["title"])
        if data.get("move") and pid != r["project_id"]:
            self.store.project_remove(r["id"])
        return dict(self.library(), added=r["label"], ref=r["ref"])

    # ---- BGBl, Fassungen, Judikatur, Watchlist
    async def op_norm_info(self, data, emit):
        return hist.norm_info(self.doc(data["doc_id"]))

    async def op_norm_history(self, data, emit):
        versions = await hist.norm_history(self.nav, self.doc(data["doc_id"]), refresh=bool(data.get("refresh")))
        return hist.versions_json(versions)

    async def op_norm_version(self, data, emit):
        hit = hit_from(data["hit"])
        if data.get("refresh") is True:
            with fresh_source():
                return self.ser_doc(await hist.version_document(self.nav, hit))
        return self.ser_doc(await hist.version_document(self.nav, hit))

    async def _doc_any(self, doc_id: str) -> Document:
        if doc_id in self.docs:
            return self.docs[doc_id]
        d = await hist.document_by_id(self.nav, doc_id)
        self.remember_doc(d)
        return d

    async def op_norm_diff(self, data, emit):
        """Word diff of two versions (doc ids; loaded if needed) as a readable document +
        marks ({block, start, end, op}) in the client's offset unit."""
        a, b = await asyncio.gather(self._doc_any(data["a"]), self._doc_any(data["b"]))
        d = hist.diff_docs(a, b)
        title = data.get("title") or f"Änderungen {a.title} → {b.title}"
        doc, marks = hist.diff_document(d, title, b.hit)
        out = self.ser_doc(doc)
        for m in marks:
            text = doc.blocks[m["block"]].text
            m["start"], m["end"] = self.off_out(text, m["start"]), self.off_out(text, m["end"])
        out["diff"] = dict(marks=marks, added=d["added"], removed=d["removed"], a=a.doc_id, b=b.doc_id)
        if data.get("side"):
            out["side"] = self.side_out(a, b, title)
        return out

    def side_out(self, a: Document, b: Document, title: str) -> dict:
        """Side-by-side comparison (paragraph-aligned): `doc` is the right side (new version,
        blocks aligned row by row, 'gap' where only the old side has a paragraph), `left` the
        old side's blocks, `marks` {block, start, end, op, side: old|new}. The right document is
        remembered, so Strg+F (`doc_search`) works on it – and searches the left side, too."""
        rdoc, ldoc, marks = hist.side_documents(hist.side_by_side(a, b), title, b.hit)
        out = self.ser_doc(rdoc)
        out["highlights"] = []  # stored highlights belong to the real §, not to the aligned rows
        self.side_left[rdoc.doc_id] = ldoc
        while len(self.side_left) > 50:
            self.side_left.pop(next(iter(self.side_left)))
        for m in marks:
            text = (ldoc if m["side"] == "old" else rdoc).blocks[m["block"]].text
            m["start"], m["end"] = self.off_out(text, m["start"]), self.off_out(text, m["end"])
        return dict(doc=out, left=[_plain(x) for x in ldoc.blocks], marks=marks)

    async def op_law_at(self, data, emit):
        law = law_from(data["law"])
        return await self.session_open(law, fassung=data["date"], focus_section=data.get("section"))

    async def op_judikatur(self, data, emit):
        doc = self.doc(data["doc_id"])
        hits = await hist.judikatur(self.nav, doc, refresh=bool(data.get("refresh")), emit=emit)
        return dict(norm=hist.norm_query(doc), hits=[ser_hit(h) for h in hits])

    async def op_watch_add(self, data, emit):
        if data.get("doc_id"):
            return hist.watch_add_norm(self.store, self.doc(data["doc_id"]))
        s = self.session(data["key"])
        return hist.watch_add_law(self.store, s.law, s)

    async def op_watch_toggle(self, data, emit):
        """W: watch the § under the cursor (or the law with law=true); again → stop."""
        if data.get("law"):
            s = self.session(data["key"])
            wid = hist.watch_find(self.store, "law", s.law.gesetzesnummer, "")
            if wid:
                hist.watch_remove(self.store, wid)
                return dict(watching=False, label=s.law.label, list=hist.watch_list(self.store))
            return hist.watch_add_law(self.store, s.law, s)
        doc = self.doc(data["doc_id"])
        h = doc.hit
        wid = hist.watch_find(self.store, "norm", h.gesetzesnummer if h else "", h.section if h else "")
        if wid:
            hist.watch_remove(self.store, wid)
            return dict(watching=False, label=f"{h.section} {h.abbr or ''}".strip(), list=hist.watch_list(self.store))
        return hist.watch_add_norm(self.store, doc)

    async def op_watch_remove(self, data, emit):
        hist.watch_remove(self.store, int(data["id"]))
        return hist.watch_list(self.store)

    async def op_watch_list(self, data, emit):
        return hist.watch_list(self.store)

    async def op_watch_check(self, data, emit):
        return await hist.watch_check(self.nav, emit=emit, force=bool(data.get("force")))

    async def op_watch_seen(self, data, emit):
        hist.watch_seen(self.store, int(data["id"]))
        return hist.watch_list(self.store)

    async def op_citation(self, data, emit):
        return dict(text=hist.citation(self.doc(data["doc_id"])))


# ---------------------------------------------------------------------- Strg+G
def section_key(value: str) -> str:
    """'§ 25 a' -> '25a', 'Art. 7' -> 'art7', 'Artikel VII' -> 'artvii'."""
    v = re.sub(r"[\s.§]+", "", value.lower())
    return re.sub(r"^(?:artikel|art)(?=[\divxlcdm])", "art", v)


def find_sections(entries: list[TocEntry], text: str) -> list[int]:
    want = section_key(text)
    if not want:
        return []
    exact, prefix, words = [], [], []
    plain = want.removeprefix("art")
    for i, e in enumerate(entries):
        key = section_key(e.section)
        bare = key.removeprefix("art")
        if key == want or (not want.startswith("art") and bare == want):
            exact.append(i)
        elif key.startswith(want) or (not want.startswith("art") and bare.startswith(plain)):
            prefix.append(i)
    if not exact and not prefix:
        needle = text.lower().split()
        for i, e in enumerate(entries):
            hay = e.label.lower()
            if needle and all(w in hay for w in needle):
                words.append(i)
    return exact + prefix + words


# ---------------------------------------------------------------------- Strg+F
def search_pattern(text: str) -> re.Pattern:
    """Case-insensitive; any whitespace run matches any whitespace; '§879' = '§ 879';
    'Art. 7' / 'Art 7' also match 'Artikel 7'."""
    words = text.split()
    parts = []
    for w in words:
        p = re.escape(w).replace("§", r"§\s*")
        p = re.sub(r"^(?i:art)\\?\.?$", r"Art(?:ikel|\.)?", p) if re.fullmatch(r"(?i)art\.?", w) else p
        parts.append(p)
    out = ""
    for n, p in enumerate(parts):
        if n:
            loose = re.fullmatch(r"(?i)(§+|art\.?|artikel|anl\.?|anlage)", words[n - 1])
            out += r"\s*" if loose else r"\s+"
        out += p
    return re.compile(out or "(?!)", re.IGNORECASE)


LEAD = re.compile(r"(?i)^\s*(?:§+\s*\d+\s*[a-z]?\.?|art(?:ikel|\.)?\s*[\divxlc]+\s*[a-z]?\.?|anlage\s*\d+)")
DESIGNATION = re.compile(r"(?i)^\s*(§+|art(?:ikel|\.)?|anl(?:age|\.)?)?\s*\d+\s*[a-z]?\s*$")


def find_designations(entries: list[TocEntry], text: str) -> list[int]:
    """'§ 879', '879a', '§879', 'Art. 7', 'Anlage 2' → entries with that designation (exact
    first; a bare number also finds its lettered §§: '879' → § 879, § 879a)."""
    if not DESIGNATION.match(text):
        return []
    want = section_key(text)
    anl = want.startswith(("anl", "anlage"))
    num = re.sub(r"^(?:art|anlage|anl)", "", want)
    out = []
    for i, e in enumerate(entries):
        key = section_key(e.section)
        bare = re.sub(r"^(?:art|anlage|anl)", "", key)
        if anl and not key.startswith(("anl", "anlage")):
            continue
        if want.startswith("art") and not key.startswith("art"):
            continue
        if key == want or bare == num or (num.isdigit() and re.fullmatch(re.escape(num) + r"[a-z]", bare)):
            out.append(i)
    return out


HEADINGS = ("h1", "h2", "h3", "ptitle")
RE_DESIG_Q = re.compile(r"(?i)^\s*(§+|art(?:ikel|\.)?|anl(?:age|\.)?|rz\.?|rn\.?|randnr\.?|randzahl|randnummer)?"
                        r"\s*(\d+\s*[a-z]?|[ivxlc]+)\s*$")


def section_label(section: str) -> str:
    """Type column of a TOC hit: § · Art. · Anl. · Gliederung."""
    s = section.strip().lower()
    if s.startswith("§"):
        return "§"
    if s.startswith("art"):
        return "Art."
    if s.startswith("anl"):
        return "Anl."
    return "Gliederung"


def block_designations(doc: Document, query: str) -> list[tuple[str, int, int, int]]:
    """Designations the query names inside the blocks: (label, block, start, end).
    'Rz 102' (Findok Randzahl blocks), 'Rn 45' / '45' (EuGH paragraph numbers '45  …'),
    '§ 1' / 'Art. 7' / 'Anlage 2' at the start of a line (BGBl, RV, consolidated EU text)."""
    m = RE_DESIG_Q.match(query)
    if not m:
        return []
    pre = (m.group(1) or "").lower().rstrip(".")
    num = re.sub(r"\s+", "", m.group(2))
    if not num[0].isdigit() and not pre.startswith("art"):
        return []                                   # roman numbers only as 'Artikel IV'
    n = re.escape(num)
    pats: list[tuple[str, re.Pattern, tuple[str, ...]]] = []
    if pre in ("", "rz", "rn", "randnr", "randzahl", "randnummer"):
        pats.append(("Rz", re.compile(rf"(?i)^\s*(?:Rz|Randzahl)\s*{n}(?![\w])"), ("rz",)))
        # EuGH '45  Nach …', VwGH/VfGH '1 Der Revisionswerber …' (number + text paragraph)
        pats.append(("Rn", re.compile(rf"^\s*{n}(?=\s{{2,}}|\t|\s+[A-ZÄÖÜ„\"(])"), ("abs", "li")))
    if pre in ("", "§", "§§"):
        pats.append(("§", re.compile(rf"(?im)^\s*§\s*{n}(?![\w])"), ()))
    if pre.startswith("art"):
        pats.append(("Art.", re.compile(rf"(?im)^\s*(?:Art\.?|Artikel)\s*{n}(?![\w])"), ()))
    if pre.startswith("anl"):
        pats.append(("Anl.", re.compile(rf"(?im)^\s*Anlage\s*{n}(?![\w])"), ()))
    out = []
    for bi, blk in enumerate(doc.blocks):
        for label, pat, styles in pats:
            if styles and blk.style not in styles:
                continue
            for mm in pat.finditer(blk.text):
                a = mm.start() + (len(mm.group()) - len(mm.group().lstrip()))
                out.append((label, bi, a, mm.end()))
    return out


def block_hits(doc: Document, pattern: re.Pattern, query: str, toc_section: bool,
               toc_headings: set[str]) -> list[tuple[str, str, int, int, int]]:
    """(kind, kind_label, block, start, end) of one document in reading order.
    toc_section: the § itself was already listed from the TOC (its leading '§ 879.' is not
    repeated); toc_headings: heading texts already listed from the TOC."""
    first_text = next((n for n, x in enumerate(doc.blocks) if x.style not in HEADINGS), -1)
    lead = LEAD.match(doc.blocks[first_text].text) if first_text >= 0 else None
    lead_end = lead.end() if lead else 0
    desig = block_designations(doc, query)
    taken: dict[int, list[tuple[int, int]]] = {}
    hits: list[tuple[str, str, int, int, int]] = []
    for label, bi, a, b in desig:
        if toc_section and bi == first_text and b <= lead_end:
            continue
        hits.append(("section", label, bi, a, b))
        taken.setdefault(bi, []).append((a, b))
    for bi, blk in enumerate(doc.blocks):
        heading = blk.style in HEADINGS
        if heading and blk.text in toc_headings:
            continue                                 # already listed from the TOC
        for m in pattern.finditer(blk.text):
            a, b = m.span()
            if toc_section and bi == first_text and b <= lead_end:
                continue                             # '§ 879. (1) …' = the designation itself
            if any(a < y and x < b for x, y in taken.get(bi, ())):
                continue                             # inside a designation hit
            hits.append(("heading" if heading else "text", "Überschrift" if heading else "Text", bi, a, b))
    hits.sort(key=lambda h: (h[2], h[3]))
    return hits


def outline_of(doc: Document) -> list[str]:
    """Per block: the nearest heading above it (column of single-document hits)."""
    out, cur = [], doc.title
    for blk in doc.blocks:
        if blk.style in ("h1", "h2", "h3", "rz") and blk.text.strip():
            cur = re.sub(r"\s+", " ", blk.text.strip())[:40]
        out.append(cur)
    return out


def excerpt_of(text: str, a: int, b: int, before: int = 48, after: int = 78) -> tuple[str, int, int]:
    """Context around text[a:b] on one line; returns (excerpt, start, end) of the hit in it."""
    sq = lambda x: re.sub(r"\s+", " ", x)          # noqa: E731
    pre = sq(text[max(0, a - before):a]).lstrip()
    mid = sq(text[a:b])
    post = sq(text[b:b + after]).rstrip()
    head = "…" if a > before else ""
    tail = "…" if b + after < len(text) else ""
    return head + pre + mid + post + tail, len(head + pre), len(head + pre + mid)


# ---------------------------------------------------------------------- main loop
async def serve(reader_stream, write_line, bridge: Bridge | None = None, *, on_error=None) -> None:
    bridge = bridge or Bridge()
    tasks: dict[str, asyncio.Task] = {}

    def send(payload):
        write_line(json.dumps(payload, ensure_ascii=False, default=str))

    async def handle(req):
        rid = req.get("id")
        try:
            result = await bridge.dispatch(req.get("op", ""), req.get("data") or {},
                                           lambda value: send(dict(id=rid, event=value)))
            send(dict(id=rid, result=result))
        except asyncio.CancelledError:
            pass
        except Exception as exc:  # noqa: BLE001 – every error goes back to the client
            if on_error is not None:
                on_error(exc)
            reply = dict(id=rid, error=str(exc) or type(exc).__name__, error_type=type(exc).__name__)
            src = exc if isinstance(exc, SourceUnavailable) else exc.__cause__
            if isinstance(src, SourceUnavailable):
                reply.update(error=str(src), error_type="SourceUnavailable", source=src.source)
            send(reply)
        finally:
            tasks.pop(rid, None)

    try:
        while line := await reader_stream():
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except json.JSONDecodeError as exc:
                send(dict(id=None, error=f"ungültiges JSON: {exc}", error_type="ProtocolError"))
                continue
            if "cancel" in req:
                if task := tasks.get(req["cancel"]):
                    task.cancel()
                continue
            rid = req.get("id")
            if rid in tasks:
                send(dict(id=rid, error="Anfrage-ID bereits aktiv", error_type="ProtocolError"))
                continue
            tasks[rid] = asyncio.create_task(handle(req))
    finally:
        for task in tuple(tasks.values()):
            task.cancel()
        await asyncio.gather(*tuple(tasks.values()), return_exceptions=True)
        await bridge.nav.aclose()
        bridge.store.db.close()


def main() -> None:
    net.setup_logging()
    # keep the protocol channel clean: anything printed by libraries goes to stderr
    out = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", buffering=1)
    sys.stdout = sys.stderr
    stdin = sys.stdin.buffer

    def write_line(s: str) -> None:
        out.write(s + "\n")
        out.flush()

    async def read_line() -> str:
        b = await asyncio.to_thread(stdin.readline)
        return b.decode("utf-8", errors="replace")

    try:
        asyncio.run(serve(read_line, write_line))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
