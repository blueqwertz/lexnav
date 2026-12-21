// Inhaltsverzeichnis of a pane (law session: every §; single document: its headings and, in a
// judgment, its Randnummern – switchable to headings only, lib/outline). The row
// of the cursor's § is highlighted and kept centred – unless the TOC has the keyboard focus or
// was just scrolled by hand.

import { host } from '@/lib/host'
import { notifyError } from '@/lib/notify'
import { useEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Columns2, Copy, ExternalLink } from 'lucide-react'
import { cn } from '@/lib/utils'
import { tocHeading } from '@/lib/layout'
import { tocJump } from '@/features/open'
import { openInOther } from '@/features/split'
import { focusPane } from '@/features/split'
import { cursorIndex, get, set, useApp } from '@/state/store'
import { hasRandnummern, saveTocRn, visibleOutline } from '@/lib/outline'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu'

export function Toc({ pid, onPick, touch = false }: { pid: number; onPick?: () => void; touch?: boolean }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))
  const ref = useRef<HTMLDivElement>(null)
  const manual = useRef(0)
  const menuIdx = useRef(-1)
  const entries = p?.session?.entries
  const withRn = useApp((s) => s.tocRn)
  const all = p?.outline ?? []
  const outline = visibleOutline(all, withRn)
  const rnSwitch = !p?.session && hasRandnummern(all)
  const n = entries ? entries.length : outline.length
  const cur = p ? (p.session ? cursorIndex(p) : outlineCurrent(outline, p.cursor?.block ?? 0)) : -1

  const v = useVirtualizer({ count: n, getScrollElement: () => ref.current, estimateSize: () => touch ? 44 : 26, overscan: 20 })

  useEffect(() => {
    if (cur < 0 || ref.current?.contains(document.activeElement) || Date.now() - manual.current < 1500) return
    v.scrollToIndex(cur, { align: 'center' })
  }, [cur]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!p || (!p.session && !p.single)) return null
  const title = p.session ? `${p.session.law.label} · ${n}${p.session.complete ? '' : ' …'}` : 'Gliederung'
  const label = (i: number) => (entries ? entries[i].label || entries[i].section : outline[i].kind === 'rn' ? `Rn ${outline[i].num}` : outline[i].label)
  const hint = (i: number) => (!entries && outline[i].kind === 'rn' ? `Rn ${outline[i].num}: ${outline[i].label}` : label(i))
  const depth = (i: number) => (entries ? entries[i].depth : outline[i].depth)

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center px-3 text-xs font-medium text-sidebar-foreground/80">
        <span className="truncate">{title}</span>
        {rnSwitch && (
          <div role="group" aria-label="Gliederung anzeigen" className="ml-auto flex shrink-0 rounded-md border border-border p-px text-[11px] font-normal">
            {([[true, 'Rn.', 'Überschriften und Randnummern'], [false, 'Überschriften', 'Nur Überschriften']] as const).map(([on, text, hint]) => (
              <button
                key={text}
                type="button"
                aria-pressed={withRn === on}
                title={hint}
                onClick={() => {
                  set({ tocRn: on })
                  saveTocRn(on)
                }}
                className={cn(
                  'rounded-[5px] px-1.5 py-0.5 text-muted-foreground hover:text-foreground',
                  withRn === on && 'bg-accent font-medium text-foreground',
                  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring'
                )}
              >
                {text}
              </button>
            ))}
          </div>
        )}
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
                    title={hint(i)}
                    onClick={() => {
                      focusPane(pid)
                      tocJump(pid, i)
                      onPick?.()
                    }}
                    className={cn(
                      'absolute left-0 top-0 flex w-full items-center truncate rounded-md px-2 text-left text-sm leading-none text-foreground/80 hover:bg-accent',
                      touch ? 'h-11' : 'h-[26px]',
                      i === cur && 'bg-accent font-medium text-foreground',
                      'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'
                    )}
                    style={{ transform: `translateY(${it.start}px)`, paddingLeft: 8 + depth(i) * 12 }}
                  >
                    {entries ? (
                      <TocLabel section={entries[i].section} heading={entries[i].heading} />
                    ) : outline[i].kind === 'rn' ? (
                      <TocLabel section={outline[i].num ?? ''} heading={outline[i].label} />
                    ) : (
                      <span className={cn('truncate', rnSwitch && withRn && 'font-medium text-foreground')}>{label(i)}</span>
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
          <ContextMenuItem onSelect={() => menuIdx.current >= 0 && void host().copy(label(menuIdx.current)).catch((e) => notifyError(e, 'Kopieren fehlgeschlagen'))}>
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
