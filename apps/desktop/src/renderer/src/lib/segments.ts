// Text rendering of one block: which runs of the text are bold (leading „§ 879.“), highlighted (markers 1–4), changed (diff: removed / added), the current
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

export const RE_LEAD = /^(§\s*\d+[a-z]*\.|Artikel\s+[\dIVXL]+[a-z]*\.|Art\.\s*\d+[a-z]*\.)/i

/** Bold ranges: only the leading designation of a paragraph/list item („§ 124.“, „Art. 7.“) –
 * Absatznummern „(1)“ stay regular, as in the KODEX. */
export function boldRanges(text: string, style: string): Range[] {
  if (style !== 'abs' && style !== 'li') return []
  const m = RE_LEAD.exec(text)
  return m && m[0].length > 0 ? [{ start: 0, end: m[0].length }] : []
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

/** Indent step per level, in em (scales with the reader font, unlike ch in a proportional font). */
const LEVEL_EM = 1.8
/** First-line indent of an Absatz (.blk-abs) – list symbols line up with it. */
const ABS_EM = 1.2

/** Length of a list item's symbol including the space after it ("1. ", "a) ", "– "), else 0. */
export function listSymbol(text: string, style: string): number {
  if (style !== 'li') return 0
  const sym = text.split(' ', 1)[0] ?? ''
  if (!sym || sym.length > 8 || sym.length === text.length) return 0
  return sym.length + 1
}

/** Width of the symbol column of a list item, in em: room for "1." / "a)", wider for "10." … */
export function symbolWidth(symLen: number): number {
  return Math.max(1.5, 0.5 * (symLen - 1) + 0.4)
}

/** Inline indentation: a list item hangs – the symbol sits in its own column (rendered by
 * BlockText as an inline-block of symbolWidth), wrapped lines align with the text after it;
 * `indent` levels add LEVEL_EM each. */
export function blockIndent(text: string, style: string, indent: number): { paddingLeft?: string } {
  const sym = listSymbol(text, style)
  if (style === 'li') {
    const lvl = Math.max(1, indent)
    const base = ABS_EM + LEVEL_EM * (lvl - 1)
    return { paddingLeft: `${round(base + (sym ? symbolWidth(sym) : 0))}em` }
  }
  if (indent > 0) return { paddingLeft: `${round(LEVEL_EM * indent)}em` }
  return {}
}

const round = (x: number) => Math.round(x * 100) / 100

export const HEADING_STYLES = new Set(['h1', 'h2', 'h3', 'ptitle'])
