"""Jev fallback, offline: request shape, composing answers, routing, cache, app integration."""

from __future__ import annotations

import asyncio

import pytest

from ris_core import Kind, Navigator, Query, Store, jev
from ris_core.lawcatalog import BY_KEY, candidates
from ris_core.service import Outcome, make_interpreter


def ch(**probs):
    best = max(probs, key=probs.get)
    return {"type": "choice", "choice": best, "probabilities": probs, "confidence": probs[best]}


def nl(p):
    return {"type": "noul", "noul": p}


def laws_for(text, ctx=None):
    return candidates(text, None, ctx or [])


# ---------------------------------------------------------------- request
def test_request_shape():
    laws = laws_for("kündigungsschutz mieter § 30")
    state, q, secs = jev.build_request("kündigungsschutz mieter § 30", {"offenes_dokument": "§ 879 ABGB"}, laws)
    assert state == {"anfrage": "kündigungsschutz mieter § 30", "kontext": {"offenes_dokument": "§ 879 ABGB"}}
    assert set(q) == {"art", "gesetz", "gesetz_genannt", "gericht", "gericht_genannt", "rechtsprechung",
                      "paragraph", "kontext_bezug"}
    assert q["art"]["type"] == "choice" and set(q["art"]["criteria"]) == set(jev.KINDS)
    assert 1 <= len(q["gesetz"]["criteria"]) <= 255 and "MRG" in q["gesetz"]["criteria"]
    assert list(q["gesetz"]["criteria"])[0] == "MRG"           # best match first
    assert q["paragraph"]["criteria"] == {"30": None, jev.NONE: q["paragraph"]["criteria"][jev.NONE]}
    assert q["gesetz_genannt"]["type"] == "noul" and "criteria" in q["gesetz_genannt"]
    assert secs == ["30"]
    _, q2, _ = jev.build_request("notwehr", None, laws_for("notwehr"))
    assert "paragraph" not in q2 and "kontext_bezug" not in q2


def test_candidates_context_first_and_limit():
    c = candidates("irgendwas", None, ["UGB", "DSGVO"])
    assert [x.key for x in c[:2]] == ["UGB", "DSGVO"] and len(c) <= 255
    assert candidates("mietzinsminderung schimmel")[0].key == "MRG"
    assert candidates("kündigungsfrist angestellte")[0].key == "AngG"
    assert {"DSG", "DSGVO"} <= {x.key for x in candidates("datenschutz videoüberwachung")[:3]}


def test_section_candidates_skip_years():
    assert jev.section_candidates("§ 1295 ABGB Novelle 2019 Art 6") == ["1295", "6"]
    assert jev.section_candidates("rz 102") == ["102"]


# ---------------------------------------------------------------- composing + routing
def run(text, answers, ctx=None):
    laws = laws_for(text, [ctx["offenes_gesetz"]] if ctx and ctx.get("offenes_gesetz") else [])
    _, _, secs = jev.build_request(text, ctx, laws)
    return jev.interpret(text, answers, laws, secs, ctx)


def test_confident_norm_opens():
    r = run("kündigungsschutz mieter § 30", {
        "art": ch(norm=0.95, gesetz=0.03, volltext=0.02), "gesetz": ch(MRG=0.9, ABGB=0.1),
        "gesetz_genannt": nl(0.93), "paragraph": ch(**{"30": 0.92, "keiner": 0.08}),
        "rechtsprechung": nl(0.1), "gericht": ch(ogh=0.5, vfgh=0.5), "gericht_genannt": nl(0.05)})
    assert r.route == "open"
    q = r.best.query
    assert q.kind is Kind.NORM and q.law == "MRG" and q.section == "30"
    assert r.best.p == 0.9 and r.summary == "Jev: Norm § 30 MRG · 0.90"


def test_medium_lists_alternatives():
    r = run("gewährleistung handy kaputt", {
        "art": ch(gesetz=0.6, norm=0.3, volltext=0.1), "gesetz": ch(VGG=0.55, ABGB=0.4, KSchG=0.05),
        "gesetz_genannt": nl(0.8), "rechtsprechung": nl(0.2), "gericht": ch(ogh=1.0),
        "gericht_genannt": nl(0.1)})
    assert r.route == "list"
    labels = [c.query.label() for c in r.candidates]
    assert labels[0] == "VGG (Gesetz)" and "ABGB (Gesetz)" in labels and len(labels) <= 3


