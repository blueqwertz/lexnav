//! SQLite persistence – same schema/file as the Python TUI, so highlights and projects are shared.

use super::model::{Highlight, Project, ProjectItem};
use rusqlite::{Connection, OptionalExtension, params};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, fetched REAL NOT NULL);
CREATE TABLE IF NOT EXISTS laws (key TEXT PRIMARY KEY, gesetzesnummer TEXT NOT NULL, abbr TEXT, title TEXT, typ TEXT);
CREATE TABLE IF NOT EXISTS toc (
    gesetzesnummer TEXT NOT NULL, idx INTEGER NOT NULL, doc_id TEXT NOT NULL,
    section TEXT, section_num TEXT, heading TEXT, xml_url TEXT, PRIMARY KEY (gesetzesnummer, idx));
CREATE INDEX IF NOT EXISTS toc_doc ON toc(doc_id);
CREATE TABLE IF NOT EXISTS toc_meta (gesetzesnummer TEXT PRIMARY KEY, fetched REAL NOT NULL, complete INTEGER NOT NULL, title TEXT, abbr TEXT);
CREATE TABLE IF NOT EXISTS highlights (
    id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, gesetzesnummer TEXT, section TEXT,
    block INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, color INTEGER NOT NULL,
    text TEXT NOT NULL, note TEXT, created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS hl_doc ON highlights(doc_id);
CREATE INDEX IF NOT EXISTS hl_sec ON highlights(gesetzesnummer, section);
CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS project_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, label TEXT NOT NULL, title TEXT,
    UNIQUE(project_id, kind, ref));
CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, query TEXT NOT NULL, label TEXT, ts REAL NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"#;

pub struct Store {
    db: Mutex<Connection>,
}

fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

pub fn default_path() -> PathBuf {
    if let Ok(p) = std::env::var("RIS_NAVIGATOR_DB") {
        return PathBuf::from(p);
    }
    // shared with the TUI (XDG-style path on every platform)
    let base = std::env::var("XDG_DATA_HOME")
        .map(PathBuf::from)
        .ok()
        .or_else(|| directories::BaseDirs::new().map(|b| b.home_dir().join(".local").join("share")))
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("ris-navigator").join("ris.db")
}

pub struct TocRow {
    pub doc_id: String,
    pub section: String,
    pub section_num: Option<String>,
    pub heading: Option<String>,
    pub url: Option<String>,
}

impl Store {
    pub fn open(path: PathBuf) -> Self {
        if let Some(p) = path.parent() {
            let _ = std::fs::create_dir_all(p);
        }
        let db = Connection::open(&path).unwrap_or_else(|_| Connection::open_in_memory().unwrap());
        let _ = db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;");
        db.execute_batch(SCHEMA).expect("schema");
        Store { db: Mutex::new(db) }
    }

    fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Option<T> {
        let db = self.db.lock().ok()?;
        f(&db).ok()
    }

    // ---------------------------------------------------------------- cache
    pub fn cache_get(&self, key: &str, max_age: Option<f64>) -> Option<String> {
        let (v, t): (String, f64) = self
            .with(|db| db.query_row("SELECT value, fetched FROM cache WHERE key=?", [key], |r| Ok((r.get(0)?, r.get(1)?))).optional())
            .flatten()?;
        if max_age.is_some_and(|m| now() - t > m) {
            return None;
        }
        Some(v)
    }
    pub fn cache_put(&self, key: &str, value: &str) {
        self.with(|db| db.execute("INSERT OR REPLACE INTO cache VALUES (?,?,?)", params![key, value, now()]));
    }

