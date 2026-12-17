// Legal texts and source attribution. Shared by the first-start dialog (Dialogs) and the lazily loaded RareDialogs.

import { host } from '@/lib/host'
import { DISCLAIMER, SOURCES } from '@shared/legal'
import { LICENSE_TEXT } from '@/lib/license'

export const ext = (url: string) => (e: React.MouseEvent) => {
  e.preventDefault()
  void host().openExternal(url)
}

/** Data sources with their attribution – About and Settings. */
export function SourceList() {
  return (
    <ul className="space-y-2 text-xs">
      {SOURCES.map((s) => (
        <li key={s.id} className="leading-snug">
          <a href={s.url} onClick={ext(s.url)} className="font-medium underline-offset-2 hover:underline">
            {s.notice}
          </a>
          {s.note && <div className="text-muted-foreground">{s.note}</div>}
        </li>
      ))}
    </ul>
  )
}

export function Disclaimer() {
  return (
    <ul className="list-disc space-y-1 pl-4 text-sm leading-snug">
      {DISCLAIMER.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </ul>
  )
}

/** Markdown from docs/legal as plain blocks: "# / ##" headings, "- " bullets, paragraphs. */
export function MarkdownText({ text }: { text: string }) {
  const blocks = text.trim().split(/\n\s*\n/)
  const inline = (t: string) => t.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\s*\n\s*/g, ' ')
  return (
    <div className="space-y-3 text-sm leading-snug">
      {blocks.map((b, i) => {
        if (b.startsWith('#')) return <h4 key={i} className="pt-1 font-semibold">{b.replace(/^#+\s*/, '')}</h4>
        if (b.startsWith('- '))
          return (
            <ul key={i} className="list-disc space-y-1 pl-4">
              {b.split(/\n(?=- )/).map((x, j) => (
                <li key={j}>{inline(x.slice(2))}</li>
              ))}
            </ul>
          )
        return <p key={i}>{inline(b)}</p>
      })}
    </div>
  )
}

export function License() {
  return <MarkdownText text={LICENSE_TEXT} />
}
