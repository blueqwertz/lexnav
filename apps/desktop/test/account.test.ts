// @vitest-environment jsdom
// Anonymous web use: account links in the header and menus, and the server's AccountRequired /
// RateLimited answers as readable warnings (never as source outages).
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { accountEntry, isLimitError, LOGIN_HREF } from '../src/renderer/src/lib/account'
import { errText, RpcError } from '../src/renderer/src/lib/rpc'
import { notifyError } from '../src/renderer/src/lib/notify'
import { WebHeader } from '../src/renderer/src/components/TitleBar'
import { get, set } from '../src/renderer/src/state/store'

const electron = process.env.LEXNAV_TEST_HOST === 'electron'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
function render(): string {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(createElement(WebHeader)))
  const html = container.innerHTML
  act(() => root.unmount())
  container.remove()
  return html
}

const RATE = 'Zu viele Suchanfragen in kurzer Zeit. Bitte warte eine Minute oder melde dich an – angemeldet gelten höhere Limits.'

function withAccount(account: boolean | undefined) {
  set({ hello: { account } as unknown as NonNullable<ReturnType<typeof get>['hello']> })
}

beforeEach(() => {
  withAccount(undefined)
  vi.restoreAllMocks()
})

afterEach(() => {
  set({ hello: null })
})

describe('account entry points', () => {
  it('offers sign-in to anonymous users and the account page to signed-in users', () => {
    expect(accountEntry(false)).toEqual({ label: 'Anmelden', href: '/login?next=/app/' })
    expect(accountEntry(true)).toEqual({ label: 'Konto', href: '/login' })
    expect(LOGIN_HREF).toBe('/login?next=/app/')
  })

  it.skipIf(electron)('header shows "Anmelden" when anonymous and "Konto" when signed in (web only)', () => {
    withAccount(false)
    const anonymous = render()
    expect(anonymous).toContain('href="/login?next=/app/"')
    expect(anonymous).toContain('Anmelden')
    expect(anonymous).not.toContain('>Konto<')

    withAccount(true)
    const signedIn = render()
    expect(signedIn).toContain('href="/login"')
    expect(signedIn).toContain('Konto')
    expect(signedIn).not.toContain('Anmelden')
  })

  it.skipIf(electron)('header shows no account link before the server answered', () => {
    expect(render()).not.toContain('<a')
  })
})

describe('limit errors', () => {
  it('RateLimited and AccountRequired keep the server message without a type prefix', () => {
    const rate = new RpcError(RATE, 'RateLimited', 'search')
    expect(isLimitError(rate)).toBe(true)
    expect(errText(rate)).toBe(RATE)
    const account = new RpcError('Anmelden zum Speichern: Markierungen, Projekte und Beobachtungen brauchen ein kostenloses Konto.', 'AccountRequired')
    expect(isLimitError(account)).toBe(true)
    expect(errText(account)).toBe(account.message)
    expect(isLimitError(new RpcError('weg', 'BridgeDown'))).toBe(false)
    expect(isLimitError(new Error('x'))).toBe(false)
  })

  it('a rate limit is a warning with the server text, not a generic error', () => {
    const error = vi.spyOn(toast, 'error')
    const warning = vi.spyOn(toast, 'warning')
    notifyError(new RpcError(RATE, 'RateLimited'))
    expect(error).not.toHaveBeenCalled()
    expect(warning).toHaveBeenCalledTimes(1)
    expect(warning.mock.calls[0][0]).toBe(RATE)
  })

  it.skipIf(electron)('anonymous web users get a log-in action on limit errors', () => {
    const warning = vi.spyOn(toast, 'warning')
    withAccount(false)
    notifyError(new RpcError(RATE, 'RateLimited'))
    const opts = warning.mock.calls[0][1] as { action?: { label: string } }
    expect(opts.action?.label).toBe('Anmelden / Registrieren')

    warning.mockClear()
    withAccount(true)
    notifyError(new RpcError(RATE, 'RateLimited'))
    expect((warning.mock.calls[0][1] as { action?: unknown }).action).toBeUndefined()
  })

  it('other errors stay errors with the generic prefix-free text', () => {
    const error = vi.spyOn(toast, 'error')
    notifyError(new RpcError('Findok derzeit nicht erreichbar', 'SourceUnavailable'), 'Fehler beim Laden')
    expect(error).toHaveBeenCalledWith('Fehler beim Laden', expect.objectContaining({ description: 'Findok derzeit nicht erreichbar' }))
    expect(get().down).toEqual([])
  })
})
