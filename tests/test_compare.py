"""Fassungsvergleich: paragraph-aligned side-by-side (old ↔ geltend) next to the word-diff markup.

Real Fassungen in tests/fixtures/compare (scripts/dump_compare_fixtures.py): § 1 MRG (5 versions,
new Ziffern and Absätze), § 107 StGB (Abs. 4 aufgehoben), § 879 ABGB (only one version).
"""

import json
import os
from pathlib import Path

import pytest

from ris_core import Block, Document, Hit, Kind, Navigator, Store
from ris_core import history as hist
from ris_core.bridge import Bridge

FIX = Path(__file__).parent / "fixtures" / "compare"
REC = FIX / "rec"


def load_doc(d: dict) -> Document:
    h = d.get("hit")
    hit = None
    if h:
        hit = Hit(**dict(h, kind=Kind(h["kind"]), meta=h.get("meta") or {}))
    return Document(d["doc_id"], Kind(d["kind"]), d["title"], [Block(**b) for b in d["blocks"]], hit,
                    d.get("heading"))


def case(name: str, prev: bool = False):
    """Oldest (or, with prev, the previous) Fassung and the geltende one."""
    data = json.loads((FIX / f"{name}.json").read_text())
    vs = data["versions"]
    ci = next(i for i, v in enumerate(vs) if v["current"])
    cur = vs[ci]
    old = load_doc(data["docs"][vs[max(0, ci - 1) if prev else 0]["doc_id"]])
    new = load_doc(data["docs"][cur["doc_id"]])
    return data, old, new


def doc(*texts: str, doc_id="X") -> Document:
    return Document(doc_id, Kind.NORM, doc_id, [Block("abs", t) for t in texts], None)


# ---------------------------------------------------------------------- alignment


def test_align_equal_changed_added_removed():
    a = doc("§ 1. Titel", "(1) Die Frist beträgt zwei Wochen.", "(2) Wird gestrichen.", "(3) Bleibt.")
    b = doc("§ 1. Titel", "(1) Die Frist beträgt vier Wochen.", "(3) Bleibt.", "(4) Ganz neu eingefügt.")
    assert hist.align_blocks(a.blocks, b.blocks) == [(0, 0), (1, 1), (2, None), (3, 2), (None, 3)]


def test_align_does_not_pair_unrelated_paragraphs():
    a = doc("Der Mieter zahlt den Hauptmietzins monatlich im Voraus.")
    b = doc("Das Gericht entscheidet im Außerstreitverfahren über Anträge.")
    assert hist.align_blocks(a.blocks, b.blocks) == [(0, None), (None, 0)]


def test_align_inserted_paragraph_between_changed_ones():
    a = doc("1. Wohnungen im Rahmen des Betriebes eines Hotels.", "2. Dienstwohnungen.")
    b = doc("1. Wohnungen im Rahmen des Betriebes eines Hotels, Gasthofes.",
            "1a. Wohnräume karitativer Einrichtungen.", "2. Dienstwohnungen.")
    assert hist.align_blocks(a.blocks, b.blocks) == [(0, 0), (None, 1), (1, 2)]


def test_side_marks_inside_a_pair():
    s = hist.side_by_side(doc("(1) Die Frist beträgt zwei Wochen."), doc("(1) Die Frist beträgt vier Wochen."))
    (row,) = s["rows"]
    assert row["op"] == "~"
    assert [row["old"].text[m["start"]:m["end"]] for m in row["old_marks"]] == ["zwei"]
    assert [row["new"].text[m["start"]:m["end"]] for m in row["new_marks"]] == ["vier"]


def test_side_documents_have_equal_length_and_gaps():
    s = hist.side_by_side(doc("A bleibt.", "B fällt weg."), doc("A bleibt.", "C ist neu und ganz anders."))
    right, left, marks = hist.side_documents(s, "T", None)
    assert len(right.blocks) == len(left.blocks) == 3
    assert [b.style for b in right.blocks] == ["abs", "gap", "abs"]
    assert [b.style for b in left.blocks] == ["abs", "abs", "gap"]
    assert {(m["block"], m["side"], m["op"]) for m in marks} == {(1, "old", "-"), (2, "new", "+")}


