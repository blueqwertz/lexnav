"""Live evaluation of the Jev quick-search fallback (needs TYPESAFE_API_KEY, `uv sync --extra jev`).

    uv run python scripts/eval_jev.py [tests/jev_eval.jsonl] [--no-cache]

Per example: route (open/list/fulltext), whether the top candidate matches the expected
kind/law/§ (top-1) or any of the offered candidates does (top-3), latency. Prints a table
and a summary; the numbers belong in the handoff note. Not part of the normal pytest run.
"""

from __future__ import annotations

import asyncio
import json
import statistics
import sys
from pathlib import Path

from ris_core import Kind, Store, jev

KIND_OF = {"norm": {Kind.NORM, Kind.EU, Kind.FINDOK}, "gesetz": {Kind.LAW, Kind.EU, Kind.FINDOK},
           "entscheidung": {Kind.DECISION, Kind.FINDOK}, "rechtssatz": {Kind.DECISION},
           "bfg": {Kind.FINDOK}, "eugh": {Kind.EU}, "eu_rechtsakt": {Kind.EU},
           "regierungsvorlage": {Kind.REGV}, "findok_richtlinie": {Kind.FINDOK},
           "bgbl": {Kind.BGBL, Kind.SEARCH}, "volltext": {Kind.SEARCH}}


def matches(c: jev.Candidate, exp: dict) -> bool:
    q = c.query
    if q.kind not in KIND_OF[exp["kind"]]:
        return False
    if exp.get("law") and (q.law or "").lower() != exp["law"].lower():
        return False
    if exp.get("section") and (q.section or "").lower() != exp["section"].lower():
        return False
    if exp.get("court") and exp["kind"] in ("entscheidung", "rechtssatz"):
        want = jev.COURTS[exp["court"]][1]
        got = q.court if q.kind is Kind.DECISION else ("BFG" if q.kind is Kind.FINDOK else "EuGH")
        if (got or "").lower() != want.lower():
            return False
    return True


async def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    path = Path(args[0] if args else "tests/jev_eval.jsonl")
    store = Store(":memory:") if "--no-cache" in sys.argv else Store()
    it = jev.Interpreter(store, timeout=10.0)       # generous for measuring; the app uses 1.5 s
    if not it.available:
        sys.exit(f"Jev nicht verfügbar: {it.error}")
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    top1 = top3 = opened_right = opened = 0
    law_n = law_ok = 0
    lat: list[float] = []
    routes = {"open": 0, "list": 0, "fulltext": 0, "error": 0}
    for r in rows:
        res = await it.interpret(r["input"], r.get("context"))
        if res is None:
            routes["error"] += 1
            print(f"ERR   {r['input'][:48]:48}  {it.error_last}")
            continue
        routes[res.route] += 1
        if not res.cached:
            lat.append(res.latency_ms)
        ok1 = bool(res.best and matches(res.best, r["expect"]))
        ok3 = any(matches(c, r["expect"]) for c in res.candidates)
        if r["expect"]["kind"] == "volltext" and res.route == "fulltext":
            ok1 = ok3 = True
        top1 += ok1
        top3 += ok3
        if r["expect"].get("law"):
            law_n += 1
            law_ok += bool(res.best and (res.best.query.law or "").lower() == r["expect"]["law"].lower()
                           or res.best and (r["expect"]["law"].lower() in (res.best.query.text or "").lower()))
        if res.route == "open":
            opened += 1
            opened_right += ok1
        print(f"{'OK ' if ok1 else ('~  ' if ok3 else 'XX ')} {res.route:8} {r['input'][:48]:48} -> "
              f"{res.summary}  [{res.latency_ms:.0f} ms{' cache' if res.cached else ''}]")
    n = len(rows)
    print(f"\n{n} Anfragen · Modell {it.model}")
    print(f"top-1 {top1}/{n} ({top1 / n:.0%}) · in Vorschlägen (top-3) {top3}/{n} ({top3 / n:.0%})")
    print(f"richtiges Gesetz an erster Stelle {law_ok}/{law_n} (Anfragen mit Soll-Gesetz)")
    print(f"direkt geöffnet {opened} davon richtig {opened_right} · Routen {routes}")
    if lat:
        lat.sort()
        p95 = lat[min(len(lat) - 1, int(0.95 * len(lat)))]
        print(f"Latenz p50 {statistics.median(lat):.0f} ms · p95 {p95:.0f} ms · max {lat[-1]:.0f} ms")
    await it.aclose()


if __name__ == "__main__":
    asyncio.run(main())
