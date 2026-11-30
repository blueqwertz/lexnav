import { useCompactWeb, useTouchWeb } from '@/lib/responsive'
// All modal dialogs (the TUI's overlays). Only the top of the dialog stack is shown; Esc closes.

import { host } from '@/lib/host'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Check, ExternalLink, FolderSearch, GitCompare, Monitor, Moon, Plus, RefreshCw, Sun, Trash2, X } from 'lucide-react'
import { COMMANDS, formatKey, keysFor, shortcutHint, type HelpGroup } from '@shared/keymap'
import type { FindTarget, HighlightRow, HistoryRow, Opened, Query, Watch } from '@shared/types'
import { cn } from '@/lib/utils'
import { platform } from '@/lib/platform'
import { errText, isCancel, RpcError, TimeoutError } from '@/lib/rpc'
import { notify } from '@/lib/notify'
import { isOfflineWeb, OFFLINE_SEARCH } from '@/lib/offline'
import { HL_DARK, HL_NAMES } from '@/lib/theme'
import { commandAvailable, run, setMode } from '@/features/commands'
import { applyOpened, dropMark, handleOutcome, jumpTo, pickResult, projectOp, searchOutcome } from '@/features/open'
import { hitVersion, lawAt } from '@/features/versions'
import { watchCheck, watchOpen, watchRemove, watchSeen } from '@/features/watch'
import { closeDialog, get, pushDialog, rpc, set, setting, topDialog, useApp, type Dialog as DialogT, type ResultItem, type ResultsDialog } from '@/state/store'
import { Badge } from './Badge'
import { Badge as UiBadge } from './ui/badge'
import { ButtonGroup } from './ui/button-group'
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from './ui/field'
import { Slider } from './ui/slider'
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'
import { Spinner } from './ui/spinner'
import { Button } from './ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from './ui/command'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'
import { DrawerPanel, DrawerTitle } from './ui/drawer'
import { Input } from './ui/input'
import { Kbd, Shortcut } from './ui/kbd'
import { ScrollArea } from './ui/scroll-area'
import { Switch } from './ui/switch'
import { PRODUCT, WEBSITE } from '@shared/brand'
import { DISCLAIMER, EULA_SETTING, EULA_VERSION, SOURCES } from '@shared/legal'
import { EULA_TEXT } from '@/lib/eula'
import { acknowledgeBrowserNotice } from '@/lib/browser-notice'
import IMPRINT_TEXT from '@legal/IMPRESSUM.md?raw'
import PRIVACY_TEXT from '@legal/DATENSCHUTZ-WEB.md?raw'
import { legalTitles } from './WebFooter'
import { WebHelp, HelpArticleView } from './WebHelp'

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

