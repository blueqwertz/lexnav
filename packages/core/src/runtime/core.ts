// The operations the UI calls (port of ris_core/bridge.py, class Bridge): the same op names,
// arguments and results as the Python bridge, so the renderer works unchanged – only now in
// TypeScript inside the app, without Python. Every request runs on its own; events before the
// final result go to the request's listener; cancel ends a request (long loops stop early).
//
// Text offsets (highlight start/end, search positions) are counted per block text in the unit
// the client chose with hello {"units": …}: "utf16" (default, = JavaScript string indices) or
// "codepoint". Stored highlights keep Python code points in the database (shared format).

import { OPS, isOp } from '../protocol/ops.ts'
import { PROTOCOL } from '../protocol/wire.ts'
import { KEY_SETTING } from './jev.ts'
import { VERSION } from './useragent.ts'
import { PAGE_SIZES, RECENT, RisError } from './api.ts'
import * as hist from './history.ts'
import { type Block, type Document, type Hit, type Query, B, Doc, H, Q, QUERY_FIELDS, HIT_FIELDS, isKind, queryLabel } from './models.ts'
import { SourceUnavailable, withFreshSource } from './net.ts'
import { parse } from './query.ts'
import {
  type LawRef, type LawSession, type Outcome, type TocEntry, Navigator, type NavigatorOptions, entryLabel, indexOf, lawLabel, lawRef, lawSource, outcome, outcomeOk,
  tocEntry
} from './service.ts'
import { Store, defaultDbPath, pyJson, type Row } from './store.ts'
import * as userdata from './userdata.ts'
import { KeyError, ValueError, clockMs, int, cpIndex, escape, finditer, fullmatch, gatherSettled, isAlnum, isSpace, lstrip, match, py, runRequest, sortedBy, strip, u16Index, words } from './pyre.ts'

const BATCH = 4
const DOC_CACHE = 600

const KIND_LABEL: Record<string, string> = { norm: 'Gesetz', law: 'Gesetz', decision: 'Entsch.', bgbl: 'BGBl', regv: 'RV', findok: 'Findok', search: 'Volltext', eu: 'EU' }

export function badgeForHit(hit: Hit): string {
  if (hit.kind === 'eu') return hit.meta.badge || 'EU'
  if (hit.kind === 'decision' && hit.doc_type === 'Rechtssatz') return 'RS'
  if (hit.kind === 'findok') {
    if (hit.court_app === 'Bfg' || hit.meta.register === 'BFG') return 'BFG'
    return hit.gesetzesnummer ? 'Richtl.' : 'Findok'
  }
  if (hit.meta.badge) return hit.meta.badge
  return KIND_LABEL[hit.kind] ?? 'Dok'
}

export function badgeForQuery(q: Query): string {
  if (q.kind === 'eu') return q.badge || 'EU'
  if (q.kind === 'findok' && q.court === 'BFG') return 'BFG'
  if (q.kind === 'decision' && q.rs) return 'RS'
  return KIND_LABEL[q.kind] ?? 'Dok'
}

// ---------------------------------------------------------------------- (de)serialisation
function plain(v: unknown): unknown {
  if (v === undefined) return null
  if (Array.isArray(v)) return v.map(plain)
  if (v && typeof v === 'object') {
    if ('kind' in v && 'note' in v && 'section_type' in v) return serQuery(v as Query)
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = plain(x)
    return out
  }
  return v
}

function plainQuery(q: Query): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of QUERY_FIELDS) out[f] = q[f]
  return out
}

export function serQuery(q: Query): Record<string, unknown> {
  return { ...plainQuery(q), label: queryLabel(q), badge_label: badgeForQuery(q) }
}

export function serHit(h: Hit | null): Record<string, unknown> | null {
  if (h === null) return null
  const out: Record<string, unknown> = {}
  for (const f of HIT_FIELDS) out[f] = f === 'meta' ? plainMeta(h.meta) : h[f]
  out.badge_label = badgeForHit(h)
  return out
}

function plainMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(meta || {})) out[k] = v && typeof v === 'object' && !Array.isArray(v) && 'section_type' in v ? plainQuery(v as Query) : plain(v)
  return out
}

export function serLaw(law: LawRef | null): Record<string, unknown> | null {
  if (law === null) return null
  return { gesetzesnummer: law.gesetzesnummer, abbr: law.abbr, title: law.title, typ: law.typ, label: lawLabel(law), source: lawSource(law) }
}

export function serOutcome(out: Outcome): Record<string, unknown> {
  const q = out.query
  const note = q.note ? `${queryLabel(q)} · ${q.note}` : queryLabel(q)
  return {
    query: serQuery(q), label: queryLabel(q), note, ok: outcomeOk(out), message: out.message, open_hit: serHit(out.open_hit), law: serLaw(out.law),
    laws: out.laws.map(serLaw), hits: out.hits.map(serHit)
  }
}


type J = any

export function queryFrom(d: J): Query {
  const f: Record<string, unknown> = {}
  for (const k of QUERY_FIELDS) if (k !== 'kind' && k in d) f[k] = d[k]
  if (!isKind(d.kind)) throw new ValueError(`'${d.kind}' is not a valid Kind`)
  return Q(d.kind, f)
}

export function hitFrom(d: J): Hit {
  const meta = { ...(d.meta || {}) }
  if (meta.jev_query && typeof meta.jev_query === 'object') meta.jev_query = queryFrom(meta.jev_query)
  const kind = d.kind || 'decision'
  if (!isKind(kind)) throw new ValueError(`'${kind}' is not a valid Kind`)
  const f: Record<string, unknown> = {}
  for (const k of HIT_FIELDS) if (k in d && !['doc_id', 'kind', 'title', 'subtitle', 'meta'].includes(k)) f[k] = d[k]
  return H(d.doc_id, kind, d.title, d.subtitle ?? '', { ...f, meta })
}

export function lawFrom(d: J): LawRef {
  return lawRef(d.gesetzesnummer, d.abbr ?? null, d.title ?? null, d.typ ?? null)
}

/** Everything needed to reopen a single document later (Griffband, Markierungen). */
export function hitInfo(h: Hit): string {
  const meta: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(h.meta)) if (['findok', 'register', 'celex', 'badge', 'eu_type'].includes(k)) meta[k] = v
  return pyJson({ xml_url: h.xml_url, court_app: h.court_app, kind: h.kind, title: h.title, subtitle: h.subtitle, web_url: h.web_url, gz: h.gz, date: h.date, doc_type: h.doc_type, meta })
}

