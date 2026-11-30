"""JSON-RPC bridge (ris_core.bridge): envelope, cancel, units, TUI ops – offline."""

import asyncio
import json

import pytest

from ris_core import Block, Document, Hit, Kind, LawRef, LawSession, Navigator, Store, TocEntry
from ris_core.bridge import Bridge, find_sections, python_offset, serve, utf16_offset


class Pipe:
    """Feeds request lines to serve() and collects the replies."""

    def __init__(self):
        self.q: asyncio.Queue[str] = asyncio.Queue()
        self.out: list[dict] = []
        self.got = asyncio.Event()

    def send(self, obj) -> None:
        self.q.put_nowait(obj if isinstance(obj, str) else json.dumps(obj))

    def close(self) -> None:
        self.q.put_nowait("")

    async def read(self) -> str:
        return await self.q.get()

    def write(self, line: str) -> None:
        self.out.append(json.loads(line))
        self.got.set()

    async def wait_for(self, rid, key=("result", "error"), timeout=3.0) -> dict:
        async def look():
            while True:
                for m in self.out:
                    if m.get("id") == rid and any(k in m for k in key):
                        return m
                self.got.clear()
                await self.got.wait()
        return await asyncio.wait_for(look(), timeout)


def make_bridge() -> Bridge:
    store = Store(":memory:")
    nav = Navigator(store)
    return Bridge(nav)


@pytest.fixture
async def rpc():
    pipe = Pipe()
    bridge = make_bridge()
    task = asyncio.create_task(serve(pipe.read, pipe.write, bridge))
    yield pipe, bridge
    pipe.close()
    await asyncio.wait_for(task, 3)


async def test_hello_parse_and_errors(rpc):
    pipe, bridge = rpc
    pipe.send({"id": "1", "op": "hello", "data": {"units": "codepoint", "client": "test"}})
    r = await pipe.wait_for("1")
    assert r["result"]["protocol"] == 1
    assert "session_open" in r["result"]["ops"] and "search" in r["result"]["ops"]
    assert bridge.units == "codepoint"

    pipe.send({"id": "2", "op": "parse", "data": {"text": "533 abgb"}})
    q = (await pipe.wait_for("2"))["result"]["queries"][0]
    assert q["kind"] == "norm" and q["label"] == "§ 533 abgb".replace("abgb", q["law"])
    assert q["badge_label"] == "Gesetz"

    pipe.send({"id": "3", "op": "nope", "data": {}})
    e = await pipe.wait_for("3")
    assert "Unbekannter Befehl" in e["error"] and e["error_type"] == "ValueError"

    pipe.send("{kaputt")
    bad = await pipe.wait_for(None)
    assert bad["error_type"] == "ProtocolError"

    pipe.send({"id": "4", "op": "hello", "data": {"units": "bytes"}})
    assert "Einheit" in (await pipe.wait_for("4"))["error"]


async def test_cancel_ends_request_without_result(rpc, monkeypatch):
    pipe, bridge = rpc
    started = asyncio.Event()

    async def slow_search(text, use_ai=True, context=None):
        started.set()
        await asyncio.sleep(30)

    monkeypatch.setattr(bridge.nav, "search", slow_search)
    pipe.send({"id": "s", "op": "search", "data": {"text": "x"}})
    await asyncio.wait_for(started.wait(), 2)
    pipe.send({"cancel": "s"})
    pipe.send({"id": "p", "op": "ping"})
    await pipe.wait_for("p")
    await asyncio.sleep(0.05)
    assert not any(m.get("id") == "s" for m in pipe.out)


def test_offsets_roundtrip():
    text = "a𝔸ä b"            # 𝔸 is outside the BMP: 2 UTF-16 units, 1 code point
    assert utf16_offset(text, 2) == 3
    assert python_offset(text, 3) == 2
    for i in range(len(text) + 1):
        assert python_offset(text, utf16_offset(text, i)) == i


def law_fixture(bridge: Bridge, n=12, failing=("5",)):
    law = LawRef("1", "TEST", "Testgesetz")
    entries = [TocEntry(str(i), f"§ {i}", str(i)) for i in range(1, n + 1)]
    session = LawSession(law, entries, complete=True)

    async def open_law(law_, focus=None):
        return session

    async def law_document(s, idx):
        e = s.entries[idx]
        if e.doc_id in failing:
            raise ValueError("kaputt")
        hit = Hit(e.doc_id, Kind.NORM, "Testgesetz", e.section, gesetzesnummer="1", abbr="TEST",
                  section=e.section, section_num=e.section_num)
        return Document(e.doc_id, Kind.NORM, f"{e.section} TEST",
                        [Block("ptitle", e.section), Block("abs", f"Text 𝔸 mit Frist {e.doc_id}.")], hit)

    bridge.nav.open_law = open_law
    bridge.nav.law_document = law_document
    return law


