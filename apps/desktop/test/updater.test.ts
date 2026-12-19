import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHECK_INTERVAL_MS, FIRST_CHECK_MS, Updater, type InstallUpdater, type UpdaterDeps } from '../src/main/updater'
import type { UpdateState } from '@shared/ipc'

function release(tag: string, url = `https://github.com/blueqwertz/lexnav/releases/tag/${tag}`) {
  return vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ tag_name: tag, html_url: url }) }))
}

function deps(patch: Partial<UpdaterDeps> = {}): UpdaterDeps & { sent: UpdateState[] } {
  const sent: UpdateState[] = []
  return {
    mode: 'notify',
    current: '0.4.0',
    auto: true,
    saveAuto: vi.fn(),
    send: (s) => sent.push(s),
    fetch: release('v0.4.0'),
    loadInstaller: vi.fn(),
    sent,
    ...patch
  }
}

/** a stand-in for electron-updater's autoUpdater */
function fakeInstaller(version: string, { download = true } = {}) {
  const handlers: Record<string, ((arg: never) => void)[]> = {}
  const emit = (event: string, arg: unknown) => handlers[event]?.forEach((h) => h(arg as never))
  const u = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    logger: console as unknown,
    on: (event: string, cb: (arg: never) => void) => {
      ;(handlers[event] ??= []).push(cb)
      return u
    },
    checkForUpdates: vi.fn(async () => {
      if (!download) return { updateInfo: { version } }
      emit('update-available', { version })
      const downloadPromise = Promise.resolve().then(() => {
        emit('download-progress', { percent: 42.7 })
        emit('update-downloaded', { version })
      })
      return { updateInfo: { version }, downloadPromise }
    }),
    quitAndInstall: vi.fn()
  }
  return u as typeof u & InstallUpdater
}

afterEach(() => {
  vi.useRealTimers()
})

describe('Updater in notify mode', () => {
  it('reports a newer GitHub release with its page', async () => {
    const d = deps({ fetch: release('v0.5.0') })
    const s = await new Updater(d).check()
    expect(s).toMatchObject({ phase: 'available', version: '0.5.0', url: 'https://github.com/blueqwertz/lexnav/releases/tag/v0.5.0' })
    expect(d.fetch).toHaveBeenCalledWith('https://api.github.com/repos/blueqwertz/lexnav/releases/latest', expect.anything())
    expect(d.sent.map((x) => x.phase)).toEqual(['checking', 'available'])
  })

  it('says none for the same version and never links outside the repository', async () => {
    expect((await new Updater(deps()).check()).phase).toBe('none')
    const s = await new Updater(deps({ fetch: release('v9.0.0', 'https://evil.example/x') })).check()
    expect(s.url).toBe('https://github.com/blueqwertz/lexnav/releases')
  })

  it('turns HTTP failures into a short error', async () => {
    const fetch = vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) }))
    expect(await new Updater(deps({ fetch })).check()).toMatchObject({ phase: 'error', error: 'GitHub: HTTP 403' })
  })

  it('does nothing when off', async () => {
    const d = deps({ mode: 'off' })
    expect((await new Updater(d).check()).phase).toBe('idle')
    expect(d.fetch).not.toHaveBeenCalled()
  })

  it('shares one request between concurrent checks', async () => {
    const d = deps({ fetch: release('v0.5.0') })
    const u = new Updater(d)
    await Promise.all([u.check(), u.check()])
    expect(d.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('automatic checks', () => {
  it('check shortly after start and then every 6 hours', async () => {
    vi.useFakeTimers()
    const d = deps()
    const u = new Updater(d)
    u.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1)
    expect(d.fetch).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(d.fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(d.fetch).toHaveBeenCalledTimes(2)
    u.stop()
  })

  it('can be switched off and on, and remembers the choice', async () => {
    vi.useFakeTimers()
    const d = deps({ auto: false })
    const u = new Updater(d)
    u.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS * 2)
    expect(d.fetch).not.toHaveBeenCalled()
    expect(u.setAuto(true).auto).toBe(true)
    expect(d.saveAuto).toHaveBeenLastCalledWith(true)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    expect(d.fetch).toHaveBeenCalledTimes(1)
    u.setAuto(false)
    expect(d.saveAuto).toHaveBeenLastCalledWith(false)
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(d.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('Updater in install mode', () => {
  it('downloads in the background and installs on request', async () => {
    const fake = fakeInstaller('0.5.0')
    const d = deps({ mode: 'install', loadInstaller: async () => fake })
    const u = new Updater(d)
    expect(u.install()).toBe(false)
    await u.check()
    await vi.waitFor(() => expect(u.state.phase).toBe('ready'))
    expect(fake).toMatchObject({ autoDownload: true, autoInstallOnAppQuit: true, logger: null })
    expect(d.sent.map((x) => x.phase).filter((p, i, all) => p !== all[i - 1])).toEqual(['checking', 'downloading', 'ready'])
    expect(d.sent.find((x) => x.percent === 42)).toBeTruthy()
    expect(u.state).toMatchObject({ version: '0.5.0', url: 'https://github.com/blueqwertz/lexnav/releases/tag/v0.5.0' })
    // a waiting update is not checked (and downloaded) again
    await u.check()
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(u.install()).toBe(true)
    expect(fake.quitAndInstall).toHaveBeenCalledWith(true, true)
  })

  it('reports none when latest.yml has no newer version', async () => {
    const fake = fakeInstaller('0.4.0', { download: false })
    const s = await new Updater(deps({ mode: 'install', loadInstaller: async () => fake })).check()
    expect(s.phase).toBe('none')
  })

  it('reports check errors with their first line only', async () => {
    const fake = fakeInstaller('0.5.0')
    fake.checkForUpdates.mockRejectedValueOnce(new Error('Cannot find latest.yml\nHeaders: {…}'))
    const s = await new Updater(deps({ mode: 'install', loadInstaller: async () => fake })).check()
    expect(s).toMatchObject({ phase: 'error', error: 'Cannot find latest.yml' })
  })
})
