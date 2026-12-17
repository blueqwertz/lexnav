"""The golden cases: typical requests for every op of ``Bridge.OPS``.

Recorded with ``uv run --locked --extra web python scripts/golden.py`` into
tests/fixtures/golden/<name>.json (see tests/golden_harness.py for the format). The laws are
small on purpose (FAGG: 30 §§), so whole-law ops stay small fixtures.
"""

from __future__ import annotations

from typing import Any

from golden_harness import Case, Ref

FINDOK_DOWN = {"method": "GET", "url": "https://findok.bmf.gv.at/findok/api/", "prefix": True, "status": 502,
               "headers": {}, "text": "", "synthetic": "Findok antwortet mit HTTP 502 (Ausfall, Schritt 4.1)"}
RIS_DOC_DOWN = {"method": "GET", "url": "https://ogd.ris.bka.gv.at/Dokumente/Justiz/JJT_20250522_OGH0002_0040OB00008_25T0000_000/",
                "prefix": True, "status": 503, "headers": {"retry-after": "0"}, "text": "",
                "synthetic": "RIS-Dokument antwortet mit HTTP 503 (nach dem Backoff: SourceUnavailable)"}


class Steps:
    """Builds the steps of a case with request ids '1', '2', …"""

    def __init__(self) -> None:
        self.n = 0
        self.steps: list[list[Any]] = []
        self.unordered: dict[int, str] = {}

    def line(self, op: str, data: dict | None = None, rid: str | None = None) -> dict:
        if rid is None:
            self.n += 1
            rid = str(self.n)
        return {"id": rid, "op": op, "data": data or {}}

    def __call__(self, op: str, data: dict | None = None, unordered: str = "") -> str:
        line = self.line(op, data)
        if unordered:
            self.unordered[len(self.steps)] = unordered
        self.steps.append([line])
        return line["id"]

    def batch(self, *lines: Any) -> None:
        self.steps.append(list(lines))


def protocol() -> Case:
    s = Steps()
    s("hello", {"units": "codepoint", "client": "golden"})
    s("hello", {"units": "bytes"})
    s("nope")
    s.batch("{kaputt")
    s("ping")
    for text in ("533 abgb", "art 6 dsgvo", "4 Ob 8/25t", "RS0038461", "BGBl I 2018/32", "EStR Rz 102",
                 "rv 1 d.B. xxviii", "C-311/18", "liebhaberei", "§§ 1 f mrg", ""):
        s("parse", {"text": text})
    s("settings", {"keys": ["theme", "split"]})
    s("set_setting", {"key": "theme", "value": "dark"})
    s("set_setting", {"key": "split", "value": 1})
    s("settings", {"keys": ["theme", "split", "unbekannt"]})
    s("history")
    s("context")
    s("hello", {})
    return Case("protocol", "Umschlag und Ops ohne Quelle: hello und Einheiten, unbekannter Befehl, "
                            "ungültiges JSON, ping, parse, Einstellungen, leere Historie", s.steps)


def cancel() -> Case:
    s = Steps()
    s("hello", {"units": "utf16"})
    s.batch(s.line("search", {"text": "5 fagg", "ai": False}, "s"), {"cancel": "s"}, s.line("ping", rid="p"))
    s.batch(s.line("search", {"text": "5 fagg", "ai": False}, "d"),
            s.line("search", {"text": "5 fagg", "ai": False}, "d"))
    s.batch({"cancel": "unbekannt"}, s.line("ping", rid="q"))
    return Case("cancel", "Abbruch ohne Ergebnis, doppelte Anfrage-ID, Abbruch einer unbekannten ID", s.steps)


def search() -> Case:
    s = Steps()
    s("hello", {"units": "utf16"})
    for text in ("533 abgb", "5 fagg", "4 Ob 8/25t", "RS0038461", "BGBl I 2018/32", "art 6 dsgvo", "C-311/18",
                 "LRL Rz 1", "rv 1 d.B. xxviii", "liebhaberei", "1 vg", "§ 1 gibtsnicht"):
        s("search", {"text": text, "ai": False})
    vg = s("search", {"text": "1 vg", "ai": False, "context": {"offen": "FAGG"}})
    s("choose_law", {"query": Ref(vg, "result.query"), "law": Ref(vg, "result.laws.1")})
    s("choose_norm", {"query": Ref(vg, "result.query"), "law": Ref(vg, "result.laws.1")})
    law = s("parse", {"text": "fagg"})
    s("run_query", {"query": Ref(law, "result.queries.0")})
    s("choose_law", {"query": Ref(law, "result.queries.0"), "law": {"gesetzesnummer": "20008847", "abbr": "FAGG",
                                                                    "title": "Fern- und Auswärtsgeschäfte-Gesetz"}})
    s("remember_law", {"query": {"kind": "law", "law": "Fernabsatz"},
                       "law": {"gesetzesnummer": "20008847", "abbr": "FAGG", "title": "Fern- und Auswärtsgeschäfte-Gesetz",
                               "typ": "BG"}})
    s("search", {"text": "3 fernabsatz", "ai": False})
    s("open_law_name", {"name": "Konsumentenschutzgesetzes"})
    s("open_law_name", {"name": "Gibtsnichtgesetz 1999"})
    s("history", {"limit": 5})
    s("history")
    s("context")
    return Case("search", "Quick Search über alle Quellen, mehrdeutiges Gesetz, Auswahl, Historie und Kontext", s.steps)


