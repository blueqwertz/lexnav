"""Regenerate tests/fixtures/compare/*.json – real Fassungen of a § for the Fassungsvergleich.

    uv run python scripts/dump_compare_fixtures.py        (needs network; RIS)

Each file holds the § in the law (as opened), all its versions (norm_history, as the bridge
sends them) and the documents of the oldest, the previous and the geltende version. Afterwards
`REGEN=1 uv run pytest tests/test_compare.py` rewrites the bridge recordings the Go tests replay.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dump_doc_fixtures import doc_json  # noqa: E402

from ris_core import Navigator, Store  # noqa: E402
from ris_core import history as hist  # noqa: E402
from ris_core.bridge import hit_from  # noqa: E402

OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "compare"

CASES = {"mrg_1": "1 mrg", "stgb_107": "107 stgb", "abgb_879": "879 abgb", "stpo_108": "108 stpo"}


async def main(names: list[str]) -> None:
    os.environ.setdefault("RIS_NAVIGATOR_AI", "off")
    OUT.mkdir(parents=True, exist_ok=True)
    nav = Navigator(Store(":memory:"))
    try:
        for name, q in CASES.items():
            if names and name not in names:
                continue
            out = await nav.search(q, use_ai=False)
            s = await nav.open_law(out.law, out.open_hit)
            doc = await nav.law_document(s, s.index_of(out.open_hit.doc_id))
            versions = hist.versions_json(await hist.norm_history(nav, doc))
            docs = {}
            ci = next(i for i, v in enumerate(versions) if v["current"])
            cur, prev = versions[ci], versions[max(0, ci - 1)]
            for v in {versions[0]["doc_id"]: versions[0], prev["doc_id"]: prev, cur["doc_id"]: cur}.values():
                docs[v["doc_id"]] = doc_json(await hist.version_document(nav, hit_from(v["hit"])))
            (OUT / f"{name}.json").write_text(json.dumps(dict(query=q, law=doc_json(doc), versions=versions,
                                                              docs=docs), ensure_ascii=False, indent=1))
            print(name, len(versions), list(docs))
    finally:
        await nav.aclose()


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:]))
