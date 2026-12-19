import { useEffect, useRef } from 'react'
import { ArrowDown, ArrowUp, X } from 'lucide-react'
import { counter } from '@/lib/find'
import { endFind, runFind, setFindQuery, stepFind } from '@/features/find'
import { useApp } from '@/state/store'
import { readers } from '@/state/readers'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Spinner } from './ui/spinner'

export function FindBar({ pid }: { pid: number }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))
  const bar = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const f = p?.find
  useEffect(() => {
    if (!p?.findOpen) return
    const active = document.activeElement
    if (active instanceof HTMLElement && !bar.current?.contains(active)) returnFocus.current = active
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [p?.findOpen, p?.findFocus])
  if (!p?.findOpen || !f) return null

  const label = f.scope === 'law' ? 'Im Gesetz suchen' : 'Im Dokument suchen'
  const count = counter(f)
  const hasHits = f.order.length > 0
  const warning = /Fehler:|nicht ladbar|nur die ersten/.test(f.status)

  const close = () => {
    endFind(pid)
    const previous = returnFocus.current
    if (previous?.isConnected && previous !== document.body) previous.focus({ preventScroll: true })
    else readers.get(pid)?.focus()
    returnFocus.current = null
  }

  return (
    <div className="pointer-events-none absolute inset-x-3 top-2 z-20 flex justify-end">
      <div
        ref={bar}
        role="search"
        aria-label={label}
        className="pointer-events-auto w-full max-w-sm rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-md"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.key !== 'Escape') return
          e.preventDefault()
          close()
        }}
      >
        <div className="flex items-center gap-1">
          <Input
            ref={input}
            aria-label={label}
            placeholder={label}
            className="h-9 min-w-0 flex-1 rounded-lg bg-background px-2.5 text-base sm:text-sm"
            value={f.query}
            spellCheck={false}
            autoComplete="off"
            enterKeyHint="search"
            onChange={(e) => setFindQuery(pid, e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
              if (e.key === 'Enter') {
                e.preventDefault()
                if (f.query !== f.searched || (!hasHits && !f.busy)) runFind(pid)
                else stepFind(pid, e.shiftKey ? -1 : 1)
              } else if (!e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                e.preventDefault()
                stepFind(pid, e.key === 'ArrowUp' ? -1 : 1)
              }
            }}
          />
          <span role="status" aria-atomic="true" className="shrink-0 text-xs tabular-nums text-muted-foreground" title={f.status}>
            {f.busy && <><Spinner className="size-4" /><span className="sr-only">Suche läuft. </span></>}
            {count && <span className={f.busy ? 'sr-only' : undefined}><span className="sr-only">Treffer </span>{count}</span>}
            {!f.busy && !hasHits && f.searched && !warning && <span>0 Treffer</span>}
          </span>
          <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0" aria-label="Voriger Treffer"
            title="Voriger Treffer (↑ / Umschalt+Enter)" disabled={!hasHits} onClick={() => stepFind(pid, -1)}>
            <ArrowUp />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0" aria-label="Nächster Treffer"
            title="Nächster Treffer (↓ / Enter)" disabled={!hasHits} onClick={() => stepFind(pid, 1)}>
            <ArrowDown />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0" aria-label="Suche schließen"
            title="Suche schließen (Esc)" onClick={close}>
            <X />
          </Button>
        </div>
        {warning && <p role="status" className="px-2 pt-1 text-xs text-muted-foreground">{f.status}</p>}
      </div>
    </div>
  )
}
