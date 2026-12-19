import { vi } from 'vitest'

if (process.env.LEXNAV_TEST_HOST === 'electron') {
  window.ris = {
    call: vi.fn(), cancel: vi.fn(), onEvent: vi.fn(), onCommand: vi.fn(), onBridgeDown: vi.fn(),
    fetchPdf: vi.fn(), status: vi.fn(), restart: vi.fn(), openExternal: vi.fn(),
    copy: vi.fn(), setTheme: vi.fn(), setContext: vi.fn(), info: vi.fn(), openNotices: vi.fn(),
    saveFile: vi.fn(), openFile: vi.fn(), quit: vi.fn(),
    updateState: vi.fn(), checkUpdate: vi.fn(), setAutoUpdate: vi.fn(), installUpdate: vi.fn(), onUpdate: vi.fn()
  }
}
