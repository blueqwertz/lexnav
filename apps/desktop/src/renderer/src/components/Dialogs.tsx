import { useCompactWeb, useTouchWeb } from '@/lib/responsive'
// All modal dialogs (the TUI's overlays). Only the top of the dialog stack is shown; Esc closes.

import { host } from '@/lib/host'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, ExternalLink, GitCompare, X } from 'lucide-react'
import type { HistoryRow, Query } from '@shared/types'
import { cn } from '@/lib/utils'
import { errText, isCancel, RpcError, TimeoutError } from '@/lib/rpc'
import { isLimitError } from '@/lib/account'
import { isOfflineWeb, OFFLINE_SEARCH } from '@/lib/offline'
import { Disclaimer, License, MarkdownText } from './LegalText'
import { handleOutcome, pickResult, searchOutcome } from '@/features/open'
import { hitVersion } from '@/features/versions'
import { closeDialog, get, pushDialog, rpc, topDialog, useApp, type Dialog as DialogT, type ResultItem, type ResultsDialog } from '@/state/store'
import { Badge } from './Badge'
import { Spinner } from './ui/spinner'
import { Button } from './ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from './ui/command'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'
import { DrawerPanel, DrawerTitle } from './ui/drawer'
import { Input } from './ui/input'
import { Kbd } from './ui/kbd'
import { ScrollArea } from './ui/scroll-area'
import { PRODUCT } from '@shared/brand'
import { NOTICE_SETTING, NOTICE_VERSION } from '@shared/legal'
import { acknowledgeBrowserNotice } from '@/lib/browser-notice'
import PRIVACY_TEXT from '@legal/DATENSCHUTZ-WEB.md?raw'

export function Dialogs() {
  const top = useApp((s) => s.dialogs[s.dialogs.length - 1])
  const compact = useCompactWeb()
  if (compact && top?.type !== 'welcome') return <MobileDialogs top={top} />
  return top ? <DialogBody top={top} /> : null
}

function MobileDialogs({ top }: { top: DialogT | undefined }) {
  const [previous, setPrevious] = useState(top)
  // Keep the outgoing content mounted while Vaul plays its closing animation.
  if (top && top !== previous) setPrevious(top)
  const shown = top ?? previous

  return (
    <DrawerPanel open={!!top}
      onClose={() => { if (top) closeDialog(top.id) }}
      onAfterClose={() => { if (!topDialog()) setPrevious(undefined) }}>
      {shown && <DialogBody top={shown} />}
    </DrawerPanel>
  )
}

// Rare dialogs and the help articles load on first use, so the first screen stays small.
const Projects = lazy(() => import('./RareDialogs').then((m) => ({ default: m.Projects })))
const Highlights = lazy(() => import('./RareDialogs').then((m) => ({ default: m.Highlights })))
const Help = lazy(() => import('./RareDialogs').then((m) => ({ default: m.Help })))
const Palette = lazy(() => import('./RareDialogs').then((m) => ({ default: m.Palette })))
const DateDialog = lazy(() => import('./RareDialogs').then((m) => ({ default: m.DateDialog })))
const Jump = lazy(() => import('./RareDialogs').then((m) => ({ default: m.Jump })))
const Watchlist = lazy(() => import('./RareDialogs').then((m) => ({ default: m.Watchlist })))
const Settings = lazy(() => import('./RareDialogs').then((m) => ({ default: m.Settings })))
const About = lazy(() => import('./RareDialogs').then((m) => ({ default: m.About })))
const Legal = lazy(() => import('./RareDialogs').then((m) => ({ default: m.Legal })))
const WebHelp = lazy(() => import('./WebHelp').then((m) => ({ default: m.WebHelp })))
const HelpArticleView = lazy(() => import('./WebHelp').then((m) => ({ default: m.HelpArticleView })))

function DialogBody({ top }: { top: DialogT }) {
  return <Suspense fallback={null}><DialogSwitch top={top} /></Suspense>
}

