"""Export/import of the user's own data (highlights, projects, watchlist) as JSON.

One format for the desktop app and the web account export (launch plan 4.5 / W.4), so a file
moves between devices and between desktop and web. Import **merges**: existing entries stay,
duplicates are skipped, so importing the same file twice changes nothing.

Format (``format: "lexnav-userdata"``, ``version: 1``)::

    {"format": "lexnav-userdata", "version": 1, "exported": "2026-11-20T12:00:00Z", "app": "0.3.1",
     "highlights": [{"doc_id", "gesetzesnummer", "section", "block", "start", "end", "color",
                     "text", "note", "created"}],
     "projects":   [{"name", "created", "items": [{"kind", "ref", "label", "title"}]}],
     "active_project": "name" | null,
     "watchlist":  [{"kind", "gesetzesnummer", "section", "doc_id", "label", "typ", "seen",
                     "seen_doc", "created"}],
     "documents":  {doc_id: info}}   # how to reopen highlighted non-law documents

Offsets (``start``/``end``) are Python code points; the bridge re-anchors highlights by text
anyway when a § was amended.
"""

from __future__ import annotations

import datetime as dt
import json
import time
from urllib.parse import urlsplit

from . import history as hist
from .store import Store

FORMAT = "lexnav-userdata"
VERSION = 1
MAX_ITEMS = 100_000


class UserDataError(ValueError):
    pass


def export(store: Store, app_version: str = "") -> dict:
    db = store.db
    hl = [dict(doc_id=r["doc_id"], gesetzesnummer=r["gesetzesnummer"], section=r["section"],
               block=r["block"], start=r["start"], end=r["end"], color=r["color"], text=r["text"],
               note=r["note"], created=r["created"])
          for r in db.execute("SELECT * FROM highlights ORDER BY created, id")]
    projects = []
    for p in db.execute("SELECT * FROM projects ORDER BY name"):
        items = [dict(kind=i.kind, ref=i.ref, label=i.label, title=i.title)
                 for i in store.project_items(p["id"])]
        projects.append(dict(name=p["name"], created=p["created"], items=items))
    active = store.setting("project")
    active_name = next((p["name"] for p in db.execute("SELECT id, name FROM projects")
                        if str(p["id"]) == active), None)
    hist._watch_db(store)
    watch = [dict(kind=r["kind"], gesetzesnummer=r["gesetzesnummer"], section=r["section"],
                  doc_id=r["doc_id"], label=r["label"], typ=r["typ"], seen=r["seen"],
                  seen_doc=r["seen_doc"], created=r["created"])
             for r in db.execute("SELECT * FROM watch ORDER BY created, id")]
    docs = {}
    for h in hl:
        if not h["gesetzesnummer"] and h["doc_id"] not in docs:
            if info := store.setting(f"doc:{h['doc_id']}"):
                docs[h["doc_id"]] = info
    return dict(format=FORMAT, version=VERSION,
                exported=dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                app=app_version, highlights=hl, projects=projects, active_project=active_name,
                watchlist=watch, documents=docs)


def _list(data: dict, key: str) -> list[dict]:
    v = data.get(key) or []
    if not isinstance(v, list) or len(v) > MAX_ITEMS or not all(isinstance(x, dict) for x in v):
        raise UserDataError(f"Ungültige Datei: „{key}“ ist keine Liste von Einträgen")
    return v


def _str(v, field: str, required: bool = True) -> str | None:
    if v is None and not required:
        return None
    if not isinstance(v, str) or (required and not v):
        raise UserDataError(f"Ungültige Datei: Feld „{field}“ fehlt oder ist kein Text")
    return v


def _int(v, field: str) -> int:
    if isinstance(v, bool) or not isinstance(v, int):
        raise UserDataError(f"Ungültige Datei: Feld „{field}“ ist keine Zahl")
    return v


def _num(v, default: float) -> float:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else default


# Hosts a stored document may point to. An import file is untrusted: without this, a crafted
# "documents" entry would make the app fetch any URL when the highlight is reopened.
_URL_HOSTS = ("ris.bka.gv.at", "ogd.ris.bka.gv.at", "data.bka.gv.at", "findok.bmf.gv.at",
              "www.parlament.gv.at", "eur-lex.europa.eu", "publications.europa.eu")
_INFO_STR = ("court_app", "kind", "title", "subtitle", "gz", "date", "doc_type")
_INFO_META = ("findok", "register", "celex", "badge", "eu_type")


def _safe_url(u) -> bool:
    if u is None:
        return True
    if not isinstance(u, str):
        return False
    try:
        parts = urlsplit(u)
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:
        return False
    return (parts.scheme == "https" and not parts.username and port in (None, 443)
            and (host in _URL_HOSTS or host.endswith(".ris.bka.gv.at")))


def _clean_info(v: str) -> str:
    """Parse and rebuild a document info string with known keys and allowed URL hosts only."""
    try:
        d = json.loads(v)
    except ValueError as e:
        raise UserDataError("Ungültige Datei: Dokument-Info ist kein JSON") from e
    if not isinstance(d, dict):
        raise UserDataError("Ungültige Datei: Dokument-Info ist kein Objekt")
    out: dict = {}
    for k, val in d.items():                      # keep order; drop unknown keys
        if k in ("xml_url", "web_url"):
            if not _safe_url(val):
                raise UserDataError(f"Ungültige Datei: unzulässige Adresse in „{k}“")
            out[k] = val
        elif k in _INFO_STR:
            if val is not None and not isinstance(val, str):
                raise UserDataError(f"Ungültige Datei: Dokument-Info „{k}“ ist kein Text")
            out[k] = val
        elif k == "meta":
            if val is not None and not isinstance(val, dict):
                raise UserDataError("Ungültige Datei: Dokument-Info „meta“")
            out[k] = {m: v for m, v in (val or {}).items()
                      if m in _INFO_META and isinstance(v, (str, int, bool))}
    return json.dumps(out, ensure_ascii=False)


