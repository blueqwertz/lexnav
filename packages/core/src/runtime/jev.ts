// Quick-search fallback with Jev (TypeSafe System One): free text -> Query candidates.
// Port of ris_core/jev.py; the HTTP call replaces the typesafe-sdk (POST /v1/systemone).
//
// The free text becomes a handful of closed decisions asked in ONE request (document type,
// which law, court, which number, case law?, refers to the open document?); code composes the
// answers into Queries and routes on the probability: >= OPEN_AT open directly, >= LIST_AT offer
// the top candidates, otherwise plain full-text search. Answers are cached in the store.

import { createHash } from 'node:crypto'
import * as eurlex from './eurlex.ts'
import { BY_KEY, candidates as lawCandidates, description, lawInfo, type LawInfo } from './lawcatalog.ts'
import { Q, type Query, queryLabel } from './models.ts'
import { ARTIKEL_LAWS } from './query.ts'
import type { Store } from './store.ts'
import type { FetchFn } from './net.ts'
import { USER_AGENT } from './useragent.ts'
import { pyJson } from './store.ts'
import { finditer, fullmatch, isDigits, py, requestSignal, sortedBy, strip } from './pyre.ts'

export const OPEN_AT = 0.8
export const LIST_AT = 0.45
const YES = 0.7
const NO = 0.3
const NONE = 'keiner'
const CACHE_AGE = 14 * 24 * 3600

export const KINDS: Record<string, Record<string, unknown>> = {
  norm: {
    was: 'die Regelung zu einem Thema in einem Gesetz oder EU-Rechtsakt (Paragraph/Artikel), auch wenn nur das Thema genannt ist',
    beispiele: ['Notwehr', 'Kündigungsfrist Angestellte', 'Rechtmäßigkeit der Verarbeitung DSGVO', 'Diebstahl', 'Verjährung Schadenersatz'],
    nicht: "Urteile/Rechtsprechung zu einer Norm (das ist 'entscheidung')"
  },
  gesetz: { was: 'ein ganzes Gesetz bzw. sein Inhaltsverzeichnis, ohne bestimmte Bestimmung', beispiele: ['das Mietrechtsgesetz', 'Gesetz über Wohnungseigentum'] },
  entscheidung: {
    was: 'Gerichtsentscheidungen/Urteile/Judikatur, auch Rechtsprechung zu einer Norm',
    beispiele: ['OGH Urteile zur Laesio enormis', 'Judikatur zu Mietzinsminderung', 'VwGH Erkenntnis Parkstrafe']
  },
  rechtssatz: { was: 'Rechtssätze (Leitsätze) des OGH/VfGH/VwGH zu einer Rechtsfrage', beispiele: ['Rechtssatz zur Schadensminderungspflicht'] },
  bgbl: { was: 'eine Kundmachung im Bundesgesetzblatt (Gesetzesänderung, Novelle als BGBl)', beispiele: ['BGBl Novelle Mietrecht 2023 Kundmachung'] },
  regierungsvorlage: {
    was: 'eine Regierungsvorlage, Gesetzesentwurf oder die Erläuterungen dazu',
    beispiele: ['Erläuterungen zum Erbrechts-Änderungsgesetz', 'Gesetzesentwurf Mietpreisbremse']
  },
  findok_richtlinie: {
    was: 'eine Richtlinie des Finanzministeriums (EStR, LStR, UStR …) in Findok',
    beispiele: ['Einkommensteuerrichtlinien Liebhaberei Vermietung', 'Lohnsteuerrichtlinien Pendlerpauschale']
  },
  bfg: { was: 'Entscheidungen des Bundesfinanzgerichts (Steuerstreit)', beispiele: ['BFG Erkenntnis Liebhaberei Ferienwohnung'] },
  eu_rechtsakt: {
    was: 'EU-Recht: Verordnung, Richtlinie, Beschluss, EU-Verträge, Grundrechtecharta',
    beispiele: ['EU-Verordnung künstliche Intelligenz', 'Whistleblower Richtlinie EU']
  },
  eugh: { was: 'Urteile oder Schlussanträge des EuGH bzw. EuG', beispiele: ['EuGH Urteil Vorratsdatenspeicherung', 'EuGH Schrems'] },
  volltext: {
    was: 'Stichwortsuche nur dann, wenn weder ein Gesetz noch ein Gericht noch eine Dokumentart erkennbar ist',
    beispiele: ['Hundehaltung Gemeindebau', 'Photovoltaik Förderung'],
    nicht: "Themen, die ein bestimmtes Gesetz regelt (das ist 'norm')"
  }
}
export const KIND_LABEL: Record<string, string> = {
  norm: 'Norm', gesetz: 'Gesetz', entscheidung: 'Entscheidung', rechtssatz: 'Rechtssatz', bgbl: 'BGBl', regierungsvorlage: 'RV',
  findok_richtlinie: 'Richtlinie', bfg: 'BFG', eu_rechtsakt: 'EU-Recht', eugh: 'EuGH', volltext: 'Volltext'
}

