// Strg+F bar at the bottom of a pane: field, counter 3/17, status, the hits around the current.

import { useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { counter } from '@/lib/find'
import { cn } from '@/lib/utils'
import { endFind, gotoFind, runFind, setFindQuery, stepFind } from '@/features/find'
import { useApp } from '@/state/store'
import { readers } from '@/state/readers'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from './ui/input-group'
import { Item, ItemGroup } from './ui/item'
import { Kbd, KbdGroup } from './ui/kbd'
import { Separator } from './ui/separator'
import { Spinner } from './ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'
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

  const nav = (label: string, keys: string[], onClick: () => void, icon: React.ReactNode, disabled = false) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <InputGroupButton size="icon-xs" aria-label={label} onClick={onClick} disabled={disabled}>
          {icon}
        </InputGroupButton>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        <KbdGroup>
          {keys.map((k) => (
            <Kbd key={k}>{k}</Kbd>
          ))}
        </KbdGroup>
      </TooltipContent>
    </Tooltip>
  )

  return (
    <div className="shrink-0 border-t bg-sidebar px-3 pb-2.5 pt-2">
      <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{title}</span>
        <span className="min-w-0 truncate">· {f.label}</span>
      </div>
      <InputGroup className="h-8 bg-background">
        <InputGroupAddon>{f.busy ? <Spinner /> : <Search />}</InputGroupAddon>
        <InputGroupInput ref={ref} value={f.query} onChange={(e) => setFindQuery(pid, e.target.value)} onKeyDown={onKey} placeholder={placeholder} spellCheck={false} />
        <InputGroupAddon align="inline-end" className="gap-1">
          {cnt && <InputGroupText className="px-1 text-xs tabular-nums">{cnt}</InputGroupText>}
          {nav('Voriger Treffer', ['p', '↑', '⇧↩'], () => stepFind(pid, -1), <ChevronUp />, !active)}
          {nav('Nächster Treffer', ['n', '↓', '↩'], () => stepFind(pid, 1), <ChevronDown />, !active)}
          <Separator orientation="vertical" className="mx-0.5 h-4" />
          {nav('Suche beenden', ['Esc'], () => endFind(pid), <X />)}
        </InputGroupAddon>
      </InputGroup>
      {shown.length > 0 && (
        <ItemGroup className="mt-1.5 gap-px">
          {shown.map((k, n) => {
            const i = start + n
            return (
              <Item key={k} asChild size="xs" className={cn('w-full text-left hover:bg-sidebar-accent', i === f.cur && 'bg-sidebar-accent')}>
                <button onClick={() => gotoFind(pid, i, '')}>
                  <MatchLine m={f.matches[k]} />
                </button>
              </Item>
            )
          })}
        </ItemGroup>
      )}
      <div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
        {f.status ? (
          <span className="truncate">{f.status}</span>
        ) : (
          <span className="flex items-center gap-1.5 truncate">
            <Kbd>↩</Kbd> sucht · danach
            <KbdGroup>
              <Kbd>n</Kbd>
              <Kbd>p</Kbd>
            </KbdGroup>
            bzw.
            <KbdGroup>
              <Kbd>↓</Kbd>
              <Kbd>↑</Kbd>
            </KbdGroup>
            nächster/voriger Treffer · <Kbd>Esc</Kbd> beendet
          </span>
        )}
      </div>
    </div>
  )
}
