// Update check of the desktop app.
//
// install: the Windows setup build uses electron-updater. It reads latest.yml from the newest
//   GitHub release, downloads the installer in the background (SHA-512 checked) and installs it
//   on restart or the next quit.
// notify: the macOS build is only ad hoc signed, and Squirrel.Mac refuses updates without a
//   Developer ID. macOS, the portable EXE and Linux therefore only ask the GitHub API for the
//   newest release and show a link to its download page.
//
// No Electron import here: index.ts passes in fetch and the electron-updater loader, so the
// logic runs in unit tests (test/updater.test.ts).

import { RELEASES, REPO } from '@shared/brand'
import type { UpdateMode, UpdateState } from '@shared/ipc'
import { isNewerVersion } from '@shared/version'

export const FIRST_CHECK_MS = 20_000
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

/** the part of electron-updater's AppUpdater this module uses */
export interface InstallUpdater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  logger: unknown
  on(event: 'update-available' | 'update-downloaded', cb: (info: { version: string }) => void): unknown
  on(event: 'download-progress', cb: (p: { percent: number }) => void): unknown
  on(event: 'error', cb: (e: Error) => void): unknown
  checkForUpdates(): Promise<{ updateInfo: { version: string }; downloadPromise?: Promise<unknown> | null } | null>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export interface UpdaterDeps {
  mode: UpdateMode
  current: string
  auto: boolean
  /** persist the automatic-check switch */
  saveAuto(on: boolean): void
  /** push the state to the window */
  send(state: UpdateState): void
  fetch(url: string, init: { headers: Record<string, string> }): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>
  loadInstaller(): Promise<InstallUpdater>
}

function message(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  // electron-updater errors can carry whole HTTP responses: keep the first line
  return text.split('\n')[0].slice(0, 200) || 'Unbekannter Fehler'
}

export class Updater {
  state: UpdateState
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private installer: InstallUpdater | undefined

  constructor(private deps: UpdaterDeps) {
    this.state = { mode: deps.mode, auto: deps.auto, phase: 'idle', current: deps.current }
  }

  /** schedule the first automatic check */
  start(): void {
    this.schedule(FIRST_CHECK_MS)
  }

  stop(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  setAuto(on: boolean): UpdateState {
    this.deps.saveAuto(on)
    this.set({ auto: on })
    if (on) this.schedule(FIRST_CHECK_MS)
    else this.stop()
    return this.state
  }

  /** run a check now (manual or from the timer); concurrent calls share one check */
  async check(): Promise<UpdateState> {
    if (this.state.mode === 'off') return this.state
    // a downloaded update waits for the restart: checking again would only download it again
    if (this.state.phase !== 'ready') {
      this.running ??= this.run().finally(() => {
        this.running = undefined
      })
      await this.running
    }
    return this.state
  }

  install(): boolean {
    if (this.state.mode !== 'install' || this.state.phase !== 'ready' || !this.installer) return false
    // silent: the per-user NSIS installer needs no questions; start the new version afterwards
    this.installer.quitAndInstall(true, true)
    return true
  }

  private schedule(ms: number): void {
    this.stop()
    if (this.state.mode === 'off' || !this.state.auto) return
    this.timer = setTimeout(() => {
      void this.check().finally(() => this.schedule(CHECK_INTERVAL_MS))
    }, ms)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch }
    this.deps.send(this.state)
  }

  private async run(): Promise<void> {
    this.set({ phase: 'checking', error: undefined })
    try {
      if (this.state.mode === 'install') await this.checkInstall()
      else await this.checkRelease()
    } catch (e) {
      this.set({ phase: 'error', error: message(e), checkedAt: Date.now() })
    }
  }

  /** notify mode: newest non-draft, non-prerelease release from the GitHub API */
  private async checkRelease(): Promise<void> {
    const r = await this.deps.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `LexNav/${this.deps.current}` }
    })
    if (!r.ok) throw new Error(r.status === 404 ? 'Kein Release gefunden' : `GitHub: HTTP ${r.status}`)
    const j = (await r.json()) as { tag_name?: unknown; html_url?: unknown }
    const version = String(j.tag_name ?? '').replace(/^v/, '')
    const page = String(j.html_url ?? '')
    // only ever link to this repository's releases
    const url = page.startsWith(`${RELEASES}/`) ? page : RELEASES
    if (isNewerVersion(version, this.deps.current)) this.set({ phase: 'available', version, url, checkedAt: Date.now() })
    else this.set({ phase: 'none', version: undefined, url: undefined, checkedAt: Date.now() })
  }

  /** install mode: electron-updater checks latest.yml and starts the download itself */
  private async checkInstall(): Promise<void> {
    const u = await this.loadInstaller()
    const result = await u.checkForUpdates()
    const version = result?.updateInfo.version ?? ''
    if (!result?.downloadPromise || !isNewerVersion(version, this.deps.current)) {
      this.set({ phase: 'none', version: undefined, url: undefined, checkedAt: Date.now() })
      return
    }
    const url = `${RELEASES}/tag/v${version}`
    if (this.state.phase === 'checking') this.set({ phase: 'downloading', version, url, percent: this.state.percent ?? 0 })
    this.set({ checkedAt: Date.now(), url })
    // download errors arrive through the 'error' event; keep the check itself resolved
    result.downloadPromise.catch(() => {})
  }

  private async loadInstaller(): Promise<InstallUpdater> {
    if (this.installer) return this.installer
    const u = await this.deps.loadInstaller()
    u.logger = null
    u.autoDownload = true
    u.autoInstallOnAppQuit = true
    u.on('update-available', (info) => {
      if (isNewerVersion(info.version, this.deps.current)) this.set({ phase: 'downloading', version: info.version, percent: 0 })
    })
    u.on('download-progress', (p) => {
      const percent = Math.floor(p.percent)
      if (this.state.phase === 'downloading' && percent !== this.state.percent) this.set({ percent })
    })
    u.on('update-downloaded', (info) => this.set({ phase: 'ready', version: info.version, percent: 100 }))
    u.on('error', (e) => {
      if (this.state.phase !== 'ready') this.set({ phase: 'error', error: message(e), checkedAt: Date.now() })
    })
    this.installer = u
    return u
  }
}
