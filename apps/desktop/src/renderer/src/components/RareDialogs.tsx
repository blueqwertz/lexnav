// Rarely opened dialogs (projects, highlights, help, palette, date, jump, watchlist, settings, about, legal).
// Loaded on demand by Dialogs.tsx so the first screen does not pay for them.

import { checkForUpdates, installUpdate, updateStatusText, useUpdateState } from '@/features/updates'
import { host } from '@/lib/host'
import { useCompactWeb } from '@/lib/responsive'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, ExternalLink, Monitor, Moon, Plus, RefreshCw, Sun, Trash2 } from 'lucide-react'
import { COMMANDS, formatKey, keysFor, shortcutHint, type HelpGroup } from '@shared/keymap'
import type { FindTarget, HighlightRow, Opened, Watch } from '@shared/types'
import { cn } from '@/lib/utils'
import { platform } from '@/lib/platform'
import { errText, isCancel } from '@/lib/rpc'
import { notify, notifyError } from '@/lib/notify'
import { HL_DARK, HL_NAMES } from '@/lib/theme'
import { commandAvailable, run, setMode } from '@/features/commands'
import { applyOpened, dropMark, jumpTo, projectOp } from '@/features/open'
import { lawAt } from '@/features/versions'
import { watchCheck, watchOpen, watchRemove, watchSeen } from '@/features/watch'
import { closeDialog, get, rpc, set, setting, useApp, type Dialog as DialogT } from '@/state/store'
import { Badge } from './Badge'
import { Badge as UiBadge } from './ui/badge'
import { ButtonGroup } from './ui/button-group'
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from './ui/field'
import { Slider } from './ui/slider'
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'
import { Spinner } from './ui/spinner'
import { Button } from './ui/button'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from './ui/command'
import { Input } from './ui/input'
import { Kbd, Shortcut } from './ui/kbd'
import { ScrollArea } from './ui/scroll-area'
import { Switch } from './ui/switch'
import { PRODUCT, WEBSITE } from '@shared/brand'
import PRIVACY_TEXT from '@legal/DATENSCHUTZ-WEB.md?raw'
import { legalTitles } from './WebFooter'
import { Header, matchAll, Shell, words } from './Dialogs'
import { Disclaimer, ext, License, MarkdownText, SourceList } from './LegalText'

// ====================================================================== projects

export function Projects({ id }: { id: number }) {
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

export function Highlights({ id, rows: initial }: { id: number; rows: HighlightRow[] }) {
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
      .catch((e) => notifyError(e, 'Fehler beim Laden'))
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

export function Help({ id }: { id: number }) {
  const groups = useMemo(() => {
    const m = new Map<HelpGroup, typeof COMMANDS>()
    for (const c of COMMANDS) {
      if (!commandAvailable(c.id) || /^griff[2-9]$/.test(c.id)) continue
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

export function Palette({ id }: { id: number }) {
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

export function DateDialog({ id, pane }: { id: number; pane: number }) {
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

export function Jump({ id, pane }: { id: number; pane: number }) {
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

export function Watchlist({ id }: { id: number }) {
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

function UpdateRow() {
  const s = useUpdateState()
  if (!s) return null
  const off = s.mode === 'off'
  const busy = s.phase === 'checking'
  const how =
    s.mode === 'install'
      ? 'Beim Start und alle 6 Stunden auf GitHub prüfen, im Hintergrund laden und beim Beenden installieren.'
      : s.mode === 'notify'
        ? 'Beim Start und alle 6 Stunden auf GitHub prüfen und auf neue Versionen hinweisen.'
        : 'Nur in der installierten App.'
  return (
    <div className="min-w-0 py-3">
      <Field orientation="horizontal" className="min-w-0 justify-between gap-6">
        <FieldContent className="min-w-0 gap-1">
          <FieldTitle>Automatisch nach Updates suchen</FieldTitle>
          <FieldDescription className="text-xs">{how}</FieldDescription>
        </FieldContent>
        <Switch
          aria-label="Automatisch nach Updates suchen"
          disabled={off}
          checked={s.auto && !off}
          onCheckedChange={(v) => void host().desktop?.setAutoUpdate(v)}
        />
      </Field>
      {!off && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 pt-2 text-xs text-muted-foreground">
          <span role="status" className="min-w-0 flex-1 truncate" title={updateStatusText(s)}>
            {updateStatusText(s)}
          </span>
          {s.phase === 'ready' ? (
            <Button size="sm" onClick={installUpdate}>
              <RefreshCw /> Jetzt neu starten
            </Button>
          ) : s.phase === 'available' && s.url ? (
            <Button size="sm" onClick={() => void host().openExternal(s.url!)}>
              <ExternalLink /> Herunterladen
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={busy || s.phase === 'downloading'} onClick={() => void checkForUpdates()}>
              {busy ? <Spinner /> : <RefreshCw />} Jetzt prüfen
            </Button>
          )}
        </div>
      )}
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
      notifyError(e)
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

export function Settings({ id }: { id: number }) {
  const desktop = host().desktop
  const theme = useApp((s) => s.theme)
  const serif = useApp((s) => s.serif)
  const width = useApp((s) => s.readerWidth)
  const cmp = useApp((s) => s.cmpLayout)
  const [start, setStart] = useState(setting('start_search') !== '0')
  const [st, setSt] = useState<{ command: string } | null>(null)
  useEffect(() => {
    void desktop?.status().then(setSt)
  }, [desktop])
  const save = (key: string, value: string) => void rpc().call('set_setting', { key, value }).catch(() => {})
  return (
    <Shell id={id} title="Einstellungen" className="max-w-xl" hints={desktop ? 'gespeichert in ris.db – gilt auch für die TUI (Theme, Vergleich, Start mit Suche)' : undefined}>
      <Header>Einstellungen</Header>
      <ScrollArea className="max-h-[calc(100dvh-9rem)] min-h-0 [&_[data-radix-scroll-area-viewport]>div]:!block">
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
        {desktop && <UpdateRow />}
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
          <PathLine label="Kern:" value={st?.command} />
          <PathLine label="Daten:" value={get().hello?.db} />
          <div className="flex gap-2 pt-2">
            <Button size="sm" variant="outline" onClick={() => run('bridgeRestart')}>
              <RefreshCw /> Kern neu starten
            </Button>
          </div>
        </div>}
        </FieldGroup>
      </ScrollArea>
    </Shell>
  )
}


export function About({ id }: { id: number }) {
  const coreVersion = useApp((s) => s.hello?.version)
  const [version, setVersion] = useState('')
  const [license, setLicense] = useState(false)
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
          {license && (
            <div className="rounded-md border p-3">
              <License />
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setLicense((x) => !x)}>
              Lizenz {license ? 'ausblenden' : 'anzeigen'}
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

export function Legal({ d }: { d: Extract<DialogT, { type: 'legal' }> }) {
  const title = legalTitles[d.page]
  return (
    <Shell id={d.id} title={title} className="max-w-xl">
      <Header>{title}</Header>
      <ScrollArea className="max-h-[70vh]">
        <div className="px-4 py-4">{d.page === 'license' ? <License /> : <MarkdownText text={PRIVACY_TEXT} />}</div>
      </ScrollArea>
    </Shell>
  )
}