async def test_session_window_placeholders_and_marks():
    b = make_bridge()
    b.units = "codepoint"
    law = law_fixture(b)
    focus = Hit("4", Kind.NORM, "Testgesetz", "§ 4", gesetzesnummer="1", section="§ 4")
    res = await b.session_open(law, focus=focus)
    assert res["index"] == 3
    assert [d["index"] for d in res["docs"]] == [2, 3, 4, 5, 6]
    placeholder = next(d["doc"] for d in res["docs"] if d["index"] == 4)
    assert placeholder["blocks"][1]["style"] == "note" and "nicht geladen" in placeholder["blocks"][1]["text"]
    assert res["errors"] == ["§ 5: ValueError: kaputt"]
    again = await b.dispatch("session_docs", {"key": "1", "indices": [4]}, None)
    assert again["errors"] == []                       # toast only once per §

    # mark "𝔸 mit" in § 4 – code point offsets 5..10 of "Text 𝔸 mit Frist 4."
    r = await b.dispatch("marks_add", {"doc_id": "4", "color": 2,
                                       "spans": [{"block": 1, "start": 4, "end": 11}]}, None)
    (hl,) = r["highlights"]
    assert (hl["start"], hl["end"], hl["text"]) == (5, 10, "𝔸 mit")   # whitespace trimmed
    b.units = "utf16"
    assert b.marks(b.doc("4"))[0]["end"] == 11
    r = await b.dispatch("marks_remove", {"doc_id": "4", "ids": [hl["id"]]}, None)
    assert r["highlights"] == []


async def test_marks_reanchor_after_amendment():
    b = make_bridge()
    b.units = "codepoint"
    hit = Hit("NEW", Kind.NORM, "T", "§ 1", gesetzesnummer="1", section="§ 1")
    b.store.highlight_add("OLD", "1", "§ 1", 0, 0, 5, 1, "Frist")
    doc = Document("NEW", Kind.NORM, "§ 1 T", [Block("abs", "Die Frist beträgt")], hit)
    (m,) = b.ser_doc(doc)["highlights"]
    assert (m["block"], m["start"], m["end"]) == (0, 4, 9)


async def test_search_law_streams_groups():
    b = make_bridge()
    b.units = "codepoint"
    law = law_fixture(b, n=20, failing=())
    await b.session_open(law)
    events = []
    res = await b.dispatch("session_search", {"key": "1", "start": "10", "text": "frist 1"}, events.append)
    groups = [e for e in events if isinstance(e, list)]
    found = [m["doc_id"] for g in groups for m in g]
    assert found[0] == "10" and set(found) == {"1", "10", "11", "12", "13", "14", "15", "16", "17",
                                                "18", "19"}
    assert groups[0][0]["start"] == 11            # "Text 𝔸 mit Frist 10." – code points
    assert any("progress" in e for e in events if isinstance(e, dict))
    assert res["checked"] == 20 and not res["limited"]


async def test_search_law_keeps_open_documents_cached(monkeypatch):
    """A whole-law search must not evict the §§ on screen (r/marks/history need them)."""
    import ris_core.bridge as bridge_mod
    monkeypatch.setattr(bridge_mod, "DOC_CACHE", 5)
    b = make_bridge()
    b.units = "codepoint"
    law = law_fixture(b, n=20, failing=())
    opened = await b.session_open(law)
    on_screen = [d["doc"]["doc_id"] for d in opened["docs"]]
    await b.dispatch("session_search", {"key": "1", "start": on_screen[0], "text": "frist"}, lambda e: None)
    assert all(doc_id in b.docs for doc_id in on_screen)
    await b.dispatch("references", {"key": "1", "doc_id": on_screen[0]}, None)   # no KeyError / None


def test_find_sections():
    entries = [TocEntry(str(i), f"§ {i}", str(i), heading=h) for i, h in
               [(1, "Geltungsbereich"), (25, None), ("25a", "Frist"), (250, None)]]
    entries.append(TocEntry("A7", "Artikel 7", "7", heading="Gleichheit"))
    assert [entries[i].doc_id for i in find_sections(entries, "§ 25 a")] == ["25a"]
    assert [entries[i].doc_id for i in find_sections(entries, "25")][:1] == ["25"]
    assert [entries[i].doc_id for i in find_sections(entries, "Art. 7")] == ["A7"]
    assert [entries[i].doc_id for i in find_sections(entries, "frist")] == ["25a"]


