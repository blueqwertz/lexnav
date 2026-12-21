// Outline (Gliederung) of a single document: its headings and – in judgments of any court – its
// Randnummern. The core keeps every block as it comes from the source, so the Randnummern are
// recognised here by their shape: OGH "[12] …", VwGH/VfGH "12 …" (a tab in the RIS XML),
// EuGH "12  …", Findok "Rz 12". Only numbers that count up 1, 2, 3 … are taken, which keeps out
// amounts and dates at the start of a paragraph.

import { truncate } from './text'

export interface OutlineEntry {
  label: string
  block: number
  /** h: heading; rn: Randnummer */
  kind: 'h' | 'rn'
  depth: number
  /** Randnummer as written ("12") */
  num?: string
}

const RN_BRACKET = /^\[(\d{1,4})\]\s*/
// "12 Text", "12  Text", "1 1.1. Mit …" – not "20 000 t" (a number group) nor "12. …" / "12) …"
const RN_PLAIN = /^(\d{1,4})(?:\s{2,}|\s(?!\d+\s|[.)]))/
const RZ = /^Rz\s*(\d{1,4})\b/
// "I. Antrag", "II. Rechtslage", "IV. Erwägungen" – a short line without a full stop at the end
const ROMAN = /^[IVX]{1,5}\.\s+[A-ZÄÖÜ„"]/
const MIN_RN = 3

function rnOf(style: string, text: string): { num: string; rest: string } | null {
  if (style === 'rz') {
    const m = RZ.exec(text)
    return m ? { num: m[1], rest: '' } : null
  }
  if (style !== 'abs' && style !== 'li') return null
  const m = RN_BRACKET.exec(text) ?? RN_PLAIN.exec(text)
  return m ? { num: m[1], rest: text.slice(m[0].length) } : null
}

function oneLine(text: string, max: number): string {
  return truncate(text.replace(/\s+/g, ' ').trim(), max)
}

export function documentOutline(blocks: readonly { style: string; text: string; indent?: number }[]): OutlineEntry[] {
  const out: OutlineEntry[] = []
  const rns: OutlineEntry[] = []
  let next = 1
  blocks.forEach((b, i) => {
    if (b.style === 'h1' || b.style === 'h2') {
      out.push({ label: oneLine(b.text, 80), block: i, kind: 'h', depth: 0 })
      return
    }
    if (b.style === 'abs' && !b.indent && b.text.length <= 70 && ROMAN.test(b.text) && !/[.;]$/.test(b.text.trim())) {
      out.push({ label: oneLine(b.text, 80), block: i, kind: 'h', depth: 1 })
      return
    }
    const rn = rnOf(b.style, b.text)
    if (rn && Number(rn.num) === next) {
      next++
      const e: OutlineEntry = { label: oneLine(rn.rest, 90), block: i, kind: 'rn', depth: 0, num: rn.num }
      out.push(e)
      rns.push(e)
    }
  })
  if (rns.length < MIN_RN) return out.filter((e) => e.kind === 'h')
  // a Randnummer sits one level below the heading before it
  let depth = 0
  for (const e of out) {
    if (e.kind === 'h') depth = e.depth + 1
    else e.depth = depth
  }
  return out
}

export function hasRandnummern(outline: readonly OutlineEntry[]): boolean {
  return outline.some((e) => e.kind === 'rn')
}

/** The entries the TOC shows: with Randnummern, or only the headings. */
export function visibleOutline(outline: readonly OutlineEntry[], withRn: boolean): OutlineEntry[] {
  return withRn ? [...outline] : outline.filter((e) => e.kind === 'h')
}

const RN_KEY = 'lexnav.toc.randnummern'

/** Whether the TOC of a judgment lists its Randnummern (default: yes). */
export function loadTocRn(): boolean {
  try {
    return localStorage.getItem(RN_KEY) !== '0'
  } catch {
    return true
  }
}

export function saveTocRn(on: boolean): void {
  try {
    localStorage.setItem(RN_KEY, on ? '1' : '0')
  } catch {
    /* storage unavailable: keep the choice for this session only */
  }
}
