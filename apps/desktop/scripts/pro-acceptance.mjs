import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { enroll, longPress, virtualAuthenticator } from './preview-acceptance.mjs'

// Free/Pro-Schnitt (LEX-58) im Headless-Chromium gegen den isolierten Server mit Fake-Zahlungsserver:
// Free → freundlicher Hinweis (EU-Recht am Server); Testkauf → Markieren geht; Kündigung nach
// Ablauf plus Kulanz → Free: Hinweis statt Markierung, die vorhandene Markierung bleibt lesbar.
const profiles = [
  { name: 'mobil', device: 'iPhone 13', width: 390, height: 844, mobile: true },
  { name: 'desktop', device: 'Desktop Chrome', width: 1440, height: 900, mobile: false }
]
const output = process.env.LEXNAV_TEST_SCREENSHOTS
const data = await mkdtemp(join(tmpdir(), 'lexnav-pro-'))
let server
let browser

try {
  const origin = await startFixture()
  if (output) await mkdir(output, { recursive: true })
  browser = await chromium.launch()
  console.log('Headless Chromium %s · %s', browser.version(), origin)
  for (const profile of profiles) await run(origin, profile)
  console.log('OK Free-Hinweis, Testkauf → Pro, Kündigung → Free (Markierung bleibt lesbar)')
} finally {
  try {
    await browser?.close()
  } finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit')
      server.kill()
      await stopped
    }
    await rm(data, { recursive: true, force: true })
  }
}

async function startFixture() {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  server = spawn('uv', ['run', '--locked', '--extra', 'web', 'python', 'tests/browser_pro_server.py', data],
    { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
  const lines = createInterface({ input: server.stdout })
  const [origin] = await once(lines, 'line', { signal: AbortSignal.timeout(15000) })
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      if ((await fetch(origin + '/health', { signal: AbortSignal.timeout(1000) })).ok) return origin
    } catch (error) {
      if (server.exitCode !== null) throw error
    }
    await delay(100)
  }
  throw new Error('Der isolierte LexNav-Server wurde nicht bereit.')
}

async function pay(origin, email, type, days) {
  const r = await fetch(origin + '/_fake/payments', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, type, days })
  })
  assert.equal(r.status, 200, `Fake-Zahlung ${type} fehlgeschlagen: ${r.status}`)
}

async function run(origin, profile) {
  const { name, mobile } = profile
  const email = `${name}@example.invalid`
  const invite = new URL(await readFile(join(data, `${name}.invite`), 'utf8'))
  const context = await browser.newContext({
    ...devices[profile.device], viewport: { width: profile.width, height: profile.height },
    colorScheme: 'light', serviceWorkers: 'block'
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const act = (locator) => mobile ? locator.tap() : locator.click()
  const button = (label, scope = page) => scope.getByRole('button', { name: label, exact: true })
  const quick = page.getByRole('dialog', { name: 'Schnellsuche' })
  const input = mobile
    ? quick.getByRole('textbox', { name: 'Schnellsuche' })
    : quick.getByRole('combobox', { name: 'Suchbegriff' })
  const paragraph = () => page.locator('.reader-scroll [data-doc][data-block]')
    .filter({ hasText: 'Rechtmäßigkeit der Verarbeitung' }).first()
  const shot = async (label) => {
    if (!output) return
    await page.screenshot({
      path: resolve(output, `lexnav-pro-${label}-${profile.width}x${profile.height}.png`),
      animations: 'disabled', scale: 'css'
    })
  }
  const tryMark = async () => {
    if (mobile) {
      await longPress(page, paragraph())
      await act(button('gelb', page.getByRole('dialog', { name: 'Absatz markieren' })))
    } else {
      await paragraph().click({ clickCount: 3 })
      await page.keyboard.press('1')
    }
  }
  const hint = page.getByText('Pro-Funktion', { exact: false })

  try {
    await page.goto(origin + '/account')
    await page.getByRole('button', { name: 'Mit Passkey anmelden' }).waitFor()
    await virtualAuthenticator(page)
    await enroll(page, invite)
    await act(button('Weiter zur Suche'))
    await quick.waitFor()
    const search = async () => {
      await input.fill('art 6 dsgvo')
      if (mobile) await act(button('Suchen', quick))
      else await input.press('Enter')
    }

    // Free: EU-Recht ist Pro, der Server verweigert freundlich, die Suche bleibt benutzbar
    await search()
    await page.getByText('Pro-Funktionen', { exact: false }).first().waitFor()
    console.log('OK %s: Free bekommt für EU-Recht den Pro-Hinweis', name)

    // Testkauf → Pro
    await pay(origin, email, 'purchase', 30)
    await page.reload()
    if (!(await quick.isVisible())) await page.keyboard.press('/')
    await quick.waitFor()
    await search()
    await paragraph().waitFor()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await tryMark()
    await paragraph().locator('[data-hl]').first().waitFor()
    console.log('OK %s: Testkauf → Markieren geht', name)

    // Kündigung, Ablauf plus Kulanz überschritten → Free (Rückkehr in den Tab): Hinweis, Markierung bleibt lesbar
    // (Die Uhr des Servers lässt sich nicht stellen: der Fake meldet die abgelaufene Laufzeit direkt.)
    await pay(origin, email, 'cancellation', 30)
    await pay(origin, email, 'purchase', -10)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await delay(500)
    assert.ok(await paragraph().locator('[data-hl]').count() > 0, 'Die Markierung muss in Free lesbar bleiben.')
    await tryMark()
    await hint.first().waitFor().catch(async (e) => {
      if (output) await page.screenshot({ path: resolve(output, `debug-${name}.png`) })
      throw e
    })
    await delay(500)
    await shot('hinweis')
    console.log('OK %s: Kündigung nach Ablauf → Free, Hinweis, Markierung bleibt lesbar', name)
  } finally {
    await context.close()
  }
}