async def test_outcome_serialisation_with_jev_query_roundtrip():
    from ris_core import Query
    from ris_core.bridge import hit_from, ser_hit
    q = Query(Kind.NORM, law="ABGB", section="879")
    h = Hit("jev:0", Kind.NORM, "§ 879 ABGB", "Vorschlag", meta={"jev_query": q})
    d = json.loads(json.dumps(ser_hit(h)))
    assert d["meta"]["jev_query"]["kind"] == "norm" and d["badge_label"] == "Gesetz"
    back = hit_from(d)
    assert back.meta["jev_query"] == q and back.kind is Kind.NORM


async def test_projects_and_items(monkeypatch):
    b = make_bridge()
    b.units = "codepoint"
    law = law_fixture(b, failing=())
    res = await b.session_open(law)
    lib = await b.dispatch("project_add_current", {"key": res["session"]["key"]}, None)
    assert lib["added"] == "TEST" and lib["items"][0]["ref"] == "1"
    item = lib["items"][0]["id"]
    b.store.set_setting("pos:1", "7")
    opened = await b.dispatch("item_open", {"id": item}, None)
    assert opened["kind"] == "law" and opened["index"] == 6          # resumes at § 7
    lib = await b.dispatch("projects", {"op": "new", "name": "Steuer"}, None)
    assert any(p["name"] == "Steuer" and p["id"] == lib["active"] for p in lib["projects"])
    assert all("count" in p for p in lib["projects"])


async def test_item_copy_and_move_to_other_project():
    b = make_bridge()
    law = law_fixture(b, failing=())
    res = await b.session_open(law)
    lib = await b.dispatch("project_add_current", {"key": res["session"]["key"]}, None)
    home, item = lib["active"], lib["items"][0]["id"]
    other = (await b.dispatch("projects", {"op": "new", "name": "Steuer"}, None))["active"]
    await b.dispatch("projects", {"op": "open", "id": home}, None)
    lib = await b.dispatch("item_copy", {"id": item, "project": other}, None)
    assert lib["active"] == home and [i["ref"] for i in lib["items"]] == ["1"]   # copy: stays here
    assert [i.ref for i in b.store.project_items(other)] == ["1"]
    lib = await b.dispatch("item_copy", {"id": item, "project": other, "move": True}, None)
    assert lib["items"] == [] and len(b.store.project_items(other)) == 1         # no duplicate
    with pytest.raises(KeyError):
        await b.dispatch("item_copy", {"id": 999, "project": other}, None)


# ---------------------------------------------------------------------- Strg+F: whole law
def whole_law(bridge: Bridge):
    law = LawRef("9", "TG", "Testgesetz")
    entries = [TocEntry("D1", "§ 1", "1", heading="Geltungsbereich"),
               TocEntry("D879", "§ 879", "879", heading="Ungültige Verträge"),
               TocEntry("D879a", "§ 879a", "879", heading=None),            # heading not loaded yet
               TocEntry("A7", "Artikel 7", "7", heading="Gleichheit"),
               TocEntry("ANL2", "Anlage 2", "2", heading="Tarif")]
    session = LawSession(law, entries, complete=True)
    texts = {
        "D1": [Block("h1", "Erster Teil"), Block("h2", "1. Hauptstück Allgemeines"),
               Block("ptitle", "Geltungsbereich"), Block("abs", "§ 1. Dieses Gesetz gilt für Verträge.")],
        "D879": [Block("ptitle", "Ungültige Verträge"),
                 Block("abs", "§ 879. (1) Ein Vertrag, der gegen die guten\nSitten verstößt, ist nichtig.")],
        "D879a": [Block("h1", "Zweiter Teil"), Block("h2", "17. Hauptstück"), Block("h3", "Verträge im Fernabsatz"),
                  Block("abs", "§ 879a. Siehe § 879 Abs. 1.")],
        "A7": [Block("ptitle", "Gleichheit"), Block("abs", "Art. 7. Alle Staatsbürger sind vor dem Gesetz gleich.")],
        "ANL2": [Block("h2", "Anlage 2 Tarif"), Block("table", "Stufe │ Satz")],
    }
    loaded = []

    async def open_law(law_, focus=None):
        return session

    async def law_document(s, idx):
        e = s.entries[idx]
        loaded.append(e.doc_id)
        hit = Hit(e.doc_id, Kind.NORM, "Testgesetz", e.section, gesetzesnummer="9", abbr="TG", section=e.section)
        return Document(e.doc_id, Kind.NORM, f"{e.section} TG", texts[e.doc_id], hit)

    bridge.nav.open_law = open_law
    bridge.nav.law_document = law_document
    return law, loaded