def law_session() -> Case:
    s = Steps()
    s("hello", {"units": "codepoint"})
    hit = s("search", {"text": "5 fagg", "ai": False})
    opened = s("session_open", {"law": Ref(hit, "result.law"), "focus": Ref(hit, "result.open_hit")})
    key = Ref(opened, "result.session.key")
    doc = Ref(opened, "result.docs.1.doc.doc_id")
    s("session_docs", {"key": key, "indices": [0, 6, 7, 99]})
    s("session_toc", {"key": key})
    s("session_headings", {"key": key, "around": 4, "limit": 12})
    s("session_prefetch", {"key": key, "index": 4, "radius": 2})
    s("session_find", {"key": key, "text": "11"})
    s("session_find", {"key": key, "text": "§ 5"})
    s("session_find", {"key": key, "text": "rücktritt"})
    s("session_search", {"key": key, "start": doc, "text": "Rücktritt"})
    s("session_search", {"key": key, "text": "§ 11"})
    s("doc_search", {"doc_id": doc, "text": "Verbraucher"})
    s("references", {"key": key, "doc_id": doc})
    s("record_position", {"law": "20008847", "doc_id": doc})
    s("session_open", {"law": Ref(hit, "result.law"), "resume": True})
    s("session_open", {"law": Ref(hit, "result.law"), "focus_doc": doc})
    s("citation", {"doc_id": doc})
    s("norm_info", {"doc_id": doc})
    s("session_docs", {"key": "gibtsnicht", "indices": [0]})
    s("citation", {"doc_id": "gibtsnicht"})
    return Case("law_session", "Lesen eines ganzen Gesetzes (FAGG): Fenster, Inhaltsverzeichnis, Überschriften, "
                               "Strg+G, Strg+F im Gesetz und im Dokument, Verweise, Leseposition", s.steps)


def marks_projects() -> Case:
    s = Steps()
    s("hello", {"units": "utf16"})
    hit = s("search", {"text": "5 fagg", "ai": False})
    opened = s("session_open", {"law": Ref(hit, "result.law"), "focus": Ref(hit, "result.open_hit")})
    key = Ref(opened, "result.session.key")
    doc = Ref(opened, "result.docs.1.doc.doc_id")
    added = s("marks_add", {"doc_id": doc, "color": 1, "spans": [{"block": 1, "start": 0, "end": 12},
                                                                 {"block": 2, "start": 3, "end": 3}]})
    s("marks_add", {"doc_id": doc, "color": 3, "spans": [{"block": 1, "start": 13, "end": 30}]})
    s("marks_remove", {"doc_id": doc, "ids": [Ref(added, "result.ids.0")]})
    s("highlights_all")
    dec = s("search", {"text": "4 Ob 8/25t", "ai": False})
    d = s("open_doc", {"hit": Ref(dec, "result.open_hit")})
    s("marks_add", {"doc_id": Ref(d, "result.doc.doc_id"), "color": 2, "spans": [{"block": 6, "start": 0, "end": 20}]})
    marks = s("highlights_all")
    s("highlight_open", {"id": Ref(marks, "result.0.id")})
    s("highlight_open", {"id": Ref(marks, "result.1.id")})
    s("highlight_open", {"id": 999})
    s("library")
    s("project_add_current", {"key": key})
    s("project_add_current", {"doc_id": Ref(d, "result.doc.doc_id")})
    lib = s("projects", {"op": "new", "name": "Steuer"})
    s("project_add_current", {"key": key})
    first = s("projects", {"op": "open", "id": Ref(lib, "result.projects.0.id")})
    s("item_move", {"id": Ref(first, "result.items.1.id"), "delta": -1})
    s("item_copy", {"id": Ref(first, "result.items.0.id"), "project": Ref(lib, "result.active")})
    s("item_copy", {"id": Ref(first, "result.items.1.id"), "project": Ref(lib, "result.active"), "move": True})
    s("item_copy", {"id": 999, "project": Ref(lib, "result.active")})
    s("item_open", {"id": Ref(first, "result.items.0.id")})
    s("record_position", {"law": "20008847", "doc_id": doc})
    other = s("projects", {"op": "open", "id": Ref(lib, "result.active")})
    s("item_open", {"id": Ref(other, "result.items.0.id")})
    s("item_open", {"id": Ref(other, "result.items.1.id")})
    s("projects", {"op": "remove_item", "id": Ref(other, "result.items.0.id")})
    s("projects", {"op": "delete", "id": Ref(lib, "result.active")})
    s("library")
    exported = s("data_export")
    s("data_import", {"data": Ref(exported, "result")})
    s("data_import", {"data": {
        "format": "lexnav-userdata", "version": 1, "exported": "2026-11-20T12:00:00Z", "app": "0.3.1",
        "highlights": [{"doc_id": "NOR40162332", "gesetzesnummer": "20008847", "section": "§ 6", "block": 1,
                        "start": 0, "end": 5, "color": 4, "text": "Der U", "note": "importiert", "created": 1.5}],
        "projects": [{"name": "Import", "created": 2.5, "items": [
            {"kind": "law", "ref": "10001622", "label": "ABGB", "title": "Allgemeines bürgerliches Gesetzbuch"},
            {"kind": "doc", "ref": "X1", "label": "Dok",
             "title": "{\"xml_url\": \"https://www.ris.bka.gv.at/x.xml\", \"kind\": \"decision\", \"extra\": 1}"}]}],
        "active_project": "Import",
        "watchlist": [{"kind": "norm", "gesetzesnummer": "20008847", "section": "§ 6", "doc_id": "NOR40162332",
                       "label": "§ 6 FAGG", "typ": "Paragraph", "seen": "BGBl. I Nr. 33/2014", "seen_doc": "NOR40162332",
                       "created": 3.5}],
        "documents": {}}})
    s("data_import", {"data": {"format": "lexnav-userdata", "version": 1,
                               "documents": {"X": "{\"xml_url\": \"https://evil.example/x\"}"}}})
    s("data_import", {"data": {"format": "lexnav-userdata", "version": 99}})
    s("data_import", {"data": {"format": "etwas"}})
    s("data_export")
    s("highlights_all")
    return Case("marks_projects", "Markierungen (UTF-16), Projekte und Griffband, Öffnen aus Register und "
                                  "Markierung, Export und Import mit ungültigen Dateien", s.steps)