export const COURTS: Record<string, [string, string]> = {
  ogh: ['Oberster Gerichtshof und ordentliche Gerichte (Zivil- und Strafsachen)', 'Justiz'],
  vfgh: ['Verfassungsgerichtshof', 'Vfgh'],
  vwgh: ['Verwaltungsgerichtshof', 'Vwgh'],
  bvwg: ['Bundesverwaltungsgericht (z. B. Asyl, Bundesverwaltung)', 'Bvwg'],
  lvwg: ['Landesverwaltungsgerichte', 'Lvwg'],
  dsb: ['Datenschutzbehörde', 'Dsk'],
  bfg: ['Bundesfinanzgericht (Steuern)', 'BFG'],
  eugh: ['Gerichtshof der Europäischen Union (EuGH)', 'EuGH'],
  eug: ['Gericht der Europäischen Union (EuG)', 'EuG']
}

const RE_NUM = py('(?:(§§?|art\\.?|artikel|rz\\.?|randzahl|erwg)\\s*)?(\\d{1,4}[a-z]?)\\b', 'i')
const STOP = new Set(`der die das den dem des ein eine einer eines einem einen und oder zu zur zum im in ist
was wie wann wo wer bei mit von für fuer auf aus nach über ueber unter gegen ohne um an am als
gilt gelten welche welcher welches wird werden kann darf muss ich mein meine mir mich man nicht
frage fragen suche gibt es habe hat haben sind sein paragraph paragraf artikel gesetz recht`.split(/\s+/))

/** Numbers that could be a § / Art / Rz, in order of appearance (years are dropped). */
export function sectionCandidates(text: string): string[] {
  const out: string[] = []
  for (const m of finditer(RE_NUM, text)) {
    const v = m[2].toLowerCase()
    if (fullmatch(py('(19|20)\\d{2}'), v) && !m[1]) continue
    if (!out.includes(v)) out.push(v)
  }
  return out.slice(0, 20)
}

export function keywords(text: string): string {
  const ws = [...text.matchAll(py('[\\wäöüÄÖÜß§-]+', 'g'))].map((m) => m[0]).filter((w) => !STOP.has(w.toLowerCase()) && !isDigits(w))
  return ws.join(' ') || strip(text)
}

// ====================================================================== request
export function buildRequest(text: string, context: Record<string, unknown> | null, laws: LawInfo[]): [Record<string, unknown>, Record<string, unknown>, string[]] {
  const ctx: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(context || {})) if (v && !(Array.isArray(v) && !v.length)) ctx[k] = v
  const state: Record<string, unknown> = { anfrage: text }
  if (Object.keys(ctx).length) state.kontext = ctx
  const secs = sectionCandidates(text)
  const q: Record<string, unknown> = {
    art: { type: 'choice', instructions: 'Welche Art von Rechtsdokument sucht der Nutzer mit `anfrage` (österreichisches Recht, EU-Recht, Steuerrecht)?', criteria: KINDS },
    gesetz: {
      type: 'choice', instructions: 'Auf welches Gesetz bzw. welchen Rechtsakt bezieht sich `anfrage` (ausdrücklich oder über das Thema)?',
      criteria: Object.fromEntries(laws.map((x) => [x.key, description(x)]))
    },
    gesetz_genannt: {
      type: 'noul',
      instructions: 'Ist das Thema von `anfrage` hauptsächlich in einem einzigen Gesetz, einer BMF-Richtlinie oder einem EU-Rechtsakt geregelt – egal ob das Gesetz genannt wird oder nicht?',
      criteria: {
        true: {
          regel: 'Ein Gesetz regelt das Thema im Kern; der Name muss nicht vorkommen.',
          beispiele: ['Diebstahl (StGB)', 'Notwehr (StGB)', 'Kündigungsschutz Mieter (MRG)', 'Einwilligung Datenverarbeitung (DSGVO)', 'Gleichheitssatz (B-VG)']
        },
        false: {
          regel: 'Das Thema verteilt sich auf viele Gesetze oder auf Landesrecht, oder es geht nur um ein Gericht/eine Entscheidung ohne Gesetzesbezug.',
          beispiele: ['Hundehaltung im Gemeindebau', 'Photovoltaik Förderung', 'VwGH Parkstrafe']
        }
      }
    },
    gericht: {
      type: 'choice', instructions: 'Welches Gericht bzw. welche Behörde ist in `anfrage` gemeint?',
      criteria: Object.fromEntries(Object.entries(COURTS).map(([k, v]) => [k, v[0]]))
    },
    gericht_genannt: { type: 'noul', instructions: 'Nennt oder meint `anfrage` ein bestimmtes Gericht oder eine Behörde?' },
    rechtsprechung: { type: 'noul', instructions: 'Sucht der Nutzer mit `anfrage` Rechtsprechung (Urteile, Entscheidungen, Judikatur) statt des Gesetzestexts?' }
  }
  if (secs.length) {
    q.paragraph = {
      type: 'choice', instructions: 'Welche dieser Zahlen in `anfrage` ist die Nummer des gesuchten Paragraphen, Artikels oder der Randzahl?',
      criteria: { ...Object.fromEntries(secs.map((s) => [s, null])), [NONE]: 'Keine der Zahlen ist eine Paragraphen-/Artikelnummer.' }
    }
  }
  if (ctx.offenes_dokument) {
    q.kontext_bezug = { type: 'noul', instructions: "Bezieht sich `anfrage` auf das gerade geöffnete Dokument `kontext.offenes_dokument` (z. B. nur eine Nummer oder 'hier')?" }
  }
  return [state, q, secs]
}