function DialogBody({ top }: { top: DialogT }) {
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

function Shell({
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
      <DialogContent className={cn('gap-0 overflow-hidden p-0 [&>*]:min-w-0', className)} aria-describedby={undefined}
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
function KeyHints({ text }: { text: string }) {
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

function Header({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex h-10 items-center gap-2 border-b px-3 text-sm font-semibold">
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {right}
    </div>
  )
}

const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean)
const matchAll = (hay: string, ws: string[]) => ws.every((w) => hay.includes(w))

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
        else setErr(`Fehler: ${errText(e)}`)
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

// ====================================================================== projects

function Projects({ id }: { id: number }) {
  const compact = useCompactWeb()
  const lib = useApp((s) => s.lib)
  const [name, setName] = useState('')
  const [confirm, setConfirm] = useState(0)
  const [value, setValue] = useState(`p${lib.active}`)
  const del = (pid: number, pname: string) => {
    if (confirm === pid) {
      projectOp('delete', { id: pid })
      setConfirm(0)
    } else {
      setConfirm(pid)
      notify(`„${pname}“ löschen? Nochmal Entf drücken.`, 'warning')
    }
  }
  return (
    <Shell id={id} title="Projekte" className="max-w-lg" hints="Enter öffnen · Entf löschen (2×) · unten: neues Projekt · Esc schließen">
      <Header>Projekte</Header>
      <Command
        value={value}
        onValueChange={(v) => {
          setValue(v)
          setConfirm(0)
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Delete' || e.key === 'Backspace') && (e.target as HTMLElement).tagName !== 'INPUT') {
            const p = lib.projects.find((x) => `p${x.id}` === value)
            if (p) del(p.id, p.name)
          }
        }}
        loop
      >
        <CommandList className="max-h-[40vh] p-1" tabIndex={0} autoFocus={!compact}>
          {lib.projects.map((p) => (
            <CommandItem
              key={p.id}
              value={`p${p.id}`}
              onSelect={() => {
                closeDialog(id)
                projectOp('open', { id: p.id })
              }}
            >
              <Check className={cn(p.id === lib.active ? 'opacity-100' : 'opacity-0')} />
              <span className={cn(p.id === lib.active && 'font-medium')}>{p.name}</span>
              <UiBadge variant="secondary">{p.count} Register</UiBadge>
              <Button
                variant={confirm === p.id ? 'destructive' : 'ghost'}
                size="icon"
                className="ml-auto size-7 [&_svg]:size-3.5"
                title="Löschen (2× klicken)"
                onClick={(e) => {
                  e.stopPropagation()
                  del(p.id, p.name)
                }}
              >
                <Trash2 />
              </Button>
            </CommandItem>
          ))}
        </CommandList>
      </Command>
      <form
        className="border-t p-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) {
            closeDialog(id)
            projectOp('new', { name: name.trim() })
          }
        }}
      >
        <ButtonGroup className="w-full">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Neues Projekt: Name + Enter" className="h-8" />
          <Button size="sm" variant="outline" type="submit" disabled={!name.trim()}>
            <Plus /> Anlegen
          </Button>
        </ButtonGroup>
      </form>
    </Shell>
  )
}

// ====================================================================== highlights (m)

function Highlights({ id, rows: initial }: { id: number; rows: HighlightRow[] }) {
  const compact = useCompactWeb()
  const [rows, setRows] = useState(initial)
  const [filter, setFilter] = useState('')
  const [value, setValue] = useState('')
  const ws = words(filter)
  const shown = rows.filter((r) => matchAll(`${r.where} ${r.text}`.toLowerCase(), ws))
  const cur = shown.find((r) => `m${r.id}` === value) ?? shown[0]
  const remove = (r: HighlightRow) => {
    setRows((x) => x.filter((y) => y.id !== r.id))
    dropMark(r.id)
    void rpc().call('marks_remove', { ids: [r.id] }).catch(() => {})
  }
  const open = (r: HighlightRow) => {
    closeDialog(id)
    const pid = get().focus
    rpc()
      .call<Opened>('highlight_open', { id: r.id })
      .then((o) => applyOpened(pid, o))
      .catch((e) => notify(errText(e), 'error', 'Fehler beim Laden'))
  }
  return (
    <Shell id={id} title="Markierungen" className="max-w-5xl" hints="Enter öffnen · Entf löschen · tippen filtert · Esc schließen">
      <Command
        shouldFilter={false}
        value={cur ? `m${cur.id}` : ''}
        onValueChange={setValue}
        onKeyDown={(e) => {
          if (e.key === 'Delete' && cur) {
            e.preventDefault()
            remove(cur)
          }
        }}
        loop
      >
        <Header>Markierungen ({rows.length})</Header>
        <CommandInput autoFocus={!compact} value={filter} onValueChange={setFilter} placeholder="filtern …" />
        <div className="grid h-[52vh] grid-cols-5">
          <CommandList className="col-span-3 max-h-none border-r p-1">
            <CommandEmpty>{rows.length ? 'Kein Treffer für den Filter' : 'Noch keine Markierungen. Im Text: Auswahl → 1-4 (oder Rechtsklick)'}</CommandEmpty>
            {shown.map((r) => (
              <CommandItem key={r.id} value={`m${r.id}`} onSelect={() => open(r)}>
                <span className="h-3.5 w-3.5 shrink-0 rounded-sm" style={{ background: HL_DARK[Math.max(1, Math.min(4, r.color))] }} />
                <span className="w-32 shrink-0 truncate font-semibold">{r.where}</span>
                <span className="truncate">{r.text.replace(/\n/g, ' ')}</span>
              </CommandItem>
            ))}
          </CommandList>
          <ScrollArea className="col-span-2 p-3">
            {cur && (
              <div className="space-y-2 text-sm">
                <div className="flex items-center gap-2">
                  <span className="rounded px-1.5 text-xs font-semibold text-black" style={{ background: HL_DARK[Math.max(1, Math.min(4, cur.color))] }}>
                    {HL_NAMES[Math.max(1, Math.min(4, cur.color))]}
                  </span>
                  <span className="font-semibold">{cur.where}</span>
                </div>
                <div className="whitespace-pre-wrap font-serif leading-relaxed">{cur.text}</div>
                {cur.note && <div className="italic">{cur.note}</div>}
                <div className="flex gap-1.5 pt-1">
                  <Button size="sm" variant="outline" onClick={() => open(cur)}>
                    Öffnen
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => remove(cur)}>
                    <Trash2 /> Löschen
                  </Button>
                </div>
              </div>
            )}
          </ScrollArea>
        </div>
      </Command>
    </Shell>
  )
}