export function hitFromInfo(docId: string, info: string, label = ''): Hit {
  const d = JSON.parse(info || '{}')
  const kind = isKind(d.kind ?? 'decision') ? d.kind ?? 'decision' : 'decision'
  return H(docId, kind, d.title || label, d.subtitle || '', {
    xml_url: d.xml_url ?? null, web_url: d.web_url ?? null, court_app: d.court_app ?? null, gz: d.gz ?? null, date: d.date ?? null, doc_type: d.doc_type ?? null, meta: d.meta || {}
  })
}

function webUrl(doc: Document): string {
  const hit = doc.hit
  const url = hit ? hit.web_url || hit.html_url : null
  return url || 'https://www.ris.bka.gv.at/Dokument.wxe?' + new URLSearchParams({ Dokumentnummer: doc.doc_id }).toString()
}

export class Cancelled extends Error {
  constructor() {
    super('abgebrochen')
    this.name = 'Cancelled'
  }
}

export interface Ctx {
  emit: (value: unknown) => void
  signal: AbortSignal
}

/** Between batches: let other messages (a cancel, other requests) in, then stop if cancelled.
 *  Cached documents resolve without I/O, so without this a whole-law search would never yield. */
async function check(ctx: Ctx): Promise<void> {
  await new Promise((r) => setImmediate(r))
  if (ctx.signal.aborted) throw new Cancelled()
}

export class Core {
  nav: Navigator
  store: Store
  units: 'utf16' | 'codepoint' = 'utf16'
  private documentStatus = false
  sessions = new Map<string, LawSession>()
  docs = new Map<string, Document>()
  docErrors = new Set<string>()
  sideLeft = new Map<string, Document>()

  private readonly clock: () => number

  constructor(store?: Store, opts: NavigatorOptions = {}) {
    this.clock = opts.clock ?? Date.now
    this.store = store ?? new Store(defaultDbPath(opts.env))
    this.nav = new Navigator(this.store, opts)
  }

  close(): void {
    this.store.close()
  }

  // ------------------------------------------------------------------ offsets in/out
  offOut(text: string, off: number): number {
    return this.units === 'codepoint' ? cpIndex(text, off) : off
  }

  offIn(text: string, off: number): number {
    if (this.units === 'codepoint') return u16Index(text, off)
    const end = Math.max(0, Math.min(off, text.length))
    // A UTF-16 position inside an emoji is rounded down to the code-point boundary.
    const c = text.charCodeAt(end)
    return c >= 0xdc00 && c <= 0xdfff && end > 0 ? end - 1 : end
  }

  // ------------------------------------------------------------------ documents
  rememberDoc(doc: Document): void {
    this.docs.delete(doc.doc_id)
    this.docs.set(doc.doc_id, doc)
    while (this.docs.size > DOC_CACHE) this.docs.delete(this.docs.keys().next().value!)
  }

  doc(docId: string): Document {
    const d = this.docs.get(docId)
    if (!d) throw new KeyError(`Dokument ${docId} nicht geladen`)
    return d
  }

  /** Stored highlights of `doc`, re-anchored by their text after an amendment. */
  marks(doc: Document): Record<string, unknown>[] {
    const hit = doc.hit
    const out: Record<string, unknown>[] = []
    for (const m of this.store.highlightsFor(doc.doc_id, hit ? hit.gesetzesnummer : null, hit ? hit.section : null)) {
      let block: number
      let start: number
      const t0 = m.block >= 0 && m.block < doc.blocks.length ? doc.blocks[m.block].text : null
      const s16 = t0 !== null ? u16Index(t0, m.start) : 0
      if (m.doc_id === doc.doc_id && t0 !== null && t0.slice(s16, u16Index(t0, m.end)) === m.text) {
        block = m.block
        start = s16
      } else {
        const i = m.text ? doc.blocks.findIndex((b) => b.text.includes(m.text)) : -1
        if (i < 0) continue
        block = i
        start = doc.blocks[i].text.indexOf(m.text)
      }
      const text = doc.blocks[block].text
      out.push({ id: m.id, block, color: m.color, text: m.text, note: m.note, start: this.offOut(text, start), end: this.offOut(text, start + m.text.length) })
    }
    return out
  }

  serDoc(doc: Document, session?: LawSession): Record<string, unknown> {
    this.rememberDoc(doc)
    const hit = doc.hit
    let reference = doc.title
    if (hit && hit.kind === 'decision' && hit.date) reference += `, ${hit.date}`
    return {
      doc_id: doc.doc_id, kind: doc.kind, title: doc.title, heading: doc.heading, blocks: doc.blocks.map((b) => ({ style: b.style, text: b.text, indent: b.indent })),
      meta: doc.meta.map((x) => [...x]), hit: serHit(hit), source: webUrl(doc), reference, highlights: this.marks(doc), changed: hist.changedOf(doc),
      citation: hist.citation(doc), pdf_url: doc.pdf_url,
      ...(this.documentStatus ? { fetched_at: this.nav.documentFetchedAt(doc, session) ?? null } : {}),
      ...(this.nav.canSummarize(hit) ? { summary_available: true } : {})
    }
  }

  // ------------------------------------------------------------------ sessions
  serSession(s: LawSession): Record<string, unknown> {
    return {
      key: s.law.gesetzesnummer, law: serLaw(s.law), complete: s.complete, info: plain(s.info),
      entries: s.entries.map((e) => ({ doc_id: e.doc_id, section: e.section, section_num: e.section_num, heading: e.heading, depth: e.depth, label: entryLabel(e) }))
    }
  }

  session(key: string): LawSession {
    const s = this.sessions.get(key)
    if (!s) throw new KeyError(`Sitzung ${key} nicht offen`)
    return s
  }

  /** A failing § becomes a placeholder in the stream; the UI toasts only new errors. */
  errorDoc(s: LawSession, i: number, err: Error, newErrors: string[]): Document {
    const e = s.entries[i]
    const msg = err instanceof SourceUnavailable ? err.message : `${err.name}: ${err.message}`
    const k = `${s.law.gesetzesnummer}\u0000${e.doc_id}`
    const same = `${s.law.gesetzesnummer}\u0000${msg}`
    if (!this.docErrors.has(k) && !this.docErrors.has(same)) newErrors.push(`${e.section}: ${msg}`)
    this.docErrors.add(k)
    this.docErrors.add(same)
    const hit = H(e.doc_id, 'norm', s.law.title || '', e.section, { xml_url: e.xml_url, gesetzesnummer: s.law.gesetzesnummer, abbr: s.law.abbr, section: e.section, section_num: e.section_num })
    return Doc(e.doc_id, 'norm', `${e.section} ${lawLabel(s.law)}`, [B('ptitle', e.section), B('note', `Diese Bestimmung konnte nicht geladen werden (${msg}). o öffnet sie im Browser.`)], hit)
  }

