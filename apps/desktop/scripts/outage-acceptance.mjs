import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'

const profiles = [
  { name: 'mobil', device: 'iPhone 13', width: 390, height: 844, mobile: true },
  { name: 'desktop', device: 'Desktop Chrome', width: 1440, height: 900, mobile: false }
]
const preview = process.env.LEXNAV_TEST_URL
const output = process.env.LEXNAV_TEST_SCREENSHOTS
const data = preview ? null : await mkdtemp(join(tmpdir(), 'lexnav-outage-'))
const outageFlag = data && join(data, 'findok-down')
const sourceMessage = 'Findok derzeit nicht erreichbar'
const serverMessage = 'Verbindung zum LexNav-Server unterbrochen.'
let server
let browser

try {
  const origin = preview ? new URL(preview).origin : await startFixture()
  const response = await fetch(new URL('/health', origin), { signal: AbortSignal.timeout(5000) })
  assert.ok(response.ok, 'Healthcheck fehlgeschlagen')
  assert.deepEqual(await response.json().then(({ ok, sources_down }) => [ok, sources_down]), [true, []])
  if (output) await mkdir(output, { recursive: true })

  browser = await chromium.launch()
  console.log('Headless Chromium %s · %s', browser.version(), origin)
  for (const profile of profiles) {
    const page = await browser.newPage({
      ...devices[profile.device],
      viewport: { width: profile.width, height: profile.height },
      colorScheme: 'light',
      serviceWorkers: 'block'
    })
    page.setDefaultTimeout(15000)
    try {
      await checkProfile(page, origin, profile)
    } finally {
      await page.context().close()
    }
  }
} finally {
  try {
    await browser?.close()
  } finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit')
      server.kill()
      await stopped
    }
    if (data) await rm(data, { recursive: true, force: true })
  }
}

async function startFixture() {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  server = spawn('uv', ['run', '--locked', '--extra', 'web', 'python', 'tests/browser_outage_server.py', data],
    { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
  const lines = createInterface({ input: server.stdout })
  const [origin] = await once(lines, 'line', { signal: AbortSignal.timeout(15000) })
  // The bound socket starts accepting requests once uvicorn has initialized the app.
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      if ((await fetch(new URL('/health', origin), { signal: AbortSignal.timeout(1000) })).ok) return origin
    } catch (error) {
      if (server.exitCode !== null) throw error
    }
    await delay(100)
  }
  throw new Error('Der isolierte LexNav-Server wurde nicht bereit.')
}

async function checkProfile(page, origin, profile) {
  let disconnected = false
  let socket
  await page.routeWebSocket('**/rpc', (ws) => {
    if (disconnected) {
      void ws.close()
      return
    }
    ws.connectToServer()
    socket = ws
  })

  const button = (name) => page.getByRole('button', { name, exact: true })
  const activate = (locator) => profile.mobile ? locator.tap() : locator.click()
  const quick = page.getByRole('dialog', { name: 'Schnellsuche' })
  const searchButton = button(profile.mobile ? 'Suche' : 'Quick Search')
  const input = profile.mobile
    ? quick.getByRole('textbox', { name: 'Schnellsuche' })
    : quick.getByRole('combobox', { name: 'Suchbegriff' })
  const sourceStatus = page.locator('[role=status]').filter({ hasText: sourceMessage })
  const serverStatus = page.locator('[role=status]').filter({ hasText: serverMessage })
  const reader = page.locator('.reader-scroll [data-doc][data-block]')
  const article6 = reader.filter({ hasText: 'Rechtmäßigkeit der Verarbeitung' }).first()
  const article5 = reader.filter({ hasText: 'Grundsätze für die Verarbeitung personenbezogener Daten' }).first()

  async function search(text) {
    if (!await quick.isVisible()) await activate(searchButton)
    await input.fill(text)
    await activate(profile.mobile
      ? quick.getByRole('button', { name: 'Suchen', exact: true })
      : quick.getByRole('option', { name: 'Suchen: ' + text }))
  }

  async function screenshot(state) {
    if (!output) return
    await page.locator('[data-sonner-toast]').first().waitFor({ state: 'detached' })
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({
      path: resolve(output, `lexnav-${state}-${profile.width}x${profile.height}.png`),
      animations: 'disabled',
      scale: 'css'
    })
  }

  await page.goto(origin)
  await activate(button('Weiter zur Suche'))
  await input.waitFor()
  if (outageFlag) {
    await writeFile(outageFlag, '')
    await search('findok umsatzsteuer')
    await quick.getByRole('alert').filter({ hasText: sourceMessage }).waitFor()
    await sourceStatus.waitFor()
    assert.deepEqual(await fetch(new URL('/health', origin)).then((r) => r.json()).then((r) => r.sources_down), ['Findok'])
    assert.equal(await serverStatus.count(), 0)
  }
  await search('art 6 dsgvo')
  await article6.waitFor()
  await quick.waitFor({ state: 'hidden' })
  if (outageFlag) {
    await sourceStatus.waitFor()
    await screenshot('findok-ausfall')
  }

  disconnected = true
  assert.ok(socket)
  await socket.close()
  await serverStatus.waitFor()
  await article6.waitFor()
  assert.equal(await page.evaluate(() => navigator.onLine), true)
  assert.equal(await sourceStatus.count(), 0)
  await screenshot('server-getrennt')
  if (profile.mobile) {
    await activate(searchButton)
    await page.locator('[data-sonner-toast]').getByText(serverMessage, { exact: true }).waitFor()
  } else {
    await search('art 5 dsgvo')
    await quick.getByRole('alert').getByText(serverMessage, { exact: true }).waitFor()
  }

  disconnected = false
  await serverStatus.waitFor({ state: 'hidden' })
  await search('art 5 dsgvo')
  await article5.waitFor()
  await quick.waitFor({ state: 'hidden' })
  if (outageFlag) {
    await sourceStatus.waitFor()
    await rm(outageFlag)
    await search('findok umsatzsteuer')
    await page.getByRole('option', { name: /Findok-Testtreffer/ }).waitFor()
    await sourceStatus.waitFor({ state: 'hidden' })
    await page.locator('[data-sonner-toast]').getByText('Findok wieder erreichbar', { exact: true }).waitFor()
    assert.deepEqual(await fetch(new URL('/health', origin)).then((r) => r.json()).then((r) => r.sources_down), [])
  }
  const sourceResult = outageFlag ? 'Findok-Ausfall, EUR-Lex und Findok-Erholung' : 'Live-EUR-Lex'
  console.log('OK %s %d×%d · %s, Trennung und Wiederverbindung', profile.name, profile.width, profile.height, sourceResult)
}
