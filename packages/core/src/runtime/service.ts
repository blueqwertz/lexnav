// Facade used by the UI: quick search, opening documents, law sessions with prefetch.
// Port of ris_core/service.py (Navigator, LawRef, LawSession, Outcome, TocEntry).

import { ClaudeInterpreter } from './claude.ts'
import { normXmlUrl, RisClient, RisError } from './api.ts'
import * as eurlex from './eurlex.ts'
import { EurLexError } from './eurlex.ts'
import * as findok from './findok.ts'
import { normHistory } from './history.ts'
import { htmlBlocks } from './htmlblocks.ts'
import * as jev from './jev.ts'
import { lawInfo, type LawInfo } from './lawcatalog.ts'
import { B, Doc, H, Q, type Block, type Document, type Hit, type Query, queryLabel } from './models.ts'
import { Http, HTTPError, JsonError, wantsFreshSource, type FetchFn } from './net.ts'
import * as parlament from './parlament.ts'
import { ARTIKEL_LAWS, parse } from './query.ts'
import * as shrinkwrap from './shrinkwrap.ts'
import { pyJson, type Store } from './store.ts'
import { USER_AGENT } from './useragent.ts'
import { decisionBlocks, genericBlocks, lawBlocks, parseRisdok } from './xmlparse.ts'
import { Lock, int, now, py, rsplit1, search, sortedBy, strip, sub } from './pyre.ts'

const TOC_MAX_AGE = 7 * 24 * 3600

export function key(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9äöüß]/gu, '')
}

export interface LawRef {
  gesetzesnummer: string
  abbr: string | null
  title: string | null
  typ: string | null
}

export function lawRef(gesetzesnummer: string, abbr: string | null = null, title: string | null = null, typ: string | null = null): LawRef {
  return { gesetzesnummer, abbr, title, typ }
}

export function lawLabel(l: LawRef): string {
  return l.abbr || (l.title || l.gesetzesnummer).slice(0, 12)
}

/** ris | findok | parl | eu – encoded in the key so projects/highlights keep working. */
export function lawSource(l: LawRef): string {
  for (const src of ['findok', 'parl', 'eu']) if (l.gesetzesnummer.startsWith(src + ':')) return src
  return 'ris'
}

export interface Outcome {
  query: Query
  hits: Hit[]
  open_hit: Hit | null
  law: LawRef | null
  laws: LawRef[]
  message: string
}

export function outcome(query: Query, f: Partial<Omit<Outcome, 'query'>> = {}): Outcome {
  return { query, hits: f.hits ?? [], open_hit: f.open_hit ?? null, law: f.law ?? null, laws: f.laws ?? [], message: f.message ?? '' }
}

export function outcomeOk(o: Outcome): boolean {
  return !!(o.open_hit || o.hits.length || o.law || o.laws.length)
}

export interface TocEntry {
  doc_id: string
  section: string
  section_num: string | null
  heading: string | null
  xml_url: string | null
  depth: number
}

export function tocEntry(doc_id: string, section: string, section_num: string | null, heading: string | null = null, xml_url: string | null = null, depth = 0): TocEntry {
  return { doc_id, section, section_num, heading, xml_url, depth }
}

export function entryLabel(e: TocEntry): string {
  return e.section + (e.heading ? `  ${e.heading}` : '')
}

export interface LawSession {
  law: LawRef
  entries: TocEntry[]
  complete: boolean
  info: Record<string, unknown>
}

export function lawSession(law: LawRef, entries: TocEntry[], complete = false, info: Record<string, unknown> = {}): LawSession {
  return { law, entries, complete, info }
}

export function indexOf(s: LawSession, docId: string): number | null {
  const i = s.entries.findIndex((e) => e.doc_id === docId)
  return i >= 0 ? i : null
}

export function lawNameVariants(name: string): string[] {
  const n = strip(name.replace(/\s+/gu, ' '))
  const out = [n]
  const adj = sub(py('\\b(\\w+)e (Gesetz|Bundesgesetz)\\b'), '\\1es \\2', n)
  const gen = sub(py('\\b(\\w+)(?:es|s)\\b$'), '\\1', sub(py('\\b(\\w+)en (\\w+gesetz)'), '\\1e \\2', n))
  for (const v of [adj, gen]) if (!out.includes(v)) out.push(v)
  const noYear = [...out].map((v) => sub(py('\\s+(?:19|20)\\d{2}$'), '', v))
  for (const v of noYear) if (v && !out.includes(v)) out.push(v)
  return out
}

function ecliToGz(ecli: string): [string, string | null] {
  const parts = ecli.toUpperCase().split(':')
  if (parts.length < 5) return ['Justiz', null]
  const court = parts[2]
  const ident = parts[4]
  const app = court.startsWith('VFGH') ? 'Vfgh' : court.startsWith('VWGH') ? 'Vwgh' : court.startsWith('BVWG') ? 'Bvwg' : 'Justiz'
  if (app === 'Justiz') {
    const m = /^0*(\d+)([A-Z]+)0*(\d+)\.(\d{2})([A-Z]?)/.exec(ident)
    if (m) {
      const [, senat, reg, nr, jahr, chk] = m
      return [app, `${senat}${reg[0] + reg.slice(1).toLowerCase()}${nr}/${jahr}${chk.toLowerCase()}`]
    }
  }
  return [app, null]
}

interface NoAI {
  available: false
  error: string
  name: null
}

function isHttpErr(e: unknown): boolean {
  return e instanceof HTTPError
}

export interface NavigatorOptions {
  clock?: () => number
  fetch?: FetchFn
  env?: NodeJS.ProcessEnv
}

export class Navigator {
  http: Http
  ris: RisClient
  llm: jev.Interpreter | ClaudeInterpreter | NoAI
  readonly store: Store
  private readonly env: NodeJS.ProcessEnv
  private readonly fetch?: FetchFn
  private docLocks = new Map<string, Lock>()

  constructor(store: Store, opts: NavigatorOptions = {}) {
    this.store = store
    this.env = opts.env ?? process.env
    this.fetch = opts.fetch
    this.http = new Http(USER_AGENT, opts.fetch, this.env)
    this.ris = new RisClient(this.http)
    this.llm = this.makeAi()
  }

  resetAi(): void {
    this.llm = this.makeAi()
  }

  private makeAi(): jev.Interpreter | ClaudeInterpreter | NoAI {
    const mode = strip(this.env.RIS_NAVIGATOR_AI ?? 'jev').toLowerCase() || 'jev'
    if (['off', 'none', '0'].includes(mode)) return { available: false, error: 'KI-Fallback aus (RIS_NAVIGATOR_AI=off)', name: null }
    if (mode === 'claude') return new ClaudeInterpreter(this.env, this.fetch)
    return new jev.Interpreter(this.store, undefined, undefined, this.env, this.fetch)
  }

  /** NavLike for history.ts */
  xml = (docId: string, url: string) => this.xmlDoc(docId, url)

  // ================================================================ quick search
  async search(text: string, useAi = true, context: Record<string, unknown> | null = null): Promise<Outcome> {
    const queries = parse(text)
    let last: Outcome | null = null
    let fuzzy: Outcome | null = null
    let aiTried = false
    for (const q of queries) {
      if (q.kind === 'search' && useAi && this.llm.available) {
        aiTried = true
        const out = await this.ai(text, context)
        if (out !== null && outcomeOk(out)) {
          this.store.historyAdd(text, historyLabel(out))
          return out
        }
      }
      const out = await this.run(q)
      last = out
      if (q.kind === 'law' && out.laws.length && queries.length > 1) {
        fuzzy = out
        continue
      }
      if (outcomeOk(out)) {
        this.store.historyAdd(text, historyLabel(out))
        return out
      }
    }
    if (!aiTried && useAi && this.llm.available && !(last && outcomeOk(last)) && queries.length && (queries[0].kind === 'norm' || queries[0].kind === 'law')) {
      const out = await this.ai(text, context)
      if (out !== null && outcomeOk(out)) {
        this.store.historyAdd(text, historyLabel(out))
        return out
      }
    }
    if (fuzzy !== null && !(last && outcomeOk(last))) return fuzzy
    if (last !== null && outcomeOk(last)) return last
    if (last === null) last = outcome(Q('search', { text }), { message: 'Nichts erkannt.' })
    if (!last.message) {
      last.message = 'Keine Treffer.'
      // the AI hint only where the AI would have helped – not for a GZ, BGBl, ECLI …
      const aiCase = queries.some((q) => q.kind === 'search' || q.kind === 'norm' || q.kind === 'law')
      if (this.llm.error && useAi && aiCase) last.message += ` (KI aus: ${this.llm.error})`
    }
    return last
  }