  async lawDocs(s: LawSession, idxs: number[]): Promise<Record<string, unknown>> {
    idxs = idxs.filter((i) => i >= 0 && i < s.entries.length)
    const res = await gatherSettled(idxs.map((i) => this.nav.lawDocument(s, i)))
    const newErrors: string[] = []
    const docs = idxs.map((i, n) => {
      let d = res[n]
      if (d instanceof Error) d = this.errorDoc(s, i, d, newErrors)
      return { index: i, doc: this.serDoc(d as Document, s) }
    })
    return { docs, errors: newErrors }
  }

  async sessionOpen(law: LawRef, o: { focus?: Hit | null; focusDoc?: string | null; resume?: boolean; fassung?: string | null; focusSection?: string | null } = {}): Promise<Record<string, unknown>> {
    const s = o.fassung ? await this.lawAt(law, o.fassung) : await this.nav.openLaw(law, o.focus ?? null)
    if (!s.entries.length) return { empty: true, message: `${lawLabel(law)}: keine geltenden Bestimmungen (aufgehoben?) – bitte anderes Gesetz wählen` }
    let idx = 0
    if (o.focus) idx = indexOf(s, o.focus.doc_id) || 0
    else if (o.focusDoc) idx = indexOf(s, o.focusDoc) || 0
    else if (o.resume) {
      const docId = this.store.setting(`pos:${law.gesetzesnummer}`)
      if (docId) idx = indexOf(s, docId) || 0
    }
    if (o.focusSection) {
      const i = s.entries.findIndex((e) => e.section === o.focusSection)
      if (i >= 0) idx = i
    }
    let k = s.law.gesetzesnummer
    if (o.fassung) {
      k = `${k}@${o.fassung}`
      s.info.fassung = o.fassung
    }
    this.sessions.set(k, s)
    const idxs: number[] = []
    for (let i = Math.max(0, idx - 1); i < Math.min(s.entries.length, idx + BATCH); i++) idxs.push(i)
    const win = await this.lawDocs(s, idxs)
    const anchor = o.focus ? o.focus.meta.anchor ?? null : null
    return { session: { ...this.serSession(s), key: k }, index: idx, anchor, ...win }
  }

  private async lawAt(law: LawRef, date: string): Promise<LawSession> {
    const hits = await this.nav.ris.lawToc(law.gesetzesnummer, date)
    if (hits.length && !law.abbr) law.abbr = hits[0].abbr
    if (hits.length && !law.title) law.title = hits[0].title
    return { law, entries: hits.map((h) => tocEntry(h.doc_id, h.section || '', h.section_num, null, h.xml_url)), complete: true, info: { fassung: date } }
  }

  // ------------------------------------------------------------------ helpers for ops
  async openHit(hit: Hit): Promise<Record<string, unknown>> {
    hit = await this.nav.promote(hit)
    if (hit.gesetzesnummer && hit.kind !== 'decision') {
      const law = lawRef(hit.gesetzesnummer, hit.abbr, hit.title)
      return { kind: 'law', ...(await this.sessionOpen(law, { focus: hit })) }
    }
    const doc = await this.nav.document(hit)
    this.store.setSetting(`doc:${doc.doc_id}`, hitInfo(hit))
    return { kind: 'doc', doc: this.serDoc(doc), summary: this.nav.canSummarize(hit) }
  }

  library(): Record<string, unknown> {
    let projects = this.store.projects().map((r) => ({ ...r }))
    if (!projects.length) {
      this.store.projectCreate('Allgemein')
      projects = this.store.projects().map((r) => ({ ...r }))
    }
    const active = this.store.setting('project')
    const pid = projects.find((p) => String(p.id) === active)?.id ?? projects[0].id
    for (const p of projects) p.count = this.store.projectItems(p.id).length
    return { projects, active: pid, items: this.store.projectItems(pid).map((i) => ({ ...i })), history: this.store.history(20).map((r) => ({ ...r })) }
  }

  lawLabels(gnrs: (string | null)[]): Record<string, string> {
    const out: Record<string, string> = {}
    for (const g of gnrs) {
      if (g && !(g in out)) {
        const m = this.store.tocMeta(g)
        let lab: string | null = m ? m.abbr : null
        if (!lab) lab = this.store.one('SELECT label FROM project_items WHERE ref=? LIMIT 1', g)?.label ?? null
        if (!lab && g.includes(':')) lab = g.split(':')[1]
        out[g] = lab || ''
      }
    }
    return out
  }

  private matchOf(i: number, e: TocEntry, kind: string, block: number, text: string, a: number, b: number, docId?: string | null, kindLabel?: string | null): Record<string, unknown> {
    const [excerpt, hs, he] = excerptOf(text, a, b)
    if (kindLabel == null) kindLabel = ({ heading: 'Überschrift', text: 'Text' } as Record<string, string>)[kind] || sectionLabel(e.section)
    return {
      entry: { ...e }, index: i, doc_id: docId || e.doc_id, kind, label: entryLabel(e), kind_label: kindLabel, block,
      start: block >= 0 ? this.offOut(text, a) : 0, end: block >= 0 ? this.offOut(text, b) : 0, excerpt,
      excerpt_start: this.offOut(excerpt, hs), excerpt_end: this.offOut(excerpt, he)
    }
  }

