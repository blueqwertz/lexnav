// Text rendering of one block: which runs of the text are bold (leading „§ 879.“/„(1)“, „(2)“
// inside the text), highlighted (markers 1–4), changed (diff: removed / added), the current
// search hit. Same rules as the TUI reader (apps/tui/internal/ui/reader.go lineText). Offsets
// are UTF-16 code units (JS string indices), as the bridge sends them for units=utf16.

export interface Range {
  start: number
  end: number
}

export interface Marks {
  highlights?: { id: number; start: number; end: number; color: number }[]
  diff?: { start: number; end: number; op: '+' | '-' }[]
  temp?: Range | null
}

export interface Segment {
  text: string
  start: number
  bold?: boolean
  hl?: number // marker colour 1–4
  hlIds?: number[]
  del?: boolean
  add?: boolean
  hit?: boolean
}

export const RE_LEAD = /^(§\s*\d+[a-z]*\.|Artikel\s+[\dIVXL]+[a-z]*\.|Art\.\s*\d+[a-z]*\.)|^\(\d+[a-z]?\)/i
const RE_ABS = /\s\(\d+[a-z]?\)\s/g

/** Bold ranges: the leading designation of a paragraph/list item, „(2)“ inside the text. */
export function boldRanges(text: string, style: string): Range[] {
  const out: Range[] = []
  if (style === 'abs' || style === 'li') {
    const m = RE_LEAD.exec(text)
    if (m && m[0].length > 0) out.push({ start: 0, end: m[0].length })
  }
  RE_ABS.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = RE_ABS.exec(text))) {
    out.push({ start: m.index + 1, end: m.index + m[0].length - 1 })
    RE_ABS.lastIndex = m.index + m[0].length - 1 // „ (1) (2) “ – the space is shared
  }
  return out
}

/** Split `text` into runs with uniform styling. */
export function segments(text: string, style: string, marks: Marks = {}): Segment[] {
  const n = text.length
  const clamp = (r: Range) => ({ start: Math.max(0, Math.min(n, r.start)), end: Math.max(0, Math.min(n, r.end)) })
  const bold = boldRanges(text, style)
  const hls = (marks.highlights ?? []).map((h) => ({ ...h, ...clamp(h) })).filter((h) => h.start < h.end)
  const diff = (marks.diff ?? []).map((d) => ({ ...d, ...clamp(d) })).filter((d) => d.start < d.end)
  const temp = marks.temp ? clamp(marks.temp) : null
  const cuts = new Set<number>([0, n])
  for (const r of [...bold, ...hls, ...diff, ...(temp && temp.start < temp.end ? [temp] : [])]) {
    cuts.add(r.start)
    cuts.add(r.end)
  }
  const points = [...cuts].sort((a, b) => a - b)
  const out: Segment[] = []
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]
    const b = points[i + 1]
    if (a >= b) continue
    const inR = (r: Range) => r.start <= a && b <= r.end
    const seg: Segment = { text: text.slice(a, b), start: a }
    if (bold.some(inR)) seg.bold = true
    const hs = hls.filter(inR)
    if (hs.length) {
      seg.hl = hs[hs.length - 1].color
      seg.hlIds = hs.map((h) => h.id)
    }
    for (const d of diff) {
      if (inR(d)) {
        if (d.op === '-') seg.del = true
        else seg.add = true
      }
    }
    if (temp && inR(temp)) seg.hit = true
    const prev = out[out.length - 1]
    if (prev && sameLook(prev, seg)) prev.text += seg.text
    else out.push(seg)
  }
  if (out.length === 0) out.push({ text: '', start: 0 })
  return out
}

function sameLook(a: Segment, b: Segment): boolean {
  return (
    !!a.bold === !!b.bold &&
    a.hl === b.hl &&
    (a.hlIds ?? []).join() === (b.hlIds ?? []).join() &&
    !!a.del === !!b.del &&
    !!a.add === !!b.add &&
    !!a.hit === !!b.hit
  )
}

/** CSS classes of a block style (typography of the reader). */
export function blockClass(style: string): string {
  switch (style) {
    case 'h1':
      return 'blk-h1'
    case 'h2':
      return 'blk-h2'
    case 'ptitle':
      return 'blk-ptitle'
    case 'h3':
    case 'h4':
      return 'blk-h3'
    case 'meta':
      return 'blk-meta'
    case 'small':
      return 'blk-small'
    case 'table':
      return 'blk-table'
    case 'partsep':
      return 'blk-meta'
    case 'quote':
      return 'blk-quote'
    case 'rz':
      return 'blk-rz'
    case 'note':
      return 'blk-note'
    case 'li':
      return 'blk-li'
    case 'gap':
      return 'blk-gap'
    default:
      return 'blk-abs'
  }
}

/** Inline indentation: list items hang (symbol outdented), `indent` levels add 2ch each. */
export function blockIndent(text: string, style: string, indent: number): { paddingLeft?: string; textIndent?: string } {
  if (style === 'li') {
    const lvl = Math.max(1, indent)
    const sym = Math.min((text.split(' ', 1)[0] ?? '').length + 1, 6)
    const first = 2 * (lvl - 1) + 1
    return { paddingLeft: `${first + sym}ch`, textIndent: `-${sym}ch` }
  }
  if (indent > 0) return { paddingLeft: `${2 * indent}ch` }
  return {}
}

export const HEADING_STYLES = new Set(['h1', 'h2', 'h3', 'ptitle'])
