// Slim title bar (macOS: hiddenInset, the traffic lights sit left): sidebar toggle, the search
// field, the header line of the TUI (document – heading · badges), view buttons.

import { Columns2, Command as CommandIcon, Eye, Keyboard, ListTree, Moon, PanelLeft, PanelRight, Search, Sun } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { counter } from '@/lib/find'
import { platform } from '@/lib/platform'
import { germanDate } from '@/lib/text'
import { run } from '@/features/commands'
import { cursorDoc, cursorIndex, isDark, useApp } from '@/state/store'
import { shortcutHint } from '@shared/keymap'
import { Button } from './ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

function IconBtn({ id, label, children, active }: { id: string; label: string; children: ReactNode; active?: boolean }) {
  const hint = shortcutHint(id, platform)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" className={cn('no-drag text-muted-foreground', active && 'bg-accent text-foreground')} onClick={() => run(id)}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {hint && <span className="ml-2 opacity-70">{hint}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

export function TitleBar() {
  const p = useApp((s) => s.panes.find((x) => x.id === s.focus) ?? s.panes[0])
  const split = useApp((s) => s.panes.length > 1)
  const paneIdx = useApp((s) => s.panes.findIndex((x) => x.id === s.focus))
  const sidebar = useApp((s) => s.sidebarOpen)
  const toc = useApp((s) => !s.tocHidden)
  const right = useApp((s) => s.rightOpen || !!s.panes.find((x) => x.id === s.focus)?.summaryVisible)
  const dark = useApp((s) => isDark(s))
  const watchChanged = useApp((s) => s.watchChanged)
  const status = useApp((s) => s.panes.find((x) => x.id === s.focus)?.status ?? '')
  const ai = useApp((s) => s.hello?.ai)
  const d = cursorDoc(p)
  const cnt = p.findOpen ? counter(p.find) : ''
  const n = p.session ? p.session.entries.length : 0
  const i = cursorIndex(p)
  const mac = platform === 'mac'

  return (
    <div className={cn('drag flex h-11 shrink-0 items-center gap-1 border-b bg-sidebar px-2', mac && 'pl-[78px]')}>
      <IconBtn id="sidebarToggle" label="Seitenleiste" active={sidebar}>
        <PanelLeft />
      </IconBtn>
      <button
        className="no-drag ml-1 flex h-7 w-56 shrink-0 items-center gap-2 rounded-md border bg-background px-2 text-left text-xs text-muted-foreground shadow-sm hover:border-ring/50"
        onClick={() => run('quickSearch')}
      >
        <Search className="h-3.5 w-3.5" />
        <span className="flex-1 truncate">Suchen …</span>
        <kbd className="rounded border bg-muted px-1 text-[10px]">{shortcutHint('quickSearch', platform)}</kbd>
      </button>
      <div className="mx-2 flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
        {split && <Pill className="bg-primary text-primary-foreground">Split · {paneIdx === 1 ? 'rechts' : 'links'}</Pill>}
        {p.fassung && <Pill className="bg-[#b34700] text-white">Fassung vom {germanDate(p.fassung)}</Pill>}
        {p.viewBadge && <Pill className="bg-[#495057] text-white">{p.viewBadge}</Pill>}
        {watchChanged > 0 && (
          <button className="no-drag" onClick={() => run('watchlist')}>
            <Pill className="bg-[#a61e4d] text-white">● {watchChanged} geändert</Pill>
          </button>
        )}
        {cnt && <Pill className="bg-primary text-primary-foreground">Treffer {cnt} · n/p</Pill>}
        {d ? (
          <span className="min-w-0 truncate">
            <span className="font-semibold">{d.title}</span>
            {d.heading && <span> – {d.heading}</span>}
            {n > 0 && i >= 0 && <span className="text-muted-foreground"> · {i + 1}/{n}</span>}
            {p.selecting && <span className="text-muted-foreground"> · Auswahl aktiv (1-4 färben)</span>}
          </span>
        ) : (
          <span className="truncate text-muted-foreground">{status || (ai && !ai.available ? `KI-Fallback aus (${ai.error ?? ''}) – Regeln + Volltext aktiv` : '')}</span>
        )}
      </div>
      <IconBtn id="tocToggle" label="Inhaltsverzeichnis" active={toc}>
        <ListTree />
      </IconBtn>
      <IconBtn id="splitToggle" label="Split-Ansicht" active={split}>
        <Columns2 />
      </IconBtn>
      <IconBtn id="watchlist" label="Watchlist">
        <Eye />
      </IconBtn>
      <IconBtn id="rightPanelToggle" label="Rechte Leiste (Zusammenfassung, Verweise)" active={right}>
        <PanelRight />
      </IconBtn>
      <IconBtn id="themeToggle" label={dark ? 'Hell' : 'Dunkel'}>
        {dark ? <Sun /> : <Moon />}
      </IconBtn>
      <IconBtn id="palette" label="Befehle">
        <CommandIcon />
      </IconBtn>
      <IconBtn id="help" label="Tastenkürzel">
        <Keyboard />
      </IconBtn>
    </div>
  )
}

function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold', className)}>{children}</span>
}
