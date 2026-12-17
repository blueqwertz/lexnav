// Client for the RIS OGD API v2.6 (https://data.bka.gv.at/ris/api/v2.6/) – port of ris_core/api.py.

import { H, type Hit, type Kind } from './models.ts'
import { type Http, HTTPError, HTTPStatusError, type Params, SourceUnavailable, TransportError } from './net.ts'
import { Semaphore, int, rstrip, sleep, sortedBy, strip, today } from './pyre.ts'

export const BASE = 'https://data.bka.gv.at/ris/api/v2.6'
export const DOC_BASE = 'https://ogd.ris.bka.gv.at/Dokumente'

export function normXmlUrl(docId: string): string {
  return `${DOC_BASE}/Bundesnormen/${docId}/${docId}.xml`
}
export const PAGE_SIZES: Record<number, string> = { 10: 'Ten', 20: 'Twenty', 50: 'Fifty', 100: 'OneHundred' }


type J = any

function asList(x: J): J[] {
  if (x === null || x === undefined) return []
  return Array.isArray(x) ? x : [x]
}

/** RIS wraps repeated values as {"item": v | [v...]}. */
export function items(x: J): string[] {
  if (x && typeof x === 'object' && !Array.isArray(x)) x = x.item
  return asList(x).filter(Boolean).map(String)
}

function urls(data: J): Record<string, string> {
  const out: Record<string, string> = {}
  const dl = data.Dokumentliste
  const refs = dl && typeof dl === 'object' && !Array.isArray(dl) ? asList(dl.ContentReference) : []
  const main = refs.find((r) => r.ContentType === 'MainDocument') ?? refs[0]
  if (main) {
    for (const u of asList((main.Urls ?? {}).ContentUrl)) {
      const k = u.DataType ?? ''
      if (!(k in out)) out[k] = u.Url ?? ''
    }
  }
  return out
}

export class RisError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RisError'
  }
}

export class RisClient {
  private sem: Semaphore

  readonly http: Http

  constructor(http: Http, maxParallel = 6) {
    this.http = http
    this.sem = new Semaphore(maxParallel)
  }

