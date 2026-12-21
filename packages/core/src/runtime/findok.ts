// Findok (BMF, https://findok.bmf.gv.at) – the public JSON/SSE API behind the web app
// (port of ris_core/findok.py).

import { H, type Hit } from './models.ts'
import { type Http, HTTPStatusError } from './net.ts'
import { USER_AGENT } from './useragent.ts'
import { strip, today, clockMs } from './pyre.ts'

export const BASE = 'https://findok.bmf.gv.at/findok'
export const WEB = 'https://findok.bmf.gv.at/findok/volltext'
const HEADERS = { 'User-Agent': USER_AGENT, Accept: 'application/json' }
const TAG = /<[^>]+>/g

export function stripTags(s: string | null | undefined): string {
  return strip((s || '').replace(TAG, '').replace(/\s+/gu, ' ').replaceAll('\u00a0', ' '))
}

export function cleanTitle(t: string | null | undefined): string | null | undefined {
  if (!t) return t
  t = t.replaceAll('\u00a0', ' ')
  return strip(t.replace(/\s*(?:,|-|–)\s*Inhaltsverzeichnis\s*$/u, ''))
}

export interface TocItem {
  segment_id: string
  label: string
  depth: number
  rz: string
}

export function rzRange(s: string | null | undefined): [number, number] | null {
  const nums = ((s || '').match(/\d+/g) ?? []).map((n) => parseInt(n, 10))
  if (!nums.length) return null
  return [Math.min(...nums), Math.max(...nums)]
}

export type Ids = Record<string, string | null | undefined>


function hit(r: any, register: string): Hit {
  const title = stripTags(r.title)
  const ids: Ids = {}
  for (const k of ['dokumentId', 'segmentId', 'konsehId', 'indexName', 'recordId']) ids[k] = r[k] ?? null
  return H(r.segmentId || r.dokumentId || '', 'findok', title, stripTags(r.dokumenttyp) + (r.gueltigAbString ? ` · ${r.gueltigAbString}` : ''), {
    web_url: webUrl(ids), court_app: register === 'BFG' ? 'Bfg' : 'Findok',
    meta: { findok: ids, register, snippet: stripTags(r.snippet) }
  })
}

export function webUrl(ids: Ids): string {
  const q = Object.entries(ids).filter(([k, v]) => v && k !== 'recordId').map(([k, v]) => `${k}=${v}`).join('&')
  return `${WEB}?${q}`
}

/** Returns {register: [total, hits]}. */
export async function search(http: Http, o: { text?: string | null; titel?: string | null; gz?: string | null; typen?: string[]; size?: number }): Promise<Record<string, [number, Hit[]]>> {
  const d = new Date(clockMs())
  const params: Record<string, string | number> = {
    page: 1, size: o.size ?? 20, inklVerweise: 'true', inklUfs: 'false', nurAmtlVeroeff: 'false', inklThesaurus: 'true',
    typen: (o.typen ?? ['BMF', 'BFG']).join(','), rv: '1997', 'gueltigkeitRequest.datum': today(d),
    'gueltigkeitRequest.jahr': d.getFullYear(), 'gueltigkeitRequest.gueltigkeit': 'GUELTIG_AM', 'sort.value': 1
  }
  if (o.text) params.suchbegriff = o.text
  if (o.titel) params.titel = o.titel
  if (o.gz) params.gz = o.gz
  const out: Record<string, [number, Hit[]]> = {}
  const { response: r, abort } = await http.stream(`${BASE}/api/dokumente`, { params, timeout: 30, headers: { ...HEADERS, Accept: 'text/event-stream' } })
  try {
    if (r.status === 404) return out
    if (r.status >= 400) throw new HTTPStatusError(`Client error '${r.status}' for url '${r.url}'`, r.status)
    let expected: number | null = null
    const reader = r.body!.getReader()
    const dec = new TextDecoder()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (value) buf += dec.decode(value, { stream: true })
      let nl: number
      let stop = false
      while ((nl = buf.search(/\r?\n/)) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + (buf[nl] === '\r' ? 2 : 1))
        if (!line.startsWith('data:')) continue
        const ev = JSON.parse(line.slice(5))
        if (expected === null) expected = (ev.tabStruct || []).reduce((n: number, t: { registerNamen?: unknown[] }) => n + (t.registerNamen || []).length, 0)
        const reg = ev.registerName || '?'
        const pr = ev.pageResults || {}
        out[reg] = [parseInt(pr.totalSize || 0, 10) || 0, (pr.searchResults || []).map((x: unknown) => hit(x, reg))]
        if (expected && Object.keys(out).length >= expected) {
          stop = true
          break
        }
      }
      if (stop || done) break
    }
  } finally {
    abort()
  }
  return out
}