  /** Search the open law from the reading position on, results in groups. */
  async searchLaw(s: LawSession, start: string | null, text: string, ctx: Ctx, limit = 250): Promise<Record<string, unknown>> {
    if (!s.complete && !s.info.fassung) await this.nav.loadToc(s)
    const pattern = searchPattern(text)
    const first = (start ? indexOf(s, start) : 0) || 0
    const order = [...range(first, s.entries.length), ...range(0, first)]
    let failures = 0
    const seenSection = new Set<number>()
    const seenHeading: [number, string][] = []
    const pos = new Map(order.map((i, n) => [i, n]))
    let toc: Record<string, unknown>[] = []
    for (const i of sortedBy(findDesignations(s.entries, text), (i) => pos.get(i)!)) {
      const e = s.entries[i]
      seenSection.add(i)
      toc.push(this.matchOf(i, e, 'section', -1, entryLabel(e), 0, e.section.length))
    }
    for (const i of order) {
      const e = s.entries[i]
      let m: RegExpExecArray | null
      if (sectionLabel(e.section) === 'Gliederung' && (m = firstMatch(pattern, e.section))) {
        seenHeading.push([i, e.section])
        toc.push(this.matchOf(i, e, 'heading', -1, entryLabel(e), m.index, m.index + m[0].length, null, 'Gliederung'))
        continue
      }
      if (e.heading && (m = firstMatch(pattern, e.heading))) {
        seenHeading.push([i, e.heading])
        const lab = entryLabel(e)
        const off = lab.length - e.heading.length
        toc.push(this.matchOf(i, e, 'heading', -1, lab, off + m.index, off + m.index + m[0].length))
      }
    }
    toc = toc.slice(0, limit)
    let total = toc.length
    if (toc.length) ctx.emit(toc)
    if (total >= limit) return { checked: 0, total: order.length, failures: 0, limited: true, complete: s.complete, matches: total }
    for (let offset = 0; offset < order.length; offset += 8) {
      await check(ctx)
      const batch = order.slice(offset, offset + 8)
      const documents = await gatherSettled(batch.map((i) => this.nav.lawDocument(s, i)))
      if (ctx.signal.aborted) throw new Cancelled()
      let matches: Record<string, unknown>[] = []
      for (let n = 0; n < batch.length; n++) {
        const i = batch[n]
        const doc = documents[n]
        if (doc instanceof Error) {
          failures++
          continue
        }
        const e = s.entries[i]
        const headings = new Set(seenHeading.filter(([j]) => j === i).map(([, h]) => h))
        for (const [kind, label, block, a, b] of blockHits(doc, pattern, text, seenSection.has(i), headings)) {
          matches.push(this.matchOf(i, e, kind, block, doc.blocks[block].text, a, b, doc.doc_id, label))
        }
        if (total + matches.length >= limit) {
          matches = matches.slice(0, limit - total)
          ctx.emit(matches)
          return { checked: offset + batch.length, total: order.length, failures, limited: true, complete: s.complete, matches: total + matches.length }
        }
      }
      total += matches.length
      if (matches.length) ctx.emit(matches)
      ctx.emit({ progress: offset + batch.length, total: order.length })
    }
    return { checked: order.length, total: order.length, failures, limited: false, complete: s.complete, matches: total }
  }

  /** Strg+F in a single document. */
  searchDoc(doc: Document, text: string, limit = 500): Record<string, unknown>[] {
    const pattern = searchPattern(text)
    const out: Record<string, unknown>[] = []
    const under = outlineOf(doc)
    for (const [kind, label, block, a, b] of blockHits(doc, pattern, text, false, new Set())) {
      const e = tocEntry(doc.doc_id, under[block], null)
      out.push(this.matchOf(-1, e, kind, block, doc.blocks[block].text, a, b, doc.doc_id, label))
      if (out.length >= limit) break
    }
    return out
  }

  // ------------------------------------------------------------------ dispatch
  async dispatch(op: string, data: J, ctx: Ctx): Promise<unknown> {
    const fn = (this as unknown as Record<string, unknown>)['op_' + op]
    if (typeof fn !== 'function' || !isOp(op)) throw new ValueError(`Unbekannter Befehl: ${op}`)
    return runRequest(this.clock, ctx.signal, () => (fn as (d: J, c: Ctx) => Promise<unknown>).call(this, data ?? {}, ctx))
  }

  // ---- protocol
  async op_hello(data: J): Promise<unknown> {
    const units = data.units || 'utf16'
    if (units !== 'utf16' && units !== 'codepoint') throw new ValueError(`unbekannte Einheit: ${units}`)
    this.units = units
    this.documentStatus = data.document_status === true
    const llm = this.nav.llm
    const st = this.store
    const settings: Record<string, string | null> = {}
    for (const k of ['theme', 'ris_width', 'project', 'start_search', 'compare_layout', 'split']) settings[k] = st.setting(k)
    return {
      protocol: PROTOCOL, version: VERSION, units, ops: [...OPS], ai: { available: !!llm.available, name: llm.name ?? null, error: llm.error ?? null }, settings, db: st.path
    }
  }

  async op_sources(): Promise<unknown> {
    return { down: this.nav.http.downSources(), sources: this.nav.http.status(), cache: { ...this.store.cache_stats } }
  }

  async op_recent(data: J): Promise<unknown> {
    const source = String(data.source || '')
    if (!Object.hasOwn(RECENT, source)) throw new ValueError(`unbekannte Quelle: ${source}`)
    const page = int(data.page || 1)
    const size = int(data.size || 20)
    if (page < 1 || page > 50 || !(size in PAGE_SIZES)) throw new ValueError('ungültige Seite')
    const [total, rows] = await this.nav.ris.recent(source, page, size)
    return { source, page, size, total, more: page * size < total, items: rows.map(([hit, row]) => ({ ...row, hit: serHit(hit) })) }
  }

  async op_data_export(): Promise<unknown> {
    return userdata.exportData(this.store, VERSION)
  }

  async op_data_import(data: J): Promise<unknown> {
    const added = userdata.importData(this.store, data.data)
    return { added, library: this.library(), watchlist: hist.watchList(this.store) }
  }

  async op_ping(): Promise<unknown> {
    return { pong: true, t: clockMs() / 1000 }
  }

  async op_settings(data: J): Promise<unknown> {
    const out: Record<string, string | null> = {}
    for (const k of data.keys || []) out[k] = this.store.setting(k)
    return out
  }

  async op_set_setting(data: J): Promise<unknown> {
    this.store.setSetting(data.key, pyStr(data.value))
    if (data.key === KEY_SETTING) this.nav.resetAi()
    return true
  }

  async op_parse(data: J): Promise<unknown> {
    return { queries: parse(data.text || '').map(serQuery) }
  }

