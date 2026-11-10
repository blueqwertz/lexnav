// One side: title row (split), TOC | reader (resizable), Strg+F bar.

import { Loader2, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { counter } from '@/lib/find'
import { germanDate } from '@/lib/text'
import { focusPane, toggleSplit } from '@/features/split'
import { cursorDoc, useApp } from '@/state/store'
import { FindBar } from './FindBar'
import { Reader } from './Reader'
import { Toc } from './Toc'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './ui/resizable'

export function PaneView({ pid, index }: { pid: number; index: number }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))
  const split = useApp((s) => s.panes.length > 1)
  const focused = useApp((s) => s.focus === pid)
  const tocHidden = useApp((s) => s.tocHidden)
  if (!p) return null
  const showToc = !tocHidden && (!!p.session || p.outline.length > 0)
  return (
    <div className="flex h-full min-w-0 flex-col" onMouseDown={() => focusPane(pid)}>
      {split && <PaneTitle pid={pid} index={index} focused={focused} />}
      <div className="min-h-0 flex-1">
        <ResizablePanelGroup direction="horizontal" autoSaveId={`pane-toc-${split ? 'split' : 'single'}`}>
          {showToc && (
            <>
              <ResizablePanel id="toc" order={1} defaultSize={split ? 26 : 22} minSize={12} maxSize={45} className="bg-sidebar/40">
                <Toc pid={pid} />
              </ResizablePanel>
              <ResizableHandle />
            </>
          )}
          <ResizablePanel id="reader" order={2} minSize={40}>
            <Reader pid={pid} />
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      <FindBar pid={pid} />
    </div>
  )
}

function PaneTitle({ pid, index, focused }: { pid: number; index: number; focused: boolean }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))!
  const d = cursorDoc(p)
  let title = d ? d.title + (d.heading ? ` – ${d.heading}` : '') : p.status || 'leer – / sucht hier'
  if (p.viewBadge) title = `${p.viewBadge} · ${title}`
  else if (p.fassung) title = `Fassung vom ${germanDate(p.fassung)} · ${title}`
  const cnt = p.findOpen ? counter(p.find) : ''
  return (
    <div
      className={cn(
        'flex h-8 shrink-0 items-center gap-2 border-b px-3 text-xs',
        focused ? 'bg-primary/10 text-foreground' : 'bg-sidebar/60 text-muted-foreground'
      )}
    >
      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', focused ? 'bg-primary' : 'bg-muted-foreground/40')} />
      <span className="shrink-0 font-medium">{index === 0 ? 'links' : 'rechts'}</span>
      <span className={cn('min-w-0 flex-1 truncate', focused && 'font-medium')}>{title}</span>
      {cnt && <span className="shrink-0 rounded bg-primary px-1.5 py-0.5 font-semibold text-primary-foreground">Treffer {cnt}</span>}
      {p.loading > 0 && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
      <button
        className="shrink-0 rounded p-0.5 opacity-60 hover:bg-accent hover:opacity-100"
        title="Diese Seite schließen"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => toggleSplitKeeping(pid)}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

function toggleSplitKeeping(pid: number) {
  // toggleSplit keeps the focused side – focus the other one first
  const st = useApp.getState()
  const other = st.panes.find((x) => x.id !== pid)
  if (other) useApp.setState({ focus: other.id })
  toggleSplit()
}