// ====================================================================== result
export interface Candidate {
  query: Query
  p: number
  kind: string
}

export interface JevResult {
  route: string
  candidates: Candidate[]
  model: string | null
  latency_ms: number
  cached: boolean
}

export function best(r: JevResult): Candidate | null {
  return r.candidates[0] ?? null
}

export function summary(r: JevResult): string {
  const b = best(r)
  if (!b) return 'Jev: nichts erkannt'
  return `Jev: ${KIND_LABEL[b.kind] ?? b.kind} ${queryLabel(b.query)} · ${b.p.toFixed(2)}`
}

function lawQuery(info: LawInfo, section: string | null): Query | null {
  if (info.source === 'eu') {
    const hit = eurlex.lookupName(info.key) || eurlex.lookupName(eurlex.nkey(info.key))
    if (!hit) return null
    const [celex, label] = hit
    const badge = celex.slice(0, 1) === '1' ? 'EU-Vtr' : eurlex.kindOf(celex)
    return Q('eu', { law: label, celex, section, section_type: 'Artikel', badge })
  }
  if (info.source === 'findok') return Q('findok', { law: info.key, section })
  if (section) return Q('norm', { law: info.key, section, section_type: ARTIKEL_LAWS.has(info.key.toLowerCase()) ? 'Artikel' : 'Paragraph' })
  return Q('law', { law: info.key })
}

export function compose(kind: string, law: LawInfo | null, section: string | null, court: string | null, text: string): Query {
  const kw = keywords(text)
  const app = court ? COURTS[court][1] : null
  if (kind === 'entscheidung' || kind === 'rechtssatz') {
    if (app === 'EuGH' || app === 'EuG') return Q('eu', { text: kw, court: 'C', badge: 'EuGH' })
    if (app === 'BFG') return Q('findok', { text: kw, court: 'BFG' })
    let norm: string | null = null
    if (law && law.source === 'ris') norm = section ? `${section} ${law.key}` : law.key
    return Q('decision', { court: app || 'Justiz', text: norm || kw })
  }
  if (kind === 'eugh') {
    const extra = law && law.source === 'eu' ? `${law.key} ` : ''
    return Q('eu', { text: strip(extra + kw), court: 'C', badge: 'EuGH' })
  }
  if (kind === 'bfg' || (kind === 'findok_richtlinie' && !(law && law.source === 'findok'))) return Q('findok', { text: kw, court: kind === 'bfg' ? 'BFG' : 'BMF' })
  if (kind === 'regierungsvorlage') return Q('regv', { text: kw })
  if (kind === 'eu_rechtsakt' && !(law && law.source === 'eu')) return Q('eu', { text: kw, badge: 'EU' })
  if (['norm', 'gesetz', 'findok_richtlinie', 'eu_rechtsakt'].includes(kind) && law) {
    const q = lawQuery(law, kind !== 'gesetz' ? section : null)
    if (q) return q
  }
  return Q('search', { text: kw })
}


type Answers = Record<string, any>

