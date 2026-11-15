import { EULA_SETTING, EULA_VERSION } from '@shared/legal'
import { useEffect } from 'react'
import { AlertTriangle, FolderSearch, RefreshCw } from 'lucide-react'
import { Toaster } from './components/ui/sonner'
import { TooltipProvider } from './components/ui/tooltip'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './components/ui/resizable'
import { Alert, AlertDescription, AlertTitle } from './components/ui/alert'
import { Button } from './components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from './components/ui/card'
import { TitleBar } from './components/TitleBar'
import { Sidebar } from './components/Sidebar'
import { PaneView } from './components/PaneView'
import { RightPanel } from './components/RightPanel'
import { Dialogs } from './components/Dialogs'
import { StatusBar } from './components/StatusBar'
import { onKeyDown, run, runFromMenu } from './features/commands'
import { openFind, runFind, setFindQuery } from './features/find'
import { loadLibrary, searchAndOpen } from './features/open'
import { restoreSplit, saveSplit } from './features/split'
import { watchCheck } from './features/watch'
import { onRpcError } from './features/sources'
import { notify } from './lib/notify'
import { errText } from './lib/rpc'
import { closeDialog, get, isDark, pushDialog, rpc, set, setTransport, useApp } from './state/store'
import type { Hello } from '@shared/types'

