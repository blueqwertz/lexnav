"""SQLite persistence: HTTP cache, law index, TOC, highlights, projects, history."""

from __future__ import annotations

import json
import os
import re
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path

# Legal data fetched from the sources: identical for everybody (the web server shares it).
SHARED_TABLES = ("cache", "laws", "toc", "toc_meta")
SHARED_SCHEMA = """
CREATE TABLE IF NOT EXISTS cache (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, fetched REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS laws (
    key TEXT PRIMARY KEY, gesetzesnummer TEXT NOT NULL, abbr TEXT, title TEXT, typ TEXT
);
CREATE TABLE IF NOT EXISTS toc (
    gesetzesnummer TEXT NOT NULL, idx INTEGER NOT NULL, doc_id TEXT NOT NULL,
    section TEXT, section_num TEXT, heading TEXT, xml_url TEXT,
    PRIMARY KEY (gesetzesnummer, idx)
);
CREATE INDEX IF NOT EXISTS toc_doc ON toc(doc_id);
CREATE TABLE IF NOT EXISTS toc_meta (
    gesetzesnummer TEXT PRIMARY KEY, fetched REAL NOT NULL, complete INTEGER NOT NULL,
    title TEXT, abbr TEXT
);
"""

# Data that belongs to one user (highlights, projects, history, settings; the watchlist lives in
# history.py): per account on the web server.
USER_SCHEMA = """
CREATE TABLE IF NOT EXISTS highlights (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_id TEXT NOT NULL, gesetzesnummer TEXT, section TEXT,
    block INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
    color INTEGER NOT NULL, text TEXT NOT NULL, note TEXT, created REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS hl_doc ON highlights(doc_id);
CREATE INDEX IF NOT EXISTS hl_sec ON highlights(gesetzesnummer, section);
CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, created REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS project_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, label TEXT NOT NULL,
    title TEXT, UNIQUE(project_id, kind, ref)
);
CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, query TEXT NOT NULL, label TEXT, ts REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""

SCHEMA = SHARED_SCHEMA + USER_SCHEMA


def _qualify(stmt: str) -> str:
    """CREATE TABLE/INDEX statement → same statement in schema ``shared``."""
    stmt = stmt.strip()
    return re.sub(r"^(CREATE (?:UNIQUE )?(?:TABLE|INDEX) IF NOT EXISTS )(\w+)", r"\1shared.\2", stmt)


def default_db_path() -> Path:
    if p := os.environ.get("RIS_NAVIGATOR_DB"):
        return Path(p)
    base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    return base / "ris-navigator" / "ris.db"


@dataclass
class Highlight:
    id: int
    doc_id: str
    gesetzesnummer: str | None
    section: str | None
    block: int
    start: int
    end: int
    color: int
    text: str
    note: str | None


@dataclass
class ProjectItem:
    id: int
    kind: str          # "law" | "doc"
    ref: str           # gesetzesnummer | doc_id
    label: str         # short label for the Griffband ("ABGB")
    title: str | None
    position: int


class Store:
    """One SQLite file (desktop), or – on the web server – the user's own file plus the shared
    legal-data cache attached as schema ``shared``: ``Store(users/<id>.db, shared=cache.db)``.
    Unqualified table names resolve to whichever file holds the table, so no query changes; a
    connection can only ever see its own user file."""

    def __init__(self, path: Path | str | None = None, shared: Path | str | None = None,
                 *, cache_stats: dict[str, int] | None = None):
        path = Path(path) if path else default_db_path()
        if str(path) != ":memory:":
            path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self.db = sqlite3.connect(str(path), check_same_thread=False, timeout=10.0)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA foreign_keys=ON")
        if shared is None:
            self.db.executescript(SCHEMA)
        else:
            shared = Path(shared)
            shared.parent.mkdir(parents=True, exist_ok=True)
            self.db.execute("ATTACH DATABASE ? AS shared", (str(shared),))
            self.db.execute("PRAGMA shared.journal_mode=WAL")
            self.db.executescript(USER_SCHEMA)
            for stmt in SHARED_SCHEMA.split(";"):
                if stmt.strip():
                    self.db.execute(_qualify(stmt))
        self.db.commit()
        self.cache_stats = cache_stats if cache_stats is not None else {"hits": 0, "misses": 0, "stale": 0}

    # ------------------------------------------------------------------ cache
    def cache_get(self, key: str, max_age: float | None = None) -> str | None:
        r = self.db.execute("SELECT value, fetched FROM cache WHERE key=?", (key,)).fetchone()
        if not r:
            self.cache_stats["misses"] += 1
            return None
        if max_age is not None and time.time() - r["fetched"] > max_age:
            self.cache_stats["stale"] += 1
            return None
        self.cache_stats["hits"] += 1
        return r["value"]

    def cache_fetched_at(self, key: str) -> float | None:
        row = self.db.execute("SELECT fetched FROM cache WHERE key=?", (key,)).fetchone()
        return row["fetched"] if row else None

    def cache_put(self, key: str, value: str) -> None:
        self.db.execute("INSERT OR REPLACE INTO cache VALUES (?,?,?)", (key, value, time.time()))
        self.db.commit()

    def cache_get_json(self, key: str, max_age: float | None = None):
        v = self.cache_get(key, max_age)
        return json.loads(v) if v is not None else None

    def cache_put_json(self, key: str, value) -> None:
        self.cache_put(key, json.dumps(value, ensure_ascii=False))

    # ------------------------------------------------------------------ laws
    def law_get(self, key: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM laws WHERE key=?", (key,)).fetchone()

    def law_put(self, key: str, gnr: str, abbr: str | None, title: str | None, typ: str | None) -> None:
        self.db.execute("INSERT OR REPLACE INTO laws VALUES (?,?,?,?,?)", (key, gnr, abbr, title, typ))
        self.db.commit()

    # ------------------------------------------------------------------ toc
    def toc_meta(self, gnr: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM toc_meta WHERE gesetzesnummer=?", (gnr,)).fetchone()

    def toc_save(self, gnr: str, rows: list[dict], title: str | None, abbr: str | None) -> None:
        old = {r["doc_id"]: r["heading"] for r in self.db.execute(
            "SELECT doc_id, heading FROM toc WHERE gesetzesnummer=?", (gnr,))}
        with self.db:
            self.db.execute("DELETE FROM toc WHERE gesetzesnummer=?", (gnr,))
            self.db.executemany(
                "INSERT INTO toc VALUES (?,?,?,?,?,?,?)",
                [(gnr, i, r["doc_id"], r["section"], r["section_num"],
                  r.get("heading") or old.get(r["doc_id"]), r.get("xml_url"))
                 for i, r in enumerate(rows)])
            self.db.execute("INSERT OR REPLACE INTO toc_meta VALUES (?,?,?,?,?)",
                            (gnr, time.time(), 1, title, abbr))

    def toc_rows(self, gnr: str) -> list[sqlite3.Row]:
        return self.db.execute(
            "SELECT * FROM toc WHERE gesetzesnummer=? ORDER BY idx", (gnr,)).fetchall()

    def toc_set_heading(self, doc_id: str, heading: str) -> None:
        self.db.execute("UPDATE toc SET heading=? WHERE doc_id=?", (heading, doc_id))
        self.db.commit()

    # ------------------------------------------------------------------ highlights
    def highlights_for(self, doc_id: str, gnr: str | None = None,
                       section: str | None = None) -> list[Highlight]:
        if gnr and section:
            rows = self.db.execute(
                "SELECT * FROM highlights WHERE doc_id=? OR (gesetzesnummer=? AND section=?)",
                (doc_id, gnr, section)).fetchall()
        else:
            rows = self.db.execute("SELECT * FROM highlights WHERE doc_id=?", (doc_id,)).fetchall()
        return [Highlight(r["id"], r["doc_id"], r["gesetzesnummer"], r["section"], r["block"],
                          r["start"], r["end"], r["color"], r["text"], r["note"]) for r in rows]

    def highlight_add(self, doc_id: str, gnr: str | None, section: str | None, block: int,
                      start: int, end: int, color: int, text: str, note: str | None = None) -> int:
        return self.highlights_add(doc_id, gnr, section, color, [(block, start, end, text)], note)[0]

    def highlights_add(self, doc_id: str, gnr: str | None, section: str | None, color: int,
                       spans: list[tuple[int, int, int, str]], note: str | None = None) -> list[int]:
        with self.db:
            return [self.db.execute(
                "INSERT INTO highlights (doc_id, gesetzesnummer, section, block, start, end, color, text,"
                " note, created) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (doc_id, gnr, section, block, start, end, color, text, note, time.time())
            ).lastrowid for block, start, end, text in spans]

    def highlight_delete(self, hid: int) -> None:
        self.highlights_delete([hid])

    def highlights_delete(self, ids: list[int]) -> None:
        with self.db:
            self.db.executemany("DELETE FROM highlights WHERE id=?", ((hid,) for hid in ids))

    def highlights_all(self, limit: int = 500) -> list[sqlite3.Row]:
        return self.db.execute(
            "SELECT * FROM highlights ORDER BY created DESC LIMIT ?", (limit,)).fetchall()

    # ------------------------------------------------------------------ projects
    def projects(self) -> list[sqlite3.Row]:
        return self.db.execute("SELECT * FROM projects ORDER BY name").fetchall()

    def project_create(self, name: str) -> int:
        r = self.db.execute("SELECT id FROM projects WHERE name=?", (name,)).fetchone()
        if r:
            return r["id"]
        cur = self.db.execute("INSERT INTO projects (name, created) VALUES (?,?)", (name, time.time()))
        self.db.commit()
        return cur.lastrowid

    def project_delete(self, pid: int) -> None:
        self.db.execute("DELETE FROM projects WHERE id=?", (pid,))
        self.db.commit()

    def project_items(self, pid: int) -> list[ProjectItem]:
        rows = self.db.execute(
            "SELECT * FROM project_items WHERE project_id=? ORDER BY position", (pid,)).fetchall()
        return [ProjectItem(r["id"], r["kind"], r["ref"], r["label"], r["title"], r["position"])
                for r in rows]

    def project_add(self, pid: int, kind: str, ref: str, label: str, title: str | None) -> None:
        pos = self.db.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM project_items"
                              " WHERE project_id=?", (pid,)).fetchone()[0]
        self.db.execute("INSERT OR IGNORE INTO project_items (project_id, position, kind, ref, label,"
                        " title) VALUES (?,?,?,?,?,?)", (pid, pos, kind, ref, label, title))
        self.db.commit()

    def project_remove(self, item_id: int) -> None:
        self.db.execute("DELETE FROM project_items WHERE id=?", (item_id,))
        self.db.commit()

    def project_move(self, item_id: int, delta: int) -> None:
        r = self.db.execute("SELECT project_id, position FROM project_items WHERE id=?",
                            (item_id,)).fetchone()
        if not r:
            return
        other = self.db.execute(
            "SELECT id, position FROM project_items WHERE project_id=? AND position "
            + ("<" if delta < 0 else ">") + " ? ORDER BY position " + ("DESC" if delta < 0 else "ASC")
            + " LIMIT 1", (r["project_id"], r["position"])).fetchone()
        if other:
            with self.db:
                self.db.execute("UPDATE project_items SET position=? WHERE id=?", (other["position"], item_id))
                self.db.execute("UPDATE project_items SET position=? WHERE id=?", (r["position"], other["id"]))

    # ------------------------------------------------------------------ settings / history
    def setting(self, key: str, default: str | None = None) -> str | None:
        r = self.db.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return r["value"] if r else default

    def set_setting(self, key: str, value: str) -> None:
        self.db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (key, value))
        self.db.commit()

    def history_add(self, query: str, label: str | None) -> None:
        self.db.execute("INSERT INTO history (query, label, ts) VALUES (?,?,?)", (query, label, time.time()))
        self.db.commit()

    def history(self, limit: int = 50) -> list[sqlite3.Row]:
        return self.db.execute(
            "SELECT query, label, MAX(ts) AS ts FROM history GROUP BY query ORDER BY ts DESC LIMIT ?",
            (limit,)).fetchall()