  private async ai(text: string, context: Record<string, unknown> | null): Promise<Outcome | null> {
    if (this.llm instanceof ClaudeInterpreter) {
      const query = await this.llm.interpret(text)
      return query ? this.run(query) : null
    }
    if (!(this.llm instanceof jev.Interpreter)) return null
    const res = await this.llm.interpret(text, context, this.jevExtraLaws())
    const b = res ? jev.best(res) : null
    if (res === null || b === null || res.route === 'fulltext') return null
    if (res.route === 'open') {
      const out = await this.run(b.query)
      if (outcomeOk(out)) {
        out.query.note = jev.summary(res)
        return out
      }
      return null
    }
    const hits: Hit[] = []
    res.candidates.forEach((c, i) => {
      if (c.query.kind === 'search') return
      hits.push(H(`jev:${i}`, c.query.kind, queryLabel(c.query), `Vorschlag von Jev · Wahrscheinlichkeit ${c.p.toFixed(2)}`, { meta: { jev_query: c.query, badge: c.query.badge } }))
    })
    hits.push(H('jev:fulltext', 'search', `Volltextsuche: ${text}`, 'ohne Jev', { meta: { jev_query: Q('search', { text, note: 'Volltext' }) } }))
    return outcome(Q('search', { text, note: jev.summary(res) + ' – unsicher, bitte wählen' }), { hits })
  }

  private jevExtraLaws(): LawInfo[] {
    return this.store.all('SELECT DISTINCT abbr, title FROM laws WHERE abbr IS NOT NULL LIMIT 200').map((r) => lawInfo(r.abbr, r.title || r.abbr, 'geöffnet'))
  }

  async run(q: Query): Promise<Outcome> {
    try {
      if (q.kind === 'norm') return await this.runNorm(q)
      if (q.kind === 'law') {
        const laws = await this.resolveLaw(q.law || '')
        if (laws.length === 1) return outcome(q, { law: laws[0] })
        return outcome(q, { laws, message: laws.length ? '' : `Gesetz '${q.law}' nicht gefunden` })
      }
      if (q.kind === 'decision') return await this.runDecision(q)
      if (q.kind === 'bgbl') {
        const hits = await this.ris.bgbl(q.bgbl_teil || 'I', q.bgbl_nr || '', q.bgbl_jahr || '')
        return outcome(q, { hits, open_hit: hits.length === 1 ? hits[0] : null })
      }
      if (q.kind === 'regv') return await this.runRegv(q)
      if (q.kind === 'findok') return await this.runFindok(q)
      if (q.kind === 'eu') return await this.runEu(q)
      return outcome(q, { hits: await this.ris.fulltext(q.text || '') })
    } catch (e) {
      if (e instanceof RisError || e instanceof EurLexError || isHttpErr(e)) return outcome(q, { message: (e as Error).message || (e as Error).name })
      throw e
    }
  }

  // ================================================================ Regierungsvorlagen
  private async rvList(gp: string): Promise<parlament.RvRow[]> {
    const k = `parl:rvlist:${gp}`
    const v = this.store.cacheGetJson<parlament.RvRow[]>(k, 24 * 3600)
    if (v !== null) return v
    const fresh = await parlament.rvList(this.http, gp)
    this.store.cachePutJson(k, fresh)
    return fresh
  }


  async gegenstand(gp: string, nr: string): Promise<any | null> {
    const k = `parl:geg:${gp}:${nr}`
    const v = wantsFreshSource() ? null : this.store.cacheGetJson(k, 3 * 24 * 3600)
    if (v !== null) return v
    const fresh = await parlament.gegenstand(this.http, gp, nr)
    if (fresh) this.store.cachePutJson(k, fresh)
    return fresh
  }

  private async runRegv(q: Query): Promise<Outcome> {
    if (q.doc_nr) {
      for (const gp of q.gp ? [q.gp] : parlament.previousGps(undefined, 2)) {
        const c = await this.gegenstand(gp, q.doc_nr)
        if (c) {
          const hit = parlament.hitFor(gp, q.doc_nr, c.title || '', (c.einlangen || '').slice(0, 10), c.type || '')
          return outcome(q, { open_hit: hit, law: lawRef(hit.doc_id, hit.abbr, hit.title, c.type ?? null) })
        }
      }
      return outcome(q, { message: `RV ${q.doc_nr} nicht gefunden` })
    }
    const ws = (q.text || '').toLowerCase().split(/\s+/u).filter(Boolean)
    let hits: Hit[] = []
    for (const gp of parlament.previousGps(undefined, 4)) {
      let rows: parlament.RvRow[]
      try {
        rows = await this.rvList(gp)
      } catch (e) {
        if (isHttpErr(e)) continue
        throw e
      }
      for (const r of rows) {
        const t = r.title.toLowerCase()
        if (ws.every((w) => t.includes(w))) hits.push(parlament.hitFor(r.gp, r.nr, r.title, r.date, r.status))
      }
    }
    if (!hits.length) {
      hits = await this.ris.regv(q.text)
      if (!hits.length) hits = await this.ris.regv(null, q.text)
    }
    return outcome(q, { hits: hits.slice(0, 60), open_hit: hits.length === 1 ? hits[0] : null })
  }

  // ================================================================ EU (EUR-Lex / Cellar)
  private async euMeta(celexes: string[]): Promise<Record<string, eurlex.EuMeta>> {
    const out: Record<string, eurlex.EuMeta> = {}
    const missing: string[] = []
    for (const c of celexes) {
      const v = this.store.cacheGetJson(`eu:meta:${c}`, 14 * 24 * 3600)
      if (v !== null) {
        if (Object.keys(v).length) out[c] = v
      } else missing.push(c)
    }
    if (missing.length) {
      const got = await eurlex.metadata(this.http, missing)
      for (const c of missing) {
        this.store.cachePutJson(`eu:meta:${c}`, got[c] || {})
        if (got[c]) out[c] = got[c]
      }
    }
    return out
  }

  private async euConsolidated(celex: string): Promise<string[]> {
    const k = `eu:kons:${celex}`
    const v = this.store.cacheGetJson<string[]>(k, 3 * 24 * 3600)
    if (v !== null) return v
    let fresh: string[]
    try {
      fresh = await eurlex.consolidatedVersions(this.http, celex)
    } catch (e) {
      if (isHttpErr(e) || e instanceof EurLexError) return []
      throw e
    }
    this.store.cachePutJson(k, fresh)
    return fresh
  }

  private async euHtml(celex: string): Promise<[string, string]> {
    const v = JSON.parse(await this.text(`eu:html:${celex}`, async () => {
      const [html, lang] = await eurlex.fetchHtml(this.http, celex, ['deu', 'eng', 'fra'])
      return pyJson({ html, lang })
    }))
    return [v.html, v.lang]
  }

  private async euSections(celex: string): Promise<[eurlex.Section[], string]> {
    const k = `eu:sec:${celex}`
    const v = wantsFreshSource() ? null : this.store.cacheGetJson(k, 30 * 24 * 3600)
    if (v !== null) {
      const secs = (v.sections as { key: string; label: string; num: string | null; heading: string | null; blocks: [string, string, number][] }[]).map((x) => ({
        key: x.key, label: x.label, num: x.num, heading: x.heading, blocks: x.blocks.map((b) => B(b[0], b[1], b[2] ?? 0))
      }))
      return [secs, v.lang]
    }
    const [html, lang] = await this.euHtml(celex)
    const secs = eurlex.sections(eurlex.euBlocks(html))
    this.store.cachePutJson(k, {
      lang, sections: secs.map((x) => ({ key: x.key, label: x.label, num: x.num, heading: x.heading, blocks: x.blocks.map((b) => [b.style, b.text, b.indent]) }))
    })
    return [secs, lang]
  }

