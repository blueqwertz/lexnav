// Strg+F bar at the bottom of a pane: field, counter 3/17, status, the hits around the current.

import { useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, Loader2, X } from 'lucide-react'
import { counter } from '@/lib/find'
import { cn } from '@/lib/utils'
import { endFind, gotoFind, runFind, setFindQuery, stepFind } from '@/features/find'
import { useApp } from '@/state/store'
import { readers } from '@/state/readers'
import { Button } from './ui/button'
import { MatchLine } from './MatchLine'

export function FindBar({ pid }: { pid: number }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))
  const ref = useRef<HTMLInputElement>(null)
  const f = p?.find
  useEffect(() => {
    if (p?.findOpen) {
      ref.current?.focus()
      ref.current?.select()
    }
  }, [p?.findOpen, p?.findFocus])
  if (!p || !p.findOpen || !f) return null
  const cnt = counter(f)
  const active = f.order.length > 0 && f.query === f.searched
  const title = f.scope === 'law' ? 'Im ganzen Gesetz suchen' : 'Im ganzen Dokument suchen'
  const placeholder = `Bezeichnung (§, Art., Rz, Rn), Überschrift oder Text ${f.scope === 'law' ? 'im ganzen Gesetz' : f.scope === 'parts' ? 'im ganzen Dokument (alle Teile)' : 'im ganzen Dokument'} – Enter`
  const rows = 3
  const start = f.cur >= 0 ? Math.max(0, Math.min(f.cur - 1, f.order.length - rows)) : 0
  const shown = f.order.slice(start, start + rows)

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const k = e.key
    const fresh = f.query !== f.searched || (f.matches.length === 0 && !f.busy)
    if (k === 'Escape') {
      e.preventDefault()
      endFind(pid)
      readers.get(pid)?.focus()
    } else if (k === 'Enter') {
      e.preventDefault()
      if (e.shiftKey) stepFind(pid, -1)
      else if (fresh) runFind(pid)
      else stepFind(pid, 1)
    } else if (k === 'ArrowDown') {
      e.preventDefault()
      stepFind(pid, 1)
    } else if (k === 'ArrowUp') {
      e.preventDefault()
      stepFind(pid, -1)
    } else if (!fresh && !e.ctrlKey && !e.metaKey && !e.altKey && (k === 'n' || k === 'p')) {
      // as in the TUI: after a search n/p walk the hits; any other key edits the query
      e.preventDefault()
      stepFind(pid, k === 'n' ? 1 : -1)
    }
    e.stopPropagation()
  }

  return (
    <div className="shrink-0 border-t bg-sidebar/80 px-3 pb-2 pt-2">
      <div className="mb-1 flex items-center gap-2 text-[11px] text-muted-foreground">
        <span className="font-medium uppercase tracking-wide">{title}</span>
        <span className="truncate">· {f.label}</span>
      </div>
      <div className="flex items-center gap-2">
        <input
          ref={ref}
          value={f.query}
          onChange={(e) => setFindQuery(pid, e.target.value)}
          onKeyDown={onKey}
          placeholder={placeholder}
          spellCheck={false}
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-sm outline-none placeholder:text-muted-foreground focus:ring-1 focus:ring-ring"
        />
        {cnt && <span className="rounded-md bg-primary px-2 py-1 text-xs font-semibold tabular-nums text-primary-foreground">{cnt}</span>}
        <Button variant="ghost" size="icon-sm" title="Voriger Treffer (p, ↑, Shift+Enter)" onClick={() => stepFind(pid, -1)} disabled={!active}>
          <ChevronUp />
        </Button>
        <Button variant="ghost" size="icon-sm" title="Nächster Treffer (n, ↓, Enter)" onClick={() => stepFind(pid, 1)} disabled={!active}>
          <ChevronDown />
        </Button>
        <Button variant="ghost" size="icon-sm" title="Suche beenden (Esc)" onClick={() => endFind(pid)}>
          <X />
        </Button>
      </div>
      <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        {f.busy && <Loader2 className="h-3 w-3 animate-spin" />}
        <span className="truncate">{f.status || 'Enter sucht · danach n/p bzw. ↓/↑ nächster/voriger Treffer · Esc beendet'}</span>
      </div>
      {shown.length > 0 && (
        <div className="mt-1 space-y-px">
          {shown.map((k, n) => {
            const i = start + n
            return (
              <button
                key={k}
                onClick={() => gotoFind(pid, i, '')}
                className={cn('flex w-full items-center rounded px-1 py-0.5 text-left hover:bg-accent', i === f.cur && 'bg-accent')}
              >
                <MatchLine m={f.matches[k]} />
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