def versions() -> Case:
    s = Steps()
    s("hello", {"units": "codepoint"})
    hit = s("search", {"text": "1 mrg", "ai": False})
    opened = s("session_open", {"law": Ref(hit, "result.law"), "focus": Ref(hit, "result.open_hit")})
    doc = Ref(opened, "result.docs.1.doc.doc_id")
    s("norm_info", {"doc_id": doc})
    s("citation", {"doc_id": doc})
    hist = s("norm_history", {"doc_id": doc})
    s("norm_history", {"doc_id": doc, "refresh": True})
    s("norm_version", {"hit": Ref(hist, "result.0.hit")})
    s("norm_version", {"hit": Ref(hist, "result.1.hit")})
    s("norm_diff", {"a": Ref(hist, "result.0.doc_id"), "b": doc})
    side = s("norm_diff", {"a": Ref(hist, "result.1.doc_id"), "b": doc, "side": True, "title": "Vergleich"})
    s("doc_search", {"doc_id": Ref(side, "result.side.doc.doc_id"), "text": "Vertrag"})
    s("references", {"key": Ref(opened, "result.session.key"), "doc_id": doc})
    s("law_at", {"law": Ref(hit, "result.law"), "date": "2010-01-01", "section": "§ 1"})
    fagg = s("search", {"text": "5 fagg", "ai": False})
    s("law_at", {"law": Ref(fagg, "result.law"), "date": "2015-01-01"})
    return Case("versions", "Fassungen eines § (1 MRG): Info, Zitat, Historie, Fassung, Diff (Markup und "
                            "side-by-side mit Strg+F), Verweise mit BGBl/RV, Gesetz zum Stichtag", s.steps)


def judikatur() -> Case:
    s = Steps()
    s("hello", {"units": "utf16"})
    hit = s("search", {"text": "5 fagg", "ai": False})
    opened = s("session_open", {"law": Ref(hit, "result.law"), "focus": Ref(hit, "result.open_hit")})
    doc = Ref(opened, "result.docs.1.doc.doc_id")
    s("judikatur", {"doc_id": doc}, unordered="die vier Gerichte werden parallel abgefragt; die Reihenfolge "
                                              "der Ereignisse hängt davon ab, welche Antwort zuerst kommt")
    s("judikatur", {"doc_id": doc})
    dec = s("search", {"text": "4 Ob 8/25t", "ai": False})
    s("summary", {"hit": Ref(dec, "result.open_hit")})
    return Case("judikatur", "Judikatur zum § (vier Gerichte parallel, aus dem Cache) und die pausierte "
                             "Zusammenfassung", s.steps, s.unordered)


