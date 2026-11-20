// IPC channel names and the API the preload exposes as `window.ris`.

export const IPC = {
  call: 'bridge:call', // invoke {rid, op, data} → result (rejects with {message, type})
  cancel: 'bridge:cancel', // send rid
  event: 'bridge:event', // main → renderer {rid, event}
  status: 'bridge:status', // invoke → BridgeStatus
  restart: 'bridge:restart', // invoke → BridgeStatus
  down: 'bridge:down', // main → renderer BridgeStatus
  command: 'app:command', // main → renderer command id (menu)
  openExternal: 'app:open-external',
  clipboard: 'app:clipboard',
  theme: 'app:theme', // send 'dark' | 'light' | 'system'
  info: 'app:info', // invoke → AppInfo
  context: 'app:context', // renderer → main: state for menu checkmarks
  chooseRepo: 'app:choose-repo',
  fetchPdf: 'app:fetch-pdf', // invoke url → ArrayBuffer (only ogd.ris.bka.gv.at)
  openNotices: 'app:open-notices', // open THIRD_PARTY_NOTICES.txt (bundled)
  saveFile: 'app:save-file', // invoke {name, content} → saved path | '' (export, plan 4.5)
  openFile: 'app:open-file', // invoke → file content | null (import)
  quit: 'app:quit'
} as const

export interface BridgeStatus {
  alive: boolean
  repo: string
  repoFrom: string
  command: string
  error: string
  stderr: string
}

export interface AppInfo {
  platform: string
  envTheme: string
  version: string
  ssh: boolean
}

export interface RpcFailure {
  message: string
  type: string
}

export interface RisApi {
  call(rid: string, op: string, data: unknown): Promise<unknown>
  cancel(rid: string): void
  /** a PDF of the RIS (scanned BGBl) – the RIS forbids embedding it directly (frame-ancestors) */
  fetchPdf(url: string): Promise<ArrayBuffer>
  onEvent(cb: (rid: string, event: unknown) => void): () => void
  onCommand(cb: (id: string) => void): () => void
  onBridgeDown(cb: (s: BridgeStatus) => void): () => void
  status(): Promise<BridgeStatus>
  restart(): Promise<BridgeStatus>
  chooseRepo(): Promise<BridgeStatus>
  openExternal(url: string): Promise<boolean>
  copy(text: string): Promise<void>
  setTheme(mode: 'dark' | 'light' | 'system'): void
  setContext(ctx: Record<string, boolean>): void
  info(): Promise<AppInfo>
  /** opens the bundled third-party licence file; false if it is missing (dev without build) */
  openNotices(): Promise<boolean>
  /** save dialog for a JSON export; resolves to the path, '' when cancelled */
  saveFile(name: string, content: string): Promise<string>
  /** open dialog for a JSON import; resolves to the file text, null when cancelled */
  openFile(): Promise<string | null>
  quit(): void
}
