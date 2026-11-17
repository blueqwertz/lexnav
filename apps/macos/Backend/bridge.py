"""Line-delimited RPC for the native Quick RIS client."""

import asyncio
import json
import re
import sys
from dataclasses import asdict
from urllib.parse import urlencode

from ris_core.models import Hit, Kind, Query
from ris_core.service import LawRef, LawSession, Navigator, TocEntry


def utf16_offset(text, offset):
    return len(text[:offset].encode("utf-16-le")) // 2


def python_offset(text, offset):
    return len(text.encode("utf-16-le")[:offset * 2].decode("utf-16-le"))


def law_ref(hit):
    return LawRef(hit.gesetzesnummer or hit.doc_id, hit.abbr, hit.title)


def hit_from(data):
    return Hit(**dict(data, kind=Kind(data["kind"])))


class Bridge:
    def __init__(self):
        self.nav = Navigator()
        self.store = self.nav.store

    def reading(self, doc):
        hit = doc.hit
        gnr = hit.gesetzesnummer if hit else None
        section = hit.section if hit else None
        marks = []
        for mark in self.store.highlights_for(doc.doc_id, gnr, section):
            if (mark.doc_id == doc.doc_id and 0 <= mark.block < len(doc.blocks)
                    and doc.blocks[mark.block].text[mark.start:mark.end] == mark.text):
                block, start = mark.block, mark.start
            else:
                found = next(((i, b.text.find(mark.text)) for i, b in enumerate(doc.blocks)
                              if mark.text in b.text), None)
                if found is None:
                    continue
                block, start = found
            text = doc.blocks[block].text
            marks.append(dict(id=mark.id, block=block, color=mark.color,
                              start=utf16_offset(text, start),
                              end=utf16_offset(text, start + len(mark.text))))
        source = (hit.web_url or hit.html_url) if hit else None
        if not source:
            source = "https://www.ris.bka.gv.at/Dokument.wxe?" + urlencode({"Dokumentnummer": doc.doc_id})
        reference = doc.title
        if hit and hit.kind is Kind.DECISION and hit.date:
            reference += f", {hit.date}"
        data = asdict(doc)
        data.pop("hit")
        return dict(data, source=source, reference=reference, highlights=marks,
                    hit=asdict(hit) if hit else None)

    async def open_law(self, law, focus=None):
        if focus and law.source == "ris":
            session = self.nav.cached_session(law)
            if session is None or session.index_of(focus.doc_id) is None:
                entry = TocEntry(focus.doc_id, focus.section or "", focus.section_num, xml_url=focus.xml_url)
                session = LawSession(law, [entry])
        else:
            session = await self.nav.open_law(law, focus)
        saved = self.store.setting(f"pos:{law.gesetzesnummer}")
        index = session.index_of(focus.doc_id if focus else saved) or 0
        document = await self.nav.law_document(session, index) if session.entries else None
        if document:
            self.store.set_setting(f"pos:{law.gesetzesnummer}", document.doc_id)
        return dict(index=asdict(session), document=self.reading(document) if document else None)

    async def open_hit(self, hit):
        hit = await self.nav.promote(hit)
        if hit.kind is Kind.REGV and hit.doc_id.startswith("parl:"):
            return await self.open_law(law_ref(hit))
        if hit.gesetzesnummer and hit.kind is not Kind.DECISION:
            return await self.open_law(law_ref(hit), hit)
        return dict(index=None, document=self.reading(await self.nav.document(hit)))

    def library(self):
        projects = [dict(row) for row in self.store.projects()]
        if not projects:
            self.store.project_create("Allgemein")
            projects = [dict(row) for row in self.store.projects()]
        active = self.store.setting("project")
        pid = next((p["id"] for p in projects if str(p["id"]) == active), projects[0]["id"])
        return dict(projects=projects, active=pid,
                    items=[asdict(item) for item in self.store.project_items(pid)],
                    history=[dict(row) for row in self.store.history(20)])

    async def search_law(self, law, start, text, emit):
        session = await self.nav.open_law(law)
        if not session.complete:
            await self.nav.load_toc(session)
        pattern = re.compile(re.escape(text), re.IGNORECASE)
        first = session.index_of(start) or 0
        order = list(range(first, len(session.entries))) + list(range(first))
        failures = 0
        total = 0
        for offset in range(0, len(order), 8):
            batch = order[offset:offset + 8]
            documents = await asyncio.gather(
                *(self.nav.law_document(session, i) for i in batch), return_exceptions=True
            )
            matches = []
            for i, doc in zip(batch, documents):
                if isinstance(doc, Exception):
                    failures += 1
                    continue
                entry = asdict(session.entries[i])
                for block, content in enumerate(doc.blocks):
                    for match in pattern.finditer(content.text):
                        a, b = match.span()
                        matches.append(dict(entry=entry, block=block, start=utf16_offset(content.text, a),
                                            end=utf16_offset(content.text, b),
                                            excerpt=" ".join(content.text[max(0, a - 48):b + 78].split())))
                        if total + len(matches) == 250:
                            emit(matches)
                            return dict(checked=offset + len(batch), total=len(order), failures=failures,
                                        limited=True, complete=session.complete)
            total += len(matches)
            if matches:
                emit(matches)
        return dict(checked=len(order), total=len(order), failures=failures,
                    limited=False, complete=session.complete)

    async def dispatch(self, op, data, emit):
        match op:
            case "search":
                outcome = await self.nav.search(data["text"], use_ai=data["ai"])
                return dict(asdict(outcome), label=outcome.query.label())
            case "choose_norm":
                query = Query(**dict(data["query"], kind=Kind.NORM))
                outcome = await self.nav.norm_in_law(query, LawRef(**data["law"]))
                return dict(asdict(outcome), label=outcome.query.label())
            case "open_law":
                return await self.open_law(LawRef(**data["law"]),
                                           hit_from(data["focus"]) if data.get("focus") else None)
            case "open_hit":
                return await self.open_hit(hit_from(data["hit"]))
            case "open_entry":
                law = LawRef(**data["law"])
                session = LawSession(law, [TocEntry(**data["entry"])])
                doc = await self.nav.law_document(session, 0)
                if data.get("remember", True):
                    self.store.set_setting(f"pos:{law.gesetzesnummer}", doc.doc_id)
                return self.reading(doc)
            case "remember":
                self.store.set_setting(f"pos:{data['law']}", data["doc_id"])
                return True
            case "toc":
                session = LawSession(LawRef(**data["law"]), [])
                await self.nav.load_toc(session)
                return asdict(session)
            case "search_law":
                return await self.search_law(LawRef(**data["law"]), data["start"], data["text"], emit)
            case "summary":
                info = await self.nav.summary(hit_from(data["hit"]))
                sections = [dict(title=label, text="\n".join(map(str, value)) if isinstance(value, list)
                                 else str(value)) for label, value in info.sections]
                return dict(sections=sections, message=info.message)
            case "library":
                return self.library()
            case "select_project":
                self.store.set_setting("project", str(data["id"]))
                return self.library()
            case "create_project":
                pid = self.store.project_create(data["name"])
                self.store.set_setting("project", str(pid))
                return self.library()
            case "delete_project":
                self.store.project_delete(data["id"])
                return self.library()
            case "remove_item":
                self.store.project_remove(data["id"])
                return self.library()
            case "save_item":
                if data.get("law"):
                    law = LawRef(**data["law"])
                    self.store.project_add(data["project"], "law", law.gesetzesnummer, law.label, law.title)
                else:
                    hit = hit_from(data["hit"])
                    self.store.project_add(data["project"], "doc", hit.doc_id,
                                           (hit.gz or hit.title)[:24], json.dumps(asdict(hit)))
                return self.library()
            case "open_item":
                item = data["item"]
                if item["kind"] == "law":
                    return await self.open_law(LawRef(item["ref"], item["label"], item.get("title")))
                info = json.loads(item["title"] or "{}")
                info.setdefault("title", item["label"])
                info.setdefault("kind", "decision")
                return await self.open_hit(hit_from(dict(info, doc_id=item["ref"])))
            case "add_marks":
                spans = []
                for mark in data["marks"]:
                    text = mark["text"]
                    start, end = (python_offset(text, mark[key]) for key in ("start", "end"))
                    spans.append((mark["block"], start, end, text[start:end]))
                return self.store.highlights_add(data["doc_id"], data.get("law"), data.get("section"),
                                                 data["color"], spans)
            case "remove_marks":
                self.store.highlights_delete(data["ids"])
                return True
        raise ValueError(f"Unbekannter Befehl: {op}")


async def main():
    bridge = Bridge()
    tasks = {}

    def send(payload):
        print(json.dumps(payload, ensure_ascii=True), flush=True)

    async def handle(req):
        rid = req["id"]
        try:
            result = await bridge.dispatch(req["op"], req.get("data", {}),
                                           lambda value: send(dict(id=rid, event=value)))
            send(dict(id=rid, result=result))
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            send(dict(id=rid, error=str(exc) or type(exc).__name__))
        finally:
            tasks.pop(rid, None)

    try:
        while line := await asyncio.to_thread(sys.stdin.buffer.readline):
            req = json.loads(line)
            if "cancel" in req:
                if task := tasks.get(req["cancel"]):
                    task.cancel()
            else:
                tasks[req["id"]] = asyncio.create_task(handle(req))
    finally:
        for task in tuple(tasks.values()):
            task.cancel()
        await asyncio.gather(*tuple(tasks.values()), return_exceptions=True)
        await bridge.nav.aclose()
        bridge.store.db.close()


if __name__ == "__main__":
    asyncio.run(main())
