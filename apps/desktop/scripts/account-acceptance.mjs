import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium, devices } from 'playwright'
import { enroll, longPress, readInvite, virtualAuthenticator } from './preview-acceptance.mjs'

const base = new URL(process.env.LEXNAV_TEST_URL ?? 'https://preview.example.ts.net:8443')
const invite = await readInvite(base)
const email = process.env.LEXNAV_TEST_EMAIL
assert.ok(/^lexnav-account-[a-z0-9-]+@example\.invalid$/.test(email ?? ''),
  'LEXNAV_TEST_EMAIL muss die Wegwerfadresse lexnav-account-<kennung>@example.invalid enthalten.')
const account = new URL('/account', base).href
const cookieName = '__Host-lexnav_session'
const query = '533 abgb'
const paragraphText = 'Das Erbrecht gründet sich'
const searchLimitMs = 120_000
const screenshots = process.env.LEXNAV_TEST_SCREENSHOTS
if (screenshots) await mkdir(screenshots, { recursive: true })

const browser = await chromium.launch()
console.log('Headless Chromium %s · %s', browser.version(), base.origin)
try {
  const phone = await browser.newPage({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } })
  const desktop = await browser.newPage({ ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } })
  phone.setDefaultTimeout(15000)
  desktop.setDefaultTimeout(15000)
  const first = await virtualAuthenticator(phone)
  const second = await virtualAuthenticator(desktop)
  let enrolled = false
  let deleted = false
  try {
    await enroll(phone, invite)
    enrolled = true
    await confirmAccount(phone)
    const original = await sessionCookie(phone)
    await expectSessionStatus(phone, original, 200)
    const [logout] = await Promise.all([
      phone.waitForResponse((response) => new URL(response.url()).pathname === '/account/logout'),
      phone.getByRole('button', { name: 'Abmelden' }).tap()
    ])
    assert.equal(logout.status(), 303)
    await phone.waitForURL(base.href)
    await openLogin(phone)
    await expectSessionStatus(phone, original, 401)
    await signIn(phone)
    const phoneSession = await sessionCookie(phone)
    assert.ok(phoneSession !== original, 'Die Wiederanmeldung muss eine neue Sitzung anlegen.')
    console.log('OK Einladung mit Zustimmung, Abmeldung und erneute Anmeldung mit Passkey')

    const { credentials: [credential] } = await first.cdp.send('WebAuthn.getCredentials',
      { authenticatorId: first.authenticatorId })
    const paragraph = await openParagraph(phone, true)
    await longPress(phone, paragraph)
    await phone.getByRole('dialog', { name: 'Absatz markieren' })
      .getByRole('button', { name: 'gelb', exact: true }).tap()
    const highlight = await readHighlight(paragraph)
    await screenshot(phone, 'mobil')

    // Simulate a synced passkey with its current signature counter. The new
    // context authenticates independently and never receives the first cookie.
    await second.cdp.send('WebAuthn.addCredential', { authenticatorId: second.authenticatorId, credential })
    await openLogin(desktop)
    await signIn(desktop)
    const desktopSession = await sessionCookie(desktop)
    assert.ok(desktopSession !== phoneSession, 'Die Browser-Kontexte müssen getrennte Sitzungen haben.')
    const desktopParagraph = await openParagraph(desktop, false)
    assert.deepEqual(await readHighlight(desktopParagraph), highlight,
      'Im Desktop-Reader muss dieselbe Markierung wie im mobilen Reader sichtbar sein.')
    await screenshot(desktop, 'desktop')
    console.log('OK Dieselbe Markierung in zwei getrennten Browser-Kontexten sichtbar')

    await confirmAccount(desktop)
    const [download] = await Promise.all([
      desktop.waitForEvent('download'),
      desktop.getByRole('link', { name: 'Nutzerdaten als JSON exportieren' }).click()
    ])
    assert.equal(download.suggestedFilename(), 'lexnav-nutzerdaten.json')
    verifyExport(await readFile(await download.path()))
    console.log('OK JSON-Download als LexNav-Nutzerdaten importiert und Markierung im Rückexport bestätigt')

    await expectSessionStatus(phone, phoneSession, 200)
    await expectSessionStatus(desktop, desktopSession, 200)
    await deleteAccount(phone)
    deleted = true
    await expectSessionStatus(phone, phoneSession, 401)
    await expectSessionStatus(desktop, desktopSession, 401)
    console.log('OK Wegwerfkonto gelöscht und beide früheren Sitzungscookies serverseitig abgewiesen')

    await openLogin(desktop)
    const [rejected] = await Promise.all([
      desktop.waitForResponse((response) => new URL(response.url()).pathname === '/account/passkey/verify'),
      desktop.getByRole('button', { name: 'Mit Passkey anmelden' }).click()
    ])
    assert.equal(rejected.status(), 400)
    await desktop.getByRole('status').filter({ hasText: 'Passkey-Vorgang ungültig oder abgelaufen.' }).waitFor()
    console.log('OK WebAuthn-Anmeldung mit dem gelöschten Passkey serverseitig abgewiesen')
  } finally {
    if (!deleted) {
      await phone.goto(account)
      if (enrolled && await phone.getByRole('button', { name: 'Mit Passkey anmelden' }).isVisible()) {
        await signIn(phone)
        await phone.goto(account)
      }
      if (await phone.getByRole('button', { name: 'Konto löschen', exact: true }).isVisible()) {
        await deleteAccount(phone)
        console.log('Wegwerfkonto nach Testabbruch gelöscht')
      }
    }
  }
} finally {
  await browser.close()
}