  private euLaw(celex: string, label: string | null, title: string | null | undefined): LawRef {
    return lawRef(`eu:${celex}`, label || eurlex.labelFor(celex), eurlex.cleanTitle(title) || null, eurlex.docTypeName(celex))
  }

  private async runEu(q: Query): Promise<Outcome> {
    if (q.text && !(q.celex || q.case)) {
      let rows = await eurlex.searchTitles(this.http, q.text, q.court === 'C')
      // the directive itself before its corrections and amendments
      if (q.badge === 'EU-RL') rows = sortedBy(rows.filter((r) => eurlex.kindOf(r.celex) === 'EU-RL'), (r) => (r.title.startsWith('Richtlinie') ? 0 : 1))
      const hits = rows.map((r) => eurlex.hitFor(r.celex, r.title, r.date))
      return outcome(q, { hits, message: hits.length ? '' : 'Keine EUR-Lex-Treffer' })
    }
    if (q.case || q.ecli) {
      let cands: string[]
      if (q.ecli) cands = await eurlex.byEcli(this.http, q.ecli)
      else cands = eurlex.caseCandidates(q.court || 'C', int(q.gz || '0'), q.text || '00')
      const meta = await this.euMeta(cands)
      for (const md of Object.values(meta)) md.title = eurlex.cleanTitle(md.title)
      const hits = cands.filter((c) => c in meta).map((c) => eurlex.hitFor(c, meta[c].title ?? '', meta[c].date ?? '', meta[c].ecli ?? ''))
      if (!hits.length) return outcome(q, { message: `${q.case || q.ecli} nicht in EUR-Lex gefunden` })
      const want = q.badge === 'GA' ? 'GA' : null
      const pref = hits.filter((h) => (h.meta.badge === 'GA') === (want === 'GA'))
      const judgments = pref.filter((h) => h.meta.celex.slice(6, 7) === 'J')
      const judg = judgments.length ? judgments : pref
      return outcome(q, { hits, open_hit: judg.length === 1 || hits.length === 1 ? judg[0] ?? null : null })
    }
    let celex = (q.celex || '').toUpperCase()
    if (!celex) return outcome(q, { message: 'Nichts erkannt' })
    if (['6', '5'].includes(celex.slice(0, 1)) || (!['0', '1', '3'].includes(celex.slice(0, 1)) && !q.section)) {
      const m = (await this.euMeta([celex]))[celex] || ({} as Partial<eurlex.EuMeta>)
      if (celex.slice(0, 1) === '5') return outcome(q, { law: this.euLaw(celex, q.law, m.title) })
      return outcome(q, { open_hit: eurlex.hitFor(celex, m.title ?? '', m.date ?? '', m.ecli ?? '') })
    }
    const tm = /^(12016[EMP])(\d{3})$/.exec(celex)
    if (tm) {
      celex = tm[1]
      q.section = String(int(tm[2]))
    }
    const treaty = Object.entries(eurlex.TREATIES).find(([, [b]]) => b === celex)?.[0]
    if (treaty) {
      const [base, title] = eurlex.TREATIES[treaty]
      const law = lawRef(`eu:${base}`, treaty, title, 'Vertrag')
      if (q.section) {
        const n = int(/\d+/.exec(q.section)![0])
        const nn = String(n).padStart(3, '0')
        const hit = H(`eu:${base}${nn}`, 'eu', title, `Art ${n}`, {
          gesetzesnummer: law.gesetzesnummer, abbr: treaty, section: `Art ${n}`, section_num: String(n), meta: { celex: `${base}${nn}`, badge: 'EU-Vtr' }
        })
        return outcome(q, { open_hit: hit, law })
      }
      return outcome(q, { law })
    }
    const meta = await this.euMeta([celex])
    if (!(celex in meta)) return outcome(q, { message: `CELEX ${celex} nicht in EUR-Lex gefunden` })
    const law = this.euLaw(celex, q.law, meta[celex].title)
    if (q.section) {
      let hit: Hit
      if (q.section_type === 'Erwägungsgrund') {
        hit = H(`eu:${celex}#pre`, 'eu', law.title || '', 'Titel', {
          gesetzesnummer: law.gesetzesnummer, abbr: law.abbr, section: 'Titel', meta: { celex, badge: eurlex.kindOf(celex), anchor: `(${q.section})`, oj: true }
        })
      } else {
        const num = q.section.toLowerCase()
        hit = H(`eu:${celex}#art${num}`, 'eu', law.title || '', `Art ${q.section}`, {
          gesetzesnummer: law.gesetzesnummer, abbr: law.abbr, section: `Art ${q.section}`, section_num: q.section, meta: { celex, badge: eurlex.kindOf(celex) }
        })
      }
      return outcome(q, { open_hit: hit, law })
    }
    return outcome(q, { law })
  }

  private async openEu(law: LawRef, preferOj = false): Promise<LawSession> {
    const celex = law.gesetzesnummer.split(':').slice(1).join(':')
    const treaty = Object.entries(eurlex.TREATIES).find(([, [b]]) => b === celex)?.[0]
    if (treaty) {
      const [base, title, cnt] = eurlex.TREATIES[treaty]
      law.abbr = law.abbr || treaty
      law.title = law.title || title
      let rows = this.store.tocRows(law.gesetzesnummer)
      if (rows.length !== cnt) {
        this.store.tocSave(law.gesetzesnummer, Array.from({ length: cnt }, (_, i) => {
          const n = String(i + 1).padStart(3, '0')
          return { doc_id: `eu:${base}${n}`, section: `Art ${i + 1}`, section_num: String(i + 1), heading: null, xml_url: `celex:${base}${n}` }
        }), title, treaty)
        rows = this.store.tocRows(law.gesetzesnummer)
      }
      return lawSession(law, rows.map((r) => tocEntry(r.doc_id, r.section, r.section_num, r.heading, r.xml_url)), true, { celex, treaty })
    }
    let used = celex
    let note = 'Amtsblatt-Fassung (ursprünglicher Text)'
    if (celex.slice(0, 1) === '3' && !preferOj) {
      const versions = await this.euConsolidated(celex)
      if (versions.length) {
        used = versions[0]
        const d = rsplit1(used, '-')
        note = `Konsolidierte Fassung vom ${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)} (ohne Gewähr, nur das ABl. ist verbindlich)`
      }
    } else if (celex.slice(0, 1) === '0') {
      const d = rsplit1(celex, '-')
      note = `Konsolidierte Fassung vom ${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)}`
    }
    let secs: eurlex.Section[]
    let lang: string
    try {
      ;[secs, lang] = await this.euSections(used)
    } catch (e) {
      if (!(e instanceof EurLexError) || used === celex) throw e
      used = celex
      note = 'Amtsblatt-Fassung (konsolidierte Fassung nicht ladbar)'
      ;[secs, lang] = await this.euSections(used)
    }
    if (!law.title) {
      const m = (await this.euMeta([celex]))[celex]
      law.title = m?.title ?? null
    }
    if (lang !== 'deu') note += ` · keine deutsche Fassung, Sprache: ${lang.toUpperCase()}`
    const entries = secs.map((x, i) => tocEntry(`${law.gesetzesnummer}#${x.key}`, x.label, x.num, x.heading, `sec:${i}`))
    return lawSession(law, entries, true, { celex, used, note })
  }

