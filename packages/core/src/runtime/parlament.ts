// Austrian Parliament open data – Regierungsvorlagen with exact citation (GP + d.B. number).
// Port of ris_core/parlament.py.

import { B, H, type Block, type Hit } from './models.ts'
import type { Http } from './net.ts'
import { htmlBlocks } from './htmlblocks.ts'
import { USER_AGENT } from './useragent.ts'
import { findall, match, py, rstrip, search, split, strip, sub } from './pyre.ts'

export const BASE = 'https://www.parlament.gv.at'
const HEADERS = { 'User-Agent': USER_AGENT }
const ROMAN: [number, string][] = [[50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]
export const CURRENT_GP = 'XXVIII'

export function toRoman(n: number): string {
  let out = ''
  for (const [v, s] of ROMAN) {
    while (n >= v) {
      out += s
      n -= v
    }
  }
  return out
}

export function fromRoman(s: string): number {
  const vals: Record<string, number> = { I: 1, V: 5, X: 10, L: 50 }
  s = s.toUpperCase()
  let total = 0
  for (let i = 0; i < s.length; i++) {
    const v = vals[s[i]] ?? 0
    total += i + 1 < s.length && (vals[s[i + 1]] ?? 0) > v ? -v : v
  }
  return total
}

export function normGp(gp: string | null | undefined): string | null {
  if (!gp) return null
  gp = rstrip(strip(gp), '.').toUpperCase()
  if (/^\d+$/.test(gp)) return toRoman(parseInt(gp, 10))
  return /^[IVXL]+$/.test(gp) ? gp : null
}

export function previousGps(gp = CURRENT_GP, n = 3): string[] {
  const k = fromRoman(gp)
  const out: string[] = []
  for (let i = 0; i < n; i++) if (k - i > 0) out.push(toRoman(k - i))
  return out
}

export function docKey(gp: string, nr: string | number): string {
  return `parl:${gp}:I:${nr}`
}

export function hitFor(gp: string, nr: string | number, title: string, date: string | null = null, status: string = ''): Hit {
  const key = docKey(gp, nr)
  return H(key, 'regv', title,
    `RV ${nr} d.B. ${gp}. GP` + (date ? ` · ${date}` : '') + (status && !/^\d+$/.test(String(status)) ? ` · ${status}` : ''),
    { web_url: `${BASE}/gegenstand/${gp}/I/${nr}`, gesetzesnummer: key, abbr: `RV ${nr}/${gp}`, date, meta: { gp, nr: String(nr) } })
}

export interface RvRow {
  gp: string
  nr: string
  title: string
  date: string
  status: string
}

export async function rvList(http: Http, gp: string): Promise<RvRow[]> {
  const r = await http.post(`${BASE}/Filter/api/filter/data/101`, {
    params: { js: 'eval', showAll: 'true' },
    json: { GP_CODE: [gp], VHG: ['RV'], DOKTYP: ['RV'] },
    headers: HEADERS,
    timeout: 40
  })
  r.raiseForStatus()
  const d = r.json()
  const cols: unknown[] = d.header || []
  const names = cols.map((c) => (c && typeof c === 'object' ? (c as { label?: string }).label : c)) as string[]
  const out: RvRow[] = []
  for (const row of (d.rows || []) as unknown[][]) {
    const rec: Record<string, unknown> = {}
    names.forEach((n, i) => {
      if (i < row.length) rec[n] = row[i]
    })
    out.push({
      gp: (rec.GP_CODE as string) || gp, nr: String(rec.INR || ''), title: (rec.Betreff as string) || '',
      date: (rec.Datum as string) || '', status: (rec['Abstimmung 3. Lesung'] as string) || ''
    })
  }
  return out
}


export async function gegenstand(http: Http, gp: string, nr: string | number): Promise<any | null> {
  const r = await http.get(`${BASE}/gegenstand/${gp}/I/${nr}`, { params: { json: 'true' }, headers: HEADERS, timeout: 30 })
  if (r.status === 404) return null
  r.raiseForStatus()
  try {
    return r.json().content ?? null
  } catch {
    return null
  }
}

/** [[title, html_url]] in parliamentary order, HTML only. */

export function documents(content: any): [string, string][] {
  const out: [string, string][] = []
  for (const g of content.documents || []) {
    const html = (g.documents || []).find((d: { type?: string }) => d.type === 'HTML')?.link
    if (html) out.push([g.title || 'Dokument', BASE + html])
  }
  return out
}

export async function fetchHtml(http: Http, url: string): Promise<string> {
  const r = await http.get(url, { headers: HEADERS, timeout: 40 })
  r.raiseForStatus()
  return r.text
}

// ---------------------------------------------------------------------- affected laws / overview
const TAGS = /<[^>]+>/g
const ART = '(?:das|die|der|den|ein|eine|einen)'
const SPLIT = py(`,\\s+(?=${ART}\\s)|\\s+(?:und|sowie)\\s+(?=${ART}\\s)`)
const TAIL = py('\\s+(?:geändert|erlassen|aufgehoben|novelliert)(?:\\s+(?:wird|werden))?\\s*$')
const ACTION = py('\\b(geändert|erlassen|aufgehoben)\\b')

export function stripHtml(s: string | null | undefined): string {
  s = (s || '').replace(/<br\s*\/?>/gi, '\n')
  return strip(s.replace(TAGS, '').replace(/[ \t]+/g, ' ').replace(/\u00a0/g, ' '))
}

/** 'Bundesgesetz, mit dem das ABGB und das KSchG geändert werden (…)' -> [['ABGB', 'geändert'], …]. */
export function affectedLaws(description: string | null | undefined): [string, string][] {
  const d = strip((description || '').replace(/\u00a0/g, ' '))
  const m = search(py('\\bmit\\s+de[mr]\\s+(.+)$', 's'), d)
  if (!m) return []
  let body = strip(m[1])
  if (body.endsWith(')')) body = sub(py('\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*$'), '', body)
  const out: [string, string][] = []
  const pieces = split(py('\\s+(erlassen|geändert|aufgehoben)(?:\\s+(?:wird|werden))?\\s*,?\\s+(?:sowie|und)\\s+(?=' + ART + '\\s)'), body)
  const chunks: [string, string][] = []
  for (let i = 0; i < pieces.length; i += 2) {
    const text = pieces[i]
    let action: string
    if (i + 1 < pieces.length) action = pieces[i + 1]
    else {
      const acts = findall(ACTION, text)
      action = acts.length ? acts[acts.length - 1] : 'geändert'
    }
    chunks.push([text, action])
  }
  for (const [chunk0, action] of chunks) {
    const chunk = sub(TAIL, '', rstrip(strip(chunk0), ',;.'))
    for (let item of split(SPLIT, chunk)) {
      item = rstrip(strip(item), ',;.')
      item = sub(py(`^${ART}\\s+`), '', item)
      item = sub(TAIL, '', item)
      if (match(py('^Bundes(?:verfassungs)?gesetz\\b'), item) && item.includes('(')) {
        const inner = findall(/\(([^()]+)\)/g, item)
        if (inner.length) {
          let name = inner[inner.length - 1]
          if (name.includes(' – ') || name.includes(' - ')) {
            const parts = split(py('\\s[–-]\\s'), name)
            name = parts[parts.length - 1]
          }
          out.push([strip(name), action])
          continue
        }
      }
      if (item && [...item].length < 120) out.push([item, action])
    }
  }
  const seen = new Set<string>()
  const uniq: [string, string][] = []
  for (const [name, action] of out) {
    if (!seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase())
      uniq.push([name, action])
    }
  }
  return uniq
}