async def search_all(b, text, start=None):
    events = []
    done = await b.dispatch("session_search", {"key": "9", "text": text, "start": start}, events.append)
    return [m for e in events if isinstance(e, list) for m in e], done


async def test_law_search_covers_designations_headings_and_unloaded_text():
    b = make_bridge()
    b.units = "codepoint"
    law, loaded = whole_law(b)
    await b.dispatch("session_open", {"law": {"gesetzesnummer": "9", "abbr": "TG", "title": "T"}}, None)
    loaded.clear()

    ms, done = await search_all(b, "§ 879")
    assert [(m["kind"], m["doc_id"]) for m in ms[:2]] == [("section", "D879"), ("section", "D879a")]
    assert ("text", "D879a") in [(m["kind"], m["doc_id"]) for m in ms]     # 'Siehe § 879 Abs. 1'
    assert not any(m["kind"] == "text" and m["doc_id"] == "D879" for m in ms)   # designation not doubled
    assert set(loaded) == {"D1", "D879", "D879a", "A7", "ANL2"}             # whole law loaded
    assert done["matches"] == len(ms) and not done["limited"]

    ms, _ = await search_all(b, "879a")
    assert ms[0]["kind"] == "section" and ms[0]["doc_id"] == "D879a" and ms[0]["block"] == -1
    assert len(ms) == 1                     # '§ 879a. …' after three heading blocks is not a 2nd hit
    ms, _ = await search_all(b, "§879")
    assert {m["doc_id"] for m in ms if m["kind"] == "section"} == {"D879", "D879a"}
    ms, _ = await search_all(b, "Art. 7")
    assert ms[0]["kind"] == "section" and ms[0]["doc_id"] == "A7"
    assert any(m["kind"] == "text" and m["doc_id"] == "A7" for m in ms) is False   # 'Art. 7.' = designation
    ms, _ = await search_all(b, "Anlage 2")
    assert ms[0]["kind"] == "section" and ms[0]["doc_id"] == "ANL2"

    # headings: TOC heading once (not again as ptitle), Teil/Hauptstück from the text
    ms, _ = await search_all(b, "ungültige")
    assert [(m["kind"], m["block"]) for m in ms] == [("heading", -1)]
    ms, _ = await search_all(b, "hauptstück")
    assert ms[0]["kind"] == "heading" and ms[0]["block"] == 1
    ms, _ = await search_all(b, "fernabsatz")                     # heading of a § not yet in the TOC
    assert ms[0]["kind"] == "heading" and ms[0]["doc_id"] == "D879a"

    # whitespace-insensitive, excerpt marks the hit
    (m,) = [x for x in (await search_all(b, "guten sitten"))[0]]
    assert m["kind"] == "text" and m["excerpt"][m["excerpt_start"]:m["excerpt_end"]] == "guten Sitten"
    text = "§ 879. (1) Ein Vertrag, der gegen die guten\nSitten verstößt, ist nichtig."
    assert text[m["start"]:m["end"]] == "guten\nSitten"

    # from the reading position on, wrapping around
    ms, _ = await search_all(b, "verträge", start="D879a")
    assert ms[0]["kind"] == "heading" and ms[0]["doc_id"] == "D879"     # TOC hits first
    text_docs = [m["doc_id"] for m in ms if m["kind"] != "heading" or m["block"] >= 0]
    assert text_docs[0] == "D879a" and text_docs[-1] in ("D1", "D879")



async def test_ai_key_from_settings_rebuilds_the_interpreter(monkeypatch):
    """The API key from the settings dialog wins over the environment; saving it rebuilds Jev."""
    monkeypatch.delenv("RIS_NAVIGATOR_AI", raising=False)
    monkeypatch.setenv("TYPESAFE_API_KEY", "env-key")
    b = make_bridge()
    assert b.nav.llm.api_key == "env-key"
    old = b.nav.llm
    assert await b.op_set_setting({"key": "typesafe_api_key", "value": " ui-key "}, None) is True
    assert b.nav.llm is not old
    assert b.nav.llm.api_key == "ui-key"
    hello = await b.op_hello({}, None)
    assert "typesafe_api_key" not in hello["settings"]
    monkeypatch.delenv("TYPESAFE_API_KEY")
    await b.op_set_setting({"key": "typesafe_api_key", "value": ""}, None)
    assert b.nav.llm.api_key == ""
    assert not b.nav.llm.available
    await b.nav.aclose()


def test_web_allows_the_project_view_setting():
    from ris_core.web import allowed_setting
    assert allowed_setting("split") and allowed_setting("view:12")
    assert not allowed_setting("view:x") and not allowed_setting("typesafe_api_key") and not allowed_setting(None)