  private async euLawDocument(session: LawSession, e: TocEntry): Promise<Document> {
    const law = session.law
    let blocks: Block[]
    let heading: string | null
    let web: string
    if ((e.xml_url || '').startsWith('celex:')) {
      const celex = e.xml_url!.split(':').slice(1).join(':')
      const [secs] = await this.euSections(celex)
      const art = secs.find((x) => x.num) ?? null
      blocks = art ? art.blocks : secs.flatMap((x) => x.blocks)
      heading = art ? art.heading : null
      if (heading && heading !== e.heading) {
        e.heading = heading
        this.store.tocSetHeading(e.doc_id, heading)
      }
      web = eurlex.webUrl(celex)
    } else {
      const used = (session.info.used as string) || law.gesetzesnummer.split(':').slice(1).join(':')
      const [secs] = await this.euSections(used)
      const idx = int((e.xml_url || 'sec:0').split(':')[1])
      const x = idx < secs.length ? secs[idx] : null
      blocks = x ? [...x.blocks] : [B('note', 'Abschnitt nicht gefunden')]
      heading = x ? x.heading : null
      if (idx === 0 && session.info.note) blocks = [B('meta', session.info.note + ` · CELEX ${used}`), ...blocks]
      web = eurlex.webUrl(used)
    }
    const celex = law.gesetzesnummer.split(':').slice(1).join(':')
    const hit = H(e.doc_id, 'eu', law.title || '', e.section, {
      gesetzesnummer: law.gesetzesnummer, abbr: law.abbr, section: e.section, section_num: e.section_num, web_url: web,
      meta: { celex, badge: celex.slice(0, 1) === '1' ? 'EU-Vtr' : eurlex.kindOf(celex) }
    })
    return Doc(e.doc_id, 'eu', `${e.section} ${lawLabel(law)}`, blocks, hit, heading)
  }

  private async euDocument(hit: Hit): Promise<Document> {
    const celex = hit.meta.celex || hit.doc_id.split(':').slice(1).join(':')
    const [html, lang] = await this.euHtml(celex)
    const blocks = eurlex.euBlocks(html)
    const info = [eurlex.docTypeName(celex), hit.gz, hit.meta.ecli, hit.date, `CELEX ${celex}`].filter(Boolean) as string[]
    if (lang !== 'deu') info.push(`keine deutsche Fassung, Sprache: ${lang.toUpperCase()}`)
    blocks.unshift(B('meta', info.join(' · ')))
    return Doc(hit.doc_id, 'eu', hit.title || eurlex.labelFor(celex), blocks, hit)
  }

  private async euReferences(law: LawRef | null, doc: Document | null): Promise<Hit[]> {
    const out: Hit[] = []
    let celex: string | null = null
    if (law && lawSource(law) === 'eu') celex = law.gesetzesnummer.split(':').slice(1).join(':')
    else if (doc && doc.hit && doc.hit.meta.celex) celex = doc.hit.meta.celex
    if (!celex) return out
    if (celex.slice(0, 1) === '6') {
      const m = /^6(\d{4})([CTF])[A-Z](\d{4})/.exec(celex)
      if (m) {
        const cands = [...'JCO'].map((d) => `6${m[1]}${m[2]}${d}${m[3]}`)
        const meta = await this.euMeta(cands.filter((c) => c !== celex))
        for (const [c, md] of Object.entries(meta)) {
          const h = eurlex.hitFor(c, md.title ?? '', md.date ?? '', md.ecli ?? '')
          h.meta.query = `celex ${c}`
          out.push(h)
        }
      }
      return out
    }
    if (celex.slice(0, 1) === '1') return out
    const base = eurlex.baseOfConsolidated(celex)
    for (const v of (await this.euConsolidated(base)).slice(0, 12)) {
      const d = rsplit1(v, '-')
      out.push(H(`q:${v}`, 'eu', `Konsolidierte Fassung ${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)}`, v, { meta: { query: `celex ${v}`, badge: 'EU-kons' } }))
    }
    if (celex.slice(0, 1) === '0' || out.length) out.push(H(`q:${base}`, 'eu', 'Amtsblatt-Fassung (Originaltext)', base, { meta: { query: `celex ${base}`, badge: eurlex.kindOf(base) } }))
    let cases: Awaited<ReturnType<typeof eurlex.interpretingCases>> = []
    try {
      cases = await eurlex.interpretingCases(this.http, base)
    } catch (e) {
      if (!(isHttpErr(e) || e instanceof EurLexError)) throw e
    }
    for (const c of cases) {
      const h = eurlex.hitFor(c.celex, c.title, c.date, c.ecli)
      h.meta.query = `celex ${c.celex}`
      out.push(h)
    }
    return out
  }

  // ================================================================ Findok

  private async findokRl(abkz: string): Promise<any | null> {
    const k = `findok:abkz:${abkz.toLowerCase()}`
    const v = this.store.cacheGetJson(k, 7 * 24 * 3600)
    if (v !== null) return v
    const fresh = await findok.byAbkz(this.http, abkz)
    if (fresh) this.store.cachePutJson(k, fresh)
    return fresh
  }


  async resolveRichtlinie(name: string): Promise<any | null> {
    let d = await this.findokRl(name)
    if (d !== null) return d
    const cached = this.store.lawGet('findok:' + key(name))
    if (cached && (d = await this.findokRl(cached.abbr))) return d
    const res = await findok.search(this.http, { titel: name, typen: ['BMF'], size: 10 })
    for (const [, hits] of Object.values(res)) {
      for (const h of hits) {
        const abk = strip(h.title.split(',')[0])
        if (abk.toLowerCase().startsWith(name.toLowerCase()) && (d = await this.findokRl(abk))) {
          this.store.lawPut('findok:' + key(name), 'findok:' + abk, abk, d.titel ?? null, 'RL')
          return d
        }
      }
    }
    // The list of all Richtlinien also works when the search does not (e.g. HTTP 404).
    let abbrs = this.store.cacheGetJson('findok:richtlinien', 7 * 24 * 3600)
    if (!Array.isArray(abbrs) || !abbrs.length) {
      abbrs = await findok.richtlinien(this.http)
      if (abbrs.length) this.store.cachePutJson('findok:richtlinien', abbrs)
    }
    const abk = findok.matchRichtlinie(name, abbrs)
    if (abk && abk.toLowerCase() !== name.toLowerCase() && (d = await this.findokRl(abk))) {
      this.store.lawPut('findok:' + key(name), 'findok:' + abk, abk, d.titel ?? null, 'RL')
      return d
    }
    return null
  }

  private async runFindok(q: Query): Promise<Outcome> {
    if (q.law) {
      const d = await this.resolveRichtlinie(q.law)
      if (!d) return outcome(q, { message: `Richtlinie '${q.law}' nicht in Findok gefunden` })
      const abk = strip((d.titel || q.law).split(',')[0])
      const law = lawRef('findok:' + abk, abk, findok.cleanTitle(d.titel) ?? null, 'Richtlinie')
      if (q.section) {
        const its = findok.toc(d)
        const rz = int(/\d+/.exec(q.section)![0])
        const t = findok.findRz(its, rz)
        if (t) {
          const hit = H(t.segment_id, 'findok', law.title || abk, t.label, { gesetzesnummer: law.gesetzesnummer, abbr: abk, section: t.label, meta: { anchor: `Rz ${q.section}` } })
          return outcome(q, { open_hit: hit, law })
        }
        return outcome(q, { law, message: `Rz ${q.section} nicht gefunden – Inhaltsverzeichnis` })
      }
      return outcome(q, { law })
    }
    if (q.gz && q.court === 'BMF') {
      const res = await findok.search(this.http, { gz: q.gz, size: 30 })
      const hits = Object.values(res).flatMap(([, hs]) => hs)
      return outcome(q, { hits, open_hit: hits.length === 1 ? hits[0] : null, message: hits.length ? '' : `GZ ${q.gz} nicht in Findok gefunden` })
    }
    if (q.gz) {
      const d = await findok.byGz(this.http, q.gz)
      if (d) {
        const ids: findok.Ids = {}
        for (const k of ['dokumentId', 'segmentId', 'konsehId', 'indexName']) ids[k] = d[k] ?? null
        const hit = H(d.segmentId || d.dokumentId, 'findok', findok.stripTags(d.titel) || q.gz, findok.stripTags((d.dokumentTitel || {}).titel), {
          web_url: findok.webUrl(ids), court_app: 'Bfg', gz: q.gz, meta: { findok: ids }
        })
        return outcome(q, { open_hit: hit })
      }
      const res = await findok.search(this.http, { gz: q.gz, size: 30 })
      const hits = Object.values(res).flatMap(([, hs]) => hs)
      if (hits.length) return outcome(q, { hits, open_hit: hits.length === 1 ? hits[0] : null })
    }
    const typen = q.court ? [q.court] : ['BMF', 'BFG']
    const res = await findok.search(this.http, { text: q.text || q.gz, typen, size: 30 })
    const hits = Object.values(res).flatMap(([, hs]) => hs)
    return outcome(q, { hits, message: hits.length ? '' : 'Keine Findok-Treffer' })
  }