# ---------------------------------------------------------------------- real Fassungen


def test_real_mrg_1_rows_line_up():
    _, old, new = case("mrg_1")
    rows = hist.side_by_side(old, new)["rows"]
    assert len(rows) >= len(new.blocks)
    added = [r["new"].text[:3] for r in rows if r["op"] == "+"]
    assert "1a." in added                        # Z 1a (karitative Einrichtungen) is new
    changed = next(r for r in rows if r["op"] == "~" and r["new"].text.startswith("(4)"))
    assert "16b" in [changed["new"].text[m["start"]:m["end"]] for m in changed["new_marks"]][0]
    same = [r for r in rows if r["op"] == "="]
    assert all(r["old"].text == r["new"].text for r in same) and len(same) >= 6
    # every old and every new block appears exactly once, in order
    assert [r["old"].text for r in rows if r["old"]] == [b.text for b in old.blocks]
    assert [r["new"].text for r in rows if r["new"]] == [b.text for b in new.blocks]


def test_real_stgb_107_repealed_paragraph():
    _, old, new = case("stgb_107")
    rows = hist.side_by_side(old, new)["rows"]
    removed = [r for r in rows if r["op"] == "-"]
    assert removed and removed[0]["old"].text.startswith("(4)")
    assert any(r["op"] == "+" and r["new"].text.startswith("(Anm.: Abs. 4 aufgehoben") for r in rows)


def test_real_stpo_108_merged_paragraphs_share_a_row():
    # 2015 → 2025: Abs. 3 and 4 became Abs. 4 (with new sentences), a new Abs. 1 shifts the rest
    _, old, new = case("stpo_108", prev=True)
    assert hist.align_blocks(old.blocks, new.blocks)[6] == ((5, 6), 6)
    rows = hist.side_by_side(old, new)["rows"]
    merged = next(r for r in rows if r["new"] is not None and r["new"].text.startswith("(4)"))
    assert merged["op"] == "~" and merged["old"].text.split("\n")[1].startswith("(4) Die Beschwerde")
    gone = [merged["old"].text[m["start"]:m["end"]] for m in merged["old_marks"]]
    assert "Die Beschwerde" not in " ".join(gone)  # the moved sentence is kept, not struck


def test_markup_groups_a_rewritten_phrase():
    _, old, new = case("stpo_108", prev=True)
    d = hist.diff_docs(old, new)
    abs3 = next(b for b in d["blocks"] if any(s["text"] == "(3)" and s["op"] == "+" for s in b["segs"]))
    segs = [(s["op"], s["text"]) for s in abs3["segs"]]
    assert ("-", "(2)") in segs                    # renumbered as a whole, not "(" "2" ")"
    assert ("+", " und kann sich auch") in segs    # one new phrase, not word by word
    assert ("+", "wegen einzelner Straftaten beziehen") in segs
    # markup and side-by-side align the paragraphs alike: a new block per new paragraph
    assert [b["style"] for b in d["blocks"] if any(s["op"] != "-" for s in b["segs"])] == [b.style for b in new.blocks]


def test_markup_never_splits_across_paragraphs():
    a = doc("§ 1. (1) Alt eins.", "(2) Bleibt gleich.")
    b = doc("§ 1. (1) Ganz neuer Absatz über etwas anderes.", "(2) Alt eins.", "(3) Bleibt gleich.")
    d = hist.diff_docs(a, b)
    for blk in d["blocks"]:
        assert "\x00" not in "".join(s["text"] for s in blk["segs"])
    assert "".join(s["text"] for s in d["blocks"][-1]["segs"] if s["op"] != "-") == "(3) Bleibt gleich."


def test_counts_agree_with_markup():
    _, old, new = case("mrg_1")
    d = hist.diff_docs(old, new)
    assert d["added"] > 0 and d["removed"] > 0


# ---------------------------------------------------------------------- bridge


async def bridge_with(name: str) -> tuple[Bridge, dict, Document, Document]:
    b = Bridge(Navigator(Store(":memory:")))
    b.units = "codepoint"
    data, old, new = case(name)
    b.remember_doc(old)
    b.remember_doc(new)
    return b, data, old, new


