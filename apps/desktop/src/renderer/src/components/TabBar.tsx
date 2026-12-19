// Tab strip above the reader: one tab per view (a split counts as one tab). Hidden while only
// one tab is open – ⌘T (Strg+Umschalt+T) or „In neuem Tab öffnen“ opens the second.

import { Columns2, Plus, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { platform } from '@/lib/platform'
import { activateTab, allTabs, closeTab, newTab, tabTitle } from '@/features/tabs'
import { readers } from '@/state/readers'
import { get, useApp } from '@/state/store'
import { shortcutHint } from '@shared/keymap'
import { useShallow } from 'zustand/react/shallow'

export function TabBar() {
  const { tabs, activeTab, panes, focus } = useApp(useShallow((s) => ({ tabs: s.tabs, activeTab: s.activeTab, panes: s.panes, focus: s.focus })))
  const list = allTabs({ tabs, activeTab, panes, focus })
  if (list.length < 2) return null
  return (
    <div className="flex h-9 shrink-0 items-stretch gap-px overflow-x-auto border-b bg-muted/40 px-1 pt-1">
      <div role="tablist" aria-label="Dokument-Tabs" className="flex flex-1 items-stretch gap-px">
        {list.map((t, i) => {
          const active = t.id === activeTab
          const title = tabTitle(t)
          const remove = (restoreFocus: boolean) => {
            closeTab(t.id)
            if (restoreFocus) requestAnimationFrame(() => {
              const selected = document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"][id^="document-tab-"]')
              if (selected) selected.focus()
              else readers.get(get().focus)?.focus()
            })
          }
          return (
            <div key={t.id} role="presentation" className="group/tab relative flex min-w-[7rem] max-w-[14rem] flex-1">
              <button
                type="button"
                role="tab"
                id={`document-tab-${t.id}`}
                aria-controls={active ? 'document-tab-panel' : undefined}
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                title={title}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault()
                    remove(false)
                  }
                }}
                onKeyDown={(e) => {
                  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
                  if (e.key === 'Delete') {
                    e.preventDefault()
                    remove(true)
                    return
                  }
                  const index = {
                    ArrowLeft: (i - 1 + list.length) % list.length,
                    ArrowRight: (i + 1) % list.length,
                    Home: 0,
                    End: list.length - 1
                  }[e.key]
                  if (index === undefined) return
                  e.preventDefault()
                  const target = list[index].id
                  activateTab(target)
                  document.getElementById(`document-tab-${target}`)?.focus()
                }}
                onClick={() => activateTab(t.id)}
                className={cn(
                  'flex min-w-0 flex-1 cursor-default items-center gap-1.5 rounded-t-md border border-b-0 pl-2.5 pr-8 text-left text-xs focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                  active ? 'border-border bg-background font-medium text-foreground' : 'border-transparent text-muted-foreground hover:bg-background/60'
                )}
              >
                {t.panes.length > 1 && <Columns2 className="size-3 shrink-0 opacity-60" />}
                <span className="truncate">{title}</span>
              </button>
              <button
                type="button"
                tabIndex={-1}
                aria-label={`${title} schließen`}
                title={active ? `Tab schließen (${shortcutHint('closeTab', platform)})` : 'Tab schließen'}
                onClick={(e) => remove(document.activeElement === e.currentTarget)}
                className={cn('absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 hover:bg-muted', active ? 'opacity-70' : 'opacity-0 group-hover/tab:opacity-70 group-focus-within/tab:opacity-70')}
              >
                <X className="size-3" />
              </button>
            </div>
          )
        })}
      </div>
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