async function get(http: Http, path: string, params: Record<string, string>): Promise<any | null> {
  const r = await http.get(`${BASE}/api/${path}`, { params, headers: HEADERS, timeout: 30 })
  if ([204, 404, 500].includes(r.status) || !r.body) return null
  r.raiseForStatus()
  try {
    return r.json()
  } catch {
    return null
  }
}


export async function volltext(http: Http, ids: Ids): Promise<any | null> {
  const params: Record<string, string> = {}
  for (const [k, v] of Object.entries(ids)) if (v && ['dokumentId', 'konsehId', 'segmentId', 'indexName', 'recordId'].includes(k)) params[k] = v
  return get(http, 'volltext', params)
}


export async function byAbkz(http: Http, abkz: string): Promise<any | null> {
  const d = await get(http, 'volltext/abkz', { abkz })
  return d && d.konsehId ? d : null
}


/** Abbreviations of every Richtlinie Findok lists, e.g. 'EStR 2000', 'GMSR', 'AH-2062'. */
export async function richtlinien(http: Http): Promise<string[]> {
  const data = await get(http, 'richtlinien/materieGruppe', {})
  const out: string[] = []
  for (const group of Array.isArray(data) ? data : []) {
    const konsehs = group && typeof group === 'object' && !Array.isArray(group) ? group.konsehs : null
    for (const k of Array.isArray(konsehs) ? konsehs : []) {
      if (!k || typeof k !== 'object' || Array.isArray(k)) continue
      const abk = stripTags(k.abkuerzung || String(k.titel ?? '').split(',')[0])
      if (abk && !out.includes(abk)) out.push(abk)
    }
  }
  return out
}


/** 'EStR' -> 'EStR 2000': exact abbreviation first, then the one whose name without the year
 *  matches; with several editions the most recent one. */
export function matchRichtlinie(name: string, abbrs: string[]): string | null {
  const want = (name || '').replace(/\s+/g, ' ').trim().toLowerCase()
  if (!want) return null
  for (const a of abbrs) if (a.toLowerCase() === want) return a
  const found = abbrs.filter(a => a.replace(/\s+(?:19|20)\d{2}$/, '').toLowerCase() === want)
  if (!found.length) return null
  const year = (a: string) => (/^\d{4}$/.test(a.slice(-4)) ? a.slice(-4) : '')
  return found.reduce((best, a) => (year(a) > year(best) ? a : best))
}


export async function byGz(http: Http, gz: string): Promise<any | null> {
  const d = await get(http, 'volltext/gz', { gz })
  return d && d.dokumentId ? d : null
}

/** Flatten the Richtlinie outline; one item per heading (several may share a segment). */

export function toc(d: any): TocItem[] {
  const out: TocItem[] = []

  const walk = (list: any[], depth: number): void => {
    for (const u of list || []) {
      if (!u.deleted) out.push({ segment_id: u.segmentId || '', label: stripTags(u.linkText), depth, rz: strip(u.randzahlen || '') })
      walk(u.childrenUeberschrifte, depth + 1)
    }
  }
  walk((d.inhaltsdokumentData || {}).ueberschriften, 0)
  return out.filter((t) => t.segment_id)
}

export function findRz(list: TocItem[], rz: number): TocItem | null {
  let best: TocItem | null = null
  for (const t of list) {
    const r = rzRange(t.rz)
    if (r && r[0] <= rz && rz <= r[1]) {
      if (best === null || t.depth >= best.depth) best = t
    }
  }
  if (best === null) {
    let top: [number, TocItem] | null = null
    for (const t of list) {
      const r = rzRange(t.rz)
      if (r && r[0] <= rz && (top === null || r[0] > top[0])) top = [r[0], t]
    }
    if (top) best = top[1]
  }
  return best
}