async function confirmAccount(page) {
  await page.goto(account)
  assert.equal(await page.locator('main > p').first().textContent(), email,
    'Das angemeldete Konto muss der angegebenen Wegwerfadresse entsprechen.')
}

async function openLogin(page) {
  await page.goto(account)
  await page.getByRole('button', { name: 'Mit Passkey anmelden' }).waitFor()
}

async function signIn(page) {
  await page.getByRole('button', { name: 'Mit Passkey anmelden' }).click()
  await page.waitForURL(base.href)
}

async function sessionCookie(page) {
  const cookie = (await page.context().cookies(base.href)).find(({ name }) => name === cookieName)
  assert.ok(cookie?.value, 'LexNav hat keinen Sitzungscookie gesetzt.')
  return cookie.value
}

async function expectSessionStatus(page, token, status) {
  const response = await page.request.get(new URL('/account/export', base).href, {
    headers: { cookie: `${cookieName}=${token}` }
  })
  assert.equal(response.status(), status)
}

async function deleteAccount(page) {
  await confirmAccount(page)
  await page.getByRole('checkbox', { name: /gespeicherten Daten endgültig löschen/ }).check()
  await page.getByRole('button', { name: 'Konto löschen', exact: true }).click()
  await page.waitForURL(base.href)
  await openLogin(page)
}

async function openParagraph(page, phone) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(base.href)
  const start = button('Weiter zur Suche')
  await start.waitFor()
  const startedAt = performance.now()
  const remaining = () => ({ timeout: Math.max(1, searchLimitMs - (performance.now() - startedAt)) })
  const act = (locator) => phone ? locator.tap(remaining()) : locator.click(remaining())
  await act(start)
  const search = phone
    ? page.getByRole('textbox', { name: 'Schnellsuche' })
    : page.getByRole('combobox', { name: 'Suchbegriff' })
  await search.fill(query, remaining())
  await act(phone ? button('Suchen') : page.getByRole('option', { name: 'Suchen: ' + query }))
  const paragraph = page.locator('.reader-scroll [data-doc][data-block]').filter({ hasText: paragraphText }).first()
  await paragraph.waitFor(remaining())
  await page.getByRole('dialog').waitFor({ ...remaining(), state: 'hidden' })
  const elapsed = performance.now() - startedAt
  const { width, height } = page.viewportSize()
  const label = `${phone ? 'Mobil' : 'Desktop'} ${width}×${height}`
  assert.ok(elapsed <= searchLimitMs, `${label}: Suche dauerte ${Math.round(elapsed)} ms (Grenze ${searchLimitMs} ms).`)
  console.log('OK %s · § 533 ABGB in %d ms geöffnet · Grenze %d ms', label, Math.round(elapsed), searchLimitMs)
  return paragraph
}

async function readHighlight(paragraph) {
  const highlight = paragraph.locator('[data-hl]').first()
  await highlight.waitFor()
  return { id: await highlight.getAttribute('data-hl'), text: await highlight.textContent() }
}

async function screenshot(page, label) {
  if (!screenshots) return
  const { width, height } = page.viewportSize()
  await page.screenshot({
    path: resolve(screenshots, `lexnav-gate-2w-${label}-${width}x${height}.png`),
    animations: 'disabled',
    scale: 'css'
  })
}

function verifyExport(data) {
  execFileSync('uv', ['run', '--locked', '--extra', 'web', 'python', '-c', `
import json
import sys
from contextlib import closing

from ris_core import userdata
from ris_core.store import Store

data = json.load(sys.stdin)
assert data["format"] == userdata.FORMAT and data["version"] == userdata.VERSION
store = Store(":memory:")
with closing(store.db):
    assert userdata.import_(store, data)["highlights"] == 1
    highlights = userdata.export(store)["highlights"]
    assert highlights == data["highlights"]
    assert sys.argv[1] in highlights[0]["text"], "Die Markierung aus dem Reader fehlt im Export"
`, paragraphText], { cwd: new URL('../../../', import.meta.url), input: data })
}
