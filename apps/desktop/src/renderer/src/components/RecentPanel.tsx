import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { errText } from '@/lib/rpc'
import { germanDate } from '@/lib/text'
import { loadRecentOpen, loadRecentSource, RECENT_SOURCES, saveRecentOpen, saveRecentSource, type RecentSource } from '@/lib/startPrefs'
import { loadRecent, sortByDate } from '@/features/recent'
import { openDoc } from '@/features/open'
import type { RecentItem } from '@shared/types'
import { Button } from './ui/button'
import { Spinner } from './ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'
import { useApp } from '@/state/store'

/** Collapsible list of the newest decisions and publications, one tab per source. */
export function RecentPanel({ pid }: { pid: number }) {
  const [open, setOpen] = useState(loadRecentOpen)
  const [source, setSource] = useState<RecentSource>(loadRecentSource)
  const panelId = useId()

  const toggle = () => {
    setOpen((v) => {
      saveRecentOpen(!v)
      return !v
    })
  }
  const choose = (s: string) => {
    const next = s as RecentSource
    setSource(next)
    saveRecentSource(next)
  }

  return (
    <div className="w-full">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
        className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-2 text-left text-sm font-semibold hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Neu / Zuletzt veröffentlicht
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', !open && '-rotate-90')} aria-hidden />
      </button>
      <div id={panelId} hidden={!open}>
        {open && (
          <Tabs value={source} onValueChange={choose} className="mt-2">
            <div className="-mx-1 overflow-x-auto px-1">
              <TabsList className="h-auto w-max">
                {RECENT_SOURCES.map((s) => (
                  <TabsTrigger key={s.id} value={s.id}>
                    {s.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <TabsContent value={source}>
              <RecentList key={source} pid={pid} source={source} />
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  )
}

function RecentList({ pid, source }: { pid: number; source: RecentSource }) {
  const [items, setItems] = useState<RecentItem[]>([])
  const [page, setPage] = useState(0)
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const latest = useRef(0)
  // The transport exists once the core said hello; before that (and while the web app
  // reconnects) there is nothing to ask.
  const ready = useApp((s) => !!s.hello)

  const fetchPage = useCallback(
    (n: number) => {
      const id = ++latest.current
      setLoading(true)
      setError('')
      loadRecent(source, n)
        .then((r) => {
          if (id !== latest.current) return
          setItems((prev) => (n === 1 ? r.items : [...prev, ...r.items]))
          setPage(n)
          setMore(r.more)
        })
        .catch((e) => {
          if (id === latest.current) setError(errText(e))
        })
        .finally(() => {
          if (id === latest.current) setLoading(false)
        })
    },
    [source]
  )

  useEffect(() => {
    if (!ready) return
    fetchPage(1)
    return () => {
      latest.current++
    }
  }, [fetchPage, ready])

  const sorted = useMemo(() => sortByDate(items), [items])
  const skeleton = loading && items.length === 0

  return (
    <div>
      {skeleton && (
        <ul role="list" aria-label="Lädt" className="space-y-3 py-2" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i} className="space-y-2 border-b pb-3 last:border-b-0">
              <div className="h-2.5 w-2/5 animate-pulse rounded bg-muted" />
              <div className="h-3.5 w-4/5 animate-pulse rounded bg-muted" />
            </li>
          ))}
        </ul>
      )}

      {error && (
        <div className="flex flex-wrap items-center gap-3 py-3 text-sm text-muted-foreground" role="alert">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={() => fetchPage(page + 1)} disabled={loading}>
            Erneut versuchen
          </Button>
        </div>
      )}

      {!skeleton && sorted.length > 0 && (
        <ul role="list" className="py-1">
          {sorted.map((it, i) => {
            const meta = [it.art, it.organ, germanDate(it.date), it.number].filter(Boolean).join(' · ')
            return (
              <li key={`${it.hit.doc_id}-${i}`} className="border-b py-2.5 last:border-b-0">
                {meta && <div className="text-xs text-muted-foreground">{meta}</div>}
                <button
                  type="button"
                  onClick={() => void openDoc(pid, it.hit)}
                  className="mt-0.5 block w-full rounded-sm text-left text-sm font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {it.title}
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {!skeleton && !error && sorted.length === 0 && <p className="py-3 text-sm text-muted-foreground">Keine Einträge.</p>}

      {more && page > 0 && (
        <div className="flex justify-center pt-3">
          <Button variant="outline" size="sm" onClick={() => fetchPage(page + 1)} disabled={loading}>
            {loading ? <Spinner /> : null}
            Mehr laden
          </Button>
        </div>
      )}
    </div>
  )
}
