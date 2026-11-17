// Inhaltsverzeichnis of a pane (law session: every §; single document: h1/h2 outline). The row
// of the cursor's § is highlighted and kept centred – unless the TOC has the keyboard focus or
// was just scrolled by hand.

import { host } from '@/lib/host'
import { notify } from '@/lib/notify'
import { errText } from '@/lib/rpc'
import { useEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Columns2, Copy, ExternalLink } from 'lucide-react'
import { cn } from '@/lib/utils'
import { tocHeading } from '@/lib/layout'
import { tocJump } from '@/features/open'
import { openInOther } from '@/features/split'
import { focusPane } from '@/features/split'
import { cursorIndex, get, set, useApp } from '@/state/store'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu'

export function Toc({ pid, onPick, touch = false }: { pid: number; onPick?: () => void; touch?: boolean }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))
  const keyFocus = useApp((s) => s.region === 'toc' && s.focus === pid)
  const tocCursor = useApp((s) => s.tocCursor)
  const ref = useRef<HTMLDivElement>(null)
  const manual = useRef(0)
  const menuIdx = useRef(-1)
  const entries = p?.session?.entries
  const outline = p?.outline ?? []
  const n = entries ? entries.length : outline.length
  const cur = p ? (p.session ? cursorIndex(p) : outlineCurrent(p.outline, p.cursor?.block ?? 0)) : -1

  const v = useVirtualizer({ count: n, getScrollElement: () => ref.current, estimateSize: () => touch ? 44 : 26, overscan: 20 })

  useEffect(() => {
    if (cur < 0 || keyFocus || Date.now() - manual.current < 1500) return
    v.scrollToIndex(cur, { align: 'center' })
  }, [cur, keyFocus]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (keyFocus && tocCursor >= 0) v.scrollToIndex(tocCursor, { align: 'auto' })
  }, [keyFocus, tocCursor]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!p || (!p.session && !p.single)) return null
  const title = p.session ? `${p.session.law.label} · ${n}${p.session.complete ? '' : ' …'}` : 'Gliederung'
  const label = (i: number) => (entries ? entries[i].label || entries[i].section : outline[i].label)
  const depth = (i: number) => (entries ? entries[i].depth : 0)

  return (
    <div className={cn('flex h-full flex-col', keyFocus && 'ring-1 ring-inset ring-ring/50')}>
      <div className="flex h-8 shrink-0 items-center px-3 text-xs font-medium text-sidebar-foreground/70">
        <span className="truncate">{title}</span>
      </div>
      {n === 0 && <div className="px-3 text-xs text-muted-foreground">keine Gliederung</div>}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={ref}
            className="min-h-0 flex-1 overflow-y-auto pb-4"
            onWheel={() => (manual.current = Date.now())}
            onContextMenu={(e) => {
              const el = (e.target as HTMLElement).closest<HTMLElement>('[data-toc]')
              menuIdx.current = el ? Number(el.dataset.toc) : -1
            }}
          >
            <div className="relative w-full" style={{ height: v.getTotalSize() }}>
              {v.getVirtualItems().map((it) => {
                const i = it.index
                return (
                  <button
                    key={it.key}
                    data-toc={i}
                    title={label(i)}
                    onClick={() => {
                      focusPane(pid)
                      set({ region: 'reader', tocCursor: i })
                      tocJump(pid, i)
                      onPick?.()
                    }}
                    className={cn(
                      'absolute left-0 top-0 flex w-full items-center truncate rounded-md px-2 text-left text-sm leading-none text-foreground/80 hover:bg-accent',
                      touch ? 'h-11' : 'h-[26px]',
                      i === cur && 'bg-accent font-medium text-foreground',
                      keyFocus && i === tocCursor && 'outline outline-1 outline-ring'
                    )}
                    style={{ transform: `translateY(${it.start}px)`, paddingLeft: 8 + depth(i) * 12 }}
                  >
                    {entries ? (
                      <TocLabel section={entries[i].section} heading={entries[i].heading} />
                    ) : (
                      <span className="truncate">{label(i)}</span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-56">
          <ContextMenuItem onSelect={() => menuIdx.current >= 0 && tocJump(pid, menuIdx.current)}>
            <ExternalLink /> Springen
          </ContextMenuItem>
          {p.session && (
            <ContextMenuItem
              onSelect={() => {
                const i = menuIdx.current
                const s = get().panes.find((x) => x.id === pid)?.session
                if (i >= 0 && s) openInOther({ law: s.law, doc: s.entries[i].doc_id })
              }}
            >
              <Columns2 /> In der anderen Seite öffnen
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={() => menuIdx.current >= 0 && void host().copy(label(menuIdx.current)).catch((e) => notify(errText(e), 'error', 'Kopieren fehlgeschlagen'))}>
            <Copy /> Bezeichnung kopieren
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </div>
  )
}

/** "§ 89" bold, heading muted; a heading that only repeats the § ("§ 89.") is dropped. */
function TocLabel({ section, heading }: { section: string; heading?: string | null }) {
  const h = tocHeading(section, heading)
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="shrink-0 font-semibold tabular-nums text-foreground">{section}</span>
      {h && <span className="truncate text-muted-foreground">{h}</span>}
    </span>
  )
}

function outlineCurrent(outline: { block: number }[], block: number): number {
  let cur = -1
  outline.forEach((o, i) => {
    if (o.block <= block) cur = i
  })
  return cur
}