// ====================================================================== help (?)

const QUICK_HELP: [string, string][] = [
  ['RIS', '533 abgb · § 1295 ff ABGB · art 7 b-vg · abgb · 4 Ob 8/25t · Ra 2020/01/0001 · G 123/2020 · RS0014510 · ECLI:AT:… · bgbl i 87/2015 · jud zu 879 abgb'],
  ['RV', 'rv 958 xxvii · 958 d.B. 27. GP · rv erbrechts-änderung'],
  ['Findok', 'estr rz 102 · lstr · RV/3100783/2020 (BFG) · findok liebhaberei · bfg vermietung'],
  ['EU', 'art 6 dsgvo · dsa · ai act · aeuv 267 · art 47 grc · vo 2016/679 · rl 2019/1937 · C-311/18 · sa C-311/18 · 32016R0679 · COM(2020) 825 · erwg 26 dsgvo · eu <Stichwort>'],
  ['sonst', 'Jev (TypeSafe) wählt Art/Gesetz/§ aus, falls ein API-Key in den Einstellungen steht – sicher: öffnen, unsicher: Vorschläge, sonst Volltext']
]

function Help({ id }: { id: number }) {
  const groups = useMemo(() => {
    const m = new Map<HelpGroup, typeof COMMANDS>()
    for (const c of COMMANDS) {
      if (!commandAvailable(c.id) || /^griff[2-9]$/.test(c.id) || c.id === 'focusCycleBack') continue
      const keys = [...keysFor(c, platform), ...(c.display ?? [])]
      if (!keys.length) continue
      m.set(c.group, [...(m.get(c.group) ?? []), c])
    }
    return [...m.entries()]
  }, [])
  return (
    <Shell id={id} title="Tastenkürzel" className="max-w-4xl" hints={host().desktop ? 'Esc schließt · alles auch per Rechtsklick und Menü · F2 / Befehle listet alle Befehle' : 'Esc schließt · F2 öffnet die Befehlspalette'}>
      <Header>Tastenkürzel</Header>
      <ScrollArea className="h-[70vh]">
        <div className="columns-2 gap-8 p-4 text-sm">
          <div className="mb-4 break-inside-avoid">
            <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
              Quick Search <Shortcut hint={shortcutHint('quickSearch', platform)} />
            </div>
            {QUICK_HELP.map(([k, v]) => (
              <div key={k} className="flex gap-2 py-0.5">
                <span className="w-12 shrink-0 font-semibold">{k}</span>
                <span className="text-muted-foreground">{v}</span>
              </div>
            ))}
          </div>
          {groups.map(([g, cmds]) => (
            <div key={g} className="mb-4 break-inside-avoid">
              <div className="mb-2 text-xs font-medium text-muted-foreground">{g}</div>
              {cmds.map((c) => (
                <div key={c.id} className="flex items-start gap-2 py-0.5">
                  <span className="flex w-36 shrink-0 flex-wrap gap-1">
                    {(c.id === 'griff1' ? [platform === 'mac' ? 'cmd+1' : 'alt+1'] : [...keysFor(c, platform), ...(c.display ?? [])]).slice(0, 3).map((k) => (
                      <Kbd key={k}>{c.id === 'griff1' ? formatKey(k, platform) + ' … 9' : formatKey(k, platform)}</Kbd>
                    ))}
                  </span>
                  <span>
                    {c.id === 'griff1' ? 'Register 1–9 öffnen' : c.title.replace(/ …$/, '')}
                    {c.help && <span className="text-muted-foreground"> – {c.help}</span>}
                  </span>
                </div>
              ))}
            </div>
          ))}
          <div className="mb-4 break-inside-avoid text-muted-foreground">
            <div className="mb-2 text-xs font-medium text-muted-foreground">Maus</div>
            Klick setzt den Cursor (Absatz) · Ziehen markiert · Rechtsklick: Markieren, Verweise, Fassungen, Judikatur, Beobachten, Browser, Split ·
            Inhaltsverzeichnis/Griffband: Klick öffnet, Rechtsklick für mehr
          </div>
        </div>
      </ScrollArea>
    </Shell>
  )
}

