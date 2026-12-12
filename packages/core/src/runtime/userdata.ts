// Export/import of the user's own data (highlights, projects, watchlist) as JSON – one format for
// the desktop app and the web account export (port of ris_core/userdata.py). Import merges:
// existing entries stay, duplicates are skipped. Offsets are Python code points.

import { pyJson, type Store } from './store.ts'
import { now, clockMs } from './pyre.ts'

export const FORMAT = 'lexnav-userdata'
export const VERSION = 1
const MAX_ITEMS = 100_000

export class UserDataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserDataError'
  }
}

export function exportData(store: Store, appVersion = ''): Record<string, unknown> {
  const hl = store.all('SELECT * FROM highlights ORDER BY created, id').map((r) => ({
    doc_id: r.doc_id, gesetzesnummer: r.gesetzesnummer, section: r.section, block: r.block, start: r.start, end: r.end, color: r.color, text: r.text,
    note: r.note, created: r.created
  }))
  const projects = store.all('SELECT * FROM projects ORDER BY name').map((p) => ({
    name: p.name, created: p.created, items: store.projectItems(p.id).map((i) => ({ kind: i.kind, ref: i.ref, label: i.label, title: i.title }))
  }))
  const active = store.setting('project')
  const activeName = store.all('SELECT id, name FROM projects').find((p) => String(p.id) === active)?.name ?? null
  store.watchDb()
  const watch = store.all('SELECT * FROM watch ORDER BY created, id').map((r) => ({
    kind: r.kind, gesetzesnummer: r.gesetzesnummer, section: r.section, doc_id: r.doc_id, label: r.label, typ: r.typ, seen: r.seen, seen_doc: r.seen_doc, created: r.created
  }))
  const docs: Record<string, string> = {}
  for (const h of hl) {
    if (!h.gesetzesnummer && !(h.doc_id in docs)) {
      const info = store.setting(`doc:${h.doc_id}`)
      if (info) docs[h.doc_id] = info
    }
  }
  return {
    format: FORMAT, version: VERSION, exported: new Date(clockMs()).toISOString().replace(/\.\d{3}Z$/, 'Z'), app: appVersion,
    highlights: hl, projects, active_project: activeName, watchlist: watch, documents: docs
  }
}

type J = Record<string, unknown>

function list(data: J, key: string): J[] {
  const v = data[key] ?? []
  if (!Array.isArray(v) || v.length > MAX_ITEMS || !v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
    throw new UserDataError(`Ungültige Datei: „${key}“ ist keine Liste von Einträgen`)
  }
  return v as J[]
}

function str(v: unknown, field: string, required = true): string | null {
  if ((v === null || v === undefined) && !required) return null
  if (typeof v !== 'string' || (required && !v)) throw new UserDataError(`Ungültige Datei: Feld „${field}“ fehlt oder ist kein Text`)
  return v
}

function int(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new UserDataError(`Ungültige Datei: Feld „${field}“ ist keine Zahl`)
  return v
}

function num(v: unknown, dflt: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : dflt
}

const URL_HOSTS = ['ris.bka.gv.at', 'ogd.ris.bka.gv.at', 'data.bka.gv.at', 'findok.bmf.gv.at', 'www.parlament.gv.at', 'eur-lex.europa.eu', 'publications.europa.eu']
const INFO_STR = ['court_app', 'kind', 'title', 'subtitle', 'gz', 'date', 'doc_type']
const INFO_META = ['findok', 'register', 'celex', 'badge', 'eu_type']

function safeUrl(u: unknown): boolean {
  if (u === null || u === undefined) return true
  if (typeof u !== 'string') return false
  let parts: URL
  try {
    parts = new URL(u)
  } catch {
    return false
  }
  const host = parts.hostname.toLowerCase()
  return parts.protocol === 'https:' && !parts.username && (parts.port === '' || parts.port === '443') && (URL_HOSTS.includes(host) || host.endsWith('.ris.bka.gv.at'))
}