  private async runNorm(q: Query, law: LawRef | null = null): Promise<Outcome> {
    if (law === null) {
      const laws = await this.resolveLaw(q.law || '')
      if (!laws.length) return outcome(q, { message: `Gesetz '${q.law}' nicht gefunden` })
      if (laws.length > 1) return outcome(q, { laws, message: 'Mehrere Gesetze – bitte wählen' })
      law = laws[0]
    }
    return this.normInLaw(q, law)
  }

  async normInLaw(q: Query, law: LawRef): Promise<Outcome> {
    let types = [q.section_type]
    const other = q.section_type === 'Paragraph' ? 'Artikel' : 'Paragraph'
    if (q.section_type !== 'Anlage') types.push(other)
    if (ARTIKEL_LAWS.has((law.abbr || '').toLowerCase()) || (law.typ || '').includes('Vertrag')) types = sortedBy(types, (t) => [t !== 'Artikel'])
    for (const typ of types) {
      const [, hits] = await this.ris.norms(law.gesetzesnummer, q.section, q.section, typ, null, 1, 20)
      const exact = hits.filter((h) => (h.section_num || '').toLowerCase() === (q.section || '').toLowerCase())
      const hit = (exact.length ? exact : hits)[0] ?? null
      if (hit) {
        if (!law.abbr && hit.abbr) law.abbr = hit.abbr
        return outcome(q, { open_hit: hit, law })
      }
    }
    return outcome(q, { law, message: `${q.section} nicht in ${lawLabel(law)} gefunden – Inhaltsverzeichnis geöffnet` })
  }

  private async runDecision(q: Query): Promise<Outcome> {
    let app = q.court || 'Justiz'
    let gz = q.gz
    if (q.ecli) {
      ;[app, gz] = ecliToGz(q.ecli)
      if (!gz) {
        const hits = await this.ris.judikatur(app, { suchworte: `"${q.ecli}"` })
        return outcome(q, { hits, open_hit: hits.length === 1 ? hits[0] : null })
      }
    }
    if (q.rs) {
      const hits = await this.ris.judikatur(app, { rs: q.rs, texte: false })
      return outcome(q, { hits, open_hit: hits.length === 1 ? hits[0] : null })
    }
    if (gz && gz.endsWith('*')) {
      // GZ prefix ('6Ob*'): every decision whose GZ starts with it, newest first
      const hits = await this.ris.judikatur(app, { gz, byDate: true })
      const shown = gz.slice(0, -1)
      return outcome(q, { hits, open_hit: hits.length === 1 ? hits[0] : null, message: hits.length ? '' : `Keine Entscheidung mit GZ ${shown}… gefunden` })
    }
    if (gz) {
      let hits = await this.ris.judikatur(app, { gz })
      if (!hits.length && gz.includes(' ')) hits = await this.ris.judikatur(app, { gz: gz.replaceAll(' ', '') })
      // '6 Ob 123/24' without the check letter, 'E 1234/2024' filed as 'E1234/2024 ua': prefix
      if (!hits.length) hits = await this.ris.judikatur(app, { gz: gz.replaceAll(' ', '') + '*', byDate: true })
      const k = gz.split(/\s+/u).join('').toLowerCase()
      const texts = hits.filter((h) => (h.gz || '').split(/\s+/u).join('').toLowerCase() === k && h.doc_type === 'Text')
      return outcome(q, {
        hits, open_hit: texts.length === 1 ? texts[0] : hits.length === 1 ? hits[0] : null, message: hits.length ? '' : `GZ ${gz} nicht gefunden`
      })
    }
    if (q.text) {
      const normLike = /^\S+\s+\S+$/u.test(q.text) && /\d/u.test(q.text)
      let hits: Hit[]
      if (normLike) {
        const i = q.text.indexOf(' ')
        const sec = q.text.slice(0, i)
        const law = q.text.slice(i + 1)
        hits = await this.ris.judikatur(app, { norm: `${law} §${sec}`, rechtssaetze: true, size: 100 })
        hits = sortedBy(hits, (h) => h.date || '', true)
      } else hits = await this.ris.judikatur(app, { suchworte: q.text })
      return outcome(q, { hits })
    }
    return outcome(q, { message: 'Keine Entscheidungsdaten erkannt' })
  }

  // ================================================================ laws
  async resolveLaw(name: string): Promise<LawRef[]> {
    const k = key(name)
    if (!k) return []
    const r = this.store.lawGet(k)
    if (r) return [lawRef(r.gesetzesnummer, r.abbr, r.title, r.typ)]
    const cands: [LawRef, boolean, string[]][] = []
    let hits: Hit[] = []
    try {
      hits = await this.ris.findLaws(name)
    } catch (e) {
      if (!(e instanceof RisError)) throw e
    }
    for (const h of hits) {
      const ref = lawRef(h.gesetzesnummer || '', h.abbr, h.title, h.meta.typ ?? null)
      if (key(h.abbr || '') === k) {
        this.store.lawPut(k, ref.gesetzesnummer, ref.abbr, ref.title, ref.typ)
        return [ref]
      }
      if (cands.every((c) => c[0].gesetzesnummer !== ref.gesetzesnummer)) cands.push([ref, false, [h.abbr || '', h.title || '']])
    }
    return this.rankLaws(k, cands)
  }

  private rankLaws(k: string, cands: [LawRef, boolean, string[]][]): LawRef[] {
    const base = (s: string) => key(sub(py('\\s+(?:19|20)\\d{2}$'), '', s || ''))
    const isLaw = (ref: LawRef) => ['BG', 'BVG', 'BVG.', ''].includes((ref.typ || 'BG').toUpperCase())
    let baseHits = cands.filter(([ref, rep, names]) => !rep && isLaw(ref) && names.some((n) => n && base(n) === k)).map(([ref]) => ref)
    if (baseHits.length > 1) {
      const main = baseHits.filter((r) => !search(py('\\b(Anhang|Anlage|Anlagen)\\b'), r.title || ''))
      if (main.length === 1) baseHits = main
    }
    if (baseHits.length === 1) {
      const ref = baseHits[0]
      this.store.lawPut(k, ref.gesetzesnummer, ref.abbr, ref.title, ref.typ)
      return [ref]
    }
    const out: LawRef[] = []
    for (const [ref, rep] of sortedBy(cands, (c) => [c[1], !isLaw(c[0]), !c[2].some((n) => n && base(n) === k)])) {
      if (rep) ref.typ = `${ref.typ || 'BG'} · aufgehoben`
      else if (!isLaw(ref)) ref.typ = ({ V: 'Verordnung' } as Record<string, string>)[(ref.typ || '').toUpperCase()] ?? ref.typ
      out.push(ref)
    }
    return out.slice(0, 15)
  }

  runNormIn(q: Query, law: LawRef): Promise<Outcome> {
    return this.runNorm(q, law)
  }

  cachedSession(law: LawRef): LawSession | null {
    const meta = this.store.tocMeta(law.gesetzesnummer)
    const rows = this.store.tocRows(law.gesetzesnummer)
    if (!rows.length) return null
    const fresh = !!(meta && meta.complete && now() - meta.fetched < TOC_MAX_AGE)
    if (meta && !law.abbr) law.abbr = meta.abbr
    return lawSession(law, rows.map((r) => tocEntry(r.doc_id, r.section, r.section_num, r.heading, r.xml_url)), fresh)
  }

  private async openOther(law: LawRef, focus: Hit | null = null): Promise<LawSession> {
    const src = lawSource(law)
    if (src === 'eu') return this.openEu(law, !!(focus && focus.meta.oj))
    if (src === 'findok') {
      const d = await this.findokRl(law.gesetzesnummer.split(':').slice(1).join(':'))
      if (!d) return lawSession(law, [], true)
      law.title = law.title || findok.cleanTitle(d.titel) || null
      const ids = { dokumentId: d.dokumentId ?? null, konsehId: d.konsehId ?? null, indexName: d.indexName ?? null }
      const seen = new Map<string, TocEntry>()
      for (const t of findok.toc(d)) if (!seen.has(t.segment_id)) seen.set(t.segment_id, tocEntry(t.segment_id, t.label, null, t.rz || null, pyJson(ids), t.depth))
      return lawSession(law, [...seen.values()], true)
    }
    const [, gp, , nr] = law.gesetzesnummer.split(':')
    const c = await this.gegenstand(gp, nr)
    if (!c) return lawSession(law, [], true)
    law.title = law.title || c.title || null
    const entries = [tocEntry(`${law.gesetzesnummer}#info`, 'Überblick', null, null, 'info')]
    parlament.documents(c).forEach(([title, url], i) => entries.push(tocEntry(`${law.gesetzesnummer}#${i}`, title, null, null, url)))
    return lawSession(law, entries, true)
  }

