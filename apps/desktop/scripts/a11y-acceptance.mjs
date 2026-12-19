import AxeBuilder from '@axe-core/playwright'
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

// Zugänglichkeit (axe-core), Tastaturbedienung und Ladezeit der Hauptansichten.
// Kritische und schwere Verstöße (impact critical/serious) beenden den Lauf mit Fehler;
// mäßige und leichte werden gelistet. Die Ladegrenzen sind bewusst großzügig (CI-Rechner).
const profiles = [
  { name: 'mobil', device: 'iPhone 13', width: 390, height: 844, mobile: true },
  { name: 'desktop', device: 'Desktop Chrome', width: 1440, height: 900, mobile: false }
]
const schemes = ['light', 'dark']
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']
const limits = { loadMs: 4000, domContentLoadedMs: 4000, transferKb: 400, lcpMs: 4000, cls: 0.1 }
const output = process.env.LEXNAV_TEST_SCREENSHOTS
const data = await mkdtemp(join(tmpdir(), 'lexnav-a11y-'))
const findings = []
let server
let browser

try {
  const origin = await startFixture()
  if (output) await mkdir(output, { recursive: true })
  browser = await chromium.launch()
  console.log('Headless Chromium %s · %s', browser.version(), origin)
  for (const profile of profiles) await checkProfile(origin, profile)
  const advisory = findings.filter((f) => !['critical', 'serious'].includes(f.impact))
  const blocking = findings.filter((f) => ['critical', 'serious'].includes(f.impact))
  for (const f of advisory) console.log('HINWEIS %s', describe(f))
  for (const f of blocking) console.error('MANGEL %s', describe(f))
  assert.equal(blocking.length, 0, `${blocking.length} kritische oder schwere axe-Verstöße.`)
  console.log('OK Keine kritischen oder schweren axe-Verstöße · %d Hinweise', advisory.length)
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

function describe(f) {
  return `${f.view} · ${f.impact} · ${f.rule}: ${f.help} (${f.nodes} Knoten, z. B. ${f.target})`
}

async function startFixture() {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  server = spawn('uv', ['run', '--locked', '--extra', 'web', 'python', 'tests/browser_a11y_server.py', data],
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

async function scan(page, view, profile, scheme) {
  const label = `${view} (${profile.name}, ${scheme})`
  // Einblend- und Zoom-Animationen verfälschen Kontrast und Zielgröße; erst nach ihrem Ende messen.
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
    .map((animation) => animation.finished.catch(() => undefined))))
  const { violations } = await new AxeBuilder({ page }).withTags(tags)
    // Sonner-Hinweise blenden sich zeitgesteuert ein und aus; ihre Kontraste hängen vom Animationsstand ab.
    .exclude('[data-sonner-toaster]').analyze()
  for (const v of violations) {
    findings.push({
      view: label, rule: v.id, impact: v.impact ?? 'minor', help: v.help,
      nodes: v.nodes.length, target: String(v.nodes[0].target)
    })
    if (process.env.LEXNAV_TEST_VERBOSE && ['critical', 'serious'].includes(v.impact)) {
      for (const node of v.nodes.slice(0, 4)) {
        console.log('  %s [%s] %s\n    %s', label, v.id, node.html.slice(0, 200), node.any[0]?.message ?? node.failureSummary)
      }
    }
  }
  const serious = violations.filter((v) => ['critical', 'serious'].includes(v.impact)).length
  console.log('axe %s · %d Verstöße, davon %d kritisch/schwer', label, violations.length, serious)
  if (output && scheme === 'light') {
    await page.screenshot({
      path: resolve(output, `lexnav-a11y-${view}-${profile.width}x${profile.height}.png`),
      animations: 'disabled', scale: 'css'
    })
  }
}

async function checkProfile(origin, profile) {
  const { name, mobile } = profile
  for (const scheme of schemes) {
    const invite = new URL(await readFile(join(data, `${name}-${scheme}.invite`), 'utf8'))
    const context = await browser.newContext({
      ...devices[profile.device],
      viewport: { width: profile.width, height: profile.height },
      colorScheme: scheme,
      serviceWorkers: 'block'
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    try {
      await measure(page, origin, profile, scheme)
      await views(page, origin, invite, profile, scheme)
    } finally {
      await context.close()
    }
  }
  void mobile
}

// Core Web Vitals der Startseite im Headless-Chromium: Ladezeit, Übertragungsgröße, LCP, CLS.
async function measure(page, origin, profile, scheme) {
  if (scheme !== 'light') return
  await page.addInitScript(() => {
    window.__vitals = { lcp: 0, cls: 0 }
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__vitals.lcp = entry.startTime
    }).observe({ type: 'largest-contentful-paint', buffered: true })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__vitals.cls += entry.value
    }).observe({ type: 'layout-shift', buffered: true })
  })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8
  })
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.mobile ? 4 : 1 })
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  let bytes = 0
  cdp.on('Network.loadingFinished', (event) => { bytes += event.encodedDataLength })
  await page.goto(origin, { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Weiter zur Suche' }).waitFor()
  await delay(500)
  const timing = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0]
    return {
      domContentLoadedMs: nav.domContentLoadedEventEnd, loadMs: nav.loadEventEnd,
      lcpMs: window.__vitals.lcp, cls: window.__vitals.cls
    }
  })
  const result = { ...timing, transferKb: bytes / 1024 }
  console.log('Ladezeit %s (gedrosselt: 1,6 Mbit/s, 150 ms%s) · DCL %d ms · load %d ms · LCP %d ms · CLS %s · %d kB',
    profile.name, profile.mobile ? ', CPU ×4' : '', result.domContentLoadedMs, result.loadMs, result.lcpMs,
    result.cls.toFixed(3), result.transferKb)
  for (const key of Object.keys(limits)) {
    assert.ok(result[key] <= limits[key], `${profile.name}: ${key} = ${result[key]} über Grenze ${limits[key]}`)
  }
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
}

