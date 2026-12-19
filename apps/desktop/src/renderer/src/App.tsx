import { NOTICE_SETTING, NOTICE_VERSION } from '@shared/legal'
import { lazy, Suspense, useEffect, useState } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Toaster } from './components/ui/sonner'
import { TooltipProvider } from './components/ui/tooltip'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './components/ui/resizable'
import { Alert, AlertDescription, AlertTitle } from './components/ui/alert'
import { Button } from './components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from './components/ui/card'
import { TitleBar, WebHeader } from './components/TitleBar'
import { Sidebar } from './components/Sidebar'
import { PaneView } from './components/PaneView'
import { TabBar } from './components/TabBar'
import { RightPanel } from './components/RightPanel'
import { Dialogs } from './components/Dialogs'
import { StatusBar } from './components/StatusBar'
import { onKeyDown, run, runFromMenu } from './features/commands'
import { openFind, runFind, setFindQuery } from './features/find'
import { loadLibrary, searchAndOpen } from './features/open'
import { openPaneRef, paneRef, restoreSplit, saveSplit } from './features/split'
import { markTabsStale, saveView, startView } from './features/tabs'
import { watchCheck } from './features/watch'
import { watchUpdates } from './features/updates'
import { checkSources, onRpcError } from './features/sources'
import { notify, notifyError } from './lib/notify'
import { errText, RpcError } from './lib/rpc'
import { isLimitError } from './lib/account'
import { host } from './lib/host'
import { browserNoticeSeen } from './lib/browser-notice'
import { SERVER_DISCONNECTED, type Connection } from './lib/websocket'
import { MobileNavigation } from './components/MobileNavigation'
import { compactWeb, useCompactWeb, useSummarySidebar, useTouchWeb } from './lib/responsive'
import { OfflineReading, WebSourceStatus, WebUpdate } from './components/WebPwa'
import { OFFLINE_SEARCH, rememberPublicDocument } from './lib/offline'
import { WebFooter } from './components/WebFooter'
// Opt-in error reports: the code is only fetched for web visitors who may be asked.
const WebErrorReports = lazy(() => import('./components/WebErrorReports').then((m) => ({ default: m.WebErrorReports })))
import { closeDialog, cursorDoc, get, isDark, pushDialog, rpc, set, setTransport, useApp } from './state/store'
import type { Hello } from '@shared/types'

/** Scripting hook for the headless smoke run (RIS_DESKTOP_SMOKE) and the dev tools. */
function debugHook(): void {
  ;(window as any).__ris = {
    run,
    state: get,
    /** what "Verstanden" in the first-start dialog does */
    acknowledgeNotice: () => {
      void rpc().call('set_setting', { key: NOTICE_SETTING, value: NOTICE_VERSION })
      const w = get().dialogs.find((d) => d.type === 'welcome')
      if (w) closeDialog(w.id)
    },
    search: (q: string) => searchAndOpen(get().focus, q),
    key: (key: string, mods: Partial<KeyboardEventInit> = {}) =>
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })),
    find: (q: string) => {
      const pid = get().focus
      openFind(pid)
      setFindQuery(pid, q)
      runFind(pid)
    }
  }
}

const compactToastOffset = { top: 'calc(16px + env(safe-area-inset-top))' }
const compactFindToastOffset = { bottom: 'calc(112px + env(safe-area-inset-bottom))' }

let started = false

function startTransport(): void {
  // StrictMode mounts effects twice in dev. Keep the transport and its request IDs.
  if (started) return
  started = true
  const { transport, desktop } = host()
  setTransport(transport).onError = (e) => {
    // account and rate-limit answers say nothing about the sources; a bridge that is down is handled elsewhere
    const quiet = e instanceof RpcError && (isLimitError(e) || (!desktop && e.type === 'BridgeDown'))
    if (!quiet) onRpcError()
  }
  if (desktop) debugHook()
}

