"""Reference outputs of the Python core for the TypeScript core's parity tests.

Writes packages/core/test/golden/core-golden.json.gz:

* offline: parse() of many inputs, law/decision/generic blocks of the XML fixtures, EUR-Lex HTML
  → blocks/sections, diff and side-by-side of the compare fixtures, versions of the history
  fixtures, affected laws of RV descriptions, Jev request/interpretation with seeded answers,
  search helpers (Strg+F/Strg+G) over fixture documents;
* replay: a scenario of bridge ops (search, sessions, documents, references, Fassungen,
  highlights, projects, watchlist, export/import …) run once against the real sources – every
  HTTP response is recorded, so the TypeScript test replays exactly the same answers and must
  produce the same results.

Run from the repo root (needs network): uv run python scripts/record-core-parity.py
"""

from __future__ import annotations

import asyncio
import datetime as dt
import gzip
import json
import os
import random
import re
import sys
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

os.environ["RIS_NAVIGATOR_AI"] = "off"           # deterministic: no Jev in the replay scenario

import httpx  # noqa: E402

from ris_core import Block, Document, Hit, Kind, Navigator, Store, eurlex, jev, parse  # noqa: E402
from ris_core import history as hist  # noqa: E402
from ris_core.bridge import (Bridge, block_hits, find_designations, find_sections, outline_of,  # noqa: E402
                             search_pattern, ser_query)
from ris_core.htmlblocks import html_blocks  # noqa: E402
from ris_core.lawcatalog import candidates  # noqa: E402
from ris_core.net import make_client  # noqa: E402
from ris_core.parlament import affected_laws  # noqa: E402
from ris_core.useragent import USER_AGENT  # noqa: E402
from ris_core.xmlparse import decision_blocks, generic_blocks, law_blocks  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
FIX = ROOT / "tests" / "fixtures"
OUT = ROOT / "packages" / "core" / "test" / "golden" / "core-golden.json.gz"
TODAY = dt.date.today().isoformat()


def blocks(bs):
    return [[b.style, b.text, b.indent] for b in bs]


# ====================================================================== offline
PARSE_INPUTS = [
    "533 abgb", "§ 533 ABGB", "abgb 533", "§§ 1295 ff abgb", "1295 abs 2 abgb", "17a abgb", "7 bvg", "abgb",
    "bgbl i 87/2015", "BGBl. I Nr. 87/2015", "bgbl ii 2015/87", "bgbl 275/92", "BGBl. Nr. 275/1992", "4 Ob 8/25t",
    "4Ob8/25t", "Ra 2020/01/0001", "G 123/2020", "E 1234/2021", "W123 2234567-1", "RS0014510", "rs 0038461",
    "rv erbrechts-änderungsgesetz", "jud zu 1295 abgb", "ogh zu 879 abgb", "vwgh 2020/01/0001",
    "rv 958 xxvii", "958 d.b. xxvii. gp", "erläut rv 958 blgnr 27. gp", "RV 1 d.B.", "eb 1234 xxvi gp",
    "estr rz 102", "EStR 2000 Rz 102", "rz 102 estr", "lstr", "ustr 2000 rz 3", "RV/7100123/2020", "RV/0123-W/09",
    "BMF-010203/0252-VI/6/2013", "2025-0.445.567", "findok: liebhaberei", "bfg: vermietung", "erlass: umsatzsteuer",
    "art 6 dsgvo", "dsgvo", "Art. 6 DSGVO", "erwg 47 dsgvo", "vo 2016/679", "rl 95/46/eg", "Richtlinie (EU) 2019/1937",
    "beschluss 2020/1234", "empfehlung 2003/361", "aeuv 267", "art 267 aeuv", "art 47 grc", "C-311/18", "T-604/18",
    "sa C-311/18", "rs 26/62", "ECLI:EU:C:2020:559", "CELEX 32016R0679", "02016R0679-20160504", "COM(2020) 825",
    "eu: künstliche intelligenz", "eugh: vorratsdatenspeicherung", "ECLI:AT:OGH0002:2025:0040OB00008.25T.0522.000",
    "kstg 1988 11", "11 kstg 1988", "estg 1988 § 33", "§ 33 estg 1988", "art 7 b-vg", "anlage 1 kstg", "anl 2 estg",
    "mrg", "mietrechtsgesetz", "konsumentenschutzgesetz 1", "1 KSchG", "notwehr", "was ist notwehr nach § 3",
    "kündigungsfrist angestellte", "lvwg-123/45", "  879   abgb  ", "§879abgb", "art. 7 bvg", "§ 25 a abgb",
    "1 mrg", "ivm 879 abgb", "879 abgb idgf", "ugb 1", "1295 1296 abgb", "z 3 1 ustg", "eu-vertrag 4",
    "dsa 34", "ki-vo", "rom i-vo 3", "brüssel ia-vo 7", "verb. rs C-293/12", "urteil c-131/12", "", "§",
]