  async op_history(data: J): Promise<unknown> {
    const limit = data.limit ?? 30
    const out: Record<string, string>[] = []
    const seen = new Set<string>()
    for (const r of this.store.history(limit * 2)) {
      const k = strip(r.label || r.query).toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ query: r.query, label: r.label || '' })
    }
    return out.slice(0, limit)
  }

  async op_context(): Promise<Record<string, unknown>> {
    const recent: string[] = []
    for (const r of this.store.history(20)) {
      const lab = (r.label || '').split(' (')[0]
      const i = lab.lastIndexOf(' ')
      const last = i >= 0 ? lab.slice(i + 1) : null
      if ((lab.startsWith('§') || lab.startsWith('Art')) && last !== null && !recent.includes(last)) recent.push(last)
    }
    return { zuletzt_gesetze: recent.slice(0, 8) }
  }

  // ---- search
  async op_search(data: J): Promise<unknown> {
    let ctx = data.context || null
    if (ctx !== null && !('zuletzt_gesetze' in ctx)) ctx = { ...ctx, ...(await this.op_context()) }
    const out = await this.nav.search(data.text, data.ai ?? true, ctx)
    return serOutcome(out)
  }

  async op_run_query(data: J): Promise<unknown> {
    return serOutcome(await this.nav.run(queryFrom(data.query)))
  }

  async op_choose_norm(data: J): Promise<unknown> {
    const q = queryFrom({ ...data.query, kind: 'norm' })
    return serOutcome(await this.nav.normInLaw(q, lawFrom(data.law)))
  }

  async op_choose_law(data: J): Promise<unknown> {
    const q = queryFrom(data.query)
    const law = lawFrom(data.law)
    if (q.kind === 'norm') return serOutcome(await this.nav.runNormIn(q, law))
    return serOutcome(outcome(q, { law }))
  }

  async op_remember_law(data: J): Promise<unknown> {
    const q = queryFrom(data.query)
    const law = lawFrom(data.law)
    this.store.lawPut([...(q.law || '').toLowerCase()].filter(isAlnum).join(''), law.gesetzesnummer, law.abbr, law.title, law.typ)
    return true
  }

  async op_open_law_name(data: J): Promise<unknown> {
    return serOutcome(await this.nav.openLawName(data.name))
  }

  async op_references(data: J): Promise<unknown> {
    const s = this.sessions.get(data.key || '')
    const doc = this.docs.get(data.doc_id || '') ?? null
    const law = s ? s.law : null
    let hits = await this.nav.references(law, doc)
    if (doc !== null && doc.kind === 'norm' && (law === null || lawSource(law) === 'ris')) hits = [...hist.changeHits(doc), ...hits]
    return hits.map(serHit)
  }

  // ---- opening
  async op_open_doc(data: J): Promise<unknown> {
    const hit = hitFrom(data.hit)
    if (data.refresh === true) {
      const doc = await withFreshSource(() => this.nav.document(hit))
      return { kind: 'doc', doc: this.serDoc(doc), summary: this.nav.canSummarize(hit) }
    }
    return this.openHit(hit)
  }

  async op_session_open(data: J): Promise<unknown> {
    return this.sessionOpen(lawFrom(data.law), { focus: data.focus ? hitFrom(data.focus) : null, focusDoc: data.focus_doc ?? null, resume: !!data.resume, fassung: data.fassung ?? null })
  }

  async op_session_docs(data: J): Promise<unknown> {
    const session = this.session(data.key)
    const indices = data.indices
    if (data.refresh === true) {
      const [index] = indices
      if (indices.length !== 1 || !Number.isInteger(index) || index < 0 || index >= session.entries.length) {
        throw new ValueError('Zum Neuladen genau einen Abschnitt auswählen.')
      }
      const doc = await withFreshSource(() => this.nav.lawDocument(session, index))
      return { docs: [{ index, doc: this.serDoc(doc, session) }], errors: [] }
    }
    return this.lawDocs(session, indices)
  }

  async op_session_toc(data: J): Promise<unknown> {
    const s = this.session(data.key)
    if (!s.complete && !s.info.fassung) await this.nav.loadToc(s)
    return { ...this.serSession(s), key: data.key }
  }

  async op_session_headings(data: J, ctx: Ctx): Promise<unknown> {
    const s = this.session(data.key)
    const start = parseInt(data.around || 0, 10) || 0
    let missing = s.entries.map((e, i) => [e, i] as const).filter(([e]) => e.heading === null).map(([, i]) => i)
    missing = sortedBy(missing, (i) => Math.abs(i - start)).slice(0, parseInt(data.limit ?? 400, 10))
    for (let n = 0; n < missing.length; n += 8) {
      await check(ctx)
      const batch = missing.slice(n, n + 8)
      await gatherSettled(batch.map((i) => this.nav.lawDocument(s, i)))
      ctx.emit({ headings: batch.filter((i) => s.entries[i].heading).map((i) => ({ index: i, heading: s.entries[i].heading, label: entryLabel(s.entries[i]) })) })
    }
    return { done: true }
  }

  async op_session_prefetch(data: J): Promise<unknown> {
    await this.nav.prefetch(this.session(data.key), parseInt(data.index, 10), parseInt(data.radius ?? 8, 10))
    return true
  }

  async op_session_find(data: J): Promise<unknown> {
    const s = this.session(data.key)
    if (!s.complete && !s.info.fassung) await this.nav.loadToc(s)
    return findSections(s.entries, data.text || '').slice(0, 100).map((i) => ({ index: i, doc_id: s.entries[i].doc_id, label: entryLabel(s.entries[i]) }))
  }

  async op_session_search(data: J, ctx: Ctx): Promise<unknown> {
    return this.searchLaw(this.session(data.key), data.start ?? null, data.text, ctx)
  }

  async op_doc_search(data: J, ctx: Ctx): Promise<unknown> {
    const doc = this.doc(data.doc_id)
    let ms = this.searchDoc(doc, data.text)
    const left = this.sideLeft.get(doc.doc_id)
    if (left) {
      for (const m of ms) m.side = 'new'
      const old = this.searchDoc(left, data.text)
      for (const m of old) {
        m.side = 'old'
        m.doc_id = doc.doc_id
      }
      ms = sortedBy([...ms, ...old], (m) => [m.block as number, m.side !== 'old', m.start as number]).slice(0, 500)
    }
    if (ms.length) ctx.emit(ms)
    return { checked: 1, total: 1, failures: 0, limited: ms.length >= 500, complete: true, matches: ms.length }
  }

  async op_record_position(data: J): Promise<unknown> {
    this.store.setSetting(`pos:${data.law}`, data.doc_id)
    return true
  }

  async op_summary(data: J): Promise<unknown> {
    const info = await this.nav.summary(hitFrom(data.hit))
    const sections = info.sections.map(([title, value]) => ({
      title, text: Array.isArray(value) ? value.map(String).join('\n') : String(value), items: Array.isArray(value) ? value.map(String) : null
    }))
    return { available: info.available, sections, message: info.message }
  }

  // ---- highlights
  async op_marks_add(data: J): Promise<unknown> {
    const doc = this.doc(data.doc_id)
    const hit = doc.hit
    const spans: [number, number, number, string][] = []
    for (const sp of data.spans) {
      const block = doc.blocks[sp.block]
      if (!block) throw new ValueError('Ungültiger Textblock')
      const text = block.text
      let a = this.offIn(text, sp.start)
      let b = this.offIn(text, sp.end)
      while (a < b && isSpace(text[a])) a++
      while (b > a && isSpace(text[b - 1])) b--
      if (a < b) spans.push([sp.block, cpIndex(text, a), cpIndex(text, b), text.slice(a, b)])
    }
    const ids = spans.length ? this.store.highlightsAdd(doc.doc_id, hit ? hit.gesetzesnummer : null, hit ? hit.section : null, parseInt(data.color, 10), spans) : []
    return { ids, highlights: this.marks(doc) }
  }

  async op_marks_remove(data: J): Promise<unknown> {
    this.store.highlightsDelete(data.ids.map((i: unknown) => parseInt(String(i), 10)))
    const doc = this.docs.get(data.doc_id || '')
    return { highlights: doc ? this.marks(doc) : [] }
  }

  async op_highlights_all(): Promise<unknown> {
    const rows = this.store.highlightsAll()
    const labels = this.lawLabels(rows.map((r) => r.gesetzesnummer))
    return rows.map((r) => {
      let where = r.section || ''
      if (r.gesetzesnummer) where += ' ' + (labels[r.gesetzesnummer] ?? '')
      return { id: r.id, doc_id: r.doc_id, gesetzesnummer: r.gesetzesnummer, section: r.section, color: r.color, text: r.text, note: r.note, where: strip(where) || r.doc_id }
    })
  }

  async op_highlight_open(data: J): Promise<unknown> {
    const r = this.store.one('SELECT * FROM highlights WHERE id=?', parseInt(data.id, 10))
    if (!r) throw new KeyError('Markierung nicht gefunden')
    if (r.gesetzesnummer) {
      const m = this.store.tocMeta(r.gesetzesnummer)
      const law = lawRef(r.gesetzesnummer, m ? m.abbr : null, m ? m.title : null)
      const s = this.nav.cachedSession(law)
      const idx = s ? indexOf(s, r.doc_id) : null
      if (s && idx !== null) {
        const e = s.entries[idx]
        const focus = H(e.doc_id, 'norm', law.title || '', e.section, { xml_url: e.xml_url, gesetzesnummer: law.gesetzesnummer, abbr: law.abbr, section: e.section, section_num: e.section_num })
        return { kind: 'law', ...(await this.sessionOpen(law, { focus })) }
      }
      return { kind: 'law', ...(await this.sessionOpen(law, { focusDoc: r.doc_id })) }
    }
    const info = this.store.setting(`doc:${r.doc_id}`)
    if (info) return this.openHit(hitFromInfo(r.doc_id, info))
    return { kind: 'none', message: 'Dokument über Quick Search öffnen (Markierung bleibt erhalten)' }
  }

  // ---- projects
  async op_library(): Promise<unknown> {
    return this.library()
  }

  async op_projects(data: J): Promise<unknown> {
    const op = data.op
    if (op === 'new') this.store.setSetting('project', String(this.store.projectCreate(data.name)))
    else if (op === 'open') this.store.setSetting('project', String(parseInt(data.id, 10)))
    else if (op === 'delete') {
      const pid = parseInt(data.id, 10)
      this.store.projectDelete(pid)
      if (this.store.setting('project') === String(pid)) this.store.setSetting('project', String(this.store.projectCreate('Allgemein')))
    } else if (op === 'remove_item') this.store.projectRemove(parseInt(data.id, 10))
    return this.library()
  }

  async op_project_add_current(data: J): Promise<unknown> {
    const lib = this.library()
    const pid = lib.active as number
    let label: string
    let ref: string
    if (data.key) {
      const law = this.session(data.key).law
      this.store.projectAdd(pid, 'law', law.gesetzesnummer, lawLabel(law), law.title)
      label = lawLabel(law)
      ref = law.gesetzesnummer
    } else {
      const h = this.doc(data.doc_id).hit
      if (h === null) throw new ValueError('Dokument ohne Fundstelle')
      label = (h.gz || h.abbr || h.title).slice(0, 12)
      ref = h.doc_id
      this.store.projectAdd(pid, 'doc', h.doc_id, label, hitInfo(h))
    }
    return { ...this.library(), added: label, ref }
  }

  async op_item_open(data: J): Promise<unknown> {
    const r = this.store.one('SELECT * FROM project_items WHERE id=?', parseInt(data.id, 10))
    if (!r) throw new KeyError('Register nicht gefunden')
    if (r.kind === 'law') return { kind: 'law', ...(await this.sessionOpen(lawRef(r.ref, r.label, r.title), { resume: true })) }
    return this.openHit(hitFromInfo(r.ref, r.title || '{}', r.label))
  }

  async op_item_move(data: J): Promise<unknown> {
    this.store.projectMove(parseInt(data.id, 10), parseInt(data.delta, 10))
    return this.library()
  }

  async op_item_copy(data: J): Promise<unknown> {
    const r = this.store.one('SELECT * FROM project_items WHERE id=?', parseInt(data.id, 10))
    if (!r) throw new KeyError('Register nicht gefunden')
    const pid = parseInt(data.project, 10)
    if (!this.store.one('SELECT 1 FROM projects WHERE id=?', pid)) throw new KeyError('Projekt nicht gefunden')
    this.store.projectAdd(pid, r.kind, r.ref, r.label, r.title)
    if (data.move && pid !== r.project_id) this.store.projectRemove(r.id)
    return { ...this.library(), added: r.label, ref: r.ref }
  }

  // ---- BGBl, Fassungen, Judikatur, Watchlist
  async op_norm_info(data: J): Promise<unknown> {
    return hist.normInfo(this.doc(data.doc_id))
  }

  async op_norm_history(data: J): Promise<unknown> {
    return hist.versionsJson(await hist.normHistory(this.nav, this.doc(data.doc_id), !!data.refresh))
  }

  async op_norm_version(data: J): Promise<unknown> {
    const hit = hitFrom(data.hit)
    const load = () => hist.versionDocument(this.nav, hit)
    return this.serDoc(await (data.refresh === true ? withFreshSource(load) : load()))
  }

  private async docAny(docId: string): Promise<Document> {
    const d = this.docs.get(docId)
    if (d) return d
    const doc = await hist.documentById(this.nav, docId)
    this.rememberDoc(doc)
    return doc
  }

  async op_norm_diff(data: J): Promise<unknown> {
    const [a, b] = await Promise.all([this.docAny(data.a), this.docAny(data.b)])
    const d = hist.diffDocs(a, b)
    const title = data.title || `Änderungen ${a.title} → ${b.title}`
    const [doc, marks] = hist.diffDocument(d, title, b.hit)
    const out = this.serDoc(doc)
    for (const m of marks) {
      const text = doc.blocks[m.block].text
      const s = this.offOut(text, m.start)
      const e = this.offOut(text, m.end)
      m.start = s
      m.end = e
    }
    out.diff = { marks, added: d.added, removed: d.removed, a: a.doc_id, b: b.doc_id }
    if (data.side) out.side = this.sideOut(a, b, title)
    return out
  }

  private sideOut(a: Document, b: Document, title: string): Record<string, unknown> {
    const [rdoc, ldoc, marks] = hist.sideDocuments(hist.sideBySide(a, b), title, b.hit)
    const out = this.serDoc(rdoc)
    out.highlights = []
    this.sideLeft.delete(rdoc.doc_id)
    this.sideLeft.set(rdoc.doc_id, ldoc)
    while (this.sideLeft.size > 50) this.sideLeft.delete(this.sideLeft.keys().next().value!)
    for (const m of marks) {
      const text = (m.side === 'old' ? ldoc : rdoc).blocks[m.block].text
      const s = this.offOut(text, m.start)
      const e = this.offOut(text, m.end)
      m.start = s
      m.end = e
    }
    return { doc: out, left: ldoc.blocks.map((x) => ({ style: x.style, text: x.text, indent: x.indent })), marks }
  }

  async op_law_at(data: J): Promise<unknown> {
    return this.sessionOpen(lawFrom(data.law), { fassung: data.date, focusSection: data.section ?? null })
  }

  async op_judikatur(data: J, ctx: Ctx): Promise<unknown> {
    const doc = this.doc(data.doc_id)
    const hits = await hist.judikatur(this.nav, doc, !!data.refresh, ctx.emit)
    return { norm: hist.normQuery(doc), hits: hits.map(serHit) }
  }

  async op_watch_add(data: J): Promise<unknown> {
    if (data.doc_id) return hist.watchAddNorm(this.store, this.doc(data.doc_id))
    const s = this.session(data.key)
    return hist.watchAddLaw(this.store, { gesetzesnummer: s.law.gesetzesnummer, label: lawLabel(s.law) }, s)
  }

  async op_watch_toggle(data: J): Promise<unknown> {
    if (data.law) {
      const s = this.session(data.key)
      const wid = hist.watchFind(this.store, 'law', s.law.gesetzesnummer, '')
      if (wid) {
        hist.watchRemove(this.store, wid)
        return { watching: false, label: lawLabel(s.law), list: hist.watchList(this.store) }
      }
      return hist.watchAddLaw(this.store, { gesetzesnummer: s.law.gesetzesnummer, label: lawLabel(s.law) }, s)
    }
    const doc = this.doc(data.doc_id)
    const h = doc.hit
    const wid = hist.watchFind(this.store, 'norm', h ? h.gesetzesnummer || '' : '', h ? h.section : '')
    if (wid) {
      hist.watchRemove(this.store, wid)
      return { watching: false, label: strip(`${h?.section} ${h?.abbr || ''}`), list: hist.watchList(this.store) }
    }
    return hist.watchAddNorm(this.store, doc)
  }

  async op_watch_remove(data: J): Promise<unknown> {
    hist.watchRemove(this.store, parseInt(data.id, 10))
    return hist.watchList(this.store)
  }

  async op_watch_list(): Promise<unknown> {
    return hist.watchList(this.store)
  }

  async op_watch_check(data: J, ctx: Ctx): Promise<unknown> {
    return hist.watchCheck(this.nav, ctx.emit, !!data.force)
  }

  async op_watch_seen(data: J): Promise<unknown> {
    hist.watchSeen(this.store, parseInt(data.id, 10))
    return hist.watchList(this.store)
  }

  async op_citation(data: J): Promise<unknown> {
    return { text: hist.citation(this.doc(data.doc_id)) }
  }
}