/** Parse and rebuild a document info string with known keys and allowed URL hosts only. */
function cleanInfo(v: string): string {
  let d: unknown
  try {
    d = JSON.parse(v)
  } catch {
    throw new UserDataError('Ungültige Datei: Dokument-Info ist kein JSON')
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new UserDataError('Ungültige Datei: Dokument-Info ist kein Objekt')
  const out: J = {}
  for (const [k, val] of Object.entries(d as J)) {
    if (k === 'xml_url' || k === 'web_url') {
      if (!safeUrl(val)) throw new UserDataError(`Ungültige Datei: unzulässige Adresse in „${k}“`)
      out[k] = val
    } else if (INFO_STR.includes(k)) {
      if (val !== null && typeof val !== 'string') throw new UserDataError(`Ungültige Datei: Dokument-Info „${k}“ ist kein Text`)
      out[k] = val
    } else if (k === 'meta') {
      if (val !== null && (typeof val !== 'object' || Array.isArray(val))) throw new UserDataError('Ungültige Datei: Dokument-Info „meta“')
      const m: J = {}
      for (const [mk, mv] of Object.entries((val as J) || {})) if (INFO_META.includes(mk) && ['string', 'number', 'boolean'].includes(typeof mv)) m[mk] = mv
      out[k] = m
    }
  }
  return pyJson(out)
}

/** Merge an export into the store; validates everything first, then writes in one transaction. */
export function importData(store: Store, data: unknown): Record<string, number> {
  if (!data || typeof data !== 'object' || (data as J).format !== FORMAT) throw new UserDataError('Keine LexNav-Exportdatei')
  const d = data as J
  if (typeof d.version !== 'number' || !Number.isInteger(d.version) || d.version > VERSION) throw new UserDataError('Exportdatei aus einer neueren LexNav-Version – bitte App aktualisieren')
  const t = now()
  const hls = list(d, 'highlights').map((h) => [str(h.doc_id, 'doc_id'), str(h.gesetzesnummer, 'gesetzesnummer', false), str(h.section, 'section', false), int(h.block, 'block'),
    int(h.start, 'start'), int(h.end, 'end'), int(h.color, 'color'), str(h.text, 'text'), str(h.note, 'note', false), num(h.created, t)] as const)
  let projects = list(d, 'projects').map((p) => {
    const its = p.items ?? []
    if (!Array.isArray(its) || !its.every((i) => i && typeof i === 'object' && !Array.isArray(i))) throw new UserDataError('Ungültige Datei: Register eines Projekts')
    return [str(p.name, 'name')!, num(p.created, t), (its as J[]).map((i) => [str(i.kind, 'kind')!, str(i.ref, 'ref')!, str(i.label, 'label')!, str(i.title, 'title', false)] as [string, string, string, string | null])] as const
  })
  const watch = list(d, 'watchlist').map((w) => [str(w.kind, 'kind')!, str(w.gesetzesnummer, 'gesetzesnummer')!, str(w.section, 'section', false) || '', str(w.doc_id, 'doc_id', false),
    str(w.label, 'label')!, str(w.typ, 'typ', false), str(w.seen, 'seen')!, str(w.seen_doc, 'seen_doc', false), num(w.created, t)] as const)
  if (projects.some(([, , its]) => its.some(([k]) => k !== 'law' && k !== 'doc'))) throw new UserDataError('Ungültige Datei: unbekannte Register-Art')
  projects = projects.map(([n, c, its]) => [n, c, its.map(([k, r, l, ti]) => [k, r, l, k === 'doc' && ti ? cleanInfo(ti) : ti] as [string, string, string, string | null])] as const)
  if (watch.some((w) => w[0] !== 'law' && w[0] !== 'norm')) throw new UserDataError('Ungültige Datei: unbekannte Watchlist-Art')
  const docsIn = d.documents ?? {}
  if (!docsIn || typeof docsIn !== 'object' || Array.isArray(docsIn) || !Object.values(docsIn).every((v) => typeof v === 'string')) throw new UserDataError('Ungültige Datei: „documents“')
  const docs = Object.fromEntries(Object.entries(docsIn as Record<string, string>).map(([k, v]) => [k, cleanInfo(v)]))
  const active = d.active_project

  store.watchDb()
  const added = { highlights: 0, projects: 0, items: 0, watchlist: 0 }
  store.tx(() => {
    for (const h of hls) {
      const [docId, , , block, start, end, , text] = h
      if (store.one('SELECT 1 FROM highlights WHERE doc_id=? AND block=? AND start=? AND end=? AND text=?', docId, block, start, end, text)) continue
      store.run('INSERT INTO highlights (doc_id, gesetzesnummer, section, block, start, end, color, text, note, created) VALUES (?,?,?,?,?,?,?,?,?,?)', ...h)
      added.highlights++
    }
    for (const [name, created, its] of projects) {
      const r = store.one('SELECT id FROM projects WHERE name=?', name)
      let pid: number
      if (r) pid = r.id
      else {
        pid = store.run('INSERT INTO projects (name, created) VALUES (?,?)', name, created).lastInsertRowid
        added.projects++
      }
      for (const [kind, ref, label, title] of its) added.items += store.projectAdd(pid, kind, ref, label, title)
    }
    for (const [kind, gnr, section, docId, label, typ, seen, seenDoc, created] of watch) {
      added.watchlist += store.run('INSERT OR IGNORE INTO watch (kind, gesetzesnummer, section, doc_id, label, typ, seen, seen_doc, current, current_doc, created) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        kind, gnr, section, docId, label, typ, seen, seenDoc, seen, seenDoc, created).changes
    }
    for (const [docId, info] of Object.entries(docs)) store.run('INSERT OR IGNORE INTO settings VALUES (?,?)', `doc:${docId}`, info)
    if (typeof active === 'string' && store.setting('project') === null) {
      const r = store.one('SELECT id FROM projects WHERE name=?', active)
      if (r) store.run("INSERT OR REPLACE INTO settings VALUES ('project', ?)", String(r.id))
    }
  })
  return added
}