function DialogSwitch({ top }: { top: DialogT }) {
  switch (top.type) {
    case 'quick':
      return <QuickSearch key={top.id} d={top} />
    case 'results':
      return <Results key={top.id} d={top} />
    case 'projects':
      return <Projects key={top.id} id={top.id} />
    case 'highlights':
      return <Highlights key={top.id} id={top.id} rows={top.rows} />
    case 'help':
      return <Help key={top.id} id={top.id} />
    case 'webHelp':
      return <Shell key={top.id} id={top.id} title="Hilfe" className="max-w-xl"
        titleClassName="px-4 pt-4 pr-12 text-xl font-semibold leading-tight sm:px-6 sm:pt-5">
        <WebHelp onSearch={(initial) => {
          closeDialog(top.id)
          pushDialog({ type: 'quick', pane: get().focus, initial })
        }} />
      </Shell>
    case 'helpArticle':
      return <Shell key={top.id} id={top.id} title="Anleitung (Entwurf)" className="max-w-xl"
        titleClassName="px-4 pt-4 pr-12 text-xl font-semibold leading-tight sm:px-6 sm:pt-5">
        <HelpArticleView slug={top.slug}
          onBack={() => closeDialog(top.id)}
          onSearch={(initial) => {
            for (const d of get().dialogs) if (d.type === 'webHelp' || d.type === 'helpArticle') closeDialog(d.id)
            pushDialog({ type: 'quick', pane: get().focus, initial })
          }} />
      </Shell>
    case 'palette':
      return <Palette key={top.id} id={top.id} />
    case 'date':
      return <DateDialog key={top.id} id={top.id} pane={top.pane} />
    case 'jump':
      return <Jump key={top.id} id={top.id} pane={top.pane} />
    case 'watchlist':
      return <Watchlist key={top.id} id={top.id} />
    case 'settings':
      return <Settings key={top.id} id={top.id} />
    case 'about':
      return <About key={top.id} id={top.id} />
    case 'legal':
      return <Legal key={top.id} d={top} />
    case 'welcome':
      return <Welcome key={top.id} id={top.id} />
  }
}

export function Shell({
  id,
  title,
  titleClassName = 'sr-only',
  hints,
  children,
  className,
  onClose
}: {
  id: number
  title: ReactNode
  titleClassName?: string
  hints?: ReactNode
  children: ReactNode
  className?: string
  onClose?: () => void
}) {
  const compact = useCompactWeb()
  const touch = useTouchWeb()
  const label = typeof title === 'string' ? title : 'Dialog'
  if (compact) {
    return (
      <>
        <DrawerTitle className={titleClassName}>{label}</DrawerTitle>
        {children}
      </>
    )
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) {
          onClose?.()
          closeDialog(id)
        }
      }}
    >
      <DialogContent className={cn('max-h-[calc(100dvh-2rem)] gap-0 overflow-hidden p-0 [&>*]:min-w-0', className)} aria-describedby={undefined}
        onOpenAutoFocus={touch ? (e) => e.preventDefault() : undefined}>
        <DialogTitle className={titleClassName}>{label}</DialogTitle>
        {children}
        {hints && !touch && (
          <div className="flex min-h-9 items-center border-t bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
            {typeof hints === 'string' ? <KeyHints text={hints} /> : hints}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

const HINT_KEY = /^(Enter|Esc|Entf|Tab|F\d+|↑↓|↩|[a-z?+])$/

/** "Enter öffnen · ↑↓ wählen · tippen filtert" → leading keys as Kbd, the rest as text. */
export function KeyHints({ text }: { text: string }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {text.split(' · ').map((part, i) => {
        const [first, ...rest] = part.split(' ')
        return HINT_KEY.test(first) ? (
          <span key={i} className="flex items-center gap-1.5">
            <Kbd>{first}</Kbd>
            {rest.join(' ')}
          </span>
        ) : (
          <span key={i}>{part}</span>
        )
      })}
    </span>
  )
}

export function Header({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex h-10 items-center gap-2 border-b px-3 text-sm font-semibold">
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {right}
    </div>
  )
}

export const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean)
export const matchAll = (hay: string, ws: string[]) => ws.every((w) => hay.includes(w))