def test_low_probability_is_fulltext():
    r = run("photovoltaik förderung gemeinde", {
        "art": ch(volltext=0.4, gesetz=0.35, norm=0.25), "gesetz": ch(ElWOG=0.3, ABGB=0.7),
        "gesetz_genannt": nl(0.2), "rechtsprechung": nl(0.1), "gericht": ch(ogh=1.0),
        "gericht_genannt": nl(0.0)})
    assert r.route == "fulltext"


def test_companion_noul_blocks_law_choice():
    # Choice always picks a law; the Noul says none is meant -> no law query
    r = run("hundehaltung", {
        "art": ch(gesetz=0.9, volltext=0.1), "gesetz": ch(ABGB=0.97, MRG=0.03),
        "gesetz_genannt": nl(0.05), "rechtsprechung": nl(0.0), "gericht": ch(ogh=1.0),
        "gericht_genannt": nl(0.0)})
    assert r.best.query.kind is Kind.SEARCH and r.route == "fulltext"


def test_caselaw_noul_turns_norm_into_decisions_with_court():
    r = run("vwgh judikatur zu 1295 abgb", {
        "art": ch(norm=0.85, entscheidung=0.15), "gesetz": ch(ABGB=0.97, MRG=0.03),
        "gesetz_genannt": nl(0.95), "paragraph": ch(**{"1295": 0.96, "keiner": 0.04}),
        "rechtsprechung": nl(0.92), "gericht": ch(vwgh=0.9, ogh=0.1), "gericht_genannt": nl(0.95)})
    q = r.best.query
    assert q.kind is Kind.DECISION and q.court == "Vwgh" and q.text == "1295 ABGB"
    assert r.route == "open"


def test_context_reference_uses_open_law():
    ctx = {"offenes_gesetz": "ABGB", "offenes_dokument": "§ 870 ABGB – Arglist"}
    r = run("und 879?", {
        "art": ch(norm=0.9, gesetz=0.1), "gesetz": ch(KSchG=0.6, ABGB=0.4), "gesetz_genannt": nl(0.3),
        "paragraph": ch(**{"879": 0.97, "keiner": 0.03}), "kontext_bezug": nl(0.93),
        "rechtsprechung": nl(0.05), "gericht": ch(ogh=1.0), "gericht_genannt": nl(0.0)}, ctx)
    q = r.best.query
    assert q.kind is Kind.NORM and q.law == "ABGB" and q.section == "879" and r.route == "open"


def test_eu_and_findok_mapping():
    r = run("rechtmäßigkeit datenverarbeitung art 6", {
        "art": ch(norm=0.9, eu_rechtsakt=0.1), "gesetz": ch(DSGVO=0.92, DSG=0.08), "gesetz_genannt": nl(0.9),
        "paragraph": ch(**{"6": 0.95, "keiner": 0.05}), "rechtsprechung": nl(0.0),
        "gericht": ch(eugh=1.0), "gericht_genannt": nl(0.0)})
    q = r.best.query
    assert q.kind is Kind.EU and q.celex == "32016R0679" and q.section == "6" and q.badge == "EU-VO"
    r = run("liebhaberei vermietung richtlinie", {
        "art": ch(findok_richtlinie=0.9, bfg=0.1), "gesetz": ch(LRL=0.9, EStR=0.1), "gesetz_genannt": nl(0.9),
        "rechtsprechung": nl(0.0), "gericht": ch(bfg=1.0), "gericht_genannt": nl(0.0)})
    assert r.best.query.kind is Kind.FINDOK and r.best.query.law == "LRL"
    r = run("eugh vorratsdaten", {
        "art": ch(eugh=0.95, entscheidung=0.05), "gesetz": ch(DSGVO=1.0), "gesetz_genannt": nl(0.1),
        "rechtsprechung": nl(0.9), "gericht": ch(eugh=1.0), "gericht_genannt": nl(0.9)})
    assert r.best.query.kind is Kind.EU and r.best.query.court == "C"


# ---------------------------------------------------------------- client: cache, timeout, errors
class FakeJev(jev.Interpreter):
    def __init__(self, store, answers=None, delay=0.0, exc=None):
        super().__init__(store)
        self.error = None
        self.calls = 0
        self.answers, self.delay, self.exc = answers, delay, exc

    async def _ask(self, state, questions):
        self.calls += 1
        if self.exc:
            raise self.exc
        await asyncio.sleep(self.delay)
        return self.answers, "jev-1.14.0"


NORM_ANSWERS = {"art": ch(norm=0.95, gesetz=0.05), "gesetz": ch(StGB=0.96, StPO=0.04),
                "gesetz_genannt": nl(0.9), "paragraph": ch(**{"3": 0.9, "keiner": 0.1}),
                "rechtsprechung": nl(0.0), "gericht": ch(ogh=1.0), "gericht_genannt": nl(0.0)}


