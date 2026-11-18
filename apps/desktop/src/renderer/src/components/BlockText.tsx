import { memo } from 'react'
import { blockClass, blockIndent, segments } from '@/lib/segments'
import { cn } from '@/lib/utils'
import type { Block, DiffMark, Highlight } from '@shared/types'

interface Props {
  block: Block
  doc: string
  index: number
  /** all highlights / diff marks of the document (filtered here – stable props for memo) */
  hl?: Highlight[]
  dm?: DiffMark[]
  hitStart?: number
  hitEnd?: number
  side?: 'old'
  cursor?: boolean
  first?: boolean
}

/** One block of the reader. Its text content is exactly block.text (no extra characters), so
 * DOM selection offsets are block offsets (UTF-16, as the bridge counts them). */
export const BlockText = memo(function BlockText({ block, doc, index, hl, dm, hitStart = -1, hitEnd = -1, side, cursor, first }: Props) {
  const segs = segments(block.text, block.style, {
    highlights: hl?.filter((h) => h.block === index),
    diff: dm?.filter((m) => m.block === index),
    temp: hitStart >= 0 ? { start: hitStart, end: hitEnd } : null
  })
  const cls = (x: (typeof segs)[number]) =>
    cn(x.bold && 'font-semibold', x.hl && `hl hl-${x.hl}`, x.del && 'diff-del', x.add && 'diff-add', x.hit && 'find-hit') || undefined
  const span = (x: (typeof segs)[number], key: string | number, text = x.text) => (
    <span key={key} className={cls(x)} data-hl={x.hlIds?.join(',')} data-hit={x.hit ? '1' : undefined}>
      {text}
    </span>
  )
  const cells = block.style === 'table' && !block.text.includes('\n') ? tableCells(block.text) : null
  return (
    <div
      className={cn('blk', blockClass(block.style), cells && 'blk-row', cursor && 'blk-cursor', first && 'blk-first')}
      style={blockIndent(block.text, block.style, block.indent)}
      data-doc={doc}
      data-block={index}
      data-side={side}
    >
      {cells
        ? cells.map((c, ci) => (
            <span key={ci} className={c.sep ? 'tbl-sep' : ci === 0 ? 'tbl-cell' : 'tbl-cell tbl-num'}>
              {cut(segs, c.start, c.end).map((x, i) => span(x.seg, i, x.text))}
            </span>
          ))
        : segs.map((x, i) => span(x, i))}
    </div>
  )
})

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
function cut<T extends { text: string; start: number }>(segs: T[], start: number, end: number): { seg: T; text: string }[] {
  const out: { seg: T; text: string }[] = []
  for (const s of segs) {
    const a = Math.max(start, s.start)
    const b = Math.min(end, s.start + s.text.length)
    if (a < b) out.push({ seg: s, text: s.text.slice(a - s.start, b - s.start) })
  }
  return out
}