  /** Fast start: cached TOC, or a provisional TOC around `focus` (full TOC: loadToc). */
  async openLaw(law: LawRef, focus: Hit | null = null): Promise<LawSession> {
    if (lawSource(law) !== 'ris') return this.openOther(law, focus)
    const s = this.cachedSession(law)
    if (s && (focus === null || indexOf(s, focus.doc_id) !== null)) return s
    let entries: TocEntry[] = []
    if (focus !== null) {
      // Articles carry no Paragraphnummer in the RIS: take the number from "Art. 94".
      const n = int(/^\d*/.exec(focus.section_num || '')![0] || /\d+/.exec(focus.section || '')?.[0] || '0')
      const typ = (focus.section || '').startsWith('Art') ? 'Artikel' : (focus.section || '').startsWith('Anl') ? 'Anlage' : 'Paragraph'
      let hits: Hit[]
      try {
        ;[, hits] = await this.ris.norms(law.gesetzesnummer, String(Math.max(0, n - 8)), String(n + 8), typ)
      } catch (e) {
        if (!(e instanceof RisError)) throw e
        hits = [focus]
      }
      entries = hits.map((h) => tocEntry(h.doc_id, h.section || '', h.section_num, null, h.xml_url))
      if (entries.every((e) => e.doc_id !== focus.doc_id)) entries.unshift(tocEntry(focus.doc_id, focus.section || '', focus.section_num, null, focus.xml_url))
    } else {
      let hits: Hit[] = []
      try {
        ;[, hits] = await this.ris.norms(law.gesetzesnummer, null, null, null, null, 1, 100)
      } catch (e) {
        if (!(e instanceof RisError)) throw e
      }
      entries = hits.map((h) => tocEntry(h.doc_id, h.section || '', h.section_num, null, h.xml_url))
      if (hits.length && !law.abbr) law.abbr = hits[0].abbr
    }
    return lawSession(law, entries, false)
  }

  async loadToc(session: LawSession): Promise<LawSession> {
    if (lawSource(session.law) !== 'ris') {
      session.complete = true
      return session
    }
    const hits = await this.ris.lawToc(session.law.gesetzesnummer)
    if (!hits.length) return session
    if (!session.law.abbr) session.law.abbr = hits[0].abbr
    if (!session.law.title) session.law.title = hits[0].title
    const old = new Map(session.entries.map((e) => [e.doc_id, e.heading]))
    const cached = new Map(this.store.tocRows(session.law.gesetzesnummer).map((r) => [r.doc_id, r.heading]))
    const rows = hits.map((h) => ({ doc_id: h.doc_id, section: h.section || '', section_num: h.section_num, heading: old.get(h.doc_id) || cached.get(h.doc_id) || null, xml_url: h.xml_url }))
    this.store.tocSave(session.law.gesetzesnummer, rows, session.law.title, session.law.abbr)
    session.entries = rows.map((r) => tocEntry(r.doc_id, r.section, r.section_num, r.heading, r.xml_url))
    session.complete = true
    return session
  }

  private async text(k: string, fetch: () => Promise<string>): Promise<string> {
    const v = wantsFreshSource() ? null : this.store.cacheGet(k, 30 * 24 * 3600)
    if (v !== null) return v
    const lock = this.lockFor(k)
    await lock.acquire()
    try {
      const again = wantsFreshSource() ? null : this.store.cacheGet(k, 30 * 24 * 3600)
      if (again !== null) return again
      const fresh = await fetch()
      this.store.cachePut(k, fresh)
      return fresh
    } finally {
      lock.release()
    }
  }

  private lockFor(k: string): Lock {
    let l = this.docLocks.get(k)
    if (!l) this.docLocks.set(k, (l = new Lock()))
    return l
  }

  private async findokHtml(ids: findok.Ids): Promise<[string, Record<string, unknown>]> {
    const k = 'findok:vt:' + (ids.segmentId || ids.dokumentId || '')
    const v = JSON.parse(await this.text(k, async () => {
      const d = await findok.volltext(this.http, ids)
      if (!d) throw new RisError('Findok-Dokument nicht ladbar')
      const meta = {
        titel: d.titel ?? null, doktitel: (d.dokumentTitel || {}).titel ?? null, inkraft: d.inkraftString ?? null,
        hasToc: !!(d.segmentData || {}).hasInhaltsverzeichnis, indexName: d.indexName ?? null, segmentId: d.segmentId ?? null,
        dokumentId: d.dokumentId ?? null, konsehId: d.konsehId ?? null
      }
      return pyJson({ html: d.content || '', meta })
    }))
    return [v.html, v.meta]
  }

  async lawDocument(session: LawSession, idx: number): Promise<Document> {
    const e = session.entries[idx]
    const src = lawSource(session.law)
    if (src === 'eu') return this.euLawDocument(session, e)
    if (src === 'findok') {
      const ids: findok.Ids = { ...JSON.parse(e.xml_url || '{}'), segmentId: e.doc_id }
      const [html, meta] = await this.findokHtml(ids)
      const hit = H(e.doc_id, 'findok', session.law.title || '', e.section, {
        gesetzesnummer: session.law.gesetzesnummer, abbr: session.law.abbr, section: e.section, web_url: findok.webUrl(ids)
      })
      return Doc(e.doc_id, 'findok', `${lawLabel(session.law)} · ${e.section}`, htmlBlocks(html), hit, null,
        [['Gültig', (meta.inkraft as string) || ''], ['Dokument', (meta.doktitel as string) || '']])
    }
    if (src === 'parl' && e.xml_url === 'info') {
      const [, gp, , nr] = session.law.gesetzesnummer.split(':')
      const c = await this.gegenstand(gp, nr)
      if (!c && wantsFreshSource()) throw new RisError('Parlamentsdokument nicht ladbar')
      const hit = H(e.doc_id, 'regv', session.law.title || '', e.section, {
        gesetzesnummer: session.law.gesetzesnummer, abbr: session.law.abbr, section: e.section, web_url: `${parlament.BASE}/gegenstand/${gp}/I/${nr}`
      })
      return Doc(e.doc_id, 'regv', `${lawLabel(session.law)} · Überblick`, parlament.overviewBlocks(c || {}), hit)
    }
    if (src === 'parl') {
      const html = await this.text('parl:html:' + (e.xml_url || ''), () => parlament.fetchHtml(this.http, e.xml_url || ''))
      const hit = H(e.doc_id, 'regv', session.law.title || '', e.section, { gesetzesnummer: session.law.gesetzesnummer, abbr: session.law.abbr, section: e.section, web_url: e.xml_url })
      return Doc(e.doc_id, 'regv', `${lawLabel(session.law)} · ${e.section}`, htmlBlocks(html), hit)
    }
    const xml = await this.xmlDoc(e.doc_id, e.xml_url || normXmlUrl(e.doc_id))
    const [blocks, meta, heading] = lawBlocks(xml)
    if (heading && heading !== e.heading) {
      e.heading = heading
      this.store.tocSetHeading(e.doc_id, heading)
    }
    const hit = H(e.doc_id, 'norm', session.law.title || '', e.section, {
      xml_url: e.xml_url, gesetzesnummer: session.law.gesetzesnummer, abbr: session.law.abbr, section: e.section, section_num: e.section_num, meta
    })
    return Doc(e.doc_id, 'norm', `${e.section} ${lawLabel(session.law)}`, blocks, hit, heading)
  }