async function views(page, origin, invite, profile, scheme) {
  const { mobile } = profile
  const act = (locator) => mobile ? locator.tap() : locator.click()
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const quick = page.getByRole('dialog', { name: 'Schnellsuche' })
  const input = mobile
    ? quick.getByRole('textbox', { name: 'Schnellsuche' })
    : quick.getByRole('combobox', { name: 'Suchbegriff' })

  // Anmeldung: Startseite und Anmeldeseite ohne Konto
  await page.goto(origin)
  await button('Weiter zur Suche').waitFor()
  await scan(page, 'start', profile, scheme)
  await page.goto(origin + '/account')
  await page.getByRole('button', { name: 'Mit Passkey anmelden' }).waitFor()
  await scan(page, 'anmeldung', profile, scheme)
  await virtualAuthenticator(page)
  await enroll(page, invite)

  // Suche
  await act(button('Weiter zur Suche'))
  await quick.waitFor()
  await scan(page, 'suche', profile, scheme)
  await input.fill('art 6 dsgvo')
  if (mobile) await act(button('Suchen', quick))
  else await input.press('Enter')
  const paragraph = page.locator('.reader-scroll [data-doc][data-block]')
    .filter({ hasText: 'Rechtmäßigkeit der Verarbeitung' }).first()
  await paragraph.waitFor()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })

  // Dokument
  await scan(page, 'dokument', profile, scheme)

  // Markierungen
  if (mobile) {
    await longPress(page, paragraph)
    await act(button('gelb', page.getByRole('dialog', { name: 'Absatz markieren' })))
  } else {
    await paragraph.click({ clickCount: 3 })
    await page.keyboard.press('1')
  }
  await paragraph.locator('[data-hl]').first().waitFor()
  await scan(page, 'dokument-markiert', profile, scheme)
  if (mobile) {
    await act(button('Verlauf'))
    await page.getByRole('dialog', { name: 'Verlauf und Watchlist' }).getByText('Markierungen').first().waitFor()
  } else {
    await page.keyboard.press('m')
    await page.getByRole('dialog', { name: 'Markierungen' }).waitFor()
  }
  await scan(page, 'markierungen', profile, scheme)
  await page.keyboard.press('Escape')

  // Hilfe
  const help = page.getByRole('dialog', { name: 'Hilfe', exact: true })
  if (mobile) {
    await act(button('Mehr'))
    await act(button('Hilfe', page.getByRole('dialog', { name: 'Mehr' })))
  } else {
    await act(button('Hilfe', page.getByRole('contentinfo')))
  }
  await help.waitFor()
  await scan(page, 'hilfe', profile, scheme)
  await page.keyboard.press('Escape')
  await help.waitFor({ state: 'hidden' })

  // Tastaturbedienung: Fokus sichtbar, Dialog fängt Tab ein und gibt den Fokus zurück
  if (scheme === 'light' && !mobile) await keyboard(page, quick, input)
}

async function keyboard(page, quick, input) {
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
  await page.keyboard.press(mac ? 'Meta+k' : 'Control+k')
  await input.waitFor()
  assert.ok(await input.evaluate((el) => el === document.activeElement), 'Die Schnellsuche muss den Fokus erhalten.')
  const seen = new Set()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    const inside = await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))
    assert.ok(inside, 'Der Fokus darf den offenen Dialog nicht verlassen.')
    seen.add(await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)))
    const visible = await page.evaluate(() => {
      const el = document.activeElement
      const style = getComputedStyle(el)
      return style.outlineStyle !== 'none' || style.boxShadow !== 'none' || el.matches('input,textarea')
    })
    assert.ok(visible, 'Das fokussierte Element braucht eine sichtbare Fokusmarkierung.')
  }
  await page.keyboard.press('Escape')
  await quick.waitFor({ state: 'hidden' })
  console.log('OK Tastaturbedienung: Fokus im Dialog gefangen, sichtbare Markierung, %d Stationen, Esc schließt', seen.size)
}