  // ---------------------------------------------------------------- low level
  private async getJson(endpoint: string, params: Params): Promise<J> {
    const p: Params = {}
    for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') p[k] = v
    return this.sem.with(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await this.http.get(`${BASE}/${endpoint}`, { params: p })
          r.raiseForStatus()
          return r.json()
        } catch (e) {
          if (e instanceof SourceUnavailable) {
            if (attempt === 2 || e.detail.startsWith('HTTP')) throw e
            await sleep(600 * (attempt + 1))
          } else if (e instanceof TransportError || e instanceof HTTPStatusError) {
            if (attempt === 2) throw new RisError(`RIS nicht erreichbar: ${e.message}`)
            await sleep(600 * (attempt + 1))
          } else throw e
        }
      }
      throw new Error('unreachable')
    })
  }

  async search(endpoint: string, params: Params, page = 1, size = 100): Promise<[number, J[]]> {
    params = { ...params, Seitennummer: page, DokumenteProSeite: PAGE_SIZES[size] }
    const d = (await this.getJson(endpoint, params)).OgdSearchResult ?? {}
    if ('Error' in d) throw new RisError(String(d.Error?.Message ?? JSON.stringify(d.Error)))
    const res = d.OgdDocumentResults ?? {}
    const total = parseInt(String(res.Hits?.['#text'] ?? 0), 10) || 0
    return [total, asList(res.OgdDocumentReference).map((r) => r.Data)]
  }

  async fetchText(url: string): Promise<string> {
    return this.sem.with(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await this.http.get(url)
          r.raiseForStatus()
          return r.text
        } catch (e) {
          if (e instanceof SourceUnavailable) {
            if (attempt === 2 || e.detail.startsWith('HTTP')) throw e
            await sleep(600 * (attempt + 1))
          } else if (e instanceof TransportError || e instanceof HTTPStatusError) {
            if (attempt === 2) throw new RisError(`Dokument nicht ladbar: ${url}: ${e.message}`)
            await sleep(600 * (attempt + 1))
          } else throw e
        }
      }
      throw new Error('unreachable')
    })
  }

  // ---------------------------------------------------------------- Bundesrecht
  async findLaws(title: string, fassung?: string | null): Promise<Hit[]> {
    const [, rows] = await this.search('Bundesrecht', { Applikation: 'BrKons', Titel: title, 'Fassung.FassungVom': fassung || today() }, 1, 100)
    const seen = new Map<string, Hit>()
    for (const d of rows) {
      const h = parseBrkons(d)
      if (h.gesetzesnummer && !seen.has(h.gesetzesnummer)) seen.set(h.gesetzesnummer, h)
    }
    return [...seen.values()]
  }

  async norms(gesetzesnummer: string, von?: string | null, bis?: string | null, typ?: string | null, fassung?: string | null, page = 1, size = 100): Promise<[number, Hit[]]> {
    const [total, rows] = await this.search('Bundesrecht', {
      Applikation: 'BrKons', Gesetzesnummer: gesetzesnummer, 'Abschnitt.Von': von, 'Abschnitt.Bis': bis,
      'Abschnitt.Typ': von || bis ? typ : null, 'Fassung.FassungVom': fassung || today()
    }, page, size)
    return [total, rows.map(parseBrkons)]
  }

  /** All provisions of a law in RIS order (paged, pages fetched in parallel). */
  async lawToc(gesetzesnummer: string, fassung?: string | null): Promise<Hit[]> {
    const [total, first] = await this.norms(gesetzesnummer, null, null, null, fassung, 1)
    const pages = Math.floor((total + 99) / 100)
    const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => this.norms(gesetzesnummer, null, null, null, fassung, i + 2)))
    const out = [...first]
    for (const [, hits] of rest) out.push(...hits)
    return out
  }

  // ---------------------------------------------------------------- BGBl / RV
  async bgbl(teil: string, nr: string, jahr: string): Promise<Hit[]> {
    if (int(jahr) < 2004) return this.bgblPdf(teil, nr, jahr)
    const [, rows] = await this.search('Bundesrecht', {
      Applikation: 'BgblAuth', Bgblnummer: `${nr}/${jahr}`, Teil: ({ I: '1', II: '2', III: '3' } as Record<string, string>)[teil] ?? teil
    }, 1, 20)
    const hits = rows.map((d) => parseGeneric(d, 'bgbl'))
    const want = `_${jahr}_${teil}_${nr}`
    const exact = hits.filter((h) => h.doc_id.endsWith(want))
    return exact.length ? exact : hits
  }

  /** BGBl 1945–2003 (BgblPdf, ID '1992_275_0' – Teil 0 before 1997), addressed directly. */
  async bgblPdf(teil: string, nr: string, jahr: string): Promise<Hit[]> {
    const y = int(jahr)
    const t = y >= 1997 ? (({ I: '1', II: '2', III: '3', '1': '1', '2': '2', '3': '3' } as Record<string, string>)[teil || ''] ?? '1') : '0'
    const docId = `${y}_${int(nr)}_${t}`
    const xml = `${DOC_BASE}/BgblPdf/${docId}/${docId}.xml`
    const r = await this.sem.with(async () => {
      try {
        return await this.http.get(xml)
      } catch (e) {
        if (e instanceof SourceUnavailable) throw e
        if (e instanceof TransportError) throw new RisError(`RIS nicht erreichbar: ${e.message}`)
        throw e
      }
    })
    if (r.status === 404) return []
    r.raiseForStatus()
    const label = `BGBl. ${t === '0' ? '' : 'I'.repeat(int(t)) + ' '}Nr. ${int(nr)}/${y}`
    return [H(docId, 'bgbl', label, 'Bundesgesetzblatt (PDF-Archiv 1945–2003)', {
      xml_url: xml, web_url: `https://www.ris.bka.gv.at/Dokument.wxe?Abfrage=BgblPdf&Dokumentnummer=${docId}`, date: jahr, meta: { Bgblnummer: label }
    })]
  }

  /** Every version (Fassung) the OGD has of a § / Artikel: no Fassung filter. */
  async normVersions(gesetzesnummer: string, num: string, typ?: string | null): Promise<Hit[]> {
    const params = { Applikation: 'BrKons', Gesetzesnummer: gesetzesnummer, 'Abschnitt.Von': num, 'Abschnitt.Bis': num, 'Abschnitt.Typ': typ || 'Paragraph' }
    const [total, rows] = await this.search('Bundesrecht', params, 1, 100)
    const pages = Math.floor((total + 99) / 100)
    const rest = await Promise.all(Array.from({ length: Math.max(0, Math.min(pages, 10) - 1) }, (_, i) => this.search('Bundesrecht', params, i + 2, 100)))
    for (const [, more] of rest) rows.push(...more)
    return rows.map(parseBrkons)
  }

  async regv(titel?: string | null, suchworte?: string | null): Promise<Hit[]> {
    const [, rows] = await this.search('Bundesrecht', {
      Applikation: 'RegV', Titel: titel, Suchworte: suchworte, 'Sortierung.SortDirection': 'Descending', 'Sortierung.SortedByColumn': 'Beschlussdatum'
    }, 1, 50)
    return rows.map((d) => parseGeneric(d, 'regv'))
  }

  async fulltext(words: string): Promise<Hit[]> {
    const [, rows] = await this.search('Bundesrecht', { Applikation: 'BrKons', Suchworte: words, 'Fassung.FassungVom': today() }, 1, 50)
    return rows.map(parseBrkons)
  }

  // ---------------------------------------------------------------- Judikatur
  async judikatur(app = 'Justiz', o: { gz?: string | null; rs?: string | null; suchworte?: string | null; norm?: string | null; texte?: boolean; rechtssaetze?: boolean; size?: number; byDate?: boolean } = {}): Promise<Hit[]> {
    const texte = o.texte ?? true
    const params: Params = { Applikation: app, Geschaeftszahl: o.gz, Rechtssatznummer: o.rs, Suchworte: o.suchworte, Norm: o.norm }
    if (texte && !o.rs) params['Dokumenttyp.SucheInEntscheidungstexten'] = 'true'
    if (o.rechtssaetze) params['Dokumenttyp.SucheInRechtssaetzen'] = 'true'
    if (o.byDate) {
      params['Sortierung.SortedByColumn'] = 'Datum'
      params['Sortierung.SortDirection'] = 'Descending'
    }
    const [, rows] = await this.search('Judikatur', params, 1, o.size ?? 50)
    let hits = rows.map(parseJudikatur)
    if (o.gz) {
      const key = normGz(o.gz)
      hits = sortedBy(hits, (h) => [normGz(h.gz || '') !== key, h.doc_type !== 'Text'])
    }
    return hits
  }

  // ---------------------------------------------------------------- Neu (start page)
  /** Newest documents of one source, date descending: [total, [hit, row][]]. */
  async recent(source: string, page = 1, size = 20): Promise<[number, [Hit, RecentRow][]]> {
    const [endpoint, base] = RECENT[source]
    const params: Params = { ...base }
    if (endpoint === 'Judikatur') {
      params['Dokumenttyp.SucheInEntscheidungstexten'] = 'true'
      params.ImRisSeit = 'EinemMonat'
      params['Sortierung.SortedByColumn'] = 'Datum'
    } else params['Sortierung.SortedByColumn'] = 'Kundmachungsdatum'
    params['Sortierung.SortDirection'] = 'Descending'
    const [total, rows] = await this.search(endpoint, params, page, size)
    const out: [Hit, RecentRow][] = rows.map((d) => {
      if (endpoint === 'Judikatur') {
        const hit = parseJudikatur(d)
        return [hit, recentDecisionRow(d, hit, source)]
      }
      const hit = parseGeneric(d, 'bgbl')
      return [hit, recentBgblRow(d, hit)]
    })
    return [total, out]
  }
}