// ====================================================================== palette (F2)

function Palette({ id }: { id: number }) {
  const compact = useCompactWeb()
  const [q, setQ] = useState('')
  const ws = words(q)
  const cmds = COMMANDS.filter((c) => commandAvailable(c.id) && !c.noPalette && matchAll(`${c.title} ${c.help ?? ''}`.toLowerCase(), ws))
  return (
    <Shell id={id} title="Befehle" className="max-w-xl" hints="Enter ausführen · tippen filtert · Esc schließen">
      <Command shouldFilter={false} loop>
        <CommandInput autoFocus={!compact} value={q} onValueChange={setQ} placeholder="Befehl …" />
        <CommandList className="max-h-[55vh] p-1">
          <CommandEmpty>Kein Befehl</CommandEmpty>
          {cmds.map((c) => (
            <CommandItem
              key={c.id}
              value={c.id}
              onSelect={() => {
                closeDialog(id)
                run(c.id)
              }}
            >
              <span className="font-medium">{c.title}</span>
              {c.help && <span className="truncate text-xs text-muted-foreground">{c.help}</span>}
              <Shortcut hint={shortcutHint(c.id, platform)} className="ml-auto" />
            </CommandItem>
          ))}
        </CommandList>
      </Command>
    </Shell>
  )
}

// ====================================================================== Stichtag (D)

function DateDialog({ id, pane }: { id: number; pane: number }) {
  const compact = useCompactWeb()
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  return (
    <Shell id={id} title="Fassung zum Stichtag" className="max-w-md" hints="Enter öffnen · Esc schließen">
      <Header>Fassung zum Stichtag</Header>
      <form
        className="p-4"
        onSubmit={(e) => {
          e.preventDefault()
          const m = lawAt(pane, text)
          if (m) setErr(m)
          else closeDialog(id)
        }}
      >
        <Field data-invalid={!!err}>
          <FieldLabel htmlFor="stichtag">Stichtag</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="stichtag"
              autoFocus={!compact}
              aria-invalid={!!err}
              value={text}
              onChange={(e) => (setText(e.target.value), setErr(''))}
              placeholder="TT.MM.JJJJ, z. B. 01.01.2015"
            />
            <Button type="submit" disabled={!text.trim()}>
              Öffnen
            </Button>
          </div>
          <FieldDescription>Das Gesetz in der an diesem Tag geltenden Fassung, am selben §.</FieldDescription>
          <FieldError>{err}</FieldError>
        </Field>
      </form>
    </Shell>
  )
}

// ====================================================================== Strg+G

