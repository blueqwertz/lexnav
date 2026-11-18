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
import { Badge as UiBadge, type BadgeProps } from './ui/badge'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from './ui/breadcrumb'
import { Button } from './ui/button'
import { Shortcut } from './ui/kbd'
import { Separator } from './ui/separator'
import { Toggle } from './ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

/** A view switch (on/off) is a shadcn Toggle, an action a ghost Button; both with tooltip + Kbd. */
function IconBtn({ id, label, children, active }: { id: string; label: string; children: ReactNode; active?: boolean }) {
  const hint = shortcutHint(id, platform)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {active === undefined ? (
          <Button variant="ghost" size="icon-sm" aria-label={label} className="no-drag text-muted-foreground" onClick={() => run(id)}>
            {children}
          </Button>
        ) : (
          <Toggle size="sm" aria-label={label} pressed={active} onPressedChange={() => run(id)} className="no-drag text-muted-foreground">
            {children}
          </Toggle>
        )}
      </TooltipTrigger>
      <TooltipContent>
        {label}
        <Shortcut hint={hint} />
      </TooltipContent>
    </Tooltip>
  )
}

export function TitleBar() {
  const p = useApp((s) => s.panes.find((x) => x.id === s.focus) ?? s.panes[0])
  const split = useApp((s) => s.panes.length > 1)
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
    <div className={cn('drag flex h-12 shrink-0 items-center gap-1 border-b bg-sidebar px-2', mac && 'pl-[78px]')}>
      <IconBtn id="sidebarToggle" label="Seitenleiste" active={sidebar}>
        <PanelLeft />
      </IconBtn>
      <Button
        variant="outline"
        size="sm"
        className="no-drag ml-1 h-8 w-60 shrink-0 justify-start gap-2 bg-muted/50 px-2 font-normal text-muted-foreground shadow-none hover:bg-muted hover:text-muted-foreground dark:bg-input/30"
        onClick={() => run('quickSearch')}
      >
        <Search />
        <span className="flex-1 truncate text-left">Suchen …</span>
        <Shortcut hint={shortcutHint('quickSearch', platform)} className="-mr-0.5" />
      </Button>
      <div className="mx-2 flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        {p.fassung && <Pill variant="outline">Fassung vom {germanDate(p.fassung)}</Pill>}
        {p.viewBadge && <Pill variant="secondary">{p.viewBadge}</Pill>}
        {watchChanged > 0 && (
          <UiBadge variant="destructive" asChild className="no-drag shrink-0 cursor-pointer">
            <button onClick={() => run('watchlist')}>{watchChanged} geändert</button>
          </UiBadge>
        )}
        {cnt && <Pill>Treffer {cnt}</Pill>}
        {d ? (
          <Breadcrumb className="min-w-0">
            <BreadcrumbList className="flex-nowrap">
              <BreadcrumbItem className={cn('shrink-0', !d.heading && 'shrink')}>
                <BreadcrumbPage className={cn('font-medium', d.heading && 'text-muted-foreground')}>{d.title}</BreadcrumbPage>
              </BreadcrumbItem>
              {d.heading && (
                <>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem>
                    <BreadcrumbPage className="font-medium">{d.heading}</BreadcrumbPage>
                  </BreadcrumbItem>
                </>
              )}
              {n > 0 && i >= 0 && (
                <BreadcrumbItem className="shrink-0 tabular-nums">
                  {i + 1}/{n}
                </BreadcrumbItem>
              )}
              {p.selecting && <BreadcrumbItem className="shrink-0">· Auswahl aktiv (1-4 färben)</BreadcrumbItem>}
            </BreadcrumbList>
          </Breadcrumb>
        ) : (
          <span className="truncate text-muted-foreground">{status || (ai && !ai.available ? `KI-Fallback aus (${ai.error ?? ''}) – Regeln + Volltext aktiv` : '')}</span>
        )}
      </div>
      <div className="flex items-center gap-0.5">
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
      </div>
      <Separator orientation="vertical" className="mx-1 h-4" />
      <div className="flex items-center gap-0.5">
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
    </div>
  )
}

function Pill({ children, variant }: { children: ReactNode; variant?: BadgeProps['variant'] }) {
  return (
    <UiBadge variant={variant} className="shrink-0">
      {children}
    </UiBadge>
  )
}
