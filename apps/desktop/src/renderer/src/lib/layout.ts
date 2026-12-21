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

const NUMERIC = /^[\d\s.,:;%‰€$£+\-–−()/*×x]*\d[\d\s.,:;%‰€$£+\-–−()/*×x]*$/

/** A cell that holds only a number or an amount (right-aligned with tabular figures). */
export function numericCell(text: string): boolean {
  return text.length <= 24 && NUMERIC.test(text.trim())
}

export interface TableLayout {
  /** grid-template-columns, shared by the rows of one table */
  cols: string
  /** column headings ("Spalte 1" …) shown above each cell when a narrow reader stacks the cells */
  heads?: readonly string[]
}

const columnCache = new WeakMap<object, (TableLayout | undefined)[]>()

/** The first row whose cells after the first are all short and filled: the column headings. */
function headRow(rows: string[][]): string[] | undefined {
  const row = rows.slice(0, 4).find((r) => r.length > 1 && r.slice(1).every((c) => c.trim() && c.length <= 40 && !c.includes('\n')))
  return row?.map((c) => c.trim())
}

/** grid-template-columns of every table row of a document (undefined for other blocks): the rows
 * of one table (consecutive 'table' blocks) share one template, so their columns line up. A
 * short column (numbers, "Z 1") gets a fixed width, longer ones share the rest by their length. */
export function tableColumns(blocks: readonly { style: string; text: string }[]): (TableLayout | undefined)[] {
  const hit = columnCache.get(blocks)
  if (hit) return hit
  const out: (TableLayout | undefined)[] = new Array(blocks.length)
  let i = 0
  while (i < blocks.length) {
    if (blocks[i].style !== 'table' || !blocks[i].text.includes(SEP)) {
      i++
      continue
    }
    let j = i
    const lens: number[][] = []
    const rows: string[][] = []
    while (j < blocks.length && blocks[j].style === 'table' && blocks[j].text.includes(SEP)) {
      rows.push(blocks[j].text.split(SEP))
      rows[rows.length - 1].forEach((cell, c) => {
        const longest = Math.max(0, ...cell.split('\n').map((l) => l.trim().length))
        lens[c] ??= []
        if (longest) lens[c].push(longest)
      })
      j++
    }
    // the 90th percentile: a rare long note in the "Z 1" column does not widen it
    const width = Array.from(lens, (l = []) => {
      const sorted = [...l].sort((a, b) => a - b)
      return sorted.length ? sorted[Math.ceil(sorted.length * 0.9) - 1] : 0
    })
    const tpl = width.map((w) => (w <= 12 ? `${Math.max(2, w) + 1}ch` : `minmax(0, ${Math.min(w, 60)}fr)`)).join(' ')
    const layout: TableLayout = { cols: tpl, heads: headRow(rows) }
    for (let k = i; k < j; k++) out[k] = layout
    i = j
  }
  columnCache.set(blocks, out)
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
