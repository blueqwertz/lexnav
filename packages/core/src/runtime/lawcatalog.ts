// Offline catalogue of laws for the AI fallback (port of ris_core/lawcatalog.py): abbreviation,
// title, area, topic keywords. lawcatalog.json is the Python CATALOG as data (Austrian laws,
// EU treaties and short titles, BMF-Richtlinien) – regenerate it from lawcatalog.py if that
// list changes: apps/desktop/scripts/gen-lawcatalog.py.

import data from './lawcatalog.json' with { type: 'json' }
import { sortedBy } from './pyre.ts'

export interface LawInfo {
  key: string
  title: string
  area: string
  keywords: string
  source: string
}

export function lawInfo(key: string, title: string, area: string, keywords = '', source = 'ris'): LawInfo {
  return { key, title, area, keywords, source }
}

export function description(x: LawInfo): Record<string, string> {
  const d: Record<string, string> = { titel: x.title, rechtsgebiet: x.area }
  if (x.keywords) d.themen = x.keywords
  if (x.source !== 'ris') d.quelle = ({ eu: 'EU-Recht (EUR-Lex)', findok: 'BMF-Richtlinie (Findok)' } as Record<string, string>)[x.source]
  return d
}

export const CATALOG: LawInfo[] = (data as [string, string, string, string, string][]).map(([k, t, a, kw, s]) => lawInfo(k, t, a, kw, s))
export const BY_KEY = new Map(CATALOG.map((x) => [x.key, x]))

export function fold(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('ß', 'ss')
}

export function tokens(s: string): string[] {
  return (fold(s).match(/[a-z0-9]+/g) ?? []).filter((t) => t.length >= 2)
}

function stem(t: string): string {
  return t.length > 6 ? t.slice(0, 6) : t
}

export function score(info: LawInfo, words: string[]): number {
  if (!words.length) return 0
  const key = fold(info.key).replaceAll(' ', '')
  const title = tokens(info.title)
  const kw = tokens(info.keywords)
  const stems = new Set([...title, ...kw].map(stem))
  const all = [...title, ...kw]
  let s = 0
  for (const w of words) {
    if (w === key || w === key.replaceAll('-', '')) s += 5
    else if (kw.includes(w) || title.includes(w)) s += 2
    else if (w.length >= 5 && stems.has(stem(w))) s += 1.5
    else if (w.length >= 6 && all.some((t) => t.length >= 6 && (t.includes(w) || w.includes(t)))) s += 1
  }
  return s
}

/** Best matching laws for the input; context laws always included; common laws fill up. */
export function candidates(text: string, extra: LawInfo[] = [], contextKeys: string[] = [], limit = 60, minDefault = 30): LawInfo[] {
  const pool = [...CATALOG, ...extra.filter((x) => !BY_KEY.has(x.key))]
  const words = tokens(text)
  const ranked = sortedBy(pool.map((x, i) => [score(x, words), i, x] as const), (t) => [-t[0], t[1]])
  const out: LawInfo[] = []
  const keys = new Set<string>()
  const add = (x: LawInfo) => {
    if (!keys.has(x.key) && out.length < 255) {
      keys.add(x.key)
      out.push(x)
    }
  }
  for (const k of contextKeys) {
    const x = pool.find((p) => p.key.toLowerCase() === k.toLowerCase())
    add(x ?? lawInfo(k, k, 'kontext'))
  }
  for (const [sc, , x] of ranked) {
    if (sc <= 0 || out.length >= limit) break
    add(x)
  }
  if (out.length < minDefault) {
    for (const x of pool) {
      if (out.length >= minDefault) break
      add(x)
    }
  }
  return out
}
