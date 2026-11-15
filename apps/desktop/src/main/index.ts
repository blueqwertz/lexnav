// Electron main process: one window, the bridge as child process, IPC between renderer and
// bridge (requests, streaming events, cancel), native menu, external links, clipboard.

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, shell, type WebContents } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { BridgeClient, BridgeError, Cancelled, bridgeCommand, type CallHandle } from './bridge'
import { buildMenu } from './menu'
import { argValue, isRepo, resolveRepo } from './repo'
import { IPC, type AppInfo, type BridgeStatus } from '@shared/ipc'
import type { Platform } from '@shared/keymap'
import { OLD_PRODUCT, PRODUCT } from '@shared/brand'

const platform: Platform = process.platform === 'darwin' ? 'mac' : 'other'
app.setName(PRODUCT)
migrateUserData()
const SMOKE = process.env.RIS_DESKTOP_SMOKE ?? ''
if (SMOKE) app.disableHardwareAcceleration() // headless check on the vps: software rendering offscreen

// ---------------------------------------------------------------------- persisted app state
interface AppState {
  repo?: string
  bounds?: { x?: number; y?: number; width: number; height: number; maximized?: boolean }
}
const statePath = () => join(app.getPath('userData'), 'desktop-state.json')

/** Renamed app (RIS Navigator → LexNav): carry the window/repo state over from the old
 *  userData folder once. The database lives elsewhere (ris_core) and is not touched. */
function migrateUserData(): void {
  try {
    const now = statePath()
    const old = join(app.getPath('appData'), OLD_PRODUCT, 'desktop-state.json')
    if (!existsSync(now) && existsSync(old)) {
      mkdirSync(dirname(now), { recursive: true })
      copyFileSync(old, now)
    }
  } catch {
    // best effort – a missing state only means default window size
  }
}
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
    title: 'Repo wählen (Ordner mit packages/ris_core)',
    properties: ['openDirectory']
  })
  const dir = r.filePaths[0]
  if (!r.canceled && dir) {
    if (!isRepo(dir)) {
      await dialog.showMessageBox(win!, { type: 'warning', message: 'Kein passendes Repo', detail: `${dir} enthält kein packages/ris_core.` })
      return status()
    }
    saveState({ repo: dir })
    return restartBridge()
  }
  return status()
})

ipcMain.handle(IPC.openNotices, async () => {
  // packaged: <resources>/THIRD_PARTY_NOTICES.txt (extraResources); dev: written by scripts/third-party-notices
  const file = app.isPackaged ? join(process.resourcesPath, 'THIRD_PARTY_NOTICES.txt') : join(app.getAppPath(), 'build', 'THIRD_PARTY_NOTICES.txt')
  if (!existsSync(file)) return false
  return (await shell.openPath(file)) === ''
})
// export/import (plan 4.5): the renderer only gets the text, never a file system path to choose
const JSON_FILTER = [{ name: 'LexNav-Export (JSON)', extensions: ['json'] }]
const MAX_IMPORT = 50 * 1024 * 1024
ipcMain.handle(IPC.saveFile, async (_ev, req: { name: string; content: string }) => {
  const name = basename(String(req?.name ?? 'LexNav-Export.json')).replace(/[^\w.\-]/g, '_') || 'LexNav-Export.json'
  const r = await dialog.showSaveDialog(win!, { title: 'Daten exportieren', defaultPath: join(app.getPath('documents'), name), filters: JSON_FILTER })
  if (r.canceled || !r.filePath) return ''
  await writeFile(r.filePath, String(req?.content ?? ''), 'utf-8')
  return r.filePath
})
ipcMain.handle(IPC.openFile, async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Daten importieren', properties: ['openFile'], filters: JSON_FILTER })
  const file = r.filePaths[0]
  if (r.canceled || !file) return null
  if ((await stat(file)).size > MAX_IMPORT) throw new Error('Datei zu groß (max. 50 MB)')
  return await readFile(file, 'utf-8')
})
ipcMain.handle(IPC.openExternal, async (_ev, url: string) => {
  if (!/^https?:\/\//i.test(url)) return false
  await shell.openExternal(url)
  return true
})
ipcMain.handle(IPC.fetchPdf, async (_ev, url: string) => {
  const u = new URL(String(url))
  if (u.protocol !== 'https:' || u.hostname !== 'ogd.ris.bka.gv.at' || !u.pathname.endsWith('.pdf')) throw new Error('nur PDFs von ogd.ris.bka.gv.at')
  const r = await net.fetch(u.toString())
  if (!r.ok) throw new Error(`RIS: HTTP ${r.status}`)
  return await r.arrayBuffer()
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
    title: PRODUCT,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1e1d' : '#faf9f5',
    titleBarStyle: platform === 'mac' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 13 },
    autoHideMenuBar: platform !== 'mac',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      plugins: true, // built-in PDF viewer for scanned BGBl (1945–2003)
      offscreen: !!SMOKE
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

  if (SMOKE) smoke(win)

  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  win.on('closed', () => {
    win = null
  })
}

/** RIS_DESKTOP_SMOKE=<dir>: headless check (vps) – log renderer console output, run a few
 * steps (RIS_DESKTOP_SMOKE_JS: ';'-separated JS snippets, one per step), save screenshots,
 * then quit. Not a GUI test: the real look is checked on the Mac. */
function smoke(w: BrowserWindow): void {
  const dir = SMOKE
  mkdirSync(dir, { recursive: true })
  w.webContents.on('console-message', (_e, level, message) => console.log(`[renderer:${level}] ${message}`))
  w.webContents.on('render-process-gone', (_e, d) => console.log('[renderer gone]', d.reason))
  // the menu template (labels, roles, accelerators from the keymap) must build on every platform
  const menu = buildMenu(platform, () => {}, {})
  console.log('[smoke menu]', menu.items.map((m) => `${m.label}:${m.submenu?.items.length ?? 0}`).join(' '))
  w.webContents.once('did-finish-load', async () => {
    const steps = (process.env.RIS_DESKTOP_SMOKE_JS ?? '').split(';;').filter(Boolean)
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    await wait(Number(process.env.RIS_DESKTOP_SMOKE_WAIT ?? 4000))
    for (let i = 0; i <= steps.length; i++) {
      const img = await w.webContents.capturePage()
      writeFileSync(join(dir, `step-${i}.png`), img.toPNG())
      const info = await w.webContents.executeJavaScript('document.title + " | " + document.body.innerText.slice(0, 400).replace(/\\s+/g, " ")')
      console.log(`[smoke ${i}]`, info)
      if (i < steps.length) {
        try {
          console.log('[smoke run]', steps[i].slice(0, 80), '→', await w.webContents.executeJavaScript(steps[i]))
        } catch (e) {
          console.log('[smoke error]', (e as Error).message)
        }
        await wait(Number(process.env.RIS_DESKTOP_SMOKE_WAIT ?? 4000))
      }
    }
    app.quit()
  })
}

app.whenReady().then(() => {
  startBridge()
  if (!SMOKE) setMenu()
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

