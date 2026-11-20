"""Export on device A → import on device B gives the same state (plan 4.5)."""

import json

import pytest

from ris_core import Store
from ris_core import history as hist
from ris_core.bridge import Bridge, Navigator
from ris_core.userdata import UserDataError, export, import_


def device_a() -> Store:
    st = Store(":memory:")
    st.highlight_add("NOR40000001", "10001622", "§ 879", 1, 4, 20, 2, "gegen die guten Sitten", "wichtig")
    st.highlight_add("JJT_20200101_OGH0002_0010OB00001_20A0000_000", None, None, 3, 0, 9, 1, "Rechtssatz")
    st.set_setting("doc:JJT_20200101_OGH0002_0010OB00001_20A0000_000",
                   json.dumps({"kind": "decision", "title": "1 Ob 1/20a", "court_app": "Justiz"}))
    pid = st.project_create("Mandat Müller")
    st.project_add(pid, "law", "10001622", "ABGB", "Allgemeines bürgerliches Gesetzbuch")
    st.project_add(pid, "doc", "JJT_x", "1 Ob 1/20a", json.dumps({"kind": "decision"}))
    st.project_create("Allgemein")
    st.set_setting("project", str(pid))
    db = hist._watch_db(st)
    with db:
        db.execute("INSERT INTO watch (kind, gesetzesnummer, section, doc_id, label, typ, seen, seen_doc,"
                   " current, current_doc, created) VALUES ('norm','10001622','§ 879','NOR40000001',"
                   "'§ 879 ABGB','Paragraph','BGBl. I Nr. 1/2020','NOR40000001','BGBl. I Nr. 1/2020',"
                   "'NOR40000001', 1700000000)")
    return st


def comparable(d: dict) -> dict:
    return {k: v for k, v in d.items() if k != "exported"}


def test_export_import_same_state():
    a = device_a()
    data = json.loads(json.dumps(export(a, "0.3.1")))       # through a file
    b = Store(":memory:")
    added = import_(b, data)
    assert added == dict(highlights=2, projects=2, items=2, watchlist=1)
    assert comparable(export(b, "0.3.1")) == comparable(data)
    assert b.setting("project") == str(b.db.execute("SELECT id FROM projects WHERE name='Mandat Müller'").fetchone()[0])
    assert b.setting("doc:JJT_20200101_OGH0002_0010OB00001_20A0000_000")
    # importing again changes nothing
    assert import_(b, data) == dict(highlights=0, projects=0, items=0, watchlist=0)
    assert comparable(export(b, "0.3.1")) == comparable(data)


def test_import_merges_into_existing_data():
    b = Store(":memory:")
    b.highlight_add("NOR1", "1", "§ 1", 0, 0, 3, 1, "abc")
    pid = b.project_create("Mandat Müller")
    b.project_add(pid, "law", "99", "XG", None)
    import_(b, export(device_a()))
    out = export(b)
    assert len(out["highlights"]) == 3
    proj = next(p for p in out["projects"] if p["name"] == "Mandat Müller")
    assert [i["label"] for i in proj["items"]] == ["XG", "ABGB", "1 Ob 1/20a"]


@pytest.mark.parametrize("bad", [
    {}, {"format": "other"}, {"format": "lexnav-userdata", "version": 99},
    {"format": "lexnav-userdata", "version": 1, "highlights": "x"},
    {"format": "lexnav-userdata", "version": 1, "highlights": [{"doc_id": "x", "block": "1"}]},
    {"format": "lexnav-userdata", "version": 1, "projects": [{"name": "p", "items": [{"kind": "evil", "ref": "r", "label": "l"}]}]},
])
def test_invalid_file_changes_nothing(bad):
    b = Store(":memory:")
    with pytest.raises(UserDataError):
        import_(b, bad)
    assert b.db.execute("SELECT COUNT(*) FROM highlights").fetchone()[0] == 0
    assert b.db.execute("SELECT COUNT(*) FROM projects").fetchone()[0] == 0


async def test_bridge_ops_roundtrip():
    a = Bridge(Navigator(device_a()))
    data = await a.dispatch("data_export", {}, None)
    b = Bridge(Navigator(Store(":memory:")))
    res = await b.dispatch("data_import", {"data": data}, None)
    assert res["added"]["highlights"] == 2
    assert [w["label"] for w in res["watchlist"]] == ["§ 879 ABGB"]
    assert {p["name"] for p in res["library"]["projects"]} == {"Mandat Müller", "Allgemein"}
    await a.nav.aclose()
    await b.nav.aclose()


@pytest.mark.parametrize("url", ["http://www.ris.bka.gv.at/x", "https://evil.example/x",
                                 "https://www.ris.bka.gv.at.evil.example/x", "https://u@www.ris.bka.gv.at/x",
                                 "file:///etc/passwd", "https://www.ris.bka.gv.at:8443/x", 5])
def test_import_rejects_foreign_urls(url):
    info = json.dumps({"kind": "decision", "xml_url": url})
    base = {"format": "lexnav-userdata", "version": 1}
    for bad in ({**base, "documents": {"D1": info}},
                {**base, "projects": [{"name": "p", "items": [{"kind": "doc", "ref": "D1", "label": "l", "title": info}]}]}):
        b = Store(":memory:")
        with pytest.raises(UserDataError):
            import_(b, bad)
        assert b.db.execute("SELECT COUNT(*) FROM projects").fetchone()[0] == 0
        assert b.setting("doc:D1") is None


def test_import_strips_unknown_info_keys():
    info = json.dumps({"kind": "decision", "xml_url": "https://www.ris.bka.gv.at/Dokument.wxe", "evil": "x",
                       "meta": {"celex": "32016R0679", "other": "y"}})
    b = Store(":memory:")
    import_(b, {"format": "lexnav-userdata", "version": 1, "documents": {"D1": info}})
    d = json.loads(b.setting("doc:D1"))
    assert "evil" not in d and d["meta"] == {"celex": "32016R0679"}
