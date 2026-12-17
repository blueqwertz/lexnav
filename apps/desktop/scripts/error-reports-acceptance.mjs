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
import { enroll, virtualAuthenticator } from './preview-acceptance.mjs'

const data = await mkdtemp(join(tmpdir(), 'lexnav-error-reports-'))
const output = process.env.LEXNAV_TEST_SCREENSHOTS
const preferencePath = '/account/error-reports'
const eventsPath = preferencePath + '/events'
const dashboardPath = '/ops/error-reports'
const privateText = 'Test-Suchbegriff und Dokumentinhalt https://private.example.invalid/test'
const profiles = [
  { name: 'mobil', device: 'iPhone 13', width: 390, height: 844 },
  { name: 'desktop', device: 'Desktop Chrome', width: 1440, height: 900 }
]
let server
let browser

try {
  const origin = await startFixture()
  browser = await chromium.launch()
  console.log('Headless Chromium %s · %s', browser.version(), origin)
  assert.equal((await fetch(origin + dashboardPath)).status, 401)
  const password = (await readFile(join(data, 'error-reports-password'), 'utf8')).trim()
  const ops = await browser.newPage({
    httpCredentials: { username: 'lexnav', password, origin },
    serviceWorkers: 'block'
  })
  if (output) await mkdir(output, { recursive: true })

  for (const [index, profile] of profiles.entries()) {
    const context = await browser.newContext({
      ...devices[profile.device],
      viewport: { width: profile.width, height: profile.height },
      colorScheme: 'light',
      serviceWorkers: 'block'
    })
    try {
      await checkProfile(await context.newPage(), ops, origin, profile, index)
    } finally {
      await context.close()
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
    await rm(data, { recursive: true, force: true })
  }
}

async function startFixture() {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  server = spawn('uv', ['run', '--locked', '--extra', 'web', 'python', 'tests/browser_error_reports_server.py', data],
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

async function checkProfile(page, ops, origin, profile, baseline) {
  const invite = new URL(await readFile(join(data, profile.name + '.invite'), 'utf8'))
  const banner = page.getByRole('region', { name: 'Freiwillige Fehlerberichte' })
  const requests = []
  page.setDefaultTimeout(12000)
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === eventsPath) requests.push(request.postData())
  })

  async function failures(beforeSubmit) {
    const happened = page.waitForEvent('pageerror', { predicate: (error) => error.message === privateText })
    await page.evaluate((text) => {
      window.setTimeout(() => { throw new Error(text) }, 0)
    }, privateText)
    await happened
    if (beforeSubmit) await beforeSubmit
    const response = await page.request.get(origin + '/synthetic-error', { params: { private: privateText } })
    assert.equal(response.status(), 500)
  }

  async function checkCounts(count) {
    assert.equal((await ops.goto(origin + dashboardPath)).status(), 200)
    const text = await ops.locator('main').innerText()
    assert.ok(!text.includes(privateText) && !text.includes(profile.name + '@example.invalid'))
    for (const event of ['browser_exception', 'server_http_error']) {
      const row = ops.getByRole('row').filter({ has: ops.getByRole('cell', { name: event, exact: true }) })
      if (count === 0) assert.equal(await row.count(), 0)
      else assert.equal(await row.getByRole('cell').last().innerText(), String(count))
    }
  }

  await page.goto(origin)
  await page.getByRole('button', { name: 'Weiter zur Suche' }).click()
  await failures()
  await checkCounts(baseline)
  assert.deepEqual(requests, [])

  await virtualAuthenticator(page)
  await enroll(page, invite)
  await banner.waitFor()
  if (profile.width < 640) {
    // phones open the quick search on start; larger screens show the start page's search field
    await page.getByRole('dialog', { name: 'Schnellsuche' }).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog', { name: 'Schnellsuche' }).waitFor({ state: 'hidden' })
  } else {
    await page.getByRole('search').getByRole('textbox', { name: 'Suche' }).waitFor()
  }
  if (output) {
    await page.screenshot({
      path: resolve(output, `lexnav-fehlerberichte-${profile.width}x${profile.height}.png`),
      animations: 'disabled',
      scale: 'css'
    })
  }
  await banner.getByRole('button', { name: 'Aus lassen' }).click()
  await banner.waitFor({ state: 'hidden' })
  await failures()
  await checkCounts(baseline)
  assert.deepEqual(requests, [])

  const account = await page.context().newPage()
  await account.goto(origin + '/account')
  await account.getByRole('button', { name: 'Fehlerberichte einschalten' }).click()
  await account.getByRole('button', { name: 'Fehlerberichte ausschalten' }).waitFor()
  await page.bringToFront()
  const ready = page.waitForResponse((response) => new URL(response.url()).pathname === preferencePath)
  await page.reload()
  assert.equal((await (await ready).json()).preference, 'on')
  const sent = page.waitForResponse((response) => new URL(response.url()).pathname === eventsPath)
  await failures(sent)
  assert.equal((await sent).status(), 204)
  await checkCounts(baseline + 1)
  assert.deepEqual(requests, ['event=browser_exception'])

  // Keep the first tab loaded with the old setting while another tab revokes.
  await account.getByRole('button', { name: 'Fehlerberichte ausschalten' }).click()
  await account.getByRole('button', { name: 'Fehlerberichte einschalten' }).waitFor()
  await failures()
  await checkCounts(baseline + 1)
  assert.deepEqual(requests, ['event=browser_exception'])
  console.log('OK %s %d×%d · Gast, aus, an, widerrufen · Browserfehler, HTTP-Fehler und feste Berichtsfelder',
    profile.name, profile.width, profile.height)
}
