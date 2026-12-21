import { memo } from 'react'
import { blockClass, blockIndent, listSymbol, segments, symbolWidth } from '@/lib/segments'
import { cn } from '@/lib/utils'
import { cutSegments, numericCell, tableCells, type TableLayout } from '@/lib/layout'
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
  /** table row: columns shared by the rows of its table (lib/layout tableColumns) */
  table?: TableLayout
}

/** One block of the reader. Its text content is exactly block.text (no extra characters), so
 * DOM selection offsets are block offsets (UTF-16, as the bridge counts them). */
export const BlockText = memo(function BlockText({ block, doc, index, hl, dm, hitStart = -1, hitEnd = -1, side, cursor, first, table }: Props) {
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
  const cells = block.style === 'table' ? tableCells(block.text) : null
  const cellText = (c: { start: number; end: number }) => block.text.slice(c.start, c.end)
  // a stacked cell names its column, unless it is that heading itself
  const label = (col: number, text: string) => {
    const h = table?.heads?.[col]
    return h && h !== text.trim() ? h : undefined
  }
  const sym = cells ? 0 : listSymbol(block.text, block.style)
  const w = `${symbolWidth(sym)}em`
  return (
    <div
      className={cn('blk', blockClass(block.style), cells && 'blk-row', cursor && 'blk-cursor', first && 'blk-first')}
      style={cells ? { gridTemplateColumns: table?.cols ?? `repeat(${(cells.length + 1) / 2}, minmax(0, 1fr))` } : blockIndent(block.text, block.style, block.indent)}
      data-doc={doc}
      data-block={index}
      data-side={side}
    >
      {cells
        ? cells.flatMap((c, ci) =>
            c.sep
              ? []
              : [
                  // the hidden separator after a cell stays inside it: one grid item per cell
                  <span
                    key={ci}
                    className={cn('tbl-cell', numericCell(cellText(c)) && 'tbl-num', !cellText(c).trim() && 'tbl-empty')}
                    data-label={label(ci / 2, cellText(c))}
                  >
                    {cutSegments(segs, c.start, c.end).map((x, i) => span(x.seg, i, x.text))}
                    {cells[ci + 1]?.sep && (
                      <span className="tbl-sep">{cutSegments(segs, cells[ci + 1].start, cells[ci + 1].end).map((x, i) => span(x.seg, `s${i}`, x.text))}</span>
                    )}
                  </span>
                ]
          )
        : sym
          ? [
              <span key="sym" className="blk-sym" style={{ minWidth: w, marginLeft: `-${w}` }}>
                {cutSegments(segs, 0, sym).map((x, i) => span(x.seg, i, x.text))}
              </span>,
              ...cutSegments(segs, sym, block.text.length).map((x, i) => span(x.seg, `t${i}`, x.text))
            ]
          : segs.map((x, i) => span(x, i))}
    </div>
  )
})
