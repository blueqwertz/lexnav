// One side: title row (split), search bar and resizable TOC | reader.

import { useState } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { counter } from '@/lib/find'
import { germanDate } from '@/lib/text'
import { refreshDocument } from '@/features/open'
import { focusPane, toggleSplit } from '@/features/split'
import { cursorDoc, set, useApp } from '@/state/store'
import { DecisionSummary } from './DecisionSummary'
import { DocumentStatus } from './DocumentStatus'
import { FindBar } from './FindBar'
import { Reader } from './Reader'
import { ScanView } from './ScanView'
import { Toc } from './Toc'
import { Badge as UiBadge } from './ui/badge'
import { Button } from './ui/button'
import { Spinner } from './ui/spinner'
import { Tabs, TabsList, TabsTrigger } from './ui/tabs'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './ui/resizable'

export function PaneView({ pid, compact = false, summaryInSidebar = false }: { pid: number; compact?: boolean; summaryInSidebar?: boolean }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))
  const split = useApp((s) => s.panes.length > 1)
  const focused = useApp((s) => s.focus === pid)
  const tocHidden = useApp((s) => s.tocHidden)
  const summaryOp = useApp((s) => s.hello?.ops.includes('summary'))
  const dismissedSummary = useApp((s) => s.dismissedSummary)
  const [ocrDoc, setOcrDoc] = useState('')
  if (!p) return null
  const pdf = !p.session && p.single?.pdf_url ? p.single : null
  const scan = !!pdf && ocrDoc !== pdf.doc_id
  const doc = cursorDoc(p)
  const status = doc && (
    <DocumentStatus
      key={doc.doc_id}
      fetchedAt={doc.fetched_at}
      onRefresh={doc.hit && !doc.diff && !doc.side ? () => refreshDocument(pid, doc) : undefined}
    />
  )
  const showToc = !compact && !tocHidden && (!!p.session || p.outline.length > 0)
  const summary = summaryOp && p.single?.summary_available ? p.single.hit : null
  return (
    <div className="flex h-full min-w-0 flex-col" onMouseDown={() => focusPane(pid)} onFocusCapture={() => focusPane(pid)}>
      {split && !compact && <PaneTitle pid={pid} focused={focused} />}
      <div className="relative min-h-0 flex-1">
        <FindBar pid={pid} />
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
            {pdf ? (
              <div className="flex h-full flex-col">
                <div className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-xs text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">Liegt nur als Scan vor (BGBl 1945–2003)</span>
                  <Tabs value={scan ? 'scan' : 'ocr'} onValueChange={(v) => setOcrDoc(v === 'ocr' ? pdf.doc_id : '')}>
                    <TabsList className="h-7">
                      <TabsTrigger value="scan" className="text-xs">
                        Scan
                      </TabsTrigger>
                      <TabsTrigger value="ocr" className="text-xs">
                        Text (OCR)
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>
                </div>
                <div className="relative min-h-0 flex-1">
                  {scan ? <ScanView key={pdf.pdf_url} url={pdf.pdf_url!} title={pdf.title} /> : <Reader pid={pid} compact={compact} />}
                  {!scan && status}
                </div>
              </div>
            ) : (
              <div className="flex h-full flex-col">
                {summary && !summaryInSidebar && <DecisionSummary key={summary.doc_id} hit={summary} />}
                {summary && summaryInSidebar && dismissedSummary === summary.doc_id && (
                  <div className="shrink-0 border-b px-3 py-1.5">
                    <Button size="sm" variant="outline" onClick={() => {
                      focusPane(pid)
                      set({ dismissedSummary: null })
                    }}>
                      KI-Zusammenfassung
                    </Button>
                  </div>
                )}
                <div className="relative min-h-0 flex-1">
                  <Reader pid={pid} compact={compact} />
                  {status}
                </div>
              </div>
            )}
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </div>
  )
}

function PaneTitle({ pid, focused }: { pid: number; focused: boolean }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))!
  const d = cursorDoc(p)
  let title = d ? d.title + (d.heading ? ` – ${d.heading}` : '') : p.status || 'Leer'
  if (p.viewBadge) title = `${p.viewBadge} · ${title}`
  else if (p.fassung) title = `Fassung vom ${germanDate(p.fassung)} · ${title}`
  const cnt = p.findOpen ? counter(p.find) : ''
  return (
    <div
      className={cn(
        'flex h-8 shrink-0 items-center gap-2 border-b px-3 text-xs',
        focused ? 'bg-background text-foreground' : 'bg-sidebar text-muted-foreground'
      )}
    >
      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', focused ? 'bg-primary' : 'bg-muted-foreground/40')} />
      <span className={cn('min-w-0 flex-1 truncate', focused && 'font-medium')}>{title}</span>
      {cnt && <UiBadge className="tabular-nums">Treffer {cnt}</UiBadge>}
      {p.loading > 0 && <Spinner className="size-3 shrink-0" />}
      <Button
        variant="ghost"
        size="icon"
        className="size-6 shrink-0 text-muted-foreground [&_svg]:size-3.5"
        title="Diese Seite schließen"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => toggleSplitKeeping(pid)}
      >
        <X />
      </Button>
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
