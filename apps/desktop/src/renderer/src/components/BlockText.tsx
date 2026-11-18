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
  return (
    <div
      className={cn('blk', blockClass(block.style), cursor && 'blk-cursor', first && 'blk-first')}
      style={blockIndent(block.text, block.style, block.indent)}
      data-doc={doc}
      data-block={index}
      data-side={side}
    >
      {segs.map((s, i) => {
        const cls = cn(s.bold && 'font-semibold', s.hl && `hl hl-${s.hl}`, s.del && 'diff-del', s.add && 'diff-add', s.hit && 'find-hit')
        return (
          <span key={i} className={cls || undefined} data-hl={s.hlIds?.join(',')} data-hit={s.hit ? '1' : undefined}>
            {s.text}
          </span>
        )
      })}
    </div>
  )
})