def watchlist() -> Case:
    s = Steps()
    s("hello", {"units": "utf16"})
    hit = s("search", {"text": "5 fagg", "ai": False})
    opened = s("session_open", {"law": Ref(hit, "result.law"), "focus": Ref(hit, "result.open_hit")})
    key = Ref(opened, "result.session.key")
    doc = Ref(opened, "result.docs.1.doc.doc_id")
    s("watch_list")
    s("watch_add", {"doc_id": doc})
    s("watch_add", {"key": key})
    s("watch_toggle", {"doc_id": doc})
    s("watch_toggle", {"doc_id": doc})
    s("watch_toggle", {"key": key, "law": True})
    s("session_toc", {"key": key})
    s("watch_toggle", {"key": key, "law": True})
    checked = s("watch_check", {"force": True}, unordered="die Einträge werden parallel geprüft")
    s("watch_check")
    s("watch_seen", {"id": Ref(checked, "result.list.0.id")})
    s("watch_remove", {"id": Ref(checked, "result.list.0.id")})
    s("watch_list")
    dec = s("search", {"text": "4 Ob 8/25t", "ai": False})
    d = s("open_doc", {"hit": Ref(dec, "result.open_hit")})
    s("watch_add", {"doc_id": Ref(d, "result.doc.doc_id")})
    return Case("watchlist", "Watchlist: § und Gesetz beobachten, umschalten, prüfen, gesehen, entfernen", s.steps,
                s.unordered)


def other_sources() -> Case:
    s = Steps()
    s("hello", {"units": "utf16"})
    for text, find in (("4 Ob 8/25t", "Revision"), ("RS0038461", "Arbeitsvertrag"), ("BGBl I 2024/1", "Artikel 1"),
                       ("C-311/18", "45")):
        hit = s("search", {"text": text, "ai": False})
        d = s("open_doc", {"hit": Ref(hit, "result.open_hit")})
        s("references", {"doc_id": Ref(d, "result.doc.doc_id")})
        s("citation", {"doc_id": Ref(d, "result.doc.doc_id")})
        s("doc_search", {"doc_id": Ref(d, "result.doc.doc_id"), "text": find})
    for text in ("art 6 dsgvo", "LRL Rz 1", "rv 1 d.B. xxviii"):
        hit = s("search", {"text": text, "ai": False})
        opened = s("open_doc", {"hit": Ref(hit, "result.open_hit")})
        s("session_toc", {"key": Ref(opened, "result.session.key")})
        s("references", {"key": Ref(opened, "result.session.key"), "doc_id": Ref(opened, "result.docs.0.doc.doc_id")})
        s("session_find", {"key": Ref(opened, "result.session.key"), "text": "1"})
        s("doc_search", {"doc_id": Ref(opened, "result.docs.0.doc.doc_id"), "text": "Art. 1"})
    eu = s("search", {"text": "art 6 dsgvo", "ai": False})
    s("session_search", {"key": Ref(eu, "result.law.gesetzesnummer"), "text": "Art. 6"})
    return Case("other_sources", "Entscheidung, Rechtssatz, BGBl, EuGH, DSGVO, Findok-Richtlinie und "
                                 "Regierungsvorlage öffnen, mit Verweisen und Suche", s.steps)


def outage() -> Case:
    s = Steps()
    s("hello", {"units": "utf16"})
    s("sources")
    s("search", {"text": "EStR Rz 102", "ai": False})
    s("sources")
    hit = s("search", {"text": "4 Ob 8/25t", "ai": False})
    s("open_doc", {"hit": Ref(hit, "result.open_hit")})
    s("sources")
    return Case("outage", "Quellenausfall: Findok mit HTTP 502, RIS-Dokument mit HTTP 503, Zähler und "
                          "Ausfallliste in sources", s.steps, http=[FINDOK_DOWN, RIS_DOC_DOWN])


def recent() -> Case:
    s = Steps()
    s("hello", {"units": "utf16"})
    for source in ("vfgh", "vwgh", "ogh", "bvwg", "bgbl"):
        s("recent", {"source": source, "size": 10})
    s("recent", {"source": "bgbl", "page": 2, "size": 10})
    s("recent", {"source": "bgbl", "size": 10})
    s("recent", {"source": "nope"})
    s("recent", {"source": "vfgh", "page": 0})
    bgbl = s("recent", {"source": "bgbl", "size": 10})
    s("open_doc", {"hit": Ref(bgbl, "result.items.0.hit")})
    return Case("recent", "Startseite „Neu“: neueste Entscheidungen von VfGH, VwGH, OGH, BVwG und BGBl, "
                          "zweite Seite, Cache, ungültige Quelle und Seite, Eintrag öffnen", s.steps)


CASES = [protocol(), cancel(), search(), law_session(), marks_projects(), versions(), judikatur(), watchlist(),
         other_sources(), outage(), recent()]
