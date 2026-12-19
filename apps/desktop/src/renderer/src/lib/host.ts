import type { RisApi } from '@shared/ipc'
import type { Transport } from './rpc'
import { WebSocketTransport, type Connection } from './websocket'

type Desktop = Pick<RisApi, 'info' | 'onCommand' | 'onBridgeDown' | 'status' | 'restart' |
  'setTheme' | 'setContext' | 'fetchPdf' | 'saveFile' | 'openFile' | 'quit' |
  'updateState' | 'checkUpdate' | 'setAutoUpdate' | 'installUpdate' | 'onUpdate'>

export interface Host {
  transport: Transport
  desktop?: Desktop
  onConnection?(listener: (state: Connection) => void): () => void
  copy(text: string): Promise<void>
  openExternal(url: string): Promise<boolean>
  openNotices(): Promise<boolean>
  watchSystemTheme(listener: (dark: boolean) => void): () => void
}

function watchSystemTheme(browser: Window, listener: (dark: boolean) => void): () => void {
  const mq = browser.matchMedia('(prefers-color-scheme: dark)')
  const change = () => listener(mq.matches)
  change()
  mq.addEventListener('change', change)
  return () => mq.removeEventListener('change', change)
}

export function createElectronHost(api: RisApi): Host {
  return {
    transport: api,
    desktop: api,
    copy: (text) => api.copy(text),
    openExternal: (url) => api.openExternal(url),
    openNotices: () => api.openNotices(),
    watchSystemTheme: (listener) => watchSystemTheme(window, listener)
  }
}

export function createWebHost(browser: Window): Host {
  const endpoint = new URL('/rpc', browser.location.href)
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
  const transport = new WebSocketTransport(endpoint.href)
  return {
    transport,
    onConnection: (listener) => transport.onConnection(listener),
    async copy(text) {
      if (!browser.navigator.clipboard) throw new Error('Zwischenablage ist hier nicht verfügbar.')
      await browser.navigator.clipboard.writeText(text)
    },
    async openExternal(url) {
      try {
        const target = new URL(url)
        if (target.protocol !== 'https:' && target.protocol !== 'http:') return false
        browser.open(target.href, '_blank', 'noopener,noreferrer')
        return true
      } catch {
        return false
      }
    },
    async openNotices() {
      browser.open(import.meta.env.BASE_URL + 'drittlizenzen', '_blank', 'noopener,noreferrer')
      return true
    },
    watchSystemTheme: (listener) => watchSystemTheme(browser, listener)
  }
}

let activeHost: Host | undefined

export function host(): Host {
  return (activeHost ??= window.ris ? createElectronHost(window.ris) : createWebHost(window))
}