/** str(value) like Python (True/False/None). */
function pyStr(v: unknown): string {
  if (v === true) return 'True'
  if (v === false) return 'False'
  if (v === null || v === undefined) return 'None'
  return String(v)
}

function range(a: number, b: number): number[] {
  const out: number[] = []
  for (let i = a; i < b; i++) out.push(i)
  return out
}

function firstMatch(re: RegExp, s: string): RegExpExecArray | null {
  const r = new RegExp(re.source, re.flags.replace(/[gy]/g, ''))
  return r.exec(s)
}

// ---------------------------------------------------------------------- Strg+G
/** '§ 25 a' -> '25a', 'Art. 7' -> 'art7', 'Artikel VII' -> 'artvii'. */
export function sectionKey(value: string): string {
  const v = value.toLowerCase().replace(/[\s.§]+/gu, '')
  return v.replace(/^(?:artikel|art)(?=[\p{Nd}ivxlcdm])/u, 'art')
}

export function findSections(entries: TocEntry[], text: string): number[] {
  const want = sectionKey(text)
  if (!want) return []
  const exact: number[] = []
  const prefix: number[] = []
  const wordsHit: number[] = []
  const plainWant = want.startsWith('art') ? want.slice(3) : want
  entries.forEach((e, i) => {
    const k = sectionKey(e.section)
    const bare = k.startsWith('art') ? k.slice(3) : k
    if (k === want || (!want.startsWith('art') && bare === want)) exact.push(i)
    else if (k.startsWith(want) || (!want.startsWith('art') && bare.startsWith(plainWant))) prefix.push(i)
  })
  if (!exact.length && !prefix.length) {
    const needle = words(text.toLowerCase())
    entries.forEach((e, i) => {
      const hay = entryLabel(e).toLowerCase()
      if (needle.length && needle.every((w) => hay.includes(w))) wordsHit.push(i)
    })
  }
  return [...exact, ...prefix, ...wordsHit]
}