// source key -> [endpoint, parameters] of the "Neu" list on the start page
export const RECENT: Record<string, [string, Record<string, string>]> = {
  vfgh: ['Judikatur', { Applikation: 'Vfgh' }],
  vwgh: ['Judikatur', { Applikation: 'Vwgh' }],
  ogh: ['Judikatur', { Applikation: 'Justiz', Gericht: 'OGH' }],
  bvwg: ['Judikatur', { Applikation: 'Bvwg' }],
  bgbl: ['Bundesrecht', { Applikation: 'BgblAuth' }]
}
const RECENT_ORGANS: Record<string, string> = { vfgh: 'VfGH', vwgh: 'VwGH', ogh: 'OGH', bvwg: 'BVwG' }
const BGBL_PARTS: Record<string, string> = { Teil1: 'I', Teil2: 'II', Teil3: 'III' }

export interface RecentRow { art: string; organ: string; date: string; number: string; title: string }

function clip(s: string, n = 180): string {
  s = s.split(/\s+/u).filter(Boolean).join(' ')
  return [...s].length <= n ? s : rstrip([...s].slice(0, n - 1).join(''), ' ,;') + '…'
}

export function recentDecisionRow(d: J, hit: Hit, source: string): RecentRow {
  const m = d.Metadaten
  const j = m.Judikatur ?? {}
  const app = m.Technisch.Applikation ?? ''
  const sub = j[app] && typeof j[app] === 'object' && !Array.isArray(j[app]) ? j[app] : {}
  const gzs = items(j.Geschaeftszahl)
  let words = strip(String(j.Schlagworte || ''))
  if (words.toLowerCase().startsWith('auswertung in arbeit')) words = ''
  const areas = items(sub.Fachgebiete).length ? items(sub.Fachgebiete) : items(sub.Rechtsgebiete)
  const title = words || items(j.Normen).slice(0, 4).join('; ') || areas.join(', ') || hit.title
  return {
    art: String(sub.Entscheidungsart || 'Entscheidung'), organ: RECENT_ORGANS[source],
    date: j.Entscheidungsdatum || '', number: gzs.length ? strip(gzs[0]) : (hit.gz || ''), title: clip(title)
  }
}