function Jump({ id, pane }: { id: number; pane: number }) {
  const compact = useCompactWeb()
  const p = useApp((s) => s.panes.find((x) => x.id === pane))
  const [text, setText] = useState('')
  const [targets, setTargets] = useState<FindTarget[]>([])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const ac = useRef<AbortController | null>(null)
  const key = p?.session?.key
  useEffect(() => {
    ac.current?.abort()
    if (!text.trim() || !key) {
      setTargets([])
      return
    }
    const c = new AbortController()
    ac.current = c
    setBusy(true)
    rpc()
      .call<FindTarget[]>('session_find', { key, text }, { signal: c.signal })
      .then((ts) => !c.signal.aborted && setTargets(ts))
      .catch((e) => !isCancel(e) && setStatus(errText(e)))
      .finally(() => !c.signal.aborted && setBusy(false))
    return () => c.abort()
  }, [text, key])
  return (
    <Shell id={id} title="Springen" className="max-w-xl" hints="tippen filtert · ↑↓ wählen · Enter öffnen · Esc schließen" onClose={() => ac.current?.abort()}>
      <Command shouldFilter={false} loop>
        <Header>Springen · {p?.session?.law.label}</Header>
        <CommandInput
          autoFocus={!compact}
          value={text}
          onValueChange={setText}
          placeholder="1295 · § 5a · Art. 7 · Wort aus der Überschrift"
        />
        {busy && (
          <div className="flex items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
            <Spinner className="size-3" /> lädt …
          </div>
        )}
        {status && <div className="px-3 py-1 text-xs text-muted-foreground">{status}</div>}
        <CommandList className="max-h-[50vh] p-1">
          {text.trim() && !busy && <CommandEmpty>Keine Bestimmung gefunden</CommandEmpty>}
          {targets.map((t) => (
            <CommandItem
              key={`${t.index}`}
              value={`t${t.index}`}
              onSelect={() => {
                closeDialog(id)
                jumpTo(pane, t.index, -1, 0, null)
              }}
            >
              {t.label}
            </CommandItem>
          ))}
        </CommandList>
      </Command>
    </Shell>
  )
}

// ====================================================================== watchlist (Strg+W)

function Watchlist({ id }: { id: number }) {
  const compact = useCompactWeb()
  const watches = useApp((s) => s.watches)
  const changed = useApp((s) => s.watchChanged)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const cur: Watch | undefined = watches.find((w) => `w${w.id}` === value) ?? watches[0]
  const check = () => {
    setBusy(true)
    void watchCheck(true).finally(() => setBusy(false))
  }
  return (
    <Shell
      id={id}
      title="Watchlist"
      className="max-w-3xl"
      hints="Enter → Diff/öffnen · s gesehen · Entf entfernen · r jetzt prüfen · Esc schließen"
    >
      <Command
        value={cur ? `w${cur.id}` : ''}
        onValueChange={setValue}
        onKeyDown={(e) => {
          if (!cur) return
          if (e.key === 'Delete' || e.key === 'Backspace') watchRemove(cur.id)
          else if (e.key === 's') void watchSeen(cur.id)
          else if (e.key === 'r') check()
          else return
          e.preventDefault()
        }}
        loop
      >
        <Header
          right={
            <Button size="sm" variant="ghost" onClick={check} disabled={busy}>
              {busy ? <Spinner /> : <RefreshCw />} jetzt prüfen <Kbd>r</Kbd>
            </Button>
          }
        >
          {changed ? `Watchlist · ${changed} geändert seit letztem Besuch` : 'Watchlist'}
        </Header>
        <CommandList className="max-h-[55vh] p-1" tabIndex={0} autoFocus={!compact}>
          <CommandEmpty>
            Noch nichts beobachtet. Im Text: <Kbd>W</Kbd> (§) · Befehle → „Gesetz beobachten“
          </CommandEmpty>
          {watches.map((w) => (
            <CommandItem key={w.id} value={`w${w.id}`} onSelect={() => watchOpen(get().focus, w)}>
              <span className="w-14 shrink-0">{w.changed && <Badge label="Watch" />}</span>
              <span className="w-40 shrink-0 truncate font-semibold">{w.label}</span>
              <span className="truncate text-muted-foreground">{w.detail || (w.kind === 'law' ? `ganzes Gesetz · ${w.current}` : 'unverändert')}</span>
              <ButtonGroup className="ml-auto">
                <Button variant="outline" size="sm" className="h-7 px-2 text-xs" title="gesehen (s)" onClick={(e) => (e.stopPropagation(), void watchSeen(w.id))}>
                  <Check /> gesehen
                </Button>
                <Button variant="outline" size="icon" className="size-7 [&_svg]:size-3.5" title="entfernen (Entf)" onClick={(e) => (e.stopPropagation(), watchRemove(w.id))}>
                  <Trash2 />
                </Button>
              </ButtonGroup>
            </CommandItem>
          ))}
        </CommandList>
      </Command>
    </Shell>
  )
}

