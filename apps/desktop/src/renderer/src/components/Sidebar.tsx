// Left sidebar: project + Griffband (register tabs), Watchlist, zuletzt gesucht, Markierungen.

import { useState } from 'react'
import { ArrowDown, ArrowUp, Bookmark, ChevronDown, Columns2, Eye, FolderOpen, Highlighter, History, Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { platform } from '@/lib/platform'
import { tabColor } from '@/lib/theme'
import { run, openHighlights } from '@/features/commands'
import { activeRef, copyGriff, moveGriff, openGriff, projectOp, removeGriff, searchAndOpen } from '@/features/open'
import { watchOpen, watchRemove, watchSeen } from '@/features/watch'
import { focused as focusedPane, isDark, pushDialog, useApp } from '@/state/store'
import { shortcutHint } from '@shared/keymap'
import type { Item } from '@shared/types'
import { Badge } from './Badge'
import { Button } from './ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from './ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu'
import { ScrollArea } from './ui/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

function Section({ title, right, children, open: initial = true }: { title: string; right?: React.ReactNode; children: React.ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial)
  return (
    <div className="mb-2">
      <div className="group flex h-7 items-center px-2">
        <button className="flex flex-1 items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)}>
          <ChevronDown className={cn('h-3 w-3 transition-transform', !open && '-rotate-90')} />
          {title}
        </button>
        {right}
      </div>
      {open && children}
    </div>
  )
}

export function Sidebar() {
  const lib = useApp((s) => s.lib)
  const region = useApp((s) => s.region)
  const griffCursor = useApp((s) => s.griffCursor)
  const watches = useApp((s) => s.watches)
  const watchChanged = useApp((s) => s.watchChanged)
  const dark = useApp((s) => isDark(s))
  const ref = useApp((s) => activeRef(s.panes.find((p) => p.id === s.focus) ?? s.panes[0]))
  const project = lib.projects.find((p) => p.id === lib.active)

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-10 shrink-0 items-center gap-1 px-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start gap-1.5 px-2 font-semibold">
              <FolderOpen className="text-muted-foreground" />
              <span className="truncate">{project?.name ?? 'Projekt'}</span>
              <ChevronDown className="ml-auto opacity-50" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {lib.projects.map((p) => (
              <DropdownMenuItem key={p.id} onSelect={() => projectOp('open', { id: p.id })}>
                <span className={cn('h-1.5 w-1.5 rounded-full', p.id === lib.active ? 'bg-primary' : 'bg-transparent')} />
                <span className="truncate">{p.name}</span>
                <span className="ml-auto text-xs text-muted-foreground">{p.count}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => pushDialog({ type: 'projects' })}>
              Projekte verwalten … <span className="ml-auto text-xs text-muted-foreground">{shortcutHint('projects', platform)}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" onClick={() => run('addToProject')}>
              <Plus />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Ins Griffband ({shortcutHint('addToProject', platform)})</TooltipContent>
        </Tooltip>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-1.5 pb-4">
          <Section title="Griffband">
            {lib.items.length === 0 && (
              <div className="px-3 py-1 text-xs text-muted-foreground">Leer – ein offenes Gesetz mit <b>+</b> hinzufügen</div>
            )}
            <div className={cn('space-y-px rounded-md', region === 'griff' && 'ring-1 ring-ring/50')}>
              {lib.items.map((it, i) => (
                <GriffItem key={it.id} it={it} i={i} active={it.ref === ref} cursor={region === 'griff' && i === griffCursor} color={tabColor(i, dark)} />
              ))}
            </div>
          </Section>
          <Section
            title={watchChanged ? `Watchlist · ${watchChanged} geändert` : 'Watchlist'}
            right={
              <button className="text-[11px] text-muted-foreground hover:text-foreground" onClick={() => run('watchlist')}>
                alle
              </button>
            }
          >
            {watches.length === 0 && <div className="px-3 py-1 text-xs text-muted-foreground">Im Text: W beobachtet den §</div>}
            {watches.slice(0, 12).map((w) => (
              <ContextMenu key={w.id}>
                <ContextMenuTrigger asChild>
                  <button
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-accent"
                    onClick={() => watchOpen(focusedPane().id, w)}
                    title={w.detail || (w.kind === 'law' ? `ganzes Gesetz · ${w.current}` : 'unverändert')}
                  >
                    <Eye className={cn('h-3.5 w-3.5 shrink-0', w.changed ? 'text-primary' : 'text-muted-foreground')} />
                    <span className="truncate">{w.label}</span>
                    {w.changed && <Badge label="Watch" className="ml-auto" />}
                  </button>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem onSelect={() => watchOpen(focusedPane().id, w)}>{w.changed ? 'Diff öffnen' : 'Öffnen'}</ContextMenuItem>
                  <ContextMenuItem onSelect={() => void watchSeen(w.id)}>Als gesehen markieren</ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem onSelect={() => watchRemove(w.id)}>
                    <Trash2 /> Nicht mehr beobachten
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            ))}
          </Section>
          <Section title="Zuletzt gesucht" open={false}>
            {(lib.history ?? []).slice(0, 15).map((h, i) => (
              <button
                key={i}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-accent"
                onClick={() => searchAndOpen(focusedPane().id, h.query)}
                title={h.label ?? ''}
              >
                <History className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{h.query}</span>
                {h.label && h.label.toLowerCase() !== h.query.toLowerCase() && <span className="ml-auto truncate text-xs text-muted-foreground">{h.label}</span>}
              </button>
            ))}
          </Section>
          <button className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-accent" onClick={openHighlights}>
            <Highlighter className="h-3.5 w-3.5 text-muted-foreground" /> Markierungen
            <span className="ml-auto text-xs text-muted-foreground">{shortcutHint('highlights', platform)}</span>
          </button>
        </div>
      </ScrollArea>
    </div>
  )
}

function GriffItem({ it, i, active, cursor, color }: { it: Item; i: number; active: boolean; cursor: boolean; color: string }) {
  const lib = useApp((s) => s.lib) // (a selector must not build new arrays – zustand v5)
  const projects = lib.projects.filter((p) => p.id !== lib.active)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          className={cn(
            'group flex w-full items-center gap-2 rounded-md py-1 pl-1 pr-2 text-left text-[13px] hover:bg-accent',
            active && 'bg-accent font-medium',
            cursor && 'outline outline-1 outline-ring'
          )}
          onClick={() => openGriff(focusedPane().id, i)}
          title={it.title && !it.title.startsWith('{') ? it.title : it.label}
        >
          <span className="h-4 w-1 shrink-0 rounded-full" style={{ background: color }} />
          {it.kind === 'doc' ? <Bookmark className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : null}
          <span className="truncate">{it.label || '?'}</span>
          {i < 9 && <span className="ml-auto text-[10px] text-muted-foreground opacity-0 group-hover:opacity-100">{shortcutHint(`griff${i + 1}`, platform)}</span>}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuItem onSelect={() => openGriff(focusedPane().id, i)}>Öffnen</ContextMenuItem>
        <ContextMenuItem onSelect={() => openGriff(otherSideId(), i)}>
          <Columns2 /> In der anderen Seite öffnen
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => moveGriff(it.id, -1)}>
          <ArrowUp /> Nach oben
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => moveGriff(it.id, 1)}>
          <ArrowDown /> Nach unten
        </ContextMenuItem>
        {projects.length > 0 && (
          <>
            <ContextMenuSub>
              <ContextMenuSubTrigger>In Projekt kopieren</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                {projects.map((p) => (
                  <ContextMenuItem key={p.id} onSelect={() => copyGriff(it.id, p.id, false)}>
                    {p.name}
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
            <ContextMenuSub>
              <ContextMenuSubTrigger>In Projekt verschieben</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                {projects.map((p) => (
                  <ContextMenuItem key={p.id} onSelect={() => copyGriff(it.id, p.id, true)}>
                    {p.name}
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
          </>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => removeGriff(it.id)}>
          <Trash2 /> Aus dem Griffband entfernen
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function otherSideId(): number {
  const s = useApp.getState()
  if (s.panes.length < 2) {
    run('splitToggle')
    return useApp.getState().focus
  }
  const other = s.panes.find((p) => p.id !== s.focus)!
  useApp.setState({ focus: other.id })
  return other.id
}
