// SQLite persistence: HTTP cache, law index, TOC, highlights, projects, history (port of
// ris_core/store.py). Same schema and the same file as the Python core
// (~/.local/share/ris-navigator/ris.db), so existing highlights, projects and the cache stay.
// node:sqlite ships with Electron/Node – no native module.

import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { now } from './pyre.ts'

export const SHARED_SCHEMA = `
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
`

export const USER_SCHEMA = `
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
`

export const WATCH_SCHEMA = `
CREATE TABLE IF NOT EXISTS watch (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, gesetzesnummer TEXT NOT NULL,
    section TEXT, doc_id TEXT, label TEXT NOT NULL, typ TEXT,
    seen TEXT NOT NULL, seen_doc TEXT, current TEXT, current_doc TEXT, detail TEXT,
    changed INTEGER NOT NULL DEFAULT 0, checked REAL, created REAL NOT NULL,
    UNIQUE(kind, gesetzesnummer, section)
);
`

export function defaultDbPath(env = process.env): string {
  if (env.RIS_NAVIGATOR_DB) return env.RIS_NAVIGATOR_DB
  const base = env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  return join(base, 'ris-navigator', 'ris.db')
}


export interface StoreOptions {
  /** legal-data cache shared by several user files (web server) */
  shared?: string
  /** journal mode of the main file (default WAL) */
  journal?: 'WAL' | 'DELETE'
}

/** CREATE TABLE/INDEX statement → the same statement in schema `shared`. */
function qualify(stmt: string): string {
  return stmt.trim().replace(/^(CREATE (?:UNIQUE )?(?:TABLE|INDEX) IF NOT EXISTS )(\w+)/, '$1shared.$2')
}

export type Row = Record<string, any>

export interface Highlight {
  id: number
  doc_id: string
  gesetzesnummer: string | null
  section: string | null
  block: number
  start: number
  end: number
  color: number
  text: string
  note: string | null
}

export interface ProjectItem {
  id: number
  kind: string
  ref: string
  label: string
  title: string | null
  position: number
}

type P = SQLInputValue

export class Store {
  db: DatabaseSync
  path: string
  cache_stats = { hits: 0, misses: 0, stale: 0 }
  private depth = 0

  /** One SQLite file (desktop), or – on the web server – the user's own file plus the shared
   *  legal-data cache attached as schema `shared` (as `Store(path, shared=…)` in store.py).
   *  Unqualified table names resolve to whichever file holds the table, so no query changes. */
  constructor(path?: string, opts: StoreOptions = {}) {
    path = path || defaultDbPath()
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.path = path
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA busy_timeout=10000')
    this.db.exec(`PRAGMA journal_mode=${opts.journal ?? 'WAL'}`)
    this.db.exec('PRAGMA foreign_keys=ON')
    if (opts.shared === undefined) {
      this.db.exec(SHARED_SCHEMA + USER_SCHEMA)
    } else {
      if (opts.shared !== ':memory:') mkdirSync(dirname(opts.shared), { recursive: true })
      this.db.prepare('ATTACH DATABASE ? AS shared').run(opts.shared)
      this.db.exec('PRAGMA shared.journal_mode=WAL')
      this.db.exec(USER_SCHEMA)
      for (const stmt of SHARED_SCHEMA.split(';')) if (stmt.trim()) this.db.exec(qualify(stmt))
    }
  }

  close(): void {
    try {
      this.db.close()
    } catch {
      /* already closed */
    }
  }

  // ------------------------------------------------------------------ low level
  all(sql: string, ...args: P[]): Row[] {
    return this.db.prepare(sql).all(...args) as Row[]
  }

  one(sql: string, ...args: P[]): Row | undefined {
    return this.db.prepare(sql).get(...args) as Row | undefined
  }

