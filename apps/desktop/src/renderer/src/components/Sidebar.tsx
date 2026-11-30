// Left sidebar: project + Griffband (register tabs), Watchlist, zuletzt gesucht, Markierungen.

import { ArrowDown, ArrowUp, Bookmark, Check, ChevronRight, ChevronsUpDown, Columns2, Eye, FolderOpen, Highlighter, History, Plus, Settings2, SquarePlus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { platform } from '@/lib/platform'
import { tabColor } from '@/lib/theme'
import { run, openHighlights } from '@/features/commands'
import { activeRef, copyGriff, moveGriff, openGriff, projectOp, removeGriff, searchAndOpen } from '@/features/open'
import { newTab } from '@/features/tabs'
import { watchOpen, watchRemove, watchSeen } from '@/features/watch'
import { focused as focusedPane, isDark, pushDialog, useApp } from '@/state/store'
import { shortcutHint } from '@shared/keymap'
import type { Item } from '@shared/types'
import { Badge } from './Badge'
import { Badge as UiBadge } from './ui/badge'
import { Button } from './ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible'
import { Kbd, Shortcut } from './ui/kbd'
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem
} from './ui/sidebar'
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu'
import { ScrollArea } from './ui/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

function Section({ title, action, children, open: initial = true }: { title: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; open?: boolean }) {
  return (
    <Collapsible defaultOpen={initial} className="group/collapsible">
      <SidebarGroup className="py-1">
        <SidebarGroupLabel asChild className="hover:bg-sidebar-accent hover:text-sidebar-accent-foreground">
          <CollapsibleTrigger className="w-full">
            {title}
            <ChevronRight className="ml-auto transition-transform group-data-[state=open]/collapsible:rotate-90" />
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        {action}
        <CollapsibleContent>
          <SidebarGroupContent>{children}</SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-2 py-1 text-xs text-muted-foreground">{children}</div>
}

export function Sidebar({ onOpen }: { onOpen?: () => void } = {}) {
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
      <SidebarHeader className="pb-0">
        <SidebarMenu>
          <SidebarMenuItem className="flex items-center gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton className="min-w-0 flex-1 font-medium data-[state=open]:bg-sidebar-accent">
                  <FolderOpen className="text-muted-foreground" />
                  <span className="truncate">{project?.name ?? 'Projekt'}</span>
                  <ChevronsUpDown className="ml-auto opacity-50" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuLabel className="text-xs text-muted-foreground">Projekte</DropdownMenuLabel>
                {lib.projects.map((p) => (
                  <DropdownMenuItem key={p.id} onSelect={() => projectOp('open', { id: p.id })}>
                    <Check className={cn(p.id === lib.active ? 'opacity-100' : 'opacity-0')} />
                    <span className="truncate">{p.name}</span>
                    <span className="ml-auto text-xs tabular-nums text-muted-foreground">{p.count}</span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => pushDialog({ type: 'projects' })}>
                  <Settings2 />
                  <span className="truncate whitespace-nowrap">Projekte verwalten …</span>
                  <Shortcut hint={shortcutHint('projects', platform)} className="ml-auto shrink-0 gap-0.5" />
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Ins Griffband" className="shrink-0 hover:bg-sidebar-accent" onClick={() => run('addToProject')}>
                  <Plus />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                Ins Griffband <Shortcut hint={shortcutHint('addToProject', platform)} />
              </TooltipContent>
            </Tooltip>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <ScrollArea className="min-h-0 flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
        <SidebarContent className="gap-0 pb-4">
          <Section title="Griffband">
            {lib.items.length === 0 && (
              <Empty>
                Leer – ein offenes Gesetz mit <b>+</b> hinzufügen
              </Empty>
            )}
            <SidebarMenu className={cn('rounded-md', region === 'griff' && 'ring-1 ring-sidebar-ring/50')}>
              {lib.items.map((it, i) => (
                <GriffItem key={it.id} it={it} i={i} active={it.ref === ref} cursor={region === 'griff' && i === griffCursor} color={tabColor(i, dark)} />
              ))}
            </SidebarMenu>
          </Section>
          <Section
            title={
              <>
                Watchlist
                {watchChanged > 0 && (
                  <UiBadge variant="destructive" className="ml-1.5 h-4 px-1.5 text-[10px]">
                    {watchChanged}
                  </UiBadge>
                )}
              </>
            }
            action={
              <SidebarGroupAction className="right-9 top-2.5 aspect-auto h-6 w-auto px-1.5 text-xs text-muted-foreground" title="Watchlist öffnen" onClick={() => { onOpen?.(); run('watchlist') }}>
                alle
              </SidebarGroupAction>
            }
          >
            {watches.length === 0 && (
              <Empty>
                Im Text: <Kbd>W</Kbd> beobachtet den §
              </Empty>
            )}
            <SidebarMenu>
              {watches.slice(0, 12).map((w) => (
                <SidebarMenuItem key={w.id}>
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <SidebarMenuButton onClick={() => { onOpen?.(); watchOpen(focusedPane().id, w) }} title={w.detail || (w.kind === 'law' ? `ganzes Gesetz · ${w.current}` : 'unverändert')}>
                        <Eye className={cn(w.changed ? 'text-primary' : 'text-muted-foreground')} />
                        <span className="truncate">{w.label}</span>
                        {w.changed && <Badge label="Watch" className="ml-auto" />}
                      </SidebarMenuButton>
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
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </Section>
          <Section title="Zuletzt gesucht" open={false}>
            <SidebarMenu>
              {(lib.history ?? []).slice(0, 15).map((h, i) => (
                <SidebarMenuItem key={i}>
                  <SidebarMenuButton onClick={() => { onOpen?.(); void searchAndOpen(focusedPane().id, h.query) }} title={h.label ?? ''}>
                    <History className="text-muted-foreground" />
                    <span className="max-w-[70%] shrink-0 truncate">{h.query}</span>
                    {h.label && h.label.toLowerCase() !== h.query.toLowerCase() && <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{h.label}</span>}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </Section>
          <SidebarGroup className="py-1">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton onClick={openHighlights}>
                  <Highlighter className="text-muted-foreground" />
                  <span>Markierungen</span>
                  <Shortcut hint={shortcutHint('highlights', platform)} className="ml-auto" />
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
      </ScrollArea>
    </div>
  )
}

function GriffItem({ it, i, active, cursor, color }: { it: Item; i: number; active: boolean; cursor: boolean; color: string }) {
  const lib = useApp((s) => s.lib) // (a selector must not build new arrays – zustand v5)
  const projects = lib.projects.filter((p) => p.id !== lib.active)
  return (
    <SidebarMenuItem>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <SidebarMenuButton
            isActive={active}
            className={cn('group/griff pl-1', cursor && 'ring-1 ring-sidebar-ring')}
            onClick={() => openGriff(focusedPane().id, i)}
            title={it.title && !it.title.startsWith('{') ? it.title : it.label}
          >
            <span className="h-4 w-1 shrink-0 rounded-full" style={{ background: color }} />
            {it.kind === 'doc' ? <Bookmark className="text-muted-foreground" /> : null}
            <span className="truncate">{it.label || '?'}</span>
            {i < 9 && <Shortcut hint={shortcutHint(`griff${i + 1}`, platform)} className="ml-auto hidden gap-0.5 group-hover/griff:inline-flex" />}
          </SidebarMenuButton>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-56">
          <ContextMenuItem onSelect={() => openGriff(focusedPane().id, i)}>Öffnen</ContextMenuItem>
          <ContextMenuItem onSelect={() => openGriff(otherSideId(), i)}>
            <Columns2 /> In der anderen Seite öffnen
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              const pid = newTab('empty')
              if (pid) openGriff(pid, i)
            }}
          >
            <SquarePlus /> In neuem Tab öffnen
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
    </SidebarMenuItem>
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