  /** Fetch neighbours in reading order: idx+1, idx-1, idx+2, … (cached → no-op). */
  async prefetch(session: LawSession, idx: number, radius = 6): Promise<void> {
    const order: number[] = []
    for (let d = 1; d <= radius; d++) order.push(idx + d, idx - d)
    for (const i of order) {
      if (i >= 0 && i < session.entries.length) {
        try {
          await this.lawDocument(session, i)
        } catch (e) {
          if (!(e instanceof RisError || e instanceof EurLexError || isHttpErr(e) || (e as Error).name === 'ValueError' || (e as Error).name === 'ParseError')) throw e
        }
      }
    }
  }

  async openLawName(name: string): Promise<Outcome> {
    const q = Q('law', { law: name, note: 'betroffenes Gesetz' })
    let bestOut: Outcome | null = null
    for (const variant of lawNameVariants(name)) {
      let laws: LawRef[]
      try {
        laws = await this.resolveLaw(variant)
      } catch (e) {
        if (e instanceof RisError || isHttpErr(e)) continue
        throw e
      }
      if (laws.length === 1) return outcome(q, { law: laws[0] })
      if (laws.length && bestOut === null) bestOut = outcome(q, { laws, message: 'Mehrere Gesetze – bitte wählen' })
    }
    return bestOut || outcome(q, { message: `Gesetz '${name}' nicht gefunden` })
  }

  // ================================================================ references ("r")
  async references(law: LawRef | null, doc: Document | null = null): Promise<Hit[]> {
    const out: Hit[] = []
    const src = law ? lawSource(law) : null
    if (src === 'eu' || (doc !== null && doc.kind === 'eu')) return this.euReferences(law, doc)
    if (law && src === 'parl') {
      const [, gp, , nr] = law.gesetzesnummer.split(':')
      const c = (await this.gegenstand(gp, nr)) || {}
      for (const [name, action] of parlament.affectedLaws(c.description)) out.push(H(`q:${name}`, 'law', name, `Gesetz – ${action}`, { meta: { law_name: name } }))
      for (const r of parlament.bgblRefs(c)) {
        const q = parse(r)[0]
        out.push(H(`q:${r}`, 'bgbl', queryLabel(q), 'Kundmachung', { meta: { query: r } }))
      }
    } else if (doc !== null && doc.kind === 'bgbl' && doc.hit) {
      const m = doc.hit.meta || {}
      const gp = m.Gesetzgebungsperiode
      for (const nr of String(m.Regierungsvorlage || '').split(',').map((x) => strip(x)).filter(Boolean)) {
        if (gp) out.push(H(`q:rv ${nr} ${gp}`, 'regv', `RV ${nr} d.B. ${gp}. GP`, 'Regierungsvorlage (Materialien)', { meta: { query: `rv ${nr} ${String(gp).toLowerCase()}` } }))
      }
      for (const nr of String(m.AusschussberichtNationalrat || '').split(',').map((x) => strip(x)).filter(Boolean)) {
        if (gp) out.push(H(`ab:${nr}`, 'regv', `AB ${nr} d.B. ${gp}. GP`, 'Ausschussbericht Nationalrat', { web_url: `https://www.parlament.gv.at/gegenstand/${gp}/I/${nr}`, meta: { badge: 'RV' } }))
      }
    } else if (law && src === 'ris' && doc !== null && doc.hit && doc.hit.section_num) {
      const sec = doc.hit.section_num
      const name = law.abbr || law.title || ''
      const sym = (doc.hit.section || '').startsWith('Art') ? 'Art' : '§'
      out.push(H(`q:jud ${sec} ${name}`, 'decision', `Judikatur zu ${sym} ${sec} ${name}`, 'Rechtssätze + Entscheidungen, neueste zuerst', { meta: { query: `jud zu ${sec} ${name}` } }))
      out.push(...(await this.amendmentRefs(doc)))
    }
    return out
  }

  private async bgblMeta(teil: string, nr: string, jahr: string): Promise<Record<string, unknown>> {
    const k = `bgblmeta:${teil}:${nr}:${jahr}`
    const v = this.store.cacheGetJson(k)
    if (v !== null) return v
    let hits: Hit[]
    try {
      hits = await this.ris.bgbl(teil || 'I', nr, jahr)
    } catch (e) {
      if (e instanceof RisError || isHttpErr(e)) return {}
      throw e
    }
    const m = hits.length ? { ...hits[0].meta, titel: hits[0].meta.titel || hits[0].title } : {}
    this.store.cachePutJson(k, m)
    return m
  }

  private async amendmentRefs(doc: Document, limit = 12): Promise<Hit[]> {
    let versions
    try {
      versions = await normHistory(this, doc)
    } catch (e) {
      if (e instanceof RisError || isHttpErr(e)) return []
      throw e
    }
    let refs: Record<string, string>[] = []
    for (const v of sortedBy(versions, (x) => x.valid_from, true)) {
      const c = v.change as Record<string, string> | null
      if (c && c.query && refs.every((r) => r.query !== c.query)) refs.push(c)
    }
    refs = refs.slice(0, limit)
    const one = async (r: Record<string, string>): Promise<Hit[]> => {
      const label = r.label || r.query
      const m = (r.organ || '').startsWith('BGBl') && int(r.jahr || '0') >= 2004 ? await this.bgblMeta(r.teil || '', r.nr || '', r.jahr || '') : {}
      const gp = m.Gesetzgebungsperiode as string | undefined
      const rvs = String(m.Regierungsvorlage || '').split(',').map((x) => strip(x)).filter(Boolean)
      const title = shortTitle((m.titel as string) || '')
      if (gp && rvs.length) {
        return rvs.map((nr) => H(`q:rv ${nr} ${gp}`, 'regv', `RV ${nr} d.B. ${gp}. GP`, rstripDot(`${label} · ${title}`), { meta: { query: `rv ${nr} ${gp.toLowerCase()}` } }))
      }
      return [H(`q:${r.query}`, 'bgbl', label, title || (gp ? 'ohne Regierungsvorlage' : 'Novelle – Materialien im RIS erst ab 2004'), { meta: { query: r.query } })]
    }
    return (await Promise.all(refs.map(one))).flat()
  }

  // ================================================================ documents
  async xmlDoc(docId: string, url: string): Promise<string> {
    const k = `xml:${docId}`
    const v = wantsFreshSource() ? null : this.store.cacheGet(k)
    if (v !== null) return v
    const lock = this.lockFor(docId)
    await lock.acquire()
    try {
      const again = wantsFreshSource() ? null : this.store.cacheGet(k)
      if (again !== null) return again
      const fresh = await this.ris.fetchText(url)
      if (wantsFreshSource()) parseRisdok(fresh)
      this.store.cachePut(k, fresh)
      return fresh
    } finally {
      lock.release()
    }
  }

  /** A Findok search hit that belongs to a Richtlinie opens as a session (TOC + paging). */
  async promote(hit: Hit): Promise<Hit> {
    if (hit.kind !== 'findok' || hit.gesetzesnummer || !hit.meta.findok) return hit
    let meta: Record<string, unknown>
    try {
      ;[, meta] = await this.findokHtml(hit.meta.findok)
    } catch (e) {
      if (e instanceof RisError || isHttpErr(e)) return hit
      throw e
    }
    if (meta.indexName === 'findok-bmf' && meta.titel) {
      const abk = strip(String(meta.titel).split(/\s+-\s+|,/u)[0])
      let d
      if (/\d{4}$/.test(abk) && (d = await this.findokRl(abk))) {
        hit.gesetzesnummer = 'findok:' + abk
        hit.abbr = abk
        hit.title = findok.cleanTitle(d.titel) || hit.title
        hit.doc_id = (meta.segmentId as string) || hit.doc_id
      }
    }
    return hit
  }