// ====================================================================== Quick Search

function QuickSearch({ d }: { d: Extract<DialogT, { type: 'quick' }> }) {
  const compact = useCompactWeb()
  const touch = useTouchWeb()
  const [text, setText] = useState(d.initial ?? '')
  const [understood, setUnderstood] = useState<Query[]>([])
  const [history, setHistory] = useState<HistoryRow[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [value, setValue] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const ac = useRef<AbortController | null>(null)
  const seq = useRef(0)
  const ai = useApp((s) => s.hello?.ai)

  useEffect(() => {
    rpc()
      .call<HistoryRow[]>('history', { limit: 30 })
      .then(setHistory)
      .catch(() => {})
    return () => ac.current?.abort()
  }, [])
  useEffect(() => {
    const n = ++seq.current
    if (!text.trim()) {
      setUnderstood([])
      return
    }
    rpc()
      .call<{ queries: Query[] }>('parse', { text })
      .then((r) => n === seq.current && setUnderstood(r.queries))
      .catch(() => {})
  }, [text])

  const low = text.trim().toLowerCase()
  const shown = history.filter((h) => !low || h.query.toLowerCase().includes(low) || h.label.toLowerCase().includes(low)).slice(0, 12)

  const start = (q: string) => {
    const t = q.trim()
    if (!t || busy) return
    if (isOfflineWeb()) {
      setErr(OFFLINE_SEARCH)
      return
    }
    setText(t)
    setBusy(true)
    setErr('')
    const c = new AbortController()
    ac.current = c
    searchOutcome(d.pane, t, c.signal)
      .then((out) => {
        if (topDialog()?.id !== d.id) return
        if (!out.ok) {
          setErr(out.message || 'Keine Treffer.')
          return
        }
        closeDialog(d.id)
        handleOutcome(d.pane, out)
      })
      .catch((e) => {
        if (isCancel(e)) return
        if (isOfflineWeb()) setErr(OFFLINE_SEARCH)
        else if (e instanceof TimeoutError || (e instanceof RpcError && e.type === 'BridgeDown' && !host().desktop)) setErr(e.message)
        else setErr(isLimitError(e) ? errText(e) : `Fehler: ${errText(e)}`)
      })
      .finally(() => setBusy(false))
  }

  const u = understood[0]
  const last = understood[understood.length - 1]
  const summary = u ? (
    <>
      <Badge label={u.badge_label} />
      <span className="font-semibold">{u.label}</span>
      {u.note && <span className="text-muted-foreground">· {u.note}</span>}
      {understood.length > 1 && <span className="text-muted-foreground">(sonst: {understood[1].badge_label})</span>}
      {last.kind === 'search' && ai?.available && <span className="text-muted-foreground">· {ai.name} versucht es genauer</span>}
    </>
  ) : (
    <span className="text-muted-foreground">Tippe ein Zitat, eine Geschäftszahl oder Stichworte.</span>
  )
  const changeText = (next: string) => {
    setText(next)
    setErr('')
    setValue('__search')
  }

  if (compact) {
    return (
      <Shell id={d.id} title="Schnellsuche">
        <form className="flex shrink-0 flex-col gap-2 border-b p-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (!text.trim() || busy) return
            input.current?.blur()
            start(text)
          }}>
          <label htmlFor="mobile-search-query" className="text-base font-semibold">Schnellsuche</label>
          <div className="relative">
            <Input id="mobile-search-query" ref={input} type="text" inputMode="search" enterKeyHint="search"
              autoCorrect="off" autoCapitalize="none" spellCheck={false} autoComplete="off"
              className={cn('h-12 text-base md:text-base', text && 'pr-12')}
              placeholder="z. B. 1 GmbHG"
              value={text} onChange={(event) => changeText(event.target.value)} />
            {text && (
              <Button type="button" variant="ghost" size="icon" className="absolute right-0.5 top-0.5 size-11"
                aria-label="Suchtext löschen"
                onClick={() => {
                  ac.current?.abort()
                  changeText('')
                  input.current?.focus({ preventScroll: true })
                }}>
                <X aria-hidden="true" />
              </Button>
            )}
          </div>
          <Button type="submit" disabled={!text.trim() || busy}>
            {busy && <Spinner />}
            {busy ? 'Sucht …' : 'Suchen'}
          </Button>
          <div className="flex flex-wrap items-center gap-x-2 text-xs">{summary}</div>
          {err && <p role="alert" className="text-sm font-semibold text-destructive">{err}</p>}
        </form>
        {shown.length > 0 && (
          <div className="flex min-h-0 flex-col px-2 py-1">
            <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">Zuletzt gesucht</h3>
            <ul className="min-h-0 overflow-y-auto overscroll-contain">
              {shown.map((h, i) => (
                <li key={i}>
                  <Button variant="ghost" className="w-full justify-start px-2" disabled={busy} onClick={() => {
                    input.current?.blur()
                    start(h.query)
                  }}>
                    <HistoryLabel query={h.query} label={h.label} />
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Shell>
    )
  }

  return (
    <Shell
      id={d.id}
      title="Schnellsuche"
      className="max-w-2xl"
      onClose={() => ac.current?.abort()}
      hints={busy ? 'sucht … · Esc abbrechen' : 'Enter suchen · ↑↓ Verlauf · Esc schließen'}
    >
      <Command shouldFilter={false} value={value} onValueChange={setValue} loop>
        <CommandInput
          autoFocus={!touch}
          aria-label="Suchbegriff"
          value={text}
          onValueChange={changeText}
          placeholder="533 abgb · 4 Ob 8/25t · rv 951 xxvii · estr rz 102 · art 6 dsgvo · C-311/18"
        />
        {busy && (
          <div className="flex items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
            <Spinner className="size-3" /> lädt …
          </div>
        )}
        <div className="flex min-h-9 items-center gap-2 border-b px-3 py-1.5 text-xs">
          {u && <span className="text-muted-foreground">→</span>}
          {summary}
        </div>
        {err && <div role="alert" className="border-b px-3 py-2 text-xs font-semibold text-destructive">{err}</div>}
        <CommandList className="max-h-[50vh]">
          {text.trim() && (
            <CommandGroup>
              <CommandItem value="__search" onSelect={() => start(text)}>
                <ArrowRight className="text-muted-foreground" /> Suchen: <span className="font-semibold">{text.trim()}</span>
                {!touch && <Kbd className="ml-auto">↩</Kbd>}
              </CommandItem>
            </CommandGroup>
          )}
          {shown.length > 0 && (
            <CommandGroup heading="Zuletzt gesucht">
              {shown.map((h, i) => (
                <CommandItem key={i} value={`h${i}`} onSelect={() => start(h.query)}>
                  <HistoryLabel query={h.query} label={h.label} />
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </Shell>
  )
}

/** '§ 35 GmbHG (GmbH-Gesetz)' → '§ 35 GmbHG' + muted 'GmbH-Gesetz'; without a label the query. */
function HistoryLabel({ query, label }: { query: string; label: string }) {
  const m = /^(.*?) \((.*)\)$/.exec(label || '')
  const main = m ? m[1] : label || query
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="shrink-0 font-medium">{main}</span>
      {m && <span className="truncate text-muted-foreground">{m[2]}</span>}
    </span>
  )
}

// ====================================================================== results

function haystack(it: ResultItem): string {
  if (it.law) return `${it.law.abbr ?? ''} ${it.law.title ?? ''} ${it.law.typ ?? ''}`.toLowerCase()
  const h = it.hit!
  return [h.section, h.abbr, h.gz, h.title, h.subtitle, h.date].filter(Boolean).join(' ').toLowerCase()
}

function HitRow({ it }: { it: ResultItem }) {
  if (it.law) {
    return (
      <span className="flex min-w-0 items-center gap-2">
        <Badge label="Gesetz" />
        <span className="w-20 shrink-0 truncate font-semibold">{it.law.abbr}</span>
        <span className="truncate">{it.law.title}</span>
        {it.law.typ && <span className="shrink-0 text-xs text-muted-foreground">[{it.law.typ}]</span>}
      </span>
    )
  }
  const h = it.hit!
  const ver = !!h.meta?.version
  return (
    <span className={cn('flex min-w-0 items-center gap-2', ver && 'pl-4')}>
      <Badge label={h.badge_label} />
      {h.section ? (
        <span className="shrink-0 font-semibold">
          {h.section} {h.abbr}
        </span>
      ) : h.gz ? (
        <span className="shrink-0 font-semibold">{h.gz}</span>
      ) : null}
      <span className="truncate">{h.title}</span>
      {h.date && !h.section && <span className="shrink-0 text-xs text-muted-foreground">{h.date}</span>}
      {h.subtitle && (h.kind === 'law' || h.kind === 'bgbl' || ver || h.meta?.history) && <span className="truncate text-xs text-muted-foreground">{h.subtitle}</span>}
    </span>
  )
}

function Preview({ it, d }: { it: ResultItem; d: ResultsDialog }) {
  if (it.law) {
    return (
      <div className="space-y-1.5 text-sm">
        <div className="flex items-center gap-2">
          <Badge label="Gesetz" />
          <span className="font-semibold">{it.law.abbr}</span>
        </div>
        <div>{it.law.title}</div>
        {it.law.typ && <div className="text-muted-foreground">{it.law.typ}</div>}
        <div className="text-xs text-muted-foreground">Gesetzesnummer {it.law.gesetzesnummer}</div>
      </div>
    )
  }
  const h = it.hit!
  const head = `${h.section ?? ''} ${h.abbr ?? ''}`.trim() || h.gz || ''
  const v = hitVersion(h)
  const act = (key: string) => d.extra?.(it, key)
  return (
    <div className="space-y-1.5 text-sm">
      <div className="flex items-center gap-2">
        <Badge label={h.badge_label} />
        {head && <span className="font-semibold">{head}</span>}
      </div>
      <div className="leading-snug">{h.title}</div>
      {[h.subtitle, h.gz && h.gz !== head ? `GZ ${h.gz}` : '', h.date ? `Datum ${h.date}` : '', typeof h.meta?.snippet === 'string' ? h.meta.snippet : '']
        .filter(Boolean)
        .map((s, i) => (
          <div key={i} className="text-xs leading-snug text-muted-foreground">
            {s}
          </div>
        ))}
      {h.web_url && (
        <button className="flex items-start gap-1 break-all text-left text-xs text-muted-foreground underline" onClick={() => void host().openExternal(h.web_url!)}>
          <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" /> {h.web_url}
        </button>
      )}
      <div className="flex flex-wrap gap-1.5 pt-2">
        {(v || h.meta?.history) && d.extra && (
          <>
            {h.meta?.history && (
              <Button size="sm" variant="outline" onClick={() => act('enter')}>
                Aufklappen
              </Button>
            )}
            {v && (
              <Button size="sm" variant="outline" onClick={() => act('c')}>
                <GitCompare /> Vergleich mit geltender <Kbd>c</Kbd>
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => act('d')}>
              Diff zur vorigen <Kbd>d</Kbd>
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

function Results({ d }: { d: ResultsDialog }) {
  const compact = useCompactWeb()
  const touch = useTouchWeb()
  const [filter, setFilter] = useState('')
  const [value, setValue] = useState('')
  const ws = words(filter)
  const shown = useMemo(() => d.items.map((it, i) => ({ it, i })).filter(({ it }) => matchAll(haystack(it), ws)), [d.items, filter]) // eslint-disable-line react-hooks/exhaustive-deps
  const cur = shown.find((x) => `i${x.i}` === value) ?? shown[0]
  const pick = (it: ResultItem) => {
    if (d.extra?.(it, 'enter')) return
    closeDialog(d.id)
    if (d.onPick) d.onPick(it)
    else pickResult(d, it)
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!cur || !d.extra) return
    const key = e.key === 'ArrowRight' ? 'right' : e.key === ' ' ? 'space' : e.key
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey
    // c / d act on versions while the filter is empty (otherwise they filter)
    if (plain && (key === 'right' || ((key === 'c' || key === 'd' || key === 'space') && !filter))) {
      if (d.extra(cur.it, key)) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
  }
  return (
    <Shell
      id={d.id}
      title={d.title}
      className="max-w-5xl"
      hints={
        <span className="flex items-center gap-2">
          {d.loading && <Spinner className="size-3" />}
          {d.loading ? 'lädt … · ' : ''}
          <KeyHints text={d.hints ?? 'Enter öffnen · ↑↓ wählen · tippen filtert · Esc schließen'} />
        </span>
      }
    >
      <Command shouldFilter={false} value={cur ? `i${cur.i}` : ''} onValueChange={setValue} onKeyDown={onKeyDown} loop>
        <Header>{d.title}</Header>
        <CommandInput autoFocus={!compact && !touch} aria-label="Treffer filtern" value={filter} onValueChange={setFilter} placeholder="filtern …" />
        <div className={cn("grid", compact ? "h-[56dvh] grid-cols-1 grid-rows-[minmax(0,1fr)]" : "h-[56vh] grid-cols-5")}>
          <CommandList className={cn("max-h-none p-1", !compact && "col-span-3 border-r")}>
            <CommandEmpty>{d.loading ? 'lädt …' : filter ? 'Keine Treffer für den Filter' : 'Keine Treffer'}</CommandEmpty>
            {shown.map(({ it, i }) => (
              <div key={i}>
                <CommandItem value={`i${i}`} onSelect={() => pick(it)} className="py-1">
                  <HitRow it={it} />
                </CommandItem>
                {compact && d.extra && it.hit && (hitVersion(it.hit) || it.hit.meta?.history) && (
                  <div className="flex flex-wrap gap-1 px-2 pb-2">
                    {hitVersion(it.hit) && <Button variant="outline" size="sm" onClick={() => d.extra?.(it, 'c')}>Mit geltender vergleichen</Button>}
                    <Button variant="outline" size="sm" onClick={() => d.extra?.(it, 'd')}>Diff zur vorigen</Button>
                  </div>
                )}
              </div>
            ))}
          </CommandList>
          {!compact && <ScrollArea className="col-span-2 p-3">{cur && <Preview it={cur.it} d={d} />}</ScrollArea>}
        </div>
      </Command>
    </Shell>
  )
}

/** First start (and after a new version of the notice): unofficial app, no legal advice. */
function Welcome({ id }: { id: number }) {
  const desktop = host().desktop
  const accept = () => {
    if (desktop) void rpc().call('set_setting', { key: NOTICE_SETTING, value: NOTICE_VERSION }).catch(() => {})
    else acknowledgeBrowserNotice()
    closeDialog(id)
    pushDialog({ type: 'quick', pane: get().focus })
  }
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        className="web-welcome max-w-xl gap-0 overflow-hidden p-0 [&>button]:hidden"
        aria-describedby={undefined}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogTitle className="sr-only">Willkommen bei {PRODUCT}</DialogTitle>
        <Header>Willkommen bei {PRODUCT}</Header>
        <ScrollArea className="max-h-[60vh]">
          <div className="space-y-4 px-4 py-4">
            <Disclaimer />
            <div className="rounded-md border p-3">
              {desktop ? <License /> : <MarkdownText text={PRIVACY_TEXT} />}
            </div>
          </div>
        </ScrollArea>
        <div className="flex items-center justify-end gap-2 border-t bg-muted/40 px-3 py-2">
          <Button size="sm" onClick={accept} autoFocus>
            {desktop ? 'Verstanden' : 'Weiter zur Suche'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
