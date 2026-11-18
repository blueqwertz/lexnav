// Electron main process: one window, the bridge as child process, IPC between renderer and
// bridge (requests, streaming events, cancel), native menu, external links, clipboard.

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, shell, type WebContents } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BridgeClient, BridgeError, Cancelled, bridgeCommand, type CallHandle } from './bridge'
import { buildMenu } from './menu'
import { argValue, isRepo, resolveRepo } from './repo'
import { IPC, type AppInfo, type BridgeStatus } from '@shared/ipc'
import type { Platform } from '@shared/keymap'

const platform: Platform = process.platform === 'darwin' ? 'mac' : 'other'
app.setName('RIS Navigator')

// ---------------------------------------------------------------------- persisted app state
interface AppState {
  repo?: string
  bounds?: { x?: number; y?: number; width: number; height: number; maximized?: boolean }
}
const statePath = () => join(app.getPath('userData'), 'desktop-state.json')
function loadState(): AppState {
  try {
    return JSON.parse(readFileSync(statePath(), 'utf8'))
  } catch {
    return {}
  }
}
function saveState(patch: Partial<AppState>): void {
  try {
    const p = statePath()
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify({ ...loadState(), ...patch }, null, 2))
  } catch {
    /* not important */
  }
}

// ---------------------------------------------------------------------- bridge
let bridge: BridgeClient | null = null
let repoInfo = { repo: '', from: '' }
let lastError = ''
const calls = new Map<string, CallHandle>() // renderer request id → bridge request
let win: BrowserWindow | null = null

function bridgeOverride(): string {
  return argValue(process.argv, 'bridge') || process.env.RIS_BRIDGE || ''
}

function status(): BridgeStatus {
  const cmd = bridgeCommand(repoInfo.repo, bridgeOverride())
  return {
    alive: !!bridge?.alive,
    repo: repoInfo.repo,
    repoFrom: repoInfo.from,
    command: [cmd.cmd, ...cmd.args].join(' '),
    error: bridge?.dead?.message ?? lastError,
    stderr: bridge?.stderr() ?? ''
  }
}

function startBridge(): void {
  repoInfo = resolveRepo({
    argv: process.argv,
    env: process.env,
    starts: [app.getAppPath(), dirname(process.execPath), process.cwd()],
    remembered: loadState().repo
  })
  lastError = ''
  if (!repoInfo.repo && !bridgeOverride()) {
    lastError =
      'Repo nicht gefunden – --repo DIR oder RIS_NAVIGATOR_REPO setzen (Verzeichnis mit packages/ris_core) oder im Hinweis „Repo wählen …“'
    bridge = null
    return
  }
  const b = new BridgeClient(bridgeCommand(repoInfo.repo, bridgeOverride()))
  b.onDown = (err) => {
    if (bridge !== b) return
    lastError = err.message
    win?.webContents.send(IPC.down, status())
  }
  bridge = b
  b.start()
}

async function restartBridge(): Promise<BridgeStatus> {
  const old = bridge
  bridge = null
  for (const [, h] of calls) h.cancel()
  calls.clear()
  if (old) await old.close(1500).catch(() => {})
  startBridge()
  return status()
}

function sendTo(wc: WebContents, channel: string, ...args: unknown[]): void {
  if (!wc.isDestroyed()) wc.send(channel, ...args)
}

ipcMain.handle(IPC.call, async (ev, req: { rid: string; op: string; data: unknown }) => {
  if (!bridge) throw new Error(JSON.stringify({ message: lastError || 'Bridge nicht gestartet', type: 'BridgeDown' }))
  const h = bridge.request(req.op, req.data, (event) => sendTo(ev.sender, IPC.event, req.rid, event))
  calls.set(req.rid, h)
  try {
    return await h.result
  } catch (e) {
    const err = e as Error
    const type = e instanceof BridgeError ? e.type : e instanceof Cancelled ? 'Cancelled' : err.name
    // ipcMain.handle only transports the message: encode type + message as JSON
    throw new Error(JSON.stringify({ message: err.message, type }))
  } finally {
    calls.delete(req.rid)
  }
})

ipcMain.on(IPC.cancel, (_ev, rid: string) => {
  calls.get(rid)?.cancel()
  calls.delete(rid)
})

ipcMain.handle(IPC.status, () => status())
ipcMain.on(IPC.quit, () => app.quit())
ipcMain.handle(IPC.restart, () => restartBridge())
ipcMain.handle(IPC.chooseRepo, async () => {
  const r = await dialog.showOpenDialog(win!, {
    title: 'ris-navigator-Repo wählen (Ordner mit packages/ris_core)',
    properties: ['openDirectory']
  })
  const dir = r.filePaths[0]
  if (!r.canceled && dir) {
    if (!isRepo(dir)) {
      await dialog.showMessageBox(win!, { type: 'warning', message: 'Kein ris-navigator-Repo', detail: `${dir} enthält kein packages/ris_core.` })
      return status()
    }
    saveState({ repo: dir })
    return restartBridge()
  }
  return status()
})

ipcMain.handle(IPC.openExternal, async (_ev, url: string) => {
  if (!/^https?:\/\//i.test(url)) return false
  await shell.openExternal(url)
  return true
})
ipcMain.handle(IPC.clipboard, (_ev, text: string) => clipboard.writeText(String(text ?? '')))
ipcMain.on(IPC.theme, (_ev, mode: 'dark' | 'light' | 'system') => {
  nativeTheme.themeSource = mode
})
ipcMain.handle(
  IPC.info,
  (): AppInfo => ({
    platform,
    envTheme: process.env.RIS_NAVIGATOR_THEME ?? '',
    version: app.getVersion(),
    ssh: false
  })
)
let menuCtx: Record<string, boolean> = {}
ipcMain.on(IPC.context, (_ev, ctx: Record<string, boolean>) => {
  const changed = Object.keys(ctx).some((k) => ctx[k] !== menuCtx[k])
  menuCtx = ctx
  if (changed) setMenu()
})

function setMenu(): void {
  Menu.setApplicationMenu(buildMenu(platform, (id) => win && sendTo(win.webContents, IPC.command, id), menuCtx))
}

// ---------------------------------------------------------------------- window
function createWindow(): void {
  const st = loadState().bounds
  win = new BrowserWindow({
    width: st?.width ?? 1360,
    height: st?.height ?? 880,
    x: st?.x,
    y: st?.y,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'RIS Navigator',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1e1d' : '#faf9f5',
    titleBarStyle: platform === 'mac' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 13 },
    autoHideMenuBar: platform !== 'mac',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })
  if (st?.maximized) win.maximize()
  win.once('ready-to-show', () => win?.show())
  const remember = () => {
    if (!win || win.isDestroyed() || win.isMinimized()) return
    saveState({ bounds: { ...win.getNormalBounds(), maximized: win.isMaximized() } })
  }
  win.on('close', remember)

  // links never navigate the app window: they open in the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) {
      e.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })

  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  win.on('closed', () => {
    win = null
  })
}

app.whenReady().then(() => {
  startBridge()
  setMenu()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (platform !== 'mac') app.quit()
})

let quitting = false
app.on('before-quit', (e) => {
  if (quitting || !bridge) return
  e.preventDefault()
  quitting = true
  void bridge.close(2000).finally(() => app.quit())
})