    // ---------------------------------------------------------------- laws
    pub fn law_get(&self, key: &str) -> Option<(String, Option<String>, Option<String>, Option<String>)> {
        self.with(|db| {
            db.query_row("SELECT gesetzesnummer, abbr, title, typ FROM laws WHERE key=?", [key], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .optional()
        })
        .flatten()
    }
    pub fn law_put(&self, key: &str, gnr: &str, abbr: Option<&str>, title: Option<&str>, typ: Option<&str>) {
        self.with(|db| db.execute("INSERT OR REPLACE INTO laws VALUES (?,?,?,?,?)", params![key, gnr, abbr, title, typ]));
    }

    // ---------------------------------------------------------------- toc
    pub fn toc_meta(&self, gnr: &str) -> Option<(f64, bool, Option<String>, Option<String>)> {
        self.with(|db| {
            db.query_row("SELECT fetched, complete, title, abbr FROM toc_meta WHERE gesetzesnummer=?", [gnr], |r| {
                Ok((r.get(0)?, r.get::<_, i64>(1)? != 0, r.get(2)?, r.get(3)?))
            })
            .optional()
        })
        .flatten()
    }
    pub fn toc_rows(&self, gnr: &str) -> Vec<TocRow> {
        self.with(|db| {
            let mut st = db.prepare("SELECT doc_id, section, section_num, heading, xml_url FROM toc WHERE gesetzesnummer=? ORDER BY idx")?;
            let rows = st.query_map([gnr], |r| {
                Ok(TocRow {
                    doc_id: r.get(0)?,
                    section: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    section_num: r.get(2)?,
                    heading: r.get(3)?,
                    url: r.get(4)?,
                })
            })?;
            rows.collect()
        })
        .unwrap_or_default()
    }
    pub fn toc_save(&self, gnr: &str, rows: &[TocRow], title: Option<&str>, abbr: Option<&str>) {
        if let Ok(mut db) = self.db.lock() {
            if let Ok(tx) = db.transaction() {
                let _ = tx.execute("DELETE FROM toc WHERE gesetzesnummer=?", [gnr]);
                for (i, r) in rows.iter().enumerate() {
                    let _ = tx.execute(
                        "INSERT INTO toc VALUES (?,?,?,?,?,?,?)",
                        params![gnr, i as i64, r.doc_id, r.section, r.section_num, r.heading, r.url],
                    );
                }
                let _ = tx.execute("INSERT OR REPLACE INTO toc_meta VALUES (?,?,?,?,?)", params![gnr, now(), 1, title, abbr]);
                let _ = tx.commit();
            }
        }
    }
    pub fn toc_set_heading(&self, doc_id: &str, heading: &str) {
        self.with(|db| db.execute("UPDATE toc SET heading=? WHERE doc_id=?", params![heading, doc_id]));
    }

    // ---------------------------------------------------------------- highlights
    fn hl_row(r: &rusqlite::Row) -> rusqlite::Result<Highlight> {
        Ok(Highlight {
            id: r.get("id")?,
            doc_id: r.get("doc_id")?,
            law_key: r.get("gesetzesnummer")?,
            section: r.get("section")?,
            block: r.get::<_, i64>("block")? as usize,
            start: r.get::<_, i64>("start")? as usize,
            end: r.get::<_, i64>("end")? as usize,
            color: r.get::<_, i64>("color")? as u8,
            text: r.get("text")?,
        })
    }
    pub fn highlights_for(&self, doc_id: &str, law_key: Option<&str>, section: Option<&str>) -> Vec<Highlight> {
        self.with(|db| {
            let mut st = db.prepare(
                "SELECT * FROM highlights WHERE doc_id=?1 OR (?2 IS NOT NULL AND ?3 IS NOT NULL AND gesetzesnummer=?2 AND section=?3)",
            )?;
            let rows = st.query_map(params![doc_id, law_key, section], Self::hl_row)?;
            rows.collect()
        })
        .unwrap_or_default()
    }
    #[allow(clippy::too_many_arguments)]
    pub fn highlight_add(&self, doc_id: &str, law_key: Option<&str>, section: Option<&str>, block: usize, start: usize, end: usize, color: u8, text: &str) -> i64 {
        self.with(|db| {
            db.execute(
                "INSERT INTO highlights (doc_id, gesetzesnummer, section, block, start, end, color, text, note, created) VALUES (?,?,?,?,?,?,?,?,NULL,?)",
                params![doc_id, law_key, section, block as i64, start as i64, end as i64, color as i64, text, now()],
            )?;
            Ok(db.last_insert_rowid())
        })
        .unwrap_or(0)
    }
    pub fn highlight_delete(&self, id: i64) {
        self.with(|db| db.execute("DELETE FROM highlights WHERE id=?", [id]));
    }
    pub fn highlights_all(&self) -> Vec<Highlight> {
        self.with(|db| {
            let mut st = db.prepare("SELECT * FROM highlights ORDER BY created DESC LIMIT 1000")?;
            let rows = st.query_map([], Self::hl_row)?;
            rows.collect()
        })
        .unwrap_or_default()
    }

    // ---------------------------------------------------------------- projects
    pub fn projects(&self) -> Vec<Project> {
        self.with(|db| {
            let mut st = db.prepare("SELECT id, name FROM projects ORDER BY name")?;
            let rows = st.query_map([], |r| Ok(Project { id: r.get(0)?, name: r.get(1)? }))?;
            rows.collect()
        })
        .unwrap_or_default()
    }
    pub fn project_create(&self, name: &str) -> i64 {
        self.with(|db| {
            db.execute("INSERT OR IGNORE INTO projects (name, created) VALUES (?,?)", params![name, now()])?;
            db.query_row("SELECT id FROM projects WHERE name=?", [name], |r| r.get(0))
        })
        .unwrap_or(0)
    }
    pub fn project_rename(&self, id: i64, name: &str) {
        self.with(|db| db.execute("UPDATE projects SET name=? WHERE id=?", params![name, id]));
    }
    pub fn project_delete(&self, id: i64) {
        self.with(|db| db.execute("DELETE FROM projects WHERE id=?", [id]));
    }
    pub fn project_items(&self, pid: i64) -> Vec<ProjectItem> {
        self.with(|db| {
            let mut st = db.prepare("SELECT id, kind, ref, label, title FROM project_items WHERE project_id=? ORDER BY position")?;
            let rows = st.query_map([pid], |r| {
                Ok(ProjectItem { id: r.get(0)?, kind: r.get(1)?, r#ref: r.get(2)?, label: r.get(3)?, title: r.get(4)? })
            })?;
            rows.collect()
        })
        .unwrap_or_default()
    }
    pub fn project_add(&self, pid: i64, kind: &str, r: &str, label: &str, title: Option<&str>) {
        self.with(|db| {
            let pos: i64 = db.query_row("SELECT COALESCE(MAX(position), -1) + 1 FROM project_items WHERE project_id=?", [pid], |r| r.get(0))?;
            db.execute(
                "INSERT OR IGNORE INTO project_items (project_id, position, kind, ref, label, title) VALUES (?,?,?,?,?,?)",
                params![pid, pos, kind, r, label, title],
            )
        });
    }
    pub fn project_remove(&self, item_id: i64) {
        self.with(|db| db.execute("DELETE FROM project_items WHERE id=?", [item_id]));
    }
    pub fn project_reorder(&self, ids: &[i64]) {
        if let Ok(mut db) = self.db.lock() {
            if let Ok(tx) = db.transaction() {
                for (i, id) in ids.iter().enumerate() {
                    let _ = tx.execute("UPDATE project_items SET position=? WHERE id=?", params![i as i64, id]);
                }
                let _ = tx.commit();
            }
        }
    }

    // ---------------------------------------------------------------- settings / history
    pub fn setting(&self, key: &str) -> Option<String> {
        self.with(|db| db.query_row("SELECT value FROM settings WHERE key=?", [key], |r| r.get(0)).optional()).flatten()
    }
    pub fn set_setting(&self, key: &str, value: &str) {
        self.with(|db| db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", params![key, value]));
    }
    pub fn history_add(&self, q: &str, label: &str) {
        self.with(|db| db.execute("INSERT INTO history (query, label, ts) VALUES (?,?,?)", params![q, label, now()]));
    }
    pub fn history(&self, limit: usize) -> Vec<(String, String)> {
        self.with(|db| {
            let mut st = db.prepare("SELECT query, COALESCE(label, ''), MAX(ts) AS t FROM history GROUP BY query ORDER BY t DESC LIMIT ?")?;
            let rows = st.query_map([limit as i64], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect()
        })
        .unwrap_or_default()
    }
}
