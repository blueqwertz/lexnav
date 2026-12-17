import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOGIN_CSS, LOGIN_JS, escapeHtml, loginPage, messagePage } from '../src/pages.ts'

const SCRIPT_TAG = /<script\b(?![^>]*\ssrc=)[^>]*>/i

describe('escapeHtml', () => {
  it('escapes the HTML special characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  })
})

describe('loginPage escaping', () => {
  it('escapes next in the main data attribute and in the back link', () => {
    const html = loginPage({ mode: 'login', next: '/app?x="><script>alert(1)</script>' })
    expect(html).not.toContain('<script>alert(1)')
    expect(html).toContain('data-next="/app?x=&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"')
  })

  it('escapes next in the account app link', () => {
    const html = loginPage({ mode: 'account', next: '/app" onclick="x' })
    expect(html).not.toContain('onclick="x')
    expect(html).toContain('href="/app&quot; onclick=&quot;x"')
  })

  it('escapes the notice', () => {
    const html = loginPage({ mode: 'login', next: '/app', notice: '<img src=x onerror=alert(1)>' })
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('<p class="notice" role="status">&lt;img src=x onerror=alert(1)&gt;</p>')
  })
})

describe('loginPage modes', () => {
  it('login offers the registration form with a user name field and the way into the app', () => {
    const html = loginPage({ mode: 'login', next: '/app' })
    expect(html).toContain('id="register-form"')
    expect(html).toContain('<input id="name" name="name" type="text"')
    expect(html).toContain('data-passkey="register"')
    expect(html).toContain('Ohne Anmeldung weiter zur App')
  })

  it('login without free places says that registration is closed', () => {
    const html = loginPage({ mode: 'login', next: '/app', registration: false })
    expect(html).not.toContain('data-passkey="register"')
    expect(html).toContain('Alle Plätze sind vergeben')
    expect(html).toContain('data-passkey="login"')
  })

  it('login renders the sign-in heading and the login button', () => {
    const html = loginPage({ mode: 'login', next: '/app' })
    expect(html).toContain('<h1 id="login-title">Bei LexNav anmelden</h1>')
    expect(html).toContain('data-passkey="login"')
    expect(html).toContain('Mit Passkey anmelden')
    expect(html).not.toContain('data-passkey="add"')
  })

  it('account shows the passkey count, the app link, the add button and both logout forms', () => {
    const one = loginPage({ mode: 'account', next: '/app', passkeys: 1 })
    expect(one).toContain('<h1 id="login-title">Angemeldet</h1>')
    expect(one).toContain('1 Passkey eingerichtet')
    expect(one).not.toContain('Passkeys eingerichtet')
    expect(one).toContain('href="/app"')
    expect(one).toContain('Zur App')
    expect(one).toContain('data-passkey="add"')
    expect(one).toContain('Weiteres Gerät hinzufügen')
    expect(one).not.toContain('data-passkey="login"')

    expect(one).toContain('action="/account/delete"')
    expect(one).toContain('name="confirm"')

    const named = loginPage({ mode: 'account', next: '/app', passkeys: 1, name: '<Anna>', admin: true, users: 7, maxUsers: 100 })
    expect(named).toContain('&lt;Anna&gt;')
    expect(named).toContain('(Administration)')
    expect(named).toContain('7 von 100 Konten vergeben.')

    const three = loginPage({ mode: 'account', next: '/app', passkeys: 3 })
    expect(three).toContain('3 Passkeys eingerichtet')

    const forms = three.match(/<form method="post" action="\/logout">/g) ?? []
    expect(forms).toHaveLength(2)
    expect(three).toContain('>Abmelden</button>')
    expect(three).toContain('Auf allen Geräten abmelden')
    expect(three).toContain('<input type="hidden" name="everywhere" value="1">')
  })

  it('unavailable explains the missing storage and has no buttons', () => {
    const html = loginPage({ mode: 'unavailable', next: '/app' })
    expect(html).toContain('<h1 id="login-title">Anmeldung nicht verfügbar</h1>')
    expect(html).toContain('kein Speicher eingerichtet')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('data-passkey')
    expect(html).not.toContain('<form')
  })

  it('renders the notice only when given', () => {
    expect(loginPage({ mode: 'login', next: '/app' })).not.toContain('class="notice"')
    const html = loginPage({ mode: 'login', next: '/app', notice: 'Sitzung abgelaufen.' })
    expect(html).toContain('<p class="notice" role="status">Sitzung abgelaufen.</p>')
  })
})

describe('loginPage shared structure', () => {
  const modes = [
    { mode: 'login' as const },
    { mode: 'account' as const, passkeys: 2 },
    { mode: 'unavailable' as const }
  ]

  for (const state of modes) {
    it(`${state.mode} has the German document frame, status region and CSP-safe assets`, () => {
      const html = loginPage({ ...state, next: '/app' })
      expect(html.startsWith('<!doctype html>')).toBe(true)
      expect(html).toContain('<html lang="de-AT">')
      expect(html).toContain('<meta name="robots" content="noindex">')
      expect(html).toContain('<link rel="stylesheet" href="/login/style.css">')
      expect(html).toContain('<p id="status" role="alert" aria-live="polite"></p>')
      expect(html).toContain('<noscript>Passkeys benötigen JavaScript.</noscript>')
      expect(html).toContain('href="/"')
      expect(html).toContain('Zur Startseite')
      expect(html).toContain('<main id="inhalt" class="login-main" data-next="/app">')
      expect(html).toContain('src="/assets/logo-mark-black.svg"')
      expect(html).toContain('href="/assets/favicon.svg"')
    })

    it(`${state.mode} has no inline script or style attributes`, () => {
      const html = loginPage({ ...state, next: '/app', notice: 'Hinweis' })
      expect(html).not.toMatch(SCRIPT_TAG)
      expect(html).not.toMatch(/<style\b/i)
      expect(html).not.toMatch(/\sstyle\s*=/i)
    })
  }

  it('only the login pages load the passkey script', () => {
    expect(loginPage({ mode: 'login', next: '/app' })).toContain(
      '<script type="module" src="/login/passkey.js"></script>'
    )
    expect(loginPage({ mode: 'unavailable', next: '/app' })).not.toContain('/login/passkey.js')
  })
})

describe('messagePage', () => {
  it('is a full document with the same frame and escaped text', () => {
    const html = messagePage('<b>Fehler</b>', 'Zu viele "Versuche" & Pausen')
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<h1 id="login-title">&lt;b&gt;Fehler&lt;/b&gt;</h1>')
    expect(html).toContain('Zu viele &quot;Versuche&quot; &amp; Pausen')
    expect(html).toContain('<link rel="stylesheet" href="/login/style.css">')
    expect(html).toContain('Zur Startseite')
    expect(html).not.toContain('data-passkey')
    expect(html).not.toMatch(SCRIPT_TAG)
    expect(html).not.toMatch(/\sstyle\s*=/i)
    expect(html).not.toContain('/login/passkey.js')
  })
})

describe('LOGIN_CSS', () => {
  it('declares the landing fonts locally and loads nothing external', () => {
    expect(LOGIN_CSS).toContain('@font-face')
    expect(LOGIN_CSS).toContain('url("/fonts/dm-sans.woff2")')
    expect(LOGIN_CSS).toContain('url("/fonts/instrument-serif.woff2")')
    expect(LOGIN_CSS).not.toMatch(/https?:\/\//)
    expect(LOGIN_CSS).not.toContain('@import')
  })

  it('supports dark mode and focus outlines', () => {
    expect(LOGIN_CSS).toContain('prefers-color-scheme: dark')
    expect(LOGIN_CSS).toContain(':focus-visible')
  })
})

describe('LOGIN_JS', () => {
  it('is valid JavaScript for node --check', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lexnav-'))
    const file = join(dir, 'passkey.mjs')
    try {
      writeFileSync(file, LOGIN_JS)
      expect(() => execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })).not.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('talks to the login endpoints and uses the German error texts', () => {
    expect(LOGIN_JS).toContain("'/login/options'")
    expect(LOGIN_JS).toContain("'/login/verify'")
    expect(LOGIN_JS).toContain("credentials: 'same-origin'")
    expect(LOGIN_JS).toContain('Passkeys sind in diesem Browser nicht verfügbar.')
    expect(LOGIN_JS).toContain(
      'Der Passkey-Vorgang wurde abgebrochen oder ist fehlgeschlagen. Bitte versuche es erneut.'
    )
  })
})