  async document(hit: Hit): Promise<Document> {
    if (hit.kind === 'eu') return this.euDocument(hit)
    if (hit.kind === 'findok' && hit.meta.findok) {
      const [html, meta] = await this.findokHtml(hit.meta.findok)
      const m = !hit.gz ? search(py('\\b([A-Z]{2,4}/\\d{7}/\\d{4}|[A-Z]{2,4}/\\d{4}-[A-Z]/\\d{2})\\b'), (meta.doktitel as string) || '') : null
      if (m) hit.gz = m[1]
      return Doc(hit.doc_id, hit.kind, (meta.titel as string) || hit.title, htmlBlocks(html), hit, null,
        [['Dokument', (meta.doktitel as string) || ''], ['Gültig', (meta.inkraft as string) || '']])
    }
    if (!hit.xml_url) return Doc(hit.doc_id, hit.kind, hit.title, [B('note', 'Kein XML-Dokument verfügbar.'), B('meta', hit.web_url || '')], hit)
    const xml = await this.xmlDoc(hit.doc_id, hit.xml_url)
    if (hit.kind === 'norm') {
      const [blocks, meta, heading] = lawBlocks(xml)
      Object.assign(hit.meta, meta)
      // (Python showed 'None' for a hit without section – reopened Griffband entries)
      return Doc(hit.doc_id, hit.kind, strip(`${hit.section ?? ''} ${hit.abbr || ''}`) || hit.title, blocks, hit, heading)
    }
    if (hit.kind === 'decision') return Doc(hit.doc_id, hit.kind, hit.title, decisionBlocks(xml), hit)
    if (hit.kind === 'bgbl') {
      const pdf = hit.xml_url.includes('/BgblPdf/') && hit.xml_url.endsWith('.xml') ? hit.xml_url.slice(0, -4) + '.pdf' : null
      return Doc(hit.doc_id, hit.kind, hit.title, [...bgblHead(hit), ...genericBlocks(xml)], hit, null, [], pdf)
    }
    return Doc(hit.doc_id, hit.kind, hit.title, genericBlocks(xml), hit)
  }

  documentFetchedAt(doc: Document, session?: LawSession): number | undefined {
    const hit = doc.hit
    if (!hit) return undefined
    const entry = session?.entries.find((e) => e.doc_id === doc.doc_id)
    if (doc.kind === 'eu') {
      let celex = hit.meta.celex || hit.doc_id.replace(/^eu:/, '')
      if (entry && session) {
        const url = entry.xml_url || ''
        celex = url.startsWith('celex:') ? url.slice(6) : session.info.used || celex
      }
      return this.store.cacheFetchedAt(`eu:html:${celex}`)
    }
    if (doc.kind === 'findok') {
      const ids = hit.meta.findok || {}
      const key = entry ? doc.doc_id : ids.segmentId || ids.dokumentId || ''
      return this.store.cacheFetchedAt(`findok:vt:${key}`)
    }
    if (doc.kind === 'regv' && entry && session) {
      if (entry.xml_url === 'info') {
        const [, gp, , nr] = session.law.gesetzesnummer.split(':')
        return this.store.cacheFetchedAt(`parl:geg:${gp}:${nr}`)
      }
      return this.store.cacheFetchedAt(`parl:html:${entry.xml_url || ''}`)
    }
    return this.store.cacheFetchedAt(`xml:${doc.doc_id}`)
  }

  canSummarize(hit: Hit | null): boolean {
    return this.summariesEnabled && !!hit && hit.kind === 'decision' && shrinkwrap.supported(hit.court_app, hit.doc_id)
  }

  private get summariesEnabled(): boolean {
    return this.env.RIS_NAVIGATOR_SHRINKWRAP?.trim() === '1'
  }

  async summary(hit: Hit): Promise<shrinkwrap.Summary> {
    if (!this.summariesEnabled) return shrinkwrap.summary(false, shrinkwrap.PAUSED)
    if (!this.canSummarize(hit)) return shrinkwrap.summary(false, 'Für dieses Dokument gibt es keine Zusammenfassung.')
    const k = `sw:${hit.doc_id}`
    let data = this.store.cacheGetJson(k, 7 * 24 * 3600)
    if (data === null) {
      try {
        data = await shrinkwrap.fetch(this.http, hit.court_app || 'Justiz', hit.doc_id)
      } catch (e) {
        if (isHttpErr(e) || e instanceof JsonError) return shrinkwrap.summary(false, 'shrinkwrap.legal ist derzeit nicht erreichbar.')
        throw e
      }
      if (data && data.summary) this.store.cachePutJson(k, data)
    }
    return shrinkwrap.toSummary(data)
  }
}

function rstripDot(s: string): string {
  let i = s.length
  while (i > 0 && ' ·'.includes(s[i - 1])) i--
  return s.slice(0, i)
}

function germanDate(iso: string | null | undefined): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso || ''
}

/** The name in brackets at the end of a title if there is one, else its start. */
export function shortTitle(t: string, n = 90): string {
  t = strip((t || '').replace(/\s+/gu, ' '))
  const m = /\(([^()]{3,80})\)\s*$/u.exec(t)
  if (m) return m[1]
  if ([...t].length <= n) return t
  const head = [...t].slice(0, n).join('')
  const i = head.lastIndexOf(' ')
  return (i >= 0 ? head.slice(0, i) : head) + ' …'
}

/** What the RIS shows above a BGBl (Dokumentinformationen). */
export function bgblHead(hit: Hit): Block[] {
  const m = hit.meta || {}
  if (!(m.Gesetzgebungsperiode || m.Ausgabedatum)) return []
  const gp = m.Gesetzgebungsperiode
  const splitK = (k: string): string[] => String(m[k] || '').split(',').map((x) => strip(x)).filter(Boolean)
  const first = [m.Typ, m.Ausgabedatum ? `ausgegeben am ${germanDate(m.Ausgabedatum)}` : null, gp ? `Gesetzgebungsperiode ${gp}` : null]
  const nr = [...splitK('Regierungsvorlage').map((x) => `Regierungsvorlage ${x} d.B.`), ...splitK('AusschussberichtNationalrat').map((x) => `Ausschussbericht ${x} d.B.`),
    m.NummerNationalrat ? `Sitzung ${m.NummerNationalrat}` : null, m.DatumNationalrat ? `Beschluss ${germanDate(m.DatumNationalrat)}` : null]
  const br = [...splitK('Aenderung').map((x) => `Änderung im Plenum des Nationalrates ${x}`), ...splitK('AusschussberichtBundesrat').map((x) => `Ausschussbericht ${x}`),
    m.NummerBundesrat ? `Sitzung ${m.NummerBundesrat}` : null, m.DatumBundesrat ? `Beschluss ${germanDate(m.DatumBundesrat)}` : null]
  const lines = [first.filter(Boolean).join(' · ')]
  if (nr.some(Boolean)) lines.push('Nationalrat: ' + nr.filter(Boolean).join(' · '))
  if (br.some(Boolean)) lines.push('Bundesrat: ' + br.filter(Boolean).join(' · '))
  const last = [`Dokumentnummer ${hit.doc_id}`]
  if (hit.web_url && hit.web_url.includes('/eli/')) last.push('ELI ' + hit.web_url.replace(/^https?:\/\/ogd\.ris\.bka\.gv\.at/, 'https://www.ris.bka.gv.at'))
  lines.push(last.join(' · '))
  return lines.filter(Boolean).map((x) => B('meta', x))
}

/** How a search is listed under 'Zuletzt gesucht': the resolved result, not the typed text. */
export function historyLabel(out: Outcome): string {
  const q = out.query
  if (q.kind === 'norm' && out.law) {
    const sym = q.section_type === 'Artikel' ? 'Art' : '§'
    const h = out.open_hit
    const sec = strip(h && h.section ? h.section : `${sym} ${q.section}`)
    const abbr = out.law.abbr || (h ? h.abbr : null) || q.law || ''
    const title = strip(out.law.title || '')
    return `${sec} ${abbr}` + (title && title.toLowerCase() !== abbr.toLowerCase() ? ` (${title})` : '')
  }
  if (q.kind === 'law' && out.law) return out.law.abbr && out.law.title ? `${out.law.abbr} (${out.law.title})` : lawLabel(out.law)
  if (out.open_hit !== null) {
    const h = out.open_hit
    if (h.kind === 'decision' && h.gz) return h.gz + (h.date ? ` (${h.date})` : '')
    if (h.kind === 'bgbl' && (h.meta || {}).Bgblnummer) {
      const t = shortTitle(h.meta.titel || '')
      return h.meta.Bgblnummer + (t ? ` (${t})` : '')
    }
    return h.title || queryLabel(q)
  }
  return queryLabel(q)
}