def offline() -> dict:
    out: dict = {}
    out["parse"] = [[t, [ser_query(q) for q in parse(t)]] for t in PARSE_INPUTS]
    out["xml"] = {}
    for f in sorted((FIX / "ris").glob("*.xml")):
        x = f.read_text(encoding="utf-8")
        b, meta, heading = law_blocks(x)
        out["xml"][f.name] = dict(xml=x, law=[blocks(b), meta, heading], decision=blocks(decision_blocks(x)),
                                  generic=blocks(generic_blocks(x)))
    out["eu"] = {}
    for f in sorted((FIX / "eu").glob("*.html")):
        h = f.read_text(encoding="utf-8")
        bs = eurlex.eu_blocks(h)
        secs = eurlex.sections(bs)
        out["eu"][f.name] = dict(blocks=blocks(bs), sections=[[s.key, s.label, s.num, s.heading, blocks(s.blocks)] for s in secs],
                                 html_blocks=blocks(html_blocks(h)))
    # compare fixtures: diff + side-by-side of every version pair with the geltende one
    out["compare"] = {}
    for f in sorted((FIX / "compare").glob("*.json")):
        data = json.loads(f.read_text())
        docs = data["docs"]
        def load(d):
            h = d.get("hit")
            hit = Hit(**dict(h, kind=Kind(h["kind"]), meta=h.get("meta") or {})) if h else None
            return Document(d["doc_id"], Kind(d["kind"]), d["title"], [Block(**b) for b in d["blocks"]], hit, d.get("heading"))
        ids = [v["doc_id"] for v in data["versions"] if v["doc_id"] in docs]
        pairs = []
        for i in range(len(ids)):
            for j in range(i + 1, len(ids)):
                a, b = load(docs[ids[i]]), load(docs[ids[j]])
                d = hist.diff_docs(a, b)
                doc, marks = hist.diff_document(d, "T", b.hit)
                s = hist.side_by_side(a, b)
                rd, ld, sm = hist.side_documents(s, "T", b.hit)
                pairs.append(dict(a=ids[i], b=ids[j], diff=d, doc=blocks(doc.blocks), marks=marks,
                                  right=blocks(rd.blocks), left=blocks(ld.blocks), side_marks=sm,
                                  groups=hist.align_groups(a.blocks, b.blocks)))
        out["compare"][f.name] = dict(data=data, pairs=pairs)
    # history fixtures: versions with a fixed "today"
    out["history"] = {}
    for f in sorted((FIX / "ris" / "history").glob("*.json")):
        data = json.loads(f.read_text())
        hits = hist.parse_versions_fixture(data)
        sec = next((h.section for h in hits if h.section), "")
        for today in ("2020-01-01", "2026-11-23"):
            vs = hist.versions_from_hits(hits, sec, today=today)
            out["history"][f"{f.name}@{today}"] = dict(data=data, section=sec, today=today, versions=hist.versions_json(vs))
    # Kundmachung / citation strings
    kunds = ["JGS Nr. 946/1811 zuletzt geändert durch BGBl. I Nr. 110/2025", "BGBl. Nr. 400/1988 zuletzt geändert durch BGBl. I Nr. 163/2022",
             "BGBl. I Nr. 33/2003", "RGBl. Nr. 217/1896 zuletzt geändert durch BGBl. I Nr. 61/2018 und BGBl I 2019/12",
             "dRGBl. S 219/1897", "StGBl. Nr. 1/1945", "irgendwas", ""]
    out["kundmachung"] = []
    for k in kunds:
        km = hist.parse_kundmachung(k)
        out["kundmachung"].append([k, None if km is None else dict(stamm=hist._ser_ref(km.stamm), last=hist._ser_ref(km.last),
                                                                   line=hist.change_line(km, "2026-01-01"))])
    # RV descriptions
    descs = [
        "Bundesgesetz, mit dem das Handelsstatistische Gesetz 1995 geändert wird",
        "Bundesgesetz, mit dem das Kartellgesetz 2005 und das Wettbewerbsgesetz geändert werden (Kartell- und Wettbewerbsrechts-Änderungsgesetz 2021 – KaWeRÄG 2021)",
        "Bundesgesetz, mit dem ein Bundesgesetz über den Ausbau von Energie aus erneuerbaren Quellen (Erneuerbaren-Ausbau-Gesetz – EAG) erlassen wird sowie das Ökostromgesetz 2012, das Elektrizitätswirtschafts- und -organisationsgesetz 2010 und das Gaswirtschaftsgesetz 2011 geändert werden",
        "Bundesgesetz, mit dem das Allgemeine bürgerliche Gesetzbuch, das Konsumentenschutzgesetz, die Zivilprozessordnung und das Gerichtsgebührengesetz geändert werden",
        "Budgetbegleitgesetz 2025", None,
    ]
    out["affected"] = [[d, affected_laws(d)] for d in descs]
    # Jev: request shape, cache key and interpretation of seeded answers
    rnd = random.Random(7)
    rows = [json.loads(line) for line in (ROOT / "tests" / "jev_eval.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
    out["jev"] = []
    it = jev.Interpreter.__new__(jev.Interpreter)
    it.model = "jev-1.14.0"
    for i, row in enumerate(rows[:40]):
        text = row["input"]
        ctx = {"offenes_gesetz": "ABGB", "offenes_dokument": "§ 879 ABGB"} if i % 5 == 0 else ({"zuletzt_gesetze": ["MRG", "KSchG"]} if i % 3 == 0 else {})
        ctx_keys = [k for k in [ctx.get("offenes_gesetz"), *(ctx.get("griffband") or []), *(ctx.get("zuletzt_gesetze") or [])] if k]
        laws = candidates(text, None, ctx_keys)
        state, questions, secs = jev.build_request(text, ctx, laws)
        answers = {}
        for name, q in questions.items():
            if q["type"] == "choice":
                keys = list(q["criteria"])
                pick = rnd.sample(keys, min(3, len(keys)))
                ps = [rnd.random() for _ in pick]
                tot = sum(ps) + rnd.random() * 0.3
                answers[name] = {"type": "choice", "choice": pick[0], "probabilities": {k: round(p / tot, 3) for k, p in zip(pick, ps)},
                                 "confidence": None, "noul": None}
            else:
                answers[name] = {"type": "noul", "choice": None, "probabilities": None, "confidence": None, "noul": round(rnd.random(), 3)}
        res = jev.interpret(text, answers, laws, secs, ctx)
        out["jev"].append(dict(text=text, ctx=ctx, laws=[x.key for x in laws], state=state, questions=questions, secs=secs,
                               key=it._cache_key(state, questions), answers=answers, route=res.route,
                               candidates=[dict(query=ser_query(c.query), p=c.p, kind=c.kind) for c in res.candidates],
                               summary=res.summary))
    # Strg+F / Strg+G helpers over the XML fixtures
    out["find"] = []
    for name, x in out["xml"].items():
        b, meta, heading = law_blocks(x["xml"])
        doc = Document(name, Kind.NORM, name, b)
        for q in ("Einkünfte", "§ 24", "24", "abs", "Art. 7", "(1)", "rz 3", "steuer pflichtig", "§24"):
            pat = search_pattern(q)
            out["find"].append(dict(doc=name, q=q, pattern=pat.pattern, hits=block_hits(doc, pat, q, False, set()),
                                    hits_toc=block_hits(doc, pat, q, True, {bl.text for bl in b[:2]}), outline=outline_of(doc)))
    from ris_core.service import TocEntry
    entries = [TocEntry(f"d{i}", s, n) for i, (s, n) in enumerate([("§ 1", "1"), ("§ 2", "2"), ("§ 25", "25"), ("§ 25a", "25a"), ("§ 879", "879"),
                                                                   ("§ 879a", "879a"), ("Art. 7", "7"), ("Artikel VII", None), ("Anlage 2", None),
                                                                   ("2.2 Liebhaberei", None), ("Erläuterungen", None)])]
    out["sections"] = [[t, find_sections(entries, t), find_designations(entries, t)]
                       for t in ("§ 25 a", "25", "879", "§879", "art 7", "Art. 7", "artikel vii", "anlage 2", "liebhaberei", "2.2", "x", "")]
    return out


# ====================================================================== replay scenario
def norm_key(method: str, url: str, body: bytes | None, lang: str | None) -> str:
    u = urlsplit(url)
    year = str(dt.date.today().year)
    qs = sorted((k, TODAY_RE.sub("TODAY", v) if k != "gueltigkeitRequest.jahr" else ("YEAR" if v == year else v))
                for k, v in parse_qsl(u.query, keep_blank_values=True))
    key = f"{method} {u.scheme}://{u.netloc}{u.path}?" + "&".join(f"{k}={v}" for k, v in qs)
    if body:
        key += " " + json.dumps(json.loads(body), sort_keys=True, ensure_ascii=False)
    if lang:
        key += f" lang={lang}"
    return key


TODAY_RE = re.compile(re.escape(TODAY))
KEEP_HEADERS = ("content-type", "retry-after", "x-amzn-waf-action", "location")


class Recorder(httpx.AsyncBaseTransport):
    def __init__(self):
        self.inner = httpx.AsyncHTTPTransport()
        self.responses: dict[str, dict] = {}

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        body = request.content if request.method == "POST" else None
        lang = request.headers.get("accept-language") if "publications.europa.eu/resource" in str(request.url) else None
        key = norm_key(request.method, str(request.url), body, lang)
        if key in self.responses:
            rec = self.responses[key]
        else:
            request.headers["Accept-Encoding"] = "identity"      # store plain bodies
            r = await self.inner.handle_async_request(request)
            content = await r.aread()
            await r.aclose()
            enc = r.headers.get("content-type", "")
            text = content.decode(httpx.Response(200, headers=r.headers, content=content).encoding or "utf-8", errors="replace")
            rec = dict(status=r.status_code, headers={k: v for k, v in r.headers.items() if k.lower() in KEEP_HEADERS}, body=text)
            if not enc:
                rec["headers"]["content-type"] = "text/plain; charset=utf-8"
            self.responses[key] = rec
            print(f"  {r.status_code} {key[:140]}", file=sys.stderr)
        headers = dict(rec["headers"])
        ct = headers.get("content-type", "")
        if "charset" not in ct.lower():
            headers["content-type"] = (ct + "; " if ct else "") + "charset=utf-8"
        return httpx.Response(rec["status"], headers=headers, content=rec["body"].encode("utf-8"), request=request)


DROP = {"t", "ts", "created", "fetched", "checked", "exported"}


async def scenario() -> dict:
    rec = Recorder()
    store = Store(":memory:")
    nav = Navigator(store, http=make_client(USER_AGENT, inner=rec))
    bridge = Bridge(nav)
    steps: list[dict] = []

    async def call(op: str, data: dict | None = None):
        data = data or {}
        events: list = []
        try:
            res = await bridge.dispatch(op, json.loads(json.dumps(data, default=str)), events.append)
            res = json.loads(json.dumps(res, ensure_ascii=False, default=str))
            steps.append(dict(op=op, data=data, result=res, events=json.loads(json.dumps(events, default=str))))
            print(f"{op}: ok", file=sys.stderr)
            return res
        except Exception as e:  # noqa: BLE001
            steps.append(dict(op=op, data=data, error=type(e).__name__, message=str(e), events=json.loads(json.dumps(events, default=str))))
            print(f"{op}: {type(e).__name__}: {e}", file=sys.stderr)
            return None

    await call("hello", {"units": "utf16"})
    for t in ["879 abgb", "1 mrg", "art 7 b-vg", "4 Ob 8/25t", "RS0038461", "bgbl i 32/2018", "bgbl 275/1992",
              "estr rz 102", "rv 958 xxvii", "art 6 dsgvo", "C-311/18", "aeuv 267", "jud zu 879 abgb",
              "mietzinsminderung", "estg", "kstg 1988 11", "eu: künstliche intelligenz", "RV/7101234/2019"]:
        await call("parse", {"text": t})
        await call("search", {"text": t, "context": {}})
    await call("history", {"limit": 30})
    await call("context")

    # a law session (MRG: small enough for a whole-law search)
    out = await call("search", {"text": "1 mrg", "context": {}})
    opened = await call("session_open", {"law": out["law"], "focus": out["open_hit"], "resume": False})
    key = opened["session"]["key"]
    doc_id = opened["docs"][0]["doc"]["doc_id"]
    cur = next(d["doc"]["doc_id"] for d in opened["docs"] if d["index"] == opened["index"])
    await call("session_toc", {"key": key})
    await call("session_docs", {"key": key, "indices": [0, 1, 2, 3, 4, 5]})
    await call("session_find", {"key": key, "text": "16"})
    await call("session_find", {"key": key, "text": "mietzins"})
    await call("session_search", {"key": key, "start": cur, "text": "Hauptmietzins"})
    await call("session_search", {"key": key, "start": cur, "text": "§ 16"})
    await call("session_headings", {"key": key, "around": 0, "limit": 30})
    await call("doc_search", {"doc_id": cur, "text": "Mietgegenstände"})
    await call("references", {"key": key, "doc_id": cur})
    await call("norm_info", {"doc_id": cur})
    hist_res = await call("norm_history", {"doc_id": cur})
    await call("citation", {"doc_id": cur})
    if hist_res and len(hist_res) >= 2:
        await call("norm_version", {"hit": hist_res[0]["hit"]})
        await call("norm_diff", {"a": hist_res[0]["doc_id"], "b": cur, "side": True})
        await call("doc_search", {"doc_id": f"cmp:{hist_res[0]['doc_id']}:{cur}", "text": "Mietgegenstände"})
    await call("judikatur", {"doc_id": cur})
    await call("record_position", {"law": out["law"]["gesetzesnummer"], "doc_id": doc_id})
    # highlights, projects, watchlist
    md = next(d["doc"] for d in opened["docs"] if any(len(b["text"]) > 20 for b in d["doc"]["blocks"]))
    doc_id = md["doc_id"]
    bi = next(i for i, b in enumerate(md["blocks"]) if len(b["text"]) > 20)
    await call("marks_add", {"doc_id": doc_id, "color": 2, "spans": [{"block": bi, "start": 4, "end": 20}]})
    hl = await call("highlights_all")
    await call("library")
    await call("projects", {"op": "new", "name": "Test"})
    await call("project_add_current", {"key": key})
    lib = await call("projects", {"op": "new", "name": "Zweites"})
    await call("project_add_current", {"doc_id": cur})
    lib = await call("library")
    await call("watch_add", {"doc_id": cur})
    await call("watch_toggle", {"key": key, "law": True})
    await call("watch_list")
    await call("watch_check", {"force": True})
    # a decision, a BGBl, EU, Findok, RV
    for t in ["4 Ob 8/25t", "bgbl i 32/2018", "bgbl 275/1992", "C-311/18", "RS0038461"]:
        o = await call("search", {"text": t, "context": {}})
        h = (o or {}).get("open_hit") or ((o or {}).get("hits") or [None])[0]
        if h:
            r = await call("open_doc", {"hit": h})
            if r and r.get("kind") == "doc":
                await call("doc_search", {"doc_id": r["doc"]["doc_id"], "text": "Rz 1" if t.startswith("C-") else "1"})
                await call("references", {"doc_id": r["doc"]["doc_id"]})
                await call("citation", {"doc_id": r["doc"]["doc_id"]})
    for t in ["art 6 dsgvo", "aeuv 267", "estr rz 102", "rv 958 xxvii"]:
        o = await call("search", {"text": t, "context": {}})
        if o and o.get("law"):
            s = await call("session_open", {"law": o["law"], "focus": o.get("open_hit"), "resume": False})
            if s and s.get("session"):
                k = s["session"]["key"]
                await call("references", {"key": k, "doc_id": s["docs"][0]["doc"]["doc_id"]})
                await call("session_docs", {"key": k, "indices": [s["index"], s["index"] + 1]})
    if hl:
        await call("highlight_open", {"id": hl[0]["id"]})
    if lib and lib.get("items"):
        await call("item_open", {"id": lib["items"][0]["id"]})
    exp = await call("data_export")
    await call("data_import", {"data": exp})
    await call("law_at", {"law": out["law"], "date": "2015-01-01", "section": "§ 1"})
    await call("open_law_name", {"name": "Handelsstatistische Gesetz 1995"})
    await call("run_query", {"query": parse("bgbl i 32/2018")[0].__dict__ | {"kind": "bgbl"}})
    await call("marks_remove", {"ids": [h["id"] for h in (hl or [])], "doc_id": doc_id})
    await call("settings", {"keys": ["project", "pos:" + out["law"]["gesetzesnummer"]]})
    await call("set_setting", {"key": "theme", "value": "dark"})
    await call("unknown_op")
    await nav.aclose()
    return dict(responses=rec.responses, steps=steps, today=TODAY)


def main() -> None:
    data = dict(offline=offline())
    data["replay"] = asyncio.run(scenario())
    data["drop"] = sorted(DROP)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(data, ensure_ascii=False, default=str).encode("utf-8")
    OUT.write_bytes(gzip.compress(raw, 9))
    print(f"{OUT}: {len(raw) // 1024} KB raw, {OUT.stat().st_size // 1024} KB gz, "
          f"{len(data['replay']['responses'])} responses, {len(data['replay']['steps'])} steps")


if __name__ == "__main__":
    main()