async def test_cache_and_timeout_and_error():
    store = Store(":memory:")
    it = FakeJev(store, NORM_ANSWERS)
    r1 = await it.interpret("notwehr § 3")
    r2 = await it.interpret("notwehr § 3")
    assert it.calls == 1 and r2.cached and not r1.cached and r1.best.query.label() == "§ 3 StGB"
    slow = FakeJev(store, NORM_ANSWERS, delay=5)
    slow.timeout = 0.05
    assert await slow.interpret("etwas anderes") is None and "keine Antwort" in slow.error_last
    class TypeSafeAuthenticationError(Exception):
        pass
    bad = FakeJev(store, exc=TypeSafeAuthenticationError("401"))
    assert await bad.interpret("noch etwas") is None and not bad.available


def test_make_interpreter_modes(monkeypatch):
    store = Store(":memory:")
    monkeypatch.delenv("TYPESAFE_API_KEY", raising=False)
    monkeypatch.delenv("RIS_NAVIGATOR_AI", raising=False)
    it = make_interpreter(store)
    assert isinstance(it, jev.Interpreter) and not it.available
    monkeypatch.setenv("RIS_NAVIGATOR_AI", "off")
    assert not make_interpreter(store).available
    monkeypatch.setenv("RIS_NAVIGATOR_AI", "claude")
    assert make_interpreter(store).name == "Claude"


# ---------------------------------------------------------------- Navigator + app
class JevNav(Navigator):
    def __init__(self, store, answers):
        super().__init__(store)
        self.llm = FakeJev(store, answers)
        self.ran: list[Query] = []

    async def run(self, q):
        self.ran.append(q)
        if q.kind is Kind.SEARCH:
            return Outcome(q, message="Volltext offline")
        return Outcome(q, message="offline")       # not ok -> app shows a notification


async def test_navigator_routes():
    store = Store(":memory:")
    nav = JevNav(store, NORM_ANSWERS)
    # rules read this as a norm of the law 'was ist notwehr nach' -> not found -> Jev
    await nav.search("was ist notwehr nach § 3", context={"griffband": ["ABGB"]})
    assert nav.ran[0].law == "was ist notwehr nach"
    assert any(q.kind is Kind.NORM and q.law == "StGB" and q.section == "3" for q in nav.ran)
    medium = dict(NORM_ANSWERS, art=ch(norm=0.6, gesetz=0.4))
    nav = JevNav(store, medium)
    out = await nav.search("eine andere frage zu § 3 notwehr")
    assert out.hits and out.hits[0].meta["jev_query"].label() == "§ 3 StGB"
    assert out.hits[-1].meta["jev_query"].kind is Kind.SEARCH
    assert "unsicher" in out.query.note and "Jev:" in out.query.note
    await nav.aclose()


async def test_app_offers_jev_suggestions_and_runs_pick():
    from ris_tui.app import RisApp
    from ris_tui.screens import QuickSearchScreen, ResultsScreen
    store = Store(":memory:")
    store.set_setting("start_search", "0")
    nav = JevNav(store, dict(NORM_ANSWERS, art=ch(norm=0.6, gesetz=0.4)))
    app = RisApp(store, nav=nav)
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.press("slash", *"notwehr frage")
        await pilot.pause()
        assert isinstance(app.screen, QuickSearchScreen)
        assert "Jev versucht es genauer" in str(app.screen.query_one("#understood").render())
        await pilot.press("enter")
        await pilot.pause(0.4)
        assert isinstance(app.screen, ResultsScreen)
        assert "Jev:" in app.screen.title_text
        nav.ran.clear()
        await pilot.press("enter")
        await pilot.pause(0.4)
        assert nav.ran and nav.ran[0].law == "StGB" and nav.ran[0].section == "3"


def test_eval_set_is_answerable():
    """Every expected law of the live eval set is among the options Jev gets (offline check)."""
    import json
    from pathlib import Path
    rows = [json.loads(x) for x in (Path(__file__).parent / "jev_eval.jsonl").read_text().splitlines() if x]
    assert len(rows) >= 50
    for r in rows:
        assert r["expect"]["kind"] in jev.KINDS
        law = r["expect"]["law"]
        if law:
            ctx = [r["context"]["offenes_gesetz"]] if r.get("context") else []
            assert law in BY_KEY and law in [x.key for x in candidates(r["input"], None, ctx)], r["input"]