// ====================================================================== settings

function SettingRow({ label, description, children }: { label: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Field orientation="horizontal" className="min-w-0 justify-between gap-6 py-3">
      <FieldContent className="min-w-0 gap-1">
        <FieldTitle>{label}</FieldTitle>
        {description && <FieldDescription className="text-xs">{description}</FieldDescription>}
      </FieldContent>
      <div className="flex shrink-0 items-center">{children}</div>
    </Field>
  )
}

function PathLine({ label, value }: { label: string; value?: string }) {
  return (
    <div className="flex min-w-0 gap-1.5">
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 truncate font-mono" title={value}>
        {value || '–'}
      </span>
    </div>
  )
}

/** API key of the AI fallback (Jev / TypeSafe): stored in ris.db, the core rebuilds the
 * interpreter on save. Without a key the field is marked as a warning (rules + full text only). */
function AiKeyRow() {
  const ai = useApp((s) => s.hello?.ai)
  const [stored, setStored] = useState<boolean | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void rpc()
      .call<Record<string, string | null>>('settings', { keys: [AI_KEY_SETTING] })
      .then((r) => setStored(!!(r[AI_KEY_SETTING] ?? '').trim()))
      .catch(() => setStored(false))
  }, [])
  const off = !ai?.available
  const fromEnv = !off && stored === false
  const save = async (key: string) => {
    setBusy(true)
    try {
      await rpc().call('set_setting', { key: AI_KEY_SETTING, value: key.trim() })
      const hello = await rpc().call<NonNullable<ReturnType<typeof get>['hello']>>('hello', { units: get().hello?.units ?? 'utf16' })
      set((s) => ({ hello: s.hello ? { ...s.hello, ai: hello.ai } : hello }))
      setStored(!!key.trim())
      setValue('')
      notify(hello.ai.available ? 'KI-Fallback aktiv' : `KI-Fallback aus: ${hello.ai.error ?? ''}`, hello.ai.available ? 'info' : 'warning')
    } catch (e) {
      notify(errText(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="min-w-0 space-y-2 py-3">
      <div className="flex items-center justify-between gap-2">
        <FieldTitle>KI-Fallback (Jev · TypeSafe)</FieldTitle>
        {ai && (
          <UiBadge variant="outline" className={cn('shrink-0', off ? 'border-amber-500/60 text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}>
            {off ? 'aus' : 'aktiv'}
          </UiBadge>
        )}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) void save(value)
        }}
      >
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="TypeSafe API-Key"
          aria-invalid={off || undefined}
          placeholder={stored ? '•••••••• gespeichert' : fromEnv ? 'aus TYPESAFE_API_KEY (Umgebung)' : 'API-Key eintragen'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className={cn('h-8 min-w-0 flex-1 font-mono text-xs', off && 'border-amber-500/70 focus-visible:ring-amber-500/40')}
        />
        <Button size="sm" type="submit" disabled={busy || !value.trim()}>
          Speichern
        </Button>
        {stored && (
          <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => void save('')}>
            Entfernen
          </Button>
        )}
      </form>
      {off ? (
        <FieldDescription className="text-xs text-amber-600 dark:text-amber-400">
          KI-Fallback aus{ai?.error ? ` (${ai.error})` : ''} – Regeln + Volltext aktiv.
        </FieldDescription>
      ) : (
        <FieldDescription className="text-xs">Unklare Eingaben in der Quick Search ordnet Jev einem Gesetz und § zu. Der Key bleibt lokal in ris.db.</FieldDescription>
      )}
    </div>
  )
}

const AI_KEY_SETTING = 'typesafe_api_key'

function Settings({ id }: { id: number }) {
  const desktop = host().desktop
  const theme = useApp((s) => s.theme)
  const serif = useApp((s) => s.serif)
  const width = useApp((s) => s.readerWidth)
  const cmp = useApp((s) => s.cmpLayout)
  const [start, setStart] = useState(setting('start_search') !== '0')
  const [st, setSt] = useState<{ repo: string; repoFrom: string; command: string } | null>(null)
  useEffect(() => {
    void desktop?.status().then(setSt)
  }, [desktop])
  const save = (key: string, value: string) => void rpc().call('set_setting', { key, value }).catch(() => {})
  return (
    <Shell id={id} title="Einstellungen" className="max-w-xl" hints={desktop ? 'gespeichert in ris.db – gilt auch für die TUI (Theme, Vergleich, Start mit Suche)' : undefined}>
      <Header>Einstellungen</Header>
      <FieldGroup className="min-w-0 gap-0 divide-y px-4 py-1">
        <SettingRow label="Darstellung">
          <ToggleGroup type="single" variant="outline" size="sm" value={theme} onValueChange={(v) => v && setMode(v as 'light' | 'dark' | 'auto', false)}>
            <ToggleGroupItem value="light">
              <Sun /> hell
            </ToggleGroupItem>
            <ToggleGroupItem value="dark">
              <Moon /> dunkel
            </ToggleGroupItem>
            <ToggleGroupItem value="auto">
              <Monitor /> auto
            </ToggleGroupItem>
          </ToggleGroup>
        </SettingRow>
        <SettingRow label="Leseschrift">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={serif ? 'serif' : 'sans'}
            onValueChange={(v) => {
              if (!v) return
              set({ serif: v === 'serif' })
              if (desktop) save('desktop_font', v)
            }}
          >
            <ToggleGroupItem value="serif" className="font-serif">
              Serif
            </ToggleGroupItem>
            <ToggleGroupItem value="sans">Sans</ToggleGroupItem>
          </ToggleGroup>
        </SettingRow>
        <SettingRow label="Textbreite" description={`${width} Zeichen (ris_width)`}>
          <Slider
            className="w-44"
            min={60}
            max={140}
            step={4}
            value={[width]}
            onValueChange={([v]) => set({ readerWidth: v })}
            onValueCommit={([v]) => save('ris_width', String(v))}
          />
        </SettingRow>
        <SettingRow label="Fassungsvergleich">
          <ToggleGroup type="single" variant="outline" size="sm" value={cmp} onValueChange={(v) => v && (set({ cmpLayout: v as 'side' | 'markup' }), save('compare_layout', v))}>
            <ToggleGroupItem value="side">side-by-side</ToggleGroupItem>
            <ToggleGroupItem value="markup">Markup</ToggleGroupItem>
          </ToggleGroup>
        </SettingRow>
        {desktop && <AiKeyRow />}
        <SettingRow label="Beim Start Quick Search öffnen">
          <Switch
            checked={start}
            onCheckedChange={(v) => {
              setStart(v)
              save('start_search', v ? '1' : '0')
            }}
          />
        </SettingRow>
        <div className="min-w-0 space-y-2 py-3">
          <FieldTitle>Datenquellen</FieldTitle>
          <SourceList />
          <Button size="sm" variant="outline" onClick={() => run('about')}>
            Über {PRODUCT} …
          </Button>
        </div>
        {desktop && <div className="min-w-0 space-y-1 py-3 text-xs text-muted-foreground">
          <PathLine label="Repo:" value={st ? `${st.repo}${st.repoFrom ? ` (${st.repoFrom})` : ''}` : ''} />
          <PathLine label="Bridge:" value={st?.command} />
          <PathLine label="Daten:" value={get().hello?.db} />
          <div className="flex gap-2 pt-2">
            <Button size="sm" variant="outline" onClick={() => void desktop.chooseRepo().then((s) => (setSt(s), s.alive && location.reload()))}>
              <FolderSearch /> Repo wählen …
            </Button>
            <Button size="sm" variant="outline" onClick={() => run('bridgeRestart')}>
              <RefreshCw /> Bridge neu starten
            </Button>
          </div>
        </div>}
      </FieldGroup>
    </Shell>
  )
}


// ====================================================================== About, first start

const ext = (url: string) => (e: React.MouseEvent) => {
  e.preventDefault()
  void host().openExternal(url)
}

/** Data sources with their attribution (launch plan 1.3) – About and Settings. */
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

function Disclaimer() {
  return (
    <ul className="list-disc space-y-1 pl-4 text-sm leading-snug">
      {DISCLAIMER.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </ul>
  )
}

/** docs/legal/EULA.md as plain blocks: "# / ##" headings, "- " bullets, paragraphs. */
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

function About({ id }: { id: number }) {
  const coreVersion = useApp((s) => s.hello?.version)
  const [version, setVersion] = useState('')
  const [eula, setEula] = useState(false)
  useEffect(() => {
    void host().desktop?.info().then((i) => setVersion(i.version))
  }, [])
  return (
    <Shell id={id} title={`Über ${PRODUCT}`} className="max-w-xl">
      <Header>Über {PRODUCT}</Header>
      <ScrollArea className="max-h-[70vh]">
        <div className="space-y-4 px-4 py-4">
          <div>
            <div className="text-lg font-semibold">{PRODUCT}</div>
            <div className="text-xs text-muted-foreground">
              Version {(host().desktop ? version : coreVersion) || '–'} ·{' '}
              <a href={WEBSITE} onClick={ext(WEBSITE)} className="underline-offset-2 hover:underline">
                {WEBSITE.replace('https://', '')}
              </a>
            </div>
          </div>
          <Disclaimer />
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">Datenquellen</div>
            <SourceList />
          </div>
          {eula && (
            <div className="rounded-md border p-3">
              <Terms />
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setEula((x) => !x)}>
              Nutzungsbedingungen {eula ? 'ausblenden' : 'anzeigen'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void host().openNotices().then((ok) => ok || notify('Drittlizenzen liegen nur dem gebauten Paket bei', 'info'))}
            >
              Drittlizenzen
            </Button>
          </div>
        </div>
      </ScrollArea>
    </Shell>
  )
}

function Terms() {
  return (
    <div className="space-y-3">
      {!host().desktop && (
        <p className="text-sm text-muted-foreground">Entwurf für die Desktop-App. Die Nutzungsbedingungen für die Web-App folgen vor der Veröffentlichung.</p>
      )}
      <MarkdownText text={EULA_TEXT} />
    </div>
  )
}

function Legal({ d }: { d: Extract<DialogT, { type: 'legal' }> }) {
  const title = legalTitles[d.page]
  const text = d.page === 'imprint' ? IMPRINT_TEXT : PRIVACY_TEXT
  return (
    <Shell id={d.id} title={title} className="max-w-xl">
      <Header>{title}</Header>
      <ScrollArea className="max-h-[70vh]">
        <div className="px-4 py-4">{d.page === 'terms' ? <Terms /> : <MarkdownText text={text} />}</div>
      </ScrollArea>
    </Shell>
  )
}

/** First start (and after a new version of the terms): notice + licence terms, must be accepted. */
function Welcome({ id }: { id: number }) {
  const desktop = host().desktop
  const accept = () => {
    if (desktop) void rpc().call('set_setting', { key: EULA_SETTING, value: EULA_VERSION }).catch(() => {})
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
              {desktop ? <Terms /> : <MarkdownText text={PRIVACY_TEXT} />}
            </div>
          </div>
        </ScrollArea>
        <div className="flex items-center justify-end gap-2 border-t bg-muted/40 px-3 py-2">
          {desktop && <Button size="sm" variant="ghost" onClick={() => desktop.quit()}>
            Ablehnen und beenden
          </Button>}
          <Button size="sm" onClick={accept} autoFocus>
            {desktop ? 'Zustimmen' : 'Weiter zur Suche'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