/** Scripting hook for the headless smoke run (RIS_DESKTOP_SMOKE) and the dev tools. */
function debugHook(): void {
  ;(window as any).__ris = {
    run,
    state: get,
    /** what "Zustimmen" in the first-start dialog does */
    acceptTerms: () => {
      void rpc().call('set_setting', { key: EULA_SETTING, value: EULA_VERSION })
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

let started = false

async function start(): Promise<void> {
  // React.StrictMode runs mount effects twice in dev – boot only once (else e.g. two Quick-Search
  // dialogs are stacked and the second pops up again after a search was chosen).
  if (started) return
  started = true
  setTransport(window.ris).onError = onRpcError
  debugHook()
  const info = await window.ris.info().catch(() => null)
  let hello: Hello
  try {
    hello = await rpc().call<Hello>('hello', { units: 'utf16', client: 'ris-desktop', protocol: 1 })
  } catch (e) {
    const st = await window.ris.status()
    set({ bridge: { ...st, error: st.error || errText(e) } })
    notify(`${errText(e)} – läuft \`uv sync\` im Repo?`, 'error', 'Bridge nicht erreichbar')
    return
  }
  const s = hello.settings ?? {}
  const env = (info?.envTheme ?? '').toLowerCase()
  const stored = (s.theme ?? '').toLowerCase()
  const theme = env === 'dark' || env === 'light' ? env : stored === 'dark' || stored === 'light' ? stored : 'auto'
  window.ris.setTheme(theme === 'auto' ? 'system' : (theme as 'dark' | 'light'))
  const width = Number(s.ris_width)
  set({
    hello,
    theme: theme as 'dark' | 'light' | 'auto',
    cmpLayout: s.compare_layout === 'markup' ? 'markup' : 'side',
    readerWidth: width >= 40 && width <= 200 ? width : 96
  })
  const extra = await rpc()
    .call<Record<string, string | null>>('settings', { keys: ['desktop_font', EULA_SETTING] })
    .catch((): Record<string, string | null> => ({}))
  set({ serif: extra.desktop_font !== 'sans' })
  void loadLibrary()
  void watchCheck(false)
  const restored = restoreSplit(s.split ?? '')
  // first start / new terms: notice + licence terms first (it opens Quick Search when accepted)
  if (extra[EULA_SETTING] !== EULA_VERSION) pushDialog({ type: 'welcome' })
  else if (!restored && s.start_search !== '0') pushDialog({ type: 'quick', pane: get().focus })
}

export function App() {
  const sidebarOpen = useApp((s) => s.sidebarOpen)
  const panes = useApp((s) => s.panes)
  const rightVisible = useApp((s) => s.rightOpen)
  const dark = useApp((s) => isDark(s))
  const bridge = useApp((s) => s.bridge)
  const tocHidden = useApp((s) => s.tocHidden)
  const theme = useApp((s) => s.theme)

  useEffect(() => {
    void start()
    const offCmd = window.ris.onCommand(runFromMenu)
    const offDown = window.ris.onBridgeDown((st) => {
      set({ bridge: st })
      notify(st.error, 'error', 'Bridge nicht erreichbar')
    })
    window.addEventListener('keydown', onKeyDown)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onMq = () => set({ systemDark: mq.matches })
    onMq()
    mq.addEventListener('change', onMq)
    return () => {
      offCmd()
      offDown()
      window.removeEventListener('keydown', onKeyDown)
      mq.removeEventListener('change', onMq)
    }
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])

  // remember the split (documents of both sides) while reading
  useEffect(() => {
    if (panes.length > 1 || get().splitUsed) saveSplit()
  }, [panes])

  useEffect(() => {
    window.ris.setContext({
      sidebar: sidebarOpen,
      toc: !tocHidden,
      right: rightVisible,
      split: panes.length > 1,
      themeLight: theme === 'light',
      themeDark: theme === 'dark',
      themeAuto: theme === 'auto'
    })
  }, [sidebarOpen, tocHidden, rightVisible, panes.length, theme])

  return (
    <TooltipProvider delayDuration={500}>
      <div className="flex h-screen flex-col bg-background text-foreground">
        <TitleBar />
        <div className="min-h-0 flex-1">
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
                <ResizablePanelGroup direction="horizontal" autoSaveId={`ris-panes-${panes.length}`}>
                  {panes.map((p, i) => (
                    <PaneSlot key={p.id} pid={p.id} index={i} last={i === panes.length - 1} />
                  ))}
                </ResizablePanelGroup>
              )}
            </ResizablePanel>
            {rightVisible && (
              <>
                <ResizableHandle />
                <ResizablePanel id="right" order={3} defaultSize={22} minSize={14} maxSize={40}>
                  <RightPanel />
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
        </div>
        <StatusBar />
        <Dialogs />
        <Toaster theme={dark ? 'dark' : 'light'} />
      </div>
    </TooltipProvider>
  )
}

function PaneSlot({ pid, index, last }: { pid: number; index: number; last: boolean }) {
  return (
    <>
      <ResizablePanel id={`pane-${index}`} order={index} minSize={25}>
        <PaneView pid={pid} index={index} />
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
          <CardTitle>Bridge nicht erreichbar</CardTitle>
          <CardDescription>Im Repo `uv sync` ausführen; anderes Repo: RIS_NAVIGATOR_REPO / --repo; eigener Befehl: RIS_BRIDGE.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle>Fehler</AlertTitle>
            <AlertDescription>{st.error}</AlertDescription>
          </Alert>
          {st.stderr && <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 text-[11px]">{st.stderr.trim().split('\n').slice(-8).join('\n')}</pre>}
          <div className="space-y-0.5 text-xs text-muted-foreground">
            <div className="truncate">
              Repo: <span className="font-mono">{st.repo || '–'}</span>
            </div>
            <div className="truncate">
              Befehl: <span className="font-mono">{st.command}</span>
            </div>
          </div>
        </CardContent>
        <CardFooter className="gap-2">
          <Button size="sm" onClick={() => void window.ris.restart().then((s) => (s.alive ? location.reload() : set({ bridge: s })))}>
            <RefreshCw /> Neu starten
          </Button>
          <Button size="sm" variant="outline" onClick={() => void window.ris.chooseRepo().then((s) => (s.alive ? location.reload() : set({ bridge: s })))}>
            <FolderSearch /> Repo wählen …
          </Button>
        </CardFooter>
      </Card>
    </div>
  )
}