/** Pure: answers -> ranked candidates + route. */
export function interpret(text: string, answers: Answers, laws: LawInfo[], _secs: string[], context: Record<string, unknown> | null = null, top = 3): JevResult {
  const choice = (name: string): [string, number][] => sortedBy(Object.entries((answers[name] || {}).probabilities || {}) as [string, number][], (kv) => -kv[1])
  const noul = (name: string, dflt = 0): number => {
    const a = answers[name]
    return a && a.noul !== null && a.noul !== undefined ? Number(a.noul) : dflt
  }
  const kinds = choice('art')
  const lawP = choice('gesetz')
  const courtP = choice('gericht')
  const secP = choice('paragraph')
  const lawNamed = noul('gesetz_genannt')
  const courtNamed = noul('gericht_genannt')
  const caselaw = noul('rechtsprechung')
  const ctxRef = noul('kontext_bezug')
  const openLaw = (context || {}).offenes_gesetz as string | undefined
  const byKey = new Map(laws.map((x) => [x.key, x]))

  const lawOpts: [LawInfo | null, number][] = []
  if (ctxRef >= YES && openLaw) {
    const info = byKey.get(openLaw) || BY_KEY.get(openLaw) || lawInfo(openLaw, openLaw, 'kontext')
    lawOpts.push([info, ctxRef])
  }
  for (const [k, p] of lawP.slice(0, 2)) {
    if (!byKey.has(k) || lawOpts.some((o) => o[0] !== null && o[0].key === k)) continue
    if (lawNamed >= YES) lawOpts.push([byKey.get(k)!, p])
    else if (lawNamed >= NO && p >= 0.9) lawOpts.push([byKey.get(k)!, Math.min(p, OPEN_AT - 0.01)])
  }
  if (!lawOpts.length) lawOpts.push([null, lawNamed < NO ? 1 - lawNamed : 0.5])

  const secOpts: [string | null, number][] = secP.slice(0, 2).map(([s, p]) => [s === NONE ? null : s, p])
  if (!secOpts.length) secOpts.push([null, 1.0])

  let court: string | null = null
  let courtConf = 1.0
  if (courtP.length && courtNamed >= 0.5) {
    ;[court, courtConf] = courtP[0]
    courtConf = Math.min(courtConf, courtNamed)
  }

  const mass = new Map<string, number>()
  const caps = new Map<string, number>()
  const bestKind = new Map<string, [number, string, Query]>()
  for (const [kind, pk] of kinds.slice(0, 4)) {
    for (const [law, pl] of lawOpts) {
      for (const [sec, ps] of secOpts) {
        let k = kind
        if (k === 'norm' && caselaw >= YES) k = 'entscheidung'
        const needsLaw = k === 'norm' || k === 'gesetz'
        const needsSec = k === 'norm'
        const parts = [pk]
        if (needsLaw || (law && ['entscheidung', 'rechtssatz', 'findok_richtlinie', 'eu_rechtsakt'].includes(k))) parts.push(pl)
        if (needsSec) parts.push(ps)
        if ((k === 'entscheidung' || k === 'rechtssatz') && court) parts.push(courtConf)
        const q = compose(k, law, needsSec || k === 'entscheidung' || k === 'rechtssatz' ? sec : null, k === 'entscheidung' || k === 'rechtssatz' ? court : null, text)
        const key = queryLabel(q) + '|' + String(law ? law.key : '') + '|' + (sec === null ? 'None' : sec)
        let other = parts.length > 1 ? Math.min(...parts.slice(1)) : 1.0
        if (k === 'norm' && !q.section && q.kind !== 'search') other = Math.min(other, OPEN_AT - 0.01)
        mass.set(key, (mass.get(key) ?? 0) + pk)
        caps.set(key, Math.min(caps.get(key) ?? 1.0, other))
        const bk = bestKind.get(key)
        if (!bk || bk[0] < pk) bestKind.set(key, [pk, k, q])
      }
    }
  }
  const cands = new Map<string, Candidate>()
  for (const [key, m] of mass) {
    const [, k, q] = bestKind.get(key)!
    const p = Math.min(m, caps.get(key)!)
    const lab = queryLabel(q)
    const c = cands.get(lab)
    if (!c || c.p < p) cands.set(lab, { query: q, p: Math.round(p * 1e4) / 1e4, kind: k })
  }
  const ranked = sortedBy([...cands.values()], (c) => -c.p).slice(0, top)
  if (!ranked.length) return { route: 'fulltext', candidates: [], model: null, latency_ms: 0, cached: false }
  const b = ranked[0]
  const route = b.query.kind === 'search' ? 'fulltext' : b.p >= OPEN_AT ? 'open' : b.p >= LIST_AT ? 'list' : 'fulltext'
  for (const c of ranked) c.query.note = `${KIND_LABEL[c.kind] ?? c.kind} ${queryLabel(c.query)} · Jev ${c.p.toFixed(2)}`
  return { route, candidates: ranked, model: null, latency_ms: 0, cached: false }
}