/** ['bgbl i 150/2021', …] – where the RV was promulgated (if already in force). */

export function bgblRefs(content: any): string[] {
  const out: string[] = []
  for (const b of (content.status || {}).bgbllinks || []) {
    const m = /Bundesgesetzblatt\s+(I{1,3})\s+Nr\.\s*(\d+)\/(\d{4})/.exec(b.title || '')
    if (m) out.push(`bgbl ${m[1].toLowerCase()} ${m[2]}/${m[3]}`)
  }
  return out
}

/** A synthetic first 'document' of an RV session: title, Schwerpunkte, status, procedure. */

export function overviewBlocks(content: any): Block[] {
  const b: Block[] = [B('h1', content.title || 'Regierungsvorlage')]
  const z = content.zitation || ''
  const gp = content.gp_code || ''
  const meta = [strip(`${z} ${gp}. GP`), content.type || '']
  const e = (content.einlangen || '').slice(0, 10)
  if (e) meta.push(`eingelangt ${e.slice(8, 10)}.${e.slice(5, 7)}.${e.slice(0, 4)}`)
  const names = (content.names || []).map((n: { ltext?: string; name?: string }) => n.ltext || n.name).filter(Boolean)
  if (names.length) meta.push(names[0])
  b.push(B('meta', meta.filter(Boolean).join(' · ')))
  if (content.description) b.push(B('abs', content.description))
  const si = content.shortinfo || {}
  const teil = ['teil1', 'teil2', 'teil3'].map((k) => si[k] || '').join('')
  if (teil) {
    b.push(B('h2', stripHtml(si.titel) || 'Schwerpunkte'))
    b.push(...htmlBlocks(teil))
  }
  const laws = affectedLaws(content.description)
  if (laws.length) {
    b.push(B('h2', 'Betroffene Gesetze'))
    for (const [name, action] of laws) b.push(B('li', `• ${name} (${action})`, 1))
    b.push(B('note', 'r: zu einem betroffenen Gesetz / zum BGBl springen'))
  }
  const st = content.status || {}
  if (st.description) {
    b.push(B('h2', 'Stand'))
    for (const line of stripHtml(st.description).split('\n')) if (strip(line)) b.push(B('abs', strip(line)))
    for (const ref of bgblRefs(content)) b.push(B('li', '• ' + ref.replace('bgbl', 'BGBl.').replace(' i ', ' I Nr. ').replace(' ii ', ' II Nr. '), 1))
  }
  const stages: [string, string][] = []
  for (const p of content.phase || []) for (const s of p.stages || []) stages.push([s.date || '', stripHtml(s.text)])
  if (stages.length) {
    b.push(B('h2', 'Verfahren'))
    for (const [date, text] of stages) b.push(B('li', `${date}  ${text}`, 1))
  }
  const docs = (content.documents || []).map((g: { title?: string }) => g.title).filter(Boolean)
  if (docs.length) {
    b.push(B('h2', 'Dokumente'))
    b.push(B('abs', docs.join(' · ') + '   (n: nächstes Dokument)'))
  }
  return b
}