export function recentBgblRow(d: J, hit: Hit): RecentRow {
  const br = d.Metadaten.Bundesrecht ?? {}
  const b = br.BgblAuth && typeof br.BgblAuth === 'object' && !Array.isArray(br.BgblAuth) ? br.BgblAuth : {}
  const part = BGBL_PARTS[String(b.Teil || '')] ?? ''
  return {
    art: String(b.Typ || 'Kundmachung'), organ: strip(`BGBl. ${part}`), date: b.Ausgabedatum || '',
    number: String(b.Bgblnummer || ''), title: clip(String(br.Kurztitel || br.Titel || hit.title))
  }
}

function normGz(gz: string): string {
  return gz.split(/\s+/u).join('').toLowerCase()
}

// -------------------------------------------------------------------- parsers
export function parseBrkons(d: J): Hit {
  const m = d.Metadaten
  const br = m.Bundesrecht ?? {}
  const k = br.BrKons ?? {}
  const u = urls(d)
  const sec = strip(k.ArtikelParagraphAnlage || '')
  return H(m.Technisch.ID, 'norm', br.Kurztitel ?? '', sec, {
    xml_url: u.Xml ?? null, html_url: u.Html ?? null, web_url: m.Allgemein?.DokumentUrl ?? null,
    gesetzesnummer: k.Gesetzesnummer ?? null, abbr: k.Abkuerzung ?? null, section: sec, section_num: k.Paragraphnummer ?? null,
    date: k.Inkrafttretensdatum ?? null,
    meta: {
      kundmachung: strip(k.Kundmachungsorgan ?? ''), typ: k.Typ ?? null, dokumenttyp: k.Dokumenttyp ?? null,
      ausser_kraft: k.Ausserkrafttretensdatum ?? null, geaendert: m.Allgemein?.Geaendert ?? null
    }
  })
}