// ---------------------------------------------------------------------- Strg+F
/** Case-insensitive; any whitespace run matches any whitespace; '§879' = '§ 879';
 *  'Art. 7' / 'Art 7' also match 'Artikel 7'. */
export function searchPattern(text: string): RegExp {
  const ws = words(text)
  const parts = ws.map((w) => {
    let p = escape(w).replaceAll('§', '§\\s*')
    if (/^art\.?$/i.test(w)) p = 'Art(?:ikel|\\.)?'
    return p
  })
  let out = ''
  parts.forEach((p, n) => {
    if (n) out += /^(§+|art\.?|artikel|anl\.?|anlage)$/i.test(ws[n - 1]) ? '\\s*' : '\\s+'
    out += p
  })
  return new RegExp(out || '(?!)', 'giu')
}

const LEAD = py('^\\s*(?:§+\\s*\\d+\\s*[a-z]?\\.?|art(?:ikel|\\.)?\\s*[\\divxlc]+\\s*[a-z]?\\.?|anlage\\s*\\d+)', 'i')
const DESIGNATION = py('^\\s*(§+|art(?:ikel|\\.)?|anl(?:age|\\.)?)?\\s*\\d+\\s*[a-z]?\\s*$', 'i')

/** '§ 879', '879a', 'Art. 7', 'Anlage 2' → entries with that designation. */
export function findDesignations(entries: TocEntry[], text: string): number[] {
  if (!match(DESIGNATION, text)) return []
  const want = sectionKey(text)
  const anl = want.startsWith('anl') || want.startsWith('anlage')
  const num = want.replace(/^(?:art|anlage|anl)/, '')
  const out: number[] = []
  entries.forEach((e, i) => {
    const k = sectionKey(e.section)
    const bare = k.replace(/^(?:art|anlage|anl)/, '')
    if (anl && !(k.startsWith('anl') || k.startsWith('anlage'))) return
    if (want.startsWith('art') && !k.startsWith('art')) return
    if (k === want || bare === num || (/^\p{Nd}+$/u.test(num) && fullmatch(py(escape(num) + '[a-z]'), bare))) out.push(i)
  })
  return out
}

