// Tab strip above the reader: one tab per view (a split counts as one tab). Hidden while only
// one tab is open – ⌘T (Strg+Umschalt+T) or „In neuem Tab öffnen“ opens the second.

import { Columns2, Plus, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { platform } from '@/lib/platform'
import { activateTab, allTabs, closeTab, newTab, tabTitle } from '@/features/tabs'
import { useApp } from '@/state/store'
import { shortcutHint } from '@shared/keymap'
import { useShallow } from 'zustand/react/shallow'

export function TabBar() {
  const { tabs, activeTab, panes, focus } = useApp(useShallow((s) => ({ tabs: s.tabs, activeTab: s.activeTab, panes: s.panes, focus: s.focus })))
  const list = allTabs({ tabs, activeTab, panes, focus })
  if (list.length < 2) return null
  return (
    <div role="tablist" aria-label="Tabs" className="flex h-9 shrink-0 items-stretch gap-px overflow-x-auto border-b bg-muted/40 px-1 pt-1">
      {list.map((t) => {
        const active = t.id === activeTab
        const title = tabTitle(t)
        return (
          <div
            key={t.id}
            role="tab"
            aria-selected={active}
            tabIndex={-1}
            title={title}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault()
                closeTab(t.id)
              }
            }}
            onClick={() => activateTab(t.id)}
            className={cn(
              'group/tab flex min-w-[7rem] max-w-[14rem] flex-1 cursor-default items-center gap-1.5 rounded-t-md border border-b-0 px-2.5 text-xs',
              active ? 'border-border bg-background font-medium text-foreground' : 'border-transparent text-muted-foreground hover:bg-background/60'
            )}
          >
            {t.panes.length > 1 && <Columns2 className="size-3 shrink-0 opacity-60" />}
            <span className="min-w-0 flex-1 truncate">{title}</span>
            <button
              type="button"
              aria-label={`${title} schließen`}
              title={active ? `Tab schließen (${shortcutHint('closeTab', platform)})` : 'Tab schließen'}
              onClick={(e) => {
                e.stopPropagation()
                closeTab(t.id)
              }}
              className={cn('-mr-1 rounded p-0.5 hover:bg-muted', active ? 'opacity-70' : 'opacity-0 group-hover/tab:opacity-70')}
            >
              <X className="size-3" />
            </button>
          </div>
        )
      })}
      <button
        type="button"
        aria-label="Neuer Tab"
        title={`Neuer Tab (${shortcutHint('newTab', platform)})`}
        onClick={() => newTab()}
        className="my-1 ml-1 shrink-0 rounded px-1.5 text-muted-foreground hover:bg-background/60 hover:text-foreground"
      >
        <Plus className="size-3.5" />
      </button>
    </div>
  )
}