export function parseJudikatur(d: J): Hit {
  const m = d.Metadaten
  const j = m.Judikatur ?? {}
  const app = m.Technisch.Applikation ?? 'Justiz'
  const sub = j[app] && typeof j[app] === 'object' && !Array.isArray(j[app]) ? j[app] : {}
  const gzs = items(j.Geschaeftszahl)
  const gz = gzs.length ? strip(gzs[0].split(';')[0]) : ''
  const u = urls(d)
  const docType = j.Dokumenttyp ?? ''
  const court = sub.Gericht || (m.Technisch.Organ ?? app)
  const rs = items(sub.Rechtssatznummern)
  const title = `${court} ${gz}` + (docType === 'Rechtssatz' && rs.length ? ` (${rs[0]})` : '')
  let date = j.Entscheidungsdatum ?? null
  let subtitle = `${docType} · ${date || ''}`
  let latest: string | null = null
  if (docType === 'Rechtssatz') {
    const texts = asList((sub.Entscheidungstexte || {}).item).filter((t) => t && typeof t === 'object' && !Array.isArray(t))
    const dates = texts.map((t) => t.Entscheidungsdatum).filter(Boolean).sort()
    let first = texts.length ? texts[0].Entscheidungsdatum : null
    const mm = /^JJR_(\d{4})(\d{2})(\d{2})_/.exec(m.Technisch.ID)
    if (!first && mm) first = `${mm[1]}-${mm[2]}-${mm[3]}`
    date = first || (dates.length ? dates[0] : date)
    latest = dates.length ? dates[dates.length - 1] : null
    subtitle = `Rechtssatz · ${date || ''}` + (latest && latest !== date ? ` · zuletzt angewendet ${latest}` : '')
  }
  return H(m.Technisch.ID, 'decision', title, subtitle, {
    xml_url: u.Xml ?? null, html_url: u.Html ?? null, web_url: m.Allgemein?.DokumentUrl ?? null,
    court_app: app, gz, date, doc_type: docType,
    meta: { normen: items(j.Normen), ecli: j.EuropeanCaseLawIdentifier ?? null, rechtssaetze: rs, gericht: court, zuletzt: latest }
  })
}

export function parseGeneric(d: J, kind: Kind): Hit {
  const m = d.Metadaten
  const br = m.Bundesrecht ?? {}
  const u = urls(d)
  const sub = Object.values(br).find((v) => v && typeof v === 'object' && !Array.isArray(v)) as J ?? {}
  const meta: Record<string, unknown> = { titel: br.Titel ?? '' }
  for (const [k, v] of Object.entries(sub)) if (typeof v === 'string') meta[k] = v
  for (const [k, v] of Object.entries(sub)) if (v && typeof v === 'object' && !Array.isArray(v) && 'item' in (v as object)) meta[k] = items(v).join(', ')
  return H(m.Technisch.ID, kind, br.Kurztitel || br.Titel || '',
    [sub.Abkuerzung, sub.Beschlussdatum, sub.Ausgabedatum, m.Technisch.Organ].filter(Boolean).map(String).join(' · '), {
      xml_url: u.Xml ?? null, html_url: u.Html ?? null, web_url: m.Allgemein?.DokumentUrl ?? null,
      date: sub.Beschlussdatum || sub.Ausgabedatum || null, meta
    })
}

export { HTTPError }
