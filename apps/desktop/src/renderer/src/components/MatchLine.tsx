import type { SearchMatch } from '@shared/types'
import { Badge } from './Badge'

const KIND_LABEL: Record<string, string> = { section: '§', heading: 'Überschrift', text: 'Text' }

/** Strg+F hit: type · where · context with the hit highlighted. */
export function MatchLine({ m }: { m: SearchMatch }) {
  const kl = m.kind_label || KIND_LABEL[m.kind] || 'Text'
  let sec = m.entry?.section ?? ''
  if (m.side === 'old') sec = `links · ${sec}`
  if (m.side === 'new') sec = `rechts · ${sec}`
  const a = m.excerpt.slice(0, m.excerpt_start)
  const b = m.excerpt.slice(m.excerpt_start, m.excerpt_end)
  const c = m.excerpt.slice(m.excerpt_end)
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs">
      <Badge label={kl} className="w-[74px] justify-center" />
      <span className="w-28 shrink-0 truncate font-medium">{sec}</span>
      <span className="min-w-0 truncate text-muted-foreground">
        {a.length > 60 ? '…' + a.slice(-60) : a}
        <mark className="rounded-sm bg-primary/25 px-0.5 font-semibold text-foreground">{b}</mark>
        {c}
      </span>
    </span>
  )
}