async def test_bridge_norm_diff_side_and_search_both_sides():
    b, data, old, new = await bridge_with("mrg_1")
    r = await b.dispatch("norm_diff", {"a": old.doc_id, "b": new.doc_id, "title": "T", "side": True}, None)
    side = r["side"]
    assert side["doc"]["doc_id"] == f"cmp:{old.doc_id}:{new.doc_id}"
    assert len(side["left"]) == len(side["doc"]["blocks"])
    for m in side["marks"]:
        blocks = side["left"] if m["side"] == "old" else side["doc"]["blocks"]
        assert m["op"] == ("-" if m["side"] == "old" else "+")
        assert blocks[m["block"]]["text"][m["start"]:m["end"]].strip()
    # without side the answer is the markup only (older clients)
    plain = await b.dispatch("norm_diff", {"a": old.doc_id, "b": new.doc_id}, None)
    assert "side" not in plain and plain["diff"]["added"] == r["diff"]["added"]
    # Strg+F in the side-by-side document finds text of both versions
    hits = []
    await b.dispatch("doc_search", {"doc_id": side["doc"]["doc_id"], "text": "Wohnungen in einem Wohnhaus"}, hits.extend)
    assert {h["side"] for h in hits} == {"old"}       # Z 2 old (4) – removed since
    hits = []
    await b.dispatch("doc_search", {"doc_id": side["doc"]["doc_id"], "text": "karitativ"}, hits.extend)
    assert {h["side"] for h in hits} == {"new"}
    hits = []
    await b.dispatch("doc_search", {"doc_id": side["doc"]["doc_id"], "text": "Geltungsbereich"}, hits.extend)
    assert [h["side"] for h in hits] == ["old", "new"] and hits[0]["block"] == hits[1]["block"]
    await b.nav.aclose()


async def test_hello_lists_compare_layout_setting():
    b = Bridge(Navigator(Store(":memory:")))
    await b.dispatch("set_setting", {"key": "compare_layout", "value": "markup"}, None)
    h = await b.dispatch("hello", {"units": "codepoint"}, None)
    assert h["settings"]["compare_layout"] == "markup" and h["version"] == "0.3.1"
    await b.nav.aclose()


async def test_hello_lists_split_setting_not_kodex():
    """The TUI restores its split view from ``split``; the Kodex settings are gone."""
    b = Bridge(Navigator(Store(":memory:")))
    state = '{"focus":0,"panes":[{"law":{"gesetzesnummer":"10002326"},"doc_id":"NOR238"},{}]}'
    await b.dispatch("set_setting", {"key": "split", "value": state}, None)
    await b.dispatch("set_setting", {"key": "mode", "value": "kodex"}, None)
    h = await b.dispatch("hello", {"units": "codepoint"}, None)
    assert h["settings"]["split"] == state
    assert "mode" not in h["settings"] and "col_width" not in h["settings"]
    await b.dispatch("set_setting", {"key": "split", "value": ""}, None)
    h = await b.dispatch("hello", {"units": "codepoint"}, None)
    assert not h["settings"]["split"]
    await b.nav.aclose()


# ---------------------------------------------------------------------- recordings for go test
# apps/tui replays these bridge answers (§ as opened, versions, version documents, comparison
# oldest ↔ geltend with side-by-side). REGEN=1 uv run pytest tests/test_compare.py

@pytest.mark.parametrize("name", ["mrg_1", "stgb_107", "abgb_879"])
async def test_recorded_compare_up_to_date(name):
    b, data, old, new = await bridge_with(name)
    law = load_doc(data["law"])
    rec = dict(law=b.ser_doc(law), versions=data["versions"],
               docs={k: b.ser_doc(load_doc(v)) for k, v in data["docs"].items()})
    if old.doc_id != new.doc_id:
        rec["compare"] = await b.dispatch("norm_diff", {"a": old.doc_id, "b": new.doc_id, "title": "Vergleich",
                                                        "side": True}, None)
    path = REC / f"{name}.json"
    if os.environ.get("REGEN"):
        REC.mkdir(exist_ok=True)
        path.write_text(json.dumps(rec, ensure_ascii=False, indent=1))
    assert json.loads(path.read_text()) == json.loads(json.dumps(rec)), f"{path} outdated – REGEN=1"
    await b.nav.aclose()