// ====================================================================== client
export const KEY_SETTING = 'typesafe_api_key'

export class Interpreter {
  name = 'Jev'
  error: string | null = null
  error_last: string | null = null
  private readonly key: string
  private readonly store: Store | null
  private readonly model: string
  private readonly timeout: number
  private readonly baseUrl: string
  private readonly fetch: FetchFn

  constructor(
    store: Store | null = null,
    model?: string,
    timeout?: number,
    env = process.env,
    fetchImpl: FetchFn = fetch
  ) {
    this.store = store
    this.model = model ?? (env.RIS_NAVIGATOR_JEV_MODEL || 'jev-1.14.0')
    this.timeout = timeout ?? Number(env.RIS_NAVIGATOR_JEV_TIMEOUT || '1.5')
    this.baseUrl = (env.TYPESAFE_BASE_URL || 'https://api.typesafe.ai').replace(/\/+$/, '')
    this.fetch = fetchImpl
    this.key = strip(store?.setting(KEY_SETTING) || '') || strip(env.TYPESAFE_API_KEY || '')
    if (!this.key) this.error = 'kein API-Key (Einstellungen oder TYPESAFE_API_KEY)'
  }

  get available(): boolean {
    return this.error === null
  }

  private async ask(state: unknown, questions: unknown, cancel?: AbortSignal): Promise<[Answers, string | null]> {
    const request = requestSignal()
    const timeout = AbortSignal.timeout((this.timeout + 0.5) * 1000)
    const signals = [request, timeout, cancel].filter((s): s is AbortSignal => !!s)
    const r = await this.fetch(`${this.baseUrl}/v1/systemone`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify({ state, model: this.model, questions }),
      signal: AbortSignal.any(signals)
    })
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('AuthenticationError'), { name: 'AuthenticationError' })
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { name: 'APIStatusError' })
    const d = (await r.json()) as Answers
    const out: Answers = {}
    for (const [k, a] of Object.entries((d.answers || {}) as Answers)) {
      if (!a || typeof a !== 'object' || !['noul', 'choice', 'score', 'box'].includes(a.type)) continue
      out[k] = { type: a.type ?? null, choice: a.choice ?? null, probabilities: a.probabilities ?? null, confidence: a.confidence ?? null, noul: a.noul ?? null }
    }
    return [out, d.model ?? null]
  }

  private cacheKey(state: unknown, questions: unknown): string {
    const raw = pyJson([this.model, state, questions], true)
    return 'jev:' + createHash('sha1').update(raw, 'utf8').digest('hex')
  }

  /** `cancel` stops an answer nobody waits for any more; that is not an error. */
  async interpret(text: string, context: Record<string, unknown> | null = null, extraLaws: LawInfo[] = [], cancel?: AbortSignal): Promise<JevResult | null> {
    if (!this.available || cancel?.aborted) return null
    const ctx = context || {}
    const ctxKeys = [ctx.offenes_gesetz, ...((ctx.griffband as string[]) || []), ...((ctx.zuletzt_gesetze as string[]) || [])].filter(Boolean) as string[]
    const laws = lawCandidates(text, extraLaws, ctxKeys)
    const [state, questions, secs] = buildRequest(text, ctx, laws)
    const key = this.cacheKey(state, questions)
    const cached = this.store ? this.store.cacheGetJson(key, CACHE_AGE) : null
    const t0 = performance.now()
    let answers: Answers
    let model: string | null = null
    if (cached !== null) {
      answers = cached.answers
      model = cached.model ?? null
    } else {
      try {
        ;[answers, model] = await this.ask(state, questions, cancel)
      } catch (e) {
        if (cancel?.aborted) return null
        const err = e as Error
        if (err.name === 'TimeoutError' || err.name === 'AbortError') {
          this.error_last = `Jev: keine Antwort in ${this.timeout.toFixed(1)} s`
          return null
        }
        if (err.name.includes('Authentication')) this.error = 'API-Key ungültig'
        this.error_last = `Jev: ${err.name}`
        return null
      }
      this.store?.cachePutJson(key, { answers, model })
    }
    const res = interpret(text, answers, laws, secs, ctx)
    res.model = model
    res.latency_ms = performance.now() - t0
    res.cached = cached !== null
    return res
  }
}
