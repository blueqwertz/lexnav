import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { enroll, longPress, virtualAuthenticator } from './preview-acceptance.mjs'

// Demo-Screenshots für Landingpage und Marketing (Launch-Plan 5.3): Suche, Reader, Fassungsvergleich,
// Markierung und Hilfe, hell und dunkel, Desktop 1440×900 und Handy 390×844. Der Lauf nutzt eine
// isolierte Instanz mit Testantworten (§ 1 MRG mit echten Fassungen aus tests/fixtures) und
// Wegwerfkonten; es kommen keine echten Nutzerdaten ins Bild. Ausgabe: WebP in docs/marketing/assets/screens.
const profiles = [
  { name: 'mobil', device: 'iPhone 13', width: 390, height: 844, mobile: true },
  { name: 'desktop', device: 'Desktop Chrome', width: 1440, height: 900, mobile: false }
]
const schemes = ['light', 'dark']
const root = fileURLToPath(new URL('../../../', import.meta.url))
const output = resolve(process.env.LEXNAV_TEST_SCREENSHOTS ?? join(root, 'docs/marketing/assets/screens'))
const data = await mkdtemp(join(tmpdir(), 'lexnav-screens-'))
let server
let browser

try {
  const origin = await startFixture()
  await mkdir(output, { recursive: true })
  browser = await chromium.launch()
  console.log('Headless Chromium %s · %s → %s', browser.version(), origin, output)
  for (const profile of profiles) for (const scheme of schemes) await capture(origin, profile, scheme)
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
  server = spawn('uv', ['run', '--locked', '--extra', 'web', 'python', 'tests/browser_screens_server.py', data],
    { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
  const lines = createInterface({ input: server.stdout })
  const [origin] = await once(lines, 'line', { signal: AbortSignal.timeout(20000) })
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

// PNG aus Playwright → WebP (Chromium-Encoder, Qualität 0,9); kein zusätzliches Werkzeug nötig.
async function toWebp(page, png) {
  const b64 = await page.evaluate(async (src) => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + src
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    canvas.getContext('2d').drawImage(image, 0, 0)
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/webp', 0.9))
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(text)
  }, png.toString('base64'))
  return Buffer.from(b64, 'base64')
}

async function capture(origin, profile, scheme) {
  const { name, mobile, width, height } = profile
  const invite = new URL(await readFile(join(data, `${name}-${scheme}.invite`), 'utf8'))
  const context = await browser.newContext({
    ...devices[profile.device], viewport: { width, height }, colorScheme: scheme, serviceWorkers: 'block'
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const encoder = await context.newPage()
  const shot = async (view) => {
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => Promise.all(document.getAnimations()
      .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
      .map((a) => a.finished.catch(() => undefined))))
    await page.evaluate(() => document.activeElement?.blur?.())
    const png = await page.screenshot({ animations: 'disabled', scale: 'css' })
    const webp = await toWebp(encoder, png)
    const file = `lexnav-${view}-${name}-${scheme}-${width}x${height}.webp`
    await writeFile(join(output, file), webp)
    console.log('%s · %d kB', file, Math.round(webp.length / 1024))
  }
  const act = (locator) => mobile ? locator.tap() : locator.click()
  const button = (label, scope = page) => scope.getByRole('button', { name: label, exact: true })
  const quick = page.getByRole('dialog', { name: 'Schnellsuche' })
  const input = mobile
    ? quick.getByRole('textbox', { name: 'Schnellsuche' })
    : quick.getByRole('combobox', { name: 'Suchbegriff' })
  try {
    await page.goto(origin + '/account')
    await page.getByRole('button', { name: 'Mit Passkey anmelden' }).waitFor()
    await virtualAuthenticator(page)
    await enroll(page, invite)

    // Suche (Einstieg) und Reader
    await act(button('Weiter zur Suche'))
    await quick.waitFor()
    await input.fill('1 mrg')
    if (mobile) await act(button('Suchen', quick))
    else await input.press('Enter')
    const reader = page.locator('.reader-scroll')
    const paragraph = reader.locator('[data-doc][data-block]').filter({ hasText: 'Dieses Bundesgesetz gilt' }).first()
    await paragraph.waitFor()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await shot('reader')

    // Suche über dem geöffneten Dokument: Eingabe mit Live-Deutung
    if (mobile) await act(page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Suche' }))
    else await page.keyboard.press('/')
    await quick.waitFor()
    await input.pressSequentially('1 mrg', { delay: 30 })
    await delay(600)
    await shot('suche')
    await page.keyboard.press('Escape')
    await quick.waitFor({ state: 'hidden' })

    // Fassungsvergleich: Stammfassung ↔ geltende Fassung
    if (mobile) await page.getByRole('navigation', { name: 'Dokument' }).getByRole('button', { name: 'Fassungen' }).tap()
    else await page.keyboard.press('f')
    const versions = page.getByRole('dialog', { name: /Fassungen · § 1 MRG/ })
    await versions.waitFor()
    const first = versions.getByRole('option').last()
    await first.waitFor()
    if (mobile) await act(first.locator('..').getByRole('button', { name: 'Mit geltender vergleichen' }))
    else {
      for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('c')
    }
    await reader.locator('[data-side="old"][data-block]').first().waitFor().catch(async (e) => {
      await page.screenshot({ path: join(tmpdir(), 'lexnav-screens-debug.png') })
      throw e
    })
    await page.getByRole('dialog').waitFor({ state: 'hidden' }).catch(() => undefined)
    await shot('fassungsvergleich')
    if (mobile) await act(page.getByRole('button', { name: 'Zum Gesetz' }))
    else await page.keyboard.press('Escape')
    await paragraph.waitFor()

    // Markierung
    if (mobile) {
      await longPress(page, paragraph)
      await act(button('gelb', page.getByRole('dialog', { name: 'Absatz markieren' })))
    } else {
      await paragraph.click({ clickCount: 3 })
      await page.keyboard.press('1')
    }
    await paragraph.locator('[data-hl]').first().waitFor()
    await page.getByRole('dialog').waitFor({ state: 'hidden' }).catch(() => undefined)
    await shot('markierung')

    // Hilfe
    const help = page.getByRole('dialog', { name: 'Hilfe', exact: true })
    if (mobile) {
      await act(button('Mehr'))
      await act(button('Hilfe', page.getByRole('dialog', { name: 'Mehr' })))
    } else {
      await act(button('Hilfe', page.getByRole('contentinfo')))
    }
    await help.waitFor()
    await shot('hilfe')
  } finally {
    await context.close()
  }
}