async function start(): Promise<void> {
  const desktop = host().desktop
  const info = await desktop?.info().catch(() => null)
  let hello: Hello
  try {
    hello = await rpc().call<Hello>('hello', { units: 'utf16', client: desktop ? 'ris-desktop' : 'lexnav-web', protocol: 1, document_status: true })
  } catch (e) {
    if (desktop) {
      const st = await desktop.status()
      set({ bridge: { ...st, error: st.error || errText(e) } })
      notifyError(e, 'Kern nicht erreichbar')
    } else if (!(e instanceof RpcError && e.type === 'BridgeDown')) {
      notifyError(e, 'LexNav-Server antwortet nicht')
    }
    return
  }
  if (!desktop && get().hello?.account && !hello.account) {
    window.location.reload()
    return
  }
  if (!desktop) void checkSources()
  if (!desktop && get().hello) {
    // Each connection owns its own bridge. Reopen the visible parts so reader RPCs
    // use sessions registered on the new bridge.
    set({ hello })
    for (const p of get().panes) void openPaneRef(p.id, paneRef(p))
    markTabsStale()
    void loadLibrary()
    return
  }
  const s = hello.settings ?? {}
  const env = (info?.envTheme ?? '').toLowerCase()
  const stored = (s.theme ?? '').toLowerCase()
  const theme = env === 'dark' || env === 'light' ? env : stored === 'dark' || stored === 'light' ? stored : 'auto'
  desktop?.setTheme(theme === 'auto' ? 'system' : theme)
  const width = Number(s.ris_width)
  set({
    hello,
    theme,
    cmpLayout: s.compare_layout === 'markup' ? 'markup' : 'side',
    readerWidth: width >= 40 && width <= 200 ? width : 96
  })
  const extra: Record<string, string | null> = desktop
    ? await rpc().call<Record<string, string | null>>('settings', { keys: ['desktop_font', NOTICE_SETTING] }).catch(() => ({}))
    : {}
  set({ serif: extra.desktop_font !== 'sans' })
  await loadLibrary()
  if (desktop) void watchCheck(false)
  // the tabs of the active project; older data only knows the split
  if (!(await startView())) restoreSplit(s.split ?? '')
  const noticeSeen = desktop ? extra[NOTICE_SETTING] === NOTICE_VERSION : browserNoticeSeen()
  if (!noticeSeen) pushDialog({ type: 'welcome' })
  // the desktop and web start page has its own search field; only phones open the dialog
  else if (compactWeb()) pushDialog({ type: 'quick', pane: get().focus })
}