const HEADINGS = new Set(['h1', 'h2', 'h3', 'ptitle'])
const RE_DESIG_Q = py('^\\s*(§+|art(?:ikel|\\.)?|anl(?:age|\\.)?|rz\\.?|rn\\.?|randnr\\.?|randzahl|randnummer)?\\s*(\\d+\\s*[a-z]?|[ivxlc]+)\\s*$', 'i')

/** Type column of a TOC hit: § · Art. · Anl. · Gliederung. */
export function sectionLabel(section: string): string {
  const s = strip(section).toLowerCase()
  if (s.startsWith('§')) return '§'
  if (s.startsWith('art')) return 'Art.'
  if (s.startsWith('anl')) return 'Anl.'
  return 'Gliederung'
}

/** Designations the query names inside the blocks: [label, block, start, end]. */
export function blockDesignations(doc: Document, query: string): [string, number, number, number][] {
  const m = match(RE_DESIG_Q, query)
  if (!m) return []
  const pre = (m[1] || '').toLowerCase().replace(/\.+$/, '')
  const num = m[2].replace(/\s+/gu, '')
  if (!/^\p{Nd}/u.test(num) && !pre.startsWith('art')) return []
  const n = escape(num)
  const pats: [string, RegExp, string[]][] = []
  if (['', 'rz', 'rn', 'randnr', 'randzahl', 'randnummer'].includes(pre)) {
    pats.push(['Rz', py(`^\\s*(?:Rz|Randzahl)\\s*${n}(?![\\w])`, 'i'), ['rz']])
    pats.push(['Rn', py(`^\\s*${n}(?=\\s{2,}|\\t|\\s+[A-ZÄÖÜ„"(])`), ['abs', 'li']])
  }
  if (['', '§', '§§'].includes(pre)) pats.push(['§', py(`^\\s*§\\s*${n}(?![\\w])`, 'im'), []])
  if (pre.startsWith('art')) pats.push(['Art.', py(`^\\s*(?:Art\\.?|Artikel)\\s*${n}(?![\\w])`, 'im'), []])
  if (pre.startsWith('anl')) pats.push(['Anl.', py(`^\\s*Anlage\\s*${n}(?![\\w])`, 'im'), []])
  const out: [string, number, number, number][] = []
  doc.blocks.forEach((blk, bi) => {
    for (const [label, pat, styles] of pats) {
      if (styles.length && !styles.includes(blk.style)) continue
      for (const mm of finditer(pat, blk.text)) {
        const a = mm.index + (mm[0].length - lstrip(mm[0]).length)
        out.push([label, bi, a, mm.index + mm[0].length])
      }
    }
  })
  return out
}

/** [kind, kind_label, block, start, end] of one document in reading order. */
export function blockHits(doc: Document, pattern: RegExp, query: string, tocSection: boolean, tocHeadings: Set<string>): [string, string, number, number, number][] {
  const firstText = doc.blocks.findIndex((x) => !HEADINGS.has(x.style))
  const lead = firstText >= 0 ? match(LEAD, doc.blocks[firstText].text) : null
  const leadEnd = lead ? lead.index + lead[0].length : 0
  const desig = blockDesignations(doc, query)
  const taken = new Map<number, [number, number][]>()
  const hits: [string, string, number, number, number][] = []
  for (const [label, bi, a, b] of desig) {
    if (tocSection && bi === firstText && b <= leadEnd) continue
    hits.push(['section', label, bi, a, b])
    if (!taken.has(bi)) taken.set(bi, [])
    taken.get(bi)!.push([a, b])
  }
  doc.blocks.forEach((blk, bi) => {
    const heading = HEADINGS.has(blk.style)
    if (heading && tocHeadings.has(blk.text)) return
    for (const m of finditer(pattern, blk.text)) {
      const a = m.index
      const b = m.index + m[0].length
      if (tocSection && bi === firstText && b <= leadEnd) continue
      if ((taken.get(bi) ?? []).some(([x, y]) => a < y && x < b)) continue
      hits.push([heading ? 'heading' : 'text', heading ? 'Überschrift' : 'Text', bi, a, b])
    }
  })
  return sortedBy(hits, (h) => [h[2], h[3]])
}

/** Per block: the nearest heading above it (column of single-document hits). */
export function outlineOf(doc: Document): string[] {
  const out: string[] = []
  let cur = doc.title
  for (const blk of doc.blocks) {
    if (['h1', 'h2', 'h3', 'rz'].includes(blk.style) && strip(blk.text)) cur = [...strip(blk.text).replace(/\s+/gu, ' ')].slice(0, 40).join('')
    out.push(cur)
  }
  return out
}

/** Context around text[a:b] on one line; returns [excerpt, start, end] of the hit in it. */
export function excerptOf(text: string, a: number, b: number, before = 48, after = 78): [string, number, number] {
  const sq = (x: string) => x.replace(/\s+/gu, ' ')
  const pre = lstrip(sq(text.slice(Math.max(0, a - before), a)))
  const mid = sq(text.slice(a, b))
  const post = sq(text.slice(b, b + after)).replace(/\s+$/u, '')
  const head = a > before ? '…' : ''
  const tail = b + after < text.length ? '…' : ''
  return [head + pre + mid + post + tail, (head + pre).length, (head + pre + mid).length]
}

// ---------------------------------------------------------------------- request runner
/** Run one op like the bridge did: events to `onEvent`, errors as {message, type, source}. */
export function errorReply(exc: unknown): { error: string; error_type: string; source?: string } {
  const e = exc instanceof Error ? exc : new Error(String(exc))
  if (e instanceof KeyError) {
    const quote = e.message.includes("'") && !e.message.includes('"') ? '"' : "'"
    const message = JSON.stringify(e.message).slice(1, -1).replaceAll('\"', '"').replaceAll(quote, '\\' + quote)
    return { error: quote + message + quote, error_type: e.name }
  }
  if (e instanceof SourceUnavailable) return { error: e.message, error_type: 'SourceUnavailable', source: e.source }
  if (e instanceof RisError && (e as { cause?: unknown }).cause instanceof SourceUnavailable) {
    const s = (e as { cause?: SourceUnavailable }).cause!
    return { error: s.message, error_type: 'SourceUnavailable', source: s.source }
  }
  return { error: e.message || e.name, error_type: e.name === 'Error' ? 'Exception' : e.name }
}

export type { Block, Row }
