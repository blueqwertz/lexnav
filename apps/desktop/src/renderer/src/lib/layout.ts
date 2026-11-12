import type { CSSProperties } from 'react'
// Small layout helpers of the reader (kept out of component files for React Fast Refresh).

/** The text column sits on the left; only when the free space next to it gets large (more than
 * ~32rem) does it move right, until it is centred – like a page in a wide window. */
export function columnStyle(widthCh: number): CSSProperties {
  const free = `(100% - ${widthCh}ch)`
  return { maxWidth: `${widthCh}ch`, marginLeft: `max(0px, min(calc(${free} / 2), calc(${free} - 32rem)))` }
}

export function tocHeading(section: string, heading?: string | null): string {
  const norm = (x: string) => x.replace(/[\s.]+/g, '').toLowerCase()
  const h = (heading ?? '').trim()
  return !h || norm(h) === norm(section) ? '' : h
}


const SEP = ' │ '

/** A table row 'a │ b │ c' → cells and the separators between them (kept in the DOM, hidden,
 * so the element's text stays exactly block.text). */
export function tableCells(text: string): { start: number; end: number; sep: boolean }[] | null {
  if (!text.includes(SEP)) return null
  const out: { start: number; end: number; sep: boolean }[] = []
  let at = 0
  for (let i = text.indexOf(SEP); i >= 0; i = text.indexOf(SEP, at)) {
    out.push({ start: at, end: i, sep: false }, { start: i, end: i + SEP.length, sep: true })
    at = i + SEP.length
  }
  out.push({ start: at, end: text.length, sep: false })
  return out
}

/** The parts of the segments that fall into [start, end). */
export function cutSegments<T extends { text: string; start: number }>(segs: T[], start: number, end: number): { seg: T; text: string }[] {
  const out: { seg: T; text: string }[] = []
  for (const s of segs) {
    const a = Math.max(start, s.start)
    const b = Math.min(end, s.start + s.text.length)
    if (a < b) out.push({ seg: s, text: s.text.slice(a - s.start, b - s.start) })
  }
  return out
}
