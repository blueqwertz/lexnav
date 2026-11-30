"""Isolated LexNav server for the marketing screenshots: § 1 MRG with its real Fassungen from
tests/fixtures/compare, served without any network access, plus passkey invitations for throwaway accounts."""

import json
import socket
import sys
from pathlib import Path

import uvicorn

from browser_outage_server import WEB, upstream
from ris_core import Block, Document, Hit, Kind
from ris_core import history as hist
from ris_core import web as web_module
from ris_core.service import LawRef, LawSession, Outcome, TocEntry
from ris_core.web import Config, create_app

FIX = Path(__file__).parent / "fixtures" / "compare"
QUERY = "1 mrg"


def load_doc(d: dict) -> Document:
    h = d.get("hit")
    hit = Hit(**dict(h, kind=Kind(h["kind"]), meta=h.get("meta") or {})) if h else None
    return Document(d["doc_id"], Kind(d["kind"]), d["title"], [Block(**b) for b in d["blocks"]], hit, d.get("heading"))


DATA = json.loads((FIX / "mrg_1.json").read_text())
LAW_DOC = load_doc(DATA["law"])
DOCS = {k: load_doc(v) for k, v in DATA["docs"].items()}
DOCS[LAW_DOC.doc_id] = LAW_DOC
LAW = LawRef(LAW_DOC.hit.gesetzesnummer, LAW_DOC.hit.abbr, LAW_DOC.hit.title)


class FixtureNavigator(web_module.SharedNavigator):
    """Answers the screenshot flow (§ 1 MRG) from fixtures; everything else is empty."""

    async def search(self, text, use_ai=True, context=None):
        q = self.parse_one(text)
        if " ".join(text.lower().split()) == QUERY:
            self.store.history_add(text, "§ 1 MRG")
            return Outcome(q, open_hit=LAW_DOC.hit, law=LAW)
        return Outcome(q, message="Keine Treffer.")

    @staticmethod
    def parse_one(text):
        from ris_core.query import parse
        return parse(text)[0]

    async def open_law(self, law, focus=None):
        return LawSession(law, [TocEntry(LAW_DOC.doc_id, "§ 1", "1", LAW_DOC.heading, LAW_DOC.hit.xml_url)])

    async def load_toc(self, session):
        session.complete = True
        return session

    async def law_document(self, session, idx):
        return LAW_DOC

    async def document(self, hit):
        return DOCS[hit.doc_id]

    async def prefetch(self, session, idx, radius=6):
        return None

    async def references(self, law, doc=None):
        return hist.change_hits(doc) if doc is not None and doc.hit else []


async def norm_history(nav, doc, refresh=False):
    return hist.versions_from_hits(
        [Hit(v["doc_id"], Kind.NORM, v["hit"]["title"], v["section"], xml_url=v["xml_url"], web_url=v["web_url"],
             gesetzesnummer=v["hit"]["gesetzesnummer"], abbr=v["hit"]["abbr"], section=v["section"],
             section_num=v["hit"]["section_num"], date=v["valid_from"],
             meta={"kundmachung": v["kundmachung"] or "", "ausser_kraft": v["valid_to"]}) for v in DATA["versions"]],
        doc.hit.section, doc.doc_id)


async def version_document(nav, hit):
    return DOCS[hit.doc_id]


async def document_by_id(nav, doc_id):
    return DOCS[doc_id]


if __name__ == "__main__":
    data = Path(sys.argv[1])
    if not (WEB / "index.html").is_file():
        sys.exit("Web-Build fehlt. Zuerst pnpm build:web ausführen.")
    web_module.SharedNavigator = FixtureNavigator
    hist.norm_history, hist.version_document, hist.document_by_id = norm_history, version_document, document_by_id
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://localhost:{listener.getsockname()[1]}"
        app = create_app(Config(data_dir=data, web_dir=WEB, account_origin=origin, passkey_rp_id="localhost"),
                         inner_transport=upstream(data / "findok-down"))
        accounts = app.state.accounts
        accounts.open()
        try:
            for profile in ("mobil", "desktop"):
                for scheme in ("light", "dark"):
                    name = f"{profile}-{scheme}"
                    invite = accounts.passkeys.issue_link("invite", f"{name}@example.invalid", minutes=10)
                    (data / f"{name}.invite").write_text(invite)
        finally:
            accounts.db.close()
        print(origin, flush=True)
        server = uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="warning"))
        server.run(sockets=[listener])
