// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { commandAvailable } from '@/features/commands'
import { createWebHost, host } from '@/lib/host'

it('exposes native commands only on the Electron host', () => {
  const electron = process.env.LEXNAV_TEST_HOST === 'electron'
  expect(!!host().desktop).toBe(electron)
  expect(commandAvailable('quickSearch')).toBe(true)
  expect(commandAvailable('bridgeRestart')).toBe(electron)
  expect(commandAvailable('quit')).toBe(electron)
  expect(commandAvailable('updateCheck')).toBe(electron)
  if (window.ris) expect(host().transport).toBe(window.ris)
})

it('uses browser clipboard, external links, licence page and system theme', async () => {
  const open = vi.fn()
  const writeText = vi.fn()
  const mq = Object.assign(new EventTarget(), { matches: true })
  const browser = {
    location: { href: 'https://app.example.com/' },
    navigator: { clipboard: { writeText } },
    matchMedia: vi.fn(() => mq),
    open
  } as unknown as Window
  const web = createWebHost(browser)
  await web.copy('§ 879 ABGB')
  expect(writeText).toHaveBeenCalledWith('§ 879 ABGB')
  expect(await web.openExternal('https://www.ris.bka.gv.at/')).toBe(true)
  expect(await web.openExternal('file:///tmp/ris.db')).toBe(false)
  await web.openNotices()
  expect(open.mock.calls).toEqual([
    ['https://www.ris.bka.gv.at/', '_blank', 'noopener,noreferrer'],
    ['/drittlizenzen', '_blank', 'noopener,noreferrer']
  ])
  const changed = vi.fn()
  const off = web.watchSystemTheme(changed)
  mq.matches = false
  mq.dispatchEvent(new Event('change'))
  off()
  mq.dispatchEvent(new Event('change'))
  expect(changed.mock.calls.flat()).toEqual([true, false])
})