export function App() {
  const { desktop } = host()
  const [connection, setConnection] = useState<Connection>('connecting')
  const [online, setOnline] = useState(() => navigator.onLine)
  const searchUnavailable = !online ? OFFLINE_SEARCH : connection === 'disconnected' ? SERVER_DISCONNECTED : null
  const compact = useCompactWeb()
  const touch = useTouchWeb()
  const focus = useApp((s) => s.focus)
  const ready = useApp((s) => !!s.hello)
  const errorReports = useApp((s) => s.hello?.error_reports)
  const sidebarOpen = useApp((s) => s.sidebarOpen)
  const panes = useApp((s) => s.panes)
  const activeTab = useApp((s) => s.activeTab)
  const hasTabBar = useApp((s) => s.tabs.length > 1)
  const findOpen = useApp((s) => s.panes.some((p) => p.id === s.focus && p.findOpen))
  const refsVisible = useApp((s) => s.rightOpen)
  const summaryInSidebar = useSummarySidebar()
  const summary = useApp((s) => {
    const doc = s.panes.find((pane) => pane.id === s.focus)?.single
    return doc?.summary_available && doc.doc_id !== s.dismissedSummary && s.hello?.ops.includes('summary') ? doc.hit : null
  })
  const sidebarSummary = summaryInSidebar ? summary : null
  const rightVisible = !!sidebarSummary || refsVisible
  const dark = useApp((s) => isDark(s))
  const bridge = useApp((s) => s.bridge)
  const tocHidden = useApp((s) => s.tocHidden)
  const theme = useApp((s) => s.theme)

  useEffect(() => {
    if (desktop) return
    const sync = () => setOnline(navigator.onLine)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [desktop])

  useEffect(() => {
    if (desktop || !online || connection !== 'connected') return
    let last: ReturnType<typeof cursorDoc> = null
    return useApp.subscribe((s) => {
      const p = s.panes.find((pane) => pane.id === s.focus)
      const doc = p && cursorDoc(p)
      if (!doc || doc === last) return
      last = doc
      rememberPublicDocument(doc)
    })
  }, [desktop, online, connection])

  useEffect(() => {
    const first = !started
    startTransport()
    if (desktop && first) void start()
    const offCmd = desktop?.onCommand(runFromMenu)
    const offDown = desktop?.onBridgeDown((st) => {
      set({ bridge: st })
      notify(st.error, 'error', 'Kern nicht erreichbar')
    })
    const offConnection = host().onConnection?.((state) => {
      setConnection(state)
      if (state === 'connected') void start()
    })
    const handleKey = (e: KeyboardEvent) => {
      if (desktop || (get().hello && !get().dialogs.some((d) => d.type === 'welcome'))) onKeyDown(e)
    }
    window.addEventListener('keydown', handleKey)
    const offTheme = host().watchSystemTheme((systemDark) => set({ systemDark }))
    const offUpdates = watchUpdates()
    return () => {
      offUpdates()
      offCmd?.()
      offDown?.()
      offConnection?.()
      window.removeEventListener('keydown', handleKey)
      offTheme()
    }
  }, [desktop])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.classList.toggle('lexnav-web', !desktop)
    document.documentElement.classList.toggle('web-touch', touch)
    document.documentElement.classList.toggle('web-compact', compact)
  }, [compact, dark, desktop, touch])

  // remember the split (documents of both sides) while reading
  useEffect(() => {
    if (panes.length > 1 || get().splitUsed) saveSplit()
    saveView()
  }, [panes])

  useEffect(() => {
    desktop?.setContext({
      sidebar: sidebarOpen,
      toc: !tocHidden,
      right: refsVisible,
      split: panes.length > 1,
      themeLight: theme === 'light',
      themeDark: theme === 'dark',
      themeAuto: theme === 'auto'
    })
  }, [desktop, sidebarOpen, tocHidden, refsVisible, panes.length, theme])

  return (
    <TooltipProvider delayDuration={500}>
      <div className="app-shell flex h-screen flex-col bg-background text-foreground">
        {desktop ? <TitleBar /> : <WebHeader />}
        {!desktop && <WebUpdate />}
        {!desktop && errorReports && <Suspense fallback={null}><WebErrorReports /></Suspense>}
        {!desktop && searchUnavailable && <OfflineReading online={online} />}
        {!desktop && online && connection === 'connecting' && (
          <div role="status" className="border-b bg-muted px-3 py-2 text-sm">
            Verbindung zum LexNav-Server wird aufgebaut …
          </div>
        )}
        <div className="min-h-0 flex-1">
          {compact ? <PaneView key={focus} pid={focus} compact /> : (
            <ResizablePanelGroup direction="horizontal" autoSaveId="ris-main">
              {sidebarOpen && (
                <>
                  <ResizablePanel id="sidebar" order={1} defaultSize={16} minSize={10} maxSize={30}>
                    <Sidebar />
                  </ResizablePanel>
                  <ResizableHandle />
                </>
              )}
              <ResizablePanel id="main" order={2} minSize={30}>
                {bridge ? (
                  <BridgeDown />
                ) : (
                  <div className="flex h-full min-h-0 flex-col">
                    <TabBar />
                    <div className="min-h-0 flex-1" id={hasTabBar ? 'document-tab-panel' : undefined}
                      role={hasTabBar ? 'tabpanel' : undefined}
                      aria-labelledby={hasTabBar ? `document-tab-${activeTab}` : undefined}>
                      <ResizablePanelGroup className="min-h-0 flex-1" direction="horizontal" autoSaveId={`ris-panes-${panes.length}`}>
                        {panes.map((p, i) => (
                          <PaneSlot key={p.id} pid={p.id} index={i} last={i === panes.length - 1} summaryInSidebar={summaryInSidebar} />
                        ))}
                      </ResizablePanelGroup>
                    </div>
                  </div>
                )}
              </ResizablePanel>
              {rightVisible && (
                <>
                  <ResizableHandle />
                  <ResizablePanel id="right" order={3} defaultSize={22} minSize={14} maxSize={40}>
                    <RightPanel summary={sidebarSummary} showReferences={refsVisible} />
                  </ResizablePanel>
                </>
              )}
            </ResizablePanelGroup>
          )}
        </div>
        {!desktop && !searchUnavailable && connection === 'connected' && <WebSourceStatus />}
        <StatusBar shortcuts={!compact && !touch} sourceWarnings={!!desktop} />
        {compact ? <MobileNavigation ready={ready} searchUnavailable={searchUnavailable} /> : !desktop && <WebFooter ready={ready} offline={!online} touch={touch} />}
        <Dialogs />
        <Toaster
          theme={dark ? 'dark' : 'light'}
          position={compact ? (findOpen ? 'bottom-center' : 'top-center') : undefined}
          offset={compact ? (findOpen ? compactFindToastOffset : compactToastOffset) : undefined}
          mobileOffset={compact ? (findOpen ? compactFindToastOffset : compactToastOffset) : undefined}
        />
      </div>
    </TooltipProvider>
  )
}

function PaneSlot({ pid, index, last, summaryInSidebar }: { pid: number; index: number; last: boolean; summaryInSidebar: boolean }) {
  return (
    <>
      <ResizablePanel id={`pane-${index}`} order={index} minSize={25}>
        <PaneView pid={pid} summaryInSidebar={summaryInSidebar} />
      </ResizablePanel>
      {!last && <ResizableHandle />}
    </>
  )
}

function BridgeDown() {
  const st = useApp((s) => s.bridge)!
  return (
    <div className="flex h-full items-center justify-center p-8">
      <Card className="w-full max-w-xl">
        <CardHeader>
          <CardTitle>Kern nicht erreichbar</CardTitle>
          <CardDescription>Starte den eingebauten Kern neu, um LexNav weiter zu verwenden.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle>Fehler</AlertTitle>
            <AlertDescription>{st.error}</AlertDescription>
          </Alert>
          {st.stderr && <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 text-[11px]">{st.stderr.trim().split('\n').slice(-8).join('\n')}</pre>}
        </CardContent>
        <CardFooter className="gap-2">
          <Button size="sm" onClick={() => void host().desktop?.restart().then((s) => (s.alive ? location.reload() : set({ bridge: s })))}>
            <RefreshCw /> Neu starten
          </Button>
        </CardFooter>
      </Card>
    </div>
  )
}