def import_(store: Store, data: dict) -> dict:
    """Merge an export into the store. Validates everything first, then writes in one
    transaction (an invalid file changes nothing). Returns counts of added entries."""
    if not isinstance(data, dict) or data.get("format") != FORMAT:
        raise UserDataError("Keine LexNav-Exportdatei")
    if not isinstance(data.get("version"), int) or data["version"] > VERSION:
        raise UserDataError("Exportdatei aus einer neueren LexNav-Version – bitte App aktualisieren")
    now = time.time()
    hls = [(_str(h.get("doc_id"), "doc_id"), _str(h.get("gesetzesnummer"), "gesetzesnummer", False),
            _str(h.get("section"), "section", False), _int(h.get("block"), "block"),
            _int(h.get("start"), "start"), _int(h.get("end"), "end"), _int(h.get("color"), "color"),
            _str(h.get("text"), "text"), _str(h.get("note"), "note", False), _num(h.get("created"), now))
           for h in _list(data, "highlights")]
    projects = []
    for p in _list(data, "projects"):
        items = p.get("items") or []
        if not isinstance(items, list) or not all(isinstance(i, dict) for i in items):
            raise UserDataError("Ungültige Datei: Register eines Projekts")
        projects.append((_str(p.get("name"), "name"), _num(p.get("created"), now),
                         [(_str(i.get("kind"), "kind"), _str(i.get("ref"), "ref"),
                           _str(i.get("label"), "label"), _str(i.get("title"), "title", False))
                          for i in items]))
    watch = [(_str(w.get("kind"), "kind"), _str(w.get("gesetzesnummer"), "gesetzesnummer"),
              _str(w.get("section"), "section", False) or "", _str(w.get("doc_id"), "doc_id", False),
              _str(w.get("label"), "label"), _str(w.get("typ"), "typ", False), _str(w.get("seen"), "seen"),
              _str(w.get("seen_doc"), "seen_doc", False), _num(w.get("created"), now))
             for w in _list(data, "watchlist")]
    if any(k not in ("law", "doc") for p in projects for k, *_ in p[2]):
        raise UserDataError("Ungültige Datei: unbekannte Register-Art")
    # a "doc" item keeps its reopen-info in "title": same trust rules as "documents"
    projects = [(n, c, [(k, r, l, _clean_info(t) if k == "doc" and t else t) for k, r, l, t in its])
                for n, c, its in projects]
    if any(w[0] not in ("law", "norm") for w in watch):
        raise UserDataError("Ungültige Datei: unbekannte Watchlist-Art")
    docs = data.get("documents") or {}
    if not isinstance(docs, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in docs.items()):
        raise UserDataError("Ungültige Datei: „documents“")
    docs = {k: _clean_info(v) for k, v in docs.items()}
    active = data.get("active_project")

    db = store.db
    hist._watch_db(store)
    added = dict(highlights=0, projects=0, items=0, watchlist=0)
    with db:
        for h in hls:
            doc_id, gnr, section, block, start, end, color, text, note, created = h
            if db.execute("SELECT 1 FROM highlights WHERE doc_id=? AND block=? AND start=? AND end=?"
                          " AND text=?", (doc_id, block, start, end, text)).fetchone():
                continue
            db.execute("INSERT INTO highlights (doc_id, gesetzesnummer, section, block, start, end, color,"
                       " text, note, created) VALUES (?,?,?,?,?,?,?,?,?,?)", h)
            added["highlights"] += 1
        for name, created, items in projects:
            r = db.execute("SELECT id FROM projects WHERE name=?", (name,)).fetchone()
            if r:
                pid = r["id"]
            else:
                pid = db.execute("INSERT INTO projects (name, created) VALUES (?,?)", (name, created)).lastrowid
                added["projects"] += 1
            for kind, ref, label, title in items:
                pos = db.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM project_items WHERE project_id=?",
                                 (pid,)).fetchone()[0]
                cur = db.execute("INSERT OR IGNORE INTO project_items (project_id, position, kind, ref, label,"
                                 " title) VALUES (?,?,?,?,?,?)", (pid, pos, kind, ref, label, title))
                added["items"] += cur.rowcount
        for kind, gnr, section, doc_id, label, typ, seen, seen_doc, created in watch:
            cur = db.execute(
                "INSERT OR IGNORE INTO watch (kind, gesetzesnummer, section, doc_id, label, typ, seen, seen_doc,"
                " current, current_doc, created) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (kind, gnr, section, doc_id, label, typ, seen, seen_doc, seen, seen_doc, created))
            added["watchlist"] += cur.rowcount
        for doc_id, info in docs.items():
            db.execute("INSERT OR IGNORE INTO settings VALUES (?,?)", (f"doc:{doc_id}", info))
        if isinstance(active, str) and store.setting("project") is None:
            r = db.execute("SELECT id FROM projects WHERE name=?", (active,)).fetchone()
            if r:
                db.execute("INSERT OR REPLACE INTO settings VALUES ('project', ?)", (str(r["id"]),))
    return added
