// Electron main process: one window, the core (TypeScript port of ris_core) in a worker thread,
// IPC between renderer and core (requests, streaming events, cancel), native menu, external
// links, clipboard, update check. No Python, no repo: everything the app needs is inside it.

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, shell, type WebContents } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { Cancelled, CoreClient, CoreError, type CallHandle } from './core-client'
import { buildMenu } from './menu'
import { Updater, type InstallUpdater } from './updater'
import { IPC, type AppInfo, type BridgeStatus, type UpdateMode } from '@shared/ipc'
import type { Platform } from '@shared/keymap'
import { OLD_PRODUCT, PRODUCT } from '@shared/brand'

const platform: Platform = process.platform === 'darwin' ? 'mac' : 'other'
app.setName(PRODUCT)
const SMOKE = process.env.RIS_DESKTOP_SMOKE ?? ''
const portableDir = process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_DIR
const portableData = portableDir ? join(portableDir, 'LexNav-data') : undefined
if (portableData) process.env.RIS_NAVIGATOR_DB ||= join(portableData, 'ris.db')
if (SMOKE) app.setPath('userData', resolve(SMOKE, 'profile'))
else if (portableData) app.setPath('userData', join(portableData, 'profile'))
else migrateUserData()
if (SMOKE) app.disableHardwareAcceleration() // headless check on the vps: software rendering offscreen

// ---------------------------------------------------------------------- persisted app state
interface AppState {
  bounds?: { x?: number; y?: number; width: number; height: number; maximized?: boolean }
  /** automatic update checks (default on) */
  updates?: boolean
}
const statePath = () => join(app.getPath('userData'), 'desktop-state.json')

/** Renamed app (RIS Navigator → LexNav): carry the window state over from the old userData
 *  folder once. The database lives elsewhere (~/.local/share/ris-navigator) and is not touched. */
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

// ---------------------------------------------------------------------- core
let core: CoreClient | null = null
let lastError = ''
const calls = new Map<string, CallHandle>() // renderer request id → core request
let win: BrowserWindow | null = null
const CORE_COMMAND = 'eingebauter Kern (TypeScript, Worker-Thread)'

function status(): BridgeStatus {
  return {
    alive: !!core?.alive,
    command: CORE_COMMAND,
    error: core?.dead?.message ?? lastError,
    stderr: core?.stderr() ?? ''
  }
}

function startCore(): void {
  lastError = ''
  const c = new CoreClient(join(__dirname, 'core-worker.js'))
  c.onDown = (err) => {
    if (core !== c) return
    lastError = err.message
    win?.webContents.send(IPC.down, status())
  }
  core = c
  c.start()
}

let restart: Promise<BridgeStatus> | undefined

function restartCore(): Promise<BridgeStatus> {
  restart ??= (async () => {
    const old = core
    core = null
    for (const h of calls.values()) h.cancel()
    calls.clear()
    await old?.close(1500)
    if (!quitting) startCore()
    return status()
  })().finally(() => { restart = undefined })
  return restart
}

function sendTo(wc: WebContents, channel: string, ...args: unknown[]): void {
  if (!wc.isDestroyed()) wc.send(channel, ...args)
}

ipcMain.handle(IPC.call, async (ev, req: { rid: string; op: string; data: unknown }) => {
  if (!core) throw new Error(JSON.stringify({ message: lastError || 'Kern nicht gestartet', type: 'BridgeDown' }))
  const h = core.request(req.op, req.data, (event) => sendTo(ev.sender, IPC.event, req.rid, event))
  calls.set(req.rid, h)
  try {
    return await h.result
  } catch (e) {
    const err = e as Error
    const type = e instanceof CoreError ? e.type : e instanceof Cancelled ? 'Cancelled' : err.name
    // ipcMain.handle only transports the message: encode type + message as JSON
    throw new Error(JSON.stringify({ message: err.message, type }))
  } finally {
    if (calls.get(req.rid) === h) calls.delete(req.rid)
  }
})

ipcMain.on(IPC.cancel, (_ev, rid: string) => {
  calls.get(rid)?.cancel()
  calls.delete(rid)
})

// ---------------------------------------------------------------------- updates
// LEXNAV_UPDATES=0 turns the update check off entirely (managed installs).
function updateMode(): UpdateMode {
  if (!app.isPackaged || SMOKE || process.env.LEXNAV_UPDATES === '0') return 'off'
  return process.platform === 'win32' && !portableDir ? 'install' : 'notify'
}
const updater = new Updater({
  mode: updateMode(),
  current: app.getVersion(),
  auto: loadState().updates !== false,
  saveAuto: (on) => saveState({ updates: on }),
  send: (s) => win && sendTo(win.webContents, IPC.updateChanged, s),
  fetch: (url, init) => net.fetch(url, init),
  loadInstaller: async () => (await import('electron-updater')).autoUpdater as unknown as InstallUpdater
})
ipcMain.handle(IPC.updateState, () => updater.state)
ipcMain.handle(IPC.updateCheck, () => updater.check())
ipcMain.handle(IPC.updateAuto, (_ev, on: boolean) => updater.setAuto(on === true))
// quitAndInstall quits through before-quit below, so the core still closes its database cleanly
ipcMain.on(IPC.updateInstall, () => void updater.install())

ipcMain.handle(IPC.status, () => status())
ipcMain.on(IPC.quit, () => app.quit())
ipcMain.handle(IPC.restart, () => restartCore())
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
  const r = await net.fetch(u.toString(), { headers: { 'Cache-Control': 'no-cache' } })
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
  startCore()
  if (!SMOKE) setMenu()
  createWindow()
  updater.start()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (platform !== 'mac') app.quit()
})

let quitting = false
app.on('before-quit', (e) => {
  if (quitting || (!core && !restart)) return
  e.preventDefault()
  quitting = true
  void Promise.resolve(restart ?? core?.close(2000)).finally(() => app.quit())
})

