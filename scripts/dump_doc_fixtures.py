"""Regenerate tests/fixtures/docs/*.json – one real document per type the reader opens.

    uv run python scripts/dump_doc_fixtures.py        (needs network; RIS, Findok, Parlament, Cellar)

Each file holds what the bridge gets from ris_core: a single Document (decisions, BGBl, …)
or a few documents of a session (Findok-Richtlinie, Regierungsvorlage, EU act) with the TOC.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
from dataclasses import asdict
from pathlib import Path

from ris_core import Navigator, Store

OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "docs"

SINGLE = {   # name -> quick search that opens one document
    "ogh_text": "4 Ob 144/24s",
    "ogh_rs": "RS0038461",
    "vfgh": "G 205/2025",
    "vwgh": "Ra 2024/15/0009",
    "bgbl_auth": "bgbl i 110/2025",
    "bgbl_pdf": "bgbl 275/1992",
    "bvwg": "W108 2334399-1",
    "bfg": "RV/3100783/2020",
    "eugh": "C-311/18",
}
SESSIONS = {  # name -> (quick search, how many documents of the session)
    "findok_estr": ("estr rz 102", 2),
    "rv": ("rv 958 xxvii", 3),
    "eu_dsgvo": ("art 6 dsgvo", 2),
}


def doc_json(d) -> dict:
    hit = asdict(d.hit) if d.hit else None
    if hit:
        hit["kind"] = d.hit.kind.value
        hit["meta"] = {k: v for k, v in hit["meta"].items() if isinstance(v, (str, int, list, type(None)))}
    return dict(doc_id=d.doc_id, kind=d.kind.value, title=d.title, heading=d.heading,
                blocks=[dict(style=b.style, text=b.text, indent=b.indent) for b in d.blocks],
                meta=[list(x) for x in d.meta], hit=hit)


async def main(names: list[str]) -> None:
    os.environ.setdefault("RIS_NAVIGATOR_AI", "off")
    OUT.mkdir(parents=True, exist_ok=True)
    nav = Navigator(Store(":memory:"))
    try:
        for name, q in SINGLE.items():
            if names and name not in names:
                continue
            out = await nav.search(q, use_ai=False)
            hit = out.open_hit or next((h for h in out.hits if h.doc_type != "Rechtssatz" or "rs" in name), None)
            if hit is None:
                print(f"{name}: nothing for {q!r}: {out.message}", file=sys.stderr)
                continue
            d = await nav.document(await nav.promote(hit))
            (OUT / f"{name}.json").write_text(json.dumps(dict(kind="doc", query=q, doc=doc_json(d)),
                                                         ensure_ascii=False, indent=1))
            print(name, d.doc_id, len(d.blocks))
        for name, (q, n) in SESSIONS.items():
            if names and name not in names:
                continue
            out = await nav.search(q, use_ai=False)
            law = out.law
            s = await nav.open_law(law, out.open_hit)
            await nav.load_toc(s)
            start = s.index_of(out.open_hit.doc_id) if out.open_hit else 0
            idxs = list(range(max(0, (start or 0) - 1), min(len(s.entries), (start or 0) - 1 + n)))
            docs = [dict(index=i, doc=doc_json(await nav.law_document(s, i))) for i in idxs]
            entries = [asdict(e) for e in s.entries]
            (OUT / f"{name}.json").write_text(json.dumps(dict(
                kind="session", query=q, law=dict(gesetzesnummer=law.gesetzesnummer, abbr=law.abbr, title=law.title),
                entries=entries, docs=docs), ensure_ascii=False, indent=1))
            print(name, law.gesetzesnummer, len(entries), [d["index"] for d in docs])
    finally:
        await nav.aclose()


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:]))
