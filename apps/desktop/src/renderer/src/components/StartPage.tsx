// The start page of an empty pane: wordmark, one search field with filter chips, and the
// "Neu / Zuletzt veröffentlicht" list. Shown instead of the reader when nothing is open.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Search } from 'lucide-react'
import { PRODUCT } from '@shared/brand'
import { searchAndOpen } from '@/features/open'
import { START_FILTERS, withFilter } from '@/lib/startFilters'
import { cn } from '@/lib/utils'
import { RecentPanel } from './RecentPanel'
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'

export function StartPage({ pid, compact }: { pid: number; compact: boolean }) {
  const [text, setText] = useState('')
  const [filter, setFilter] = useState<string>(START_FILTERS[0].id)
  const inputRef = useRef<HTMLInputElement>(null)
  const prefix = START_FILTERS.find((f) => f.id === filter)?.prefix ?? ''

  // Desktop and tablets get the caret right away; on phones it would open the keyboard unasked.
  useEffect(() => {
    if (!compact && !document.activeElement?.matches('[role="tab"]')) {
      inputRef.current?.focus({ preventScroll: true })
    }
  }, [compact])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const q = withFilter(text, prefix)
    if (q) searchAndOpen(pid, q)
  }

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col items-center gap-6 px-4 py-8 sm:gap-8 sm:px-6 sm:py-16">
      <div className="text-center">
        <h1 className={cn('font-semibold tracking-tight', compact ? 'text-4xl' : 'text-5xl')}>{PRODUCT}</h1>
        <p className="mt-2 text-sm text-muted-foreground">Österreichisches Recht – schnell gefunden</p>
      </div>

      <div className="flex w-full flex-col items-center gap-3">
        <form role="search" onSubmit={submit} className="w-full">
          <div className="relative">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              ref={inputRef}
              type="text"
              aria-label="Suche"
              placeholder="z. B. 533 abgb · 4 Ob 8/25t · bgbl i 87/2015 · art 6 dsgvo"
              value={text}
              onChange={(e) => setText(e.target.value)}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="search"
              className="h-12 w-full rounded-full border bg-background pl-12 pr-5 text-base shadow-sm placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </form>

        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={filter}
          aria-label="Suchfilter"
          className="flex-wrap justify-center gap-2 data-[variant=outline]:shadow-none"
          onValueChange={(v) => {
            if (!v) return
            setFilter(v)
            inputRef.current?.focus({ preventScroll: true })
          }}
        >
          {START_FILTERS.map((f) => (
            <ToggleGroupItem key={f.id} value={f.id} className="flex-none rounded-full px-4 first:rounded-full last:rounded-full data-[variant=outline]:border-l data-[state=on]:border-foreground/30">
              {f.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <section aria-label="Neu veröffentlicht" className="w-full">
        <RecentPanel pid={pid} />
      </section>
    </section>
  )
}