  run(sql: string, ...args: P[]): { changes: number; lastInsertRowid: number } {
    const r = this.db.prepare(sql).run(...args)
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }
  }

  /** `with db:` – one transaction (nested calls join the outer one). */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn()
    this.db.exec('BEGIN')
    this.depth++
    try {
      const v = fn()
      this.db.exec('COMMIT')
      return v
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    } finally {
      this.depth--
    }
  }

  // ------------------------------------------------------------------ cache
  cacheGet(key: string, maxAge?: number | null): string | null {
    const r = this.one('SELECT value, fetched FROM cache WHERE key=?', key)
    if (!r) {
      this.cache_stats.misses++
      return null
    }
    if (maxAge != null && now() - r.fetched > maxAge) {
      this.cache_stats.stale++
      return null
    }
    this.cache_stats.hits++
    return r.value
  }

  cacheFetchedAt(key: string): number | undefined {
    return this.one('SELECT fetched FROM cache WHERE key=?', key)?.fetched
  }

  cachePut(key: string, value: string): void {
    this.run('INSERT OR REPLACE INTO cache VALUES (?,?,?)', key, value, now())
  }


  cacheGetJson<T = any>(key: string, maxAge?: number | null): T | null {
    const v = this.cacheGet(key, maxAge)
    return v !== null ? (JSON.parse(v) as T) : null
  }

  cachePutJson(key: string, value: unknown): void {
    this.cachePut(key, pyJson(value))
  }

  // ------------------------------------------------------------------ laws
  lawGet(key: string): Row | undefined {
    return this.one('SELECT * FROM laws WHERE key=?', key)
  }

  lawPut(key: string, gnr: string, abbr: string | null, title: string | null, typ: string | null): void {
    this.run('INSERT OR REPLACE INTO laws VALUES (?,?,?,?,?)', key, gnr, abbr, title, typ)
  }

  // ------------------------------------------------------------------ toc
  tocMeta(gnr: string): Row | undefined {
    return this.one('SELECT * FROM toc_meta WHERE gesetzesnummer=?', gnr)
  }

  tocSave(gnr: string, rows: { doc_id: string; section: string; section_num: string | null; heading?: string | null; xml_url?: string | null }[], title: string | null, abbr: string | null): void {
    const old = new Map<string, string | null>()
    for (const r of this.all('SELECT doc_id, heading FROM toc WHERE gesetzesnummer=?', gnr)) old.set(r.doc_id, r.heading)
    this.tx(() => {
      this.run('DELETE FROM toc WHERE gesetzesnummer=?', gnr)
      const ins = this.db.prepare('INSERT INTO toc VALUES (?,?,?,?,?,?,?)')
      rows.forEach((r, i) => ins.run(gnr, i, r.doc_id, r.section, r.section_num, r.heading || old.get(r.doc_id) || null, r.xml_url ?? null))
      this.run('INSERT OR REPLACE INTO toc_meta VALUES (?,?,?,?,?)', gnr, now(), 1, title, abbr)
    })
  }

  tocRows(gnr: string): Row[] {
    return this.all('SELECT * FROM toc WHERE gesetzesnummer=? ORDER BY idx', gnr)
  }

  tocSetHeading(docId: string, heading: string): void {
    this.run('UPDATE toc SET heading=? WHERE doc_id=?', heading, docId)
  }

  // ------------------------------------------------------------------ highlights
  highlightsFor(docId: string, gnr?: string | null, section?: string | null): Highlight[] {
    const rows = gnr && section
      ? this.all('SELECT * FROM highlights WHERE doc_id=? OR (gesetzesnummer=? AND section=?)', docId, gnr, section)
      : this.all('SELECT * FROM highlights WHERE doc_id=?', docId)
    return rows.map((r) => ({ id: r.id, doc_id: r.doc_id, gesetzesnummer: r.gesetzesnummer, section: r.section, block: r.block, start: r.start, end: r.end, color: r.color, text: r.text, note: r.note }))
  }

  highlightsAdd(docId: string, gnr: string | null, section: string | null, color: number, spans: [number, number, number, string][], note: string | null = null): number[] {
    return this.tx(() =>
      spans.map(([block, start, end, text]) =>
        this.run('INSERT INTO highlights (doc_id, gesetzesnummer, section, block, start, end, color, text, note, created) VALUES (?,?,?,?,?,?,?,?,?,?)',
          docId, gnr, section, block, start, end, color, text, note, now()).lastInsertRowid))
  }

  highlightsDelete(ids: number[]): void {
    this.tx(() => {
      for (const id of ids) this.run('DELETE FROM highlights WHERE id=?', id)
    })
  }

  highlightsAll(limit = 500): Row[] {
    return this.all('SELECT * FROM highlights ORDER BY created DESC LIMIT ?', limit)
  }

  // ------------------------------------------------------------------ projects
  projects(): Row[] {
    return this.all('SELECT * FROM projects ORDER BY name')
  }

  projectCreate(name: string): number {
    const r = this.one('SELECT id FROM projects WHERE name=?', name)
    if (r) return r.id
    return this.run('INSERT INTO projects (name, created) VALUES (?,?)', name, now()).lastInsertRowid
  }

  projectDelete(pid: number): void {
    this.run('DELETE FROM projects WHERE id=?', pid)
  }

  projectItems(pid: number): ProjectItem[] {
    return this.all('SELECT * FROM project_items WHERE project_id=? ORDER BY position', pid)
      .map((r) => ({ id: r.id, kind: r.kind, ref: r.ref, label: r.label, title: r.title, position: r.position }))
  }

  projectAdd(pid: number, kind: string, ref: string, label: string, title: string | null): number {
    const pos = Object.values(this.one('SELECT COALESCE(MAX(position), -1) + 1 FROM project_items WHERE project_id=?', pid)!)[0]
    return this.run('INSERT OR IGNORE INTO project_items (project_id, position, kind, ref, label, title) VALUES (?,?,?,?,?,?)', pid, pos, kind, ref, label, title).changes
  }

  projectRemove(itemId: number): void {
    this.run('DELETE FROM project_items WHERE id=?', itemId)
  }

  projectMove(itemId: number, delta: number): void {
    const r = this.one('SELECT project_id, position FROM project_items WHERE id=?', itemId)
    if (!r) return
    const other = this.one(
      'SELECT id, position FROM project_items WHERE project_id=? AND position ' + (delta < 0 ? '<' : '>') + ' ? ORDER BY position ' + (delta < 0 ? 'DESC' : 'ASC') + ' LIMIT 1',
      r.project_id, r.position)
    if (other) {
      this.tx(() => {
        this.run('UPDATE project_items SET position=? WHERE id=?', other.position, itemId)
        this.run('UPDATE project_items SET position=? WHERE id=?', r.position, other.id)
      })
    }
  }

  // ------------------------------------------------------------------ settings / history
  setting(key: string, dflt: string | null = null): string | null {
    const r = this.one('SELECT value FROM settings WHERE key=?', key)
    return r ? r.value : dflt
  }

  setSetting(key: string, value: string): void {
    this.run('INSERT OR REPLACE INTO settings VALUES (?,?)', key, value)
  }

  historyAdd(query: string, label: string | null): void {
    this.run('INSERT INTO history (query, label, ts) VALUES (?,?,?)', query, label, now())
  }

  history(limit = 50): Row[] {
    return this.all('SELECT query, label, MAX(ts) AS ts FROM history GROUP BY query ORDER BY ts DESC LIMIT ?', limit)
  }

  watchDb(): this {
    this.db.exec(WATCH_SCHEMA)
    return this
  }
}

/** json.dumps(value, ensure_ascii=False) – Python's separators (', ' and ': '). */
export function pyJson(value: unknown, sortKeys = false): string {
  const enc = (v: unknown): string => {
    if (v === null || v === undefined) return 'null'
    if (typeof v === 'boolean') return v ? 'true' : 'false'
    if (typeof v === 'number') return Number.isFinite(v) ? (Number.isInteger(v) ? String(v) : pyFloat(v)) : 'NaN'
    if (typeof v === 'string') return JSON.stringify(v)
    if (Array.isArray(v)) return '[' + v.map(enc).join(', ') + ']'
    if (typeof v === 'object') {
      let keys = Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      if (sortKeys) keys = keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      return '{' + keys.map((k) => JSON.stringify(k) + ': ' + enc((v as Record<string, unknown>)[k])).join(', ') + '}'
    }
    return JSON.stringify(String(v))
  }
  return enc(value)
}

function pyFloat(v: number): string {
  const s = String(v)
  return /[.eE]/.test(s) ? s.replace(/e([+-])(\d)$/, 'e$10$2') : s + '.0'
}
