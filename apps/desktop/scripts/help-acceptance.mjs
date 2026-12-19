import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'

const profiles = [
  { device: 'iPhone 13', width: 390, height: 844, mobile: true },
  { device: 'Desktop Chrome', width: 1440, height: 900, mobile: false }
]
const preview = process.env.LEXNAV_TEST_URL
const output = process.env.LEXNAV_TEST_SCREENSHOTS
const data = preview ? null : await mkdtemp(join(tmpdir(), 'lexnav-help-'))
let server
let browser

try {
  const origin = preview ? new URL(preview).origin : await startFixture()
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
    if (!profile.mobile) {
      await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }))
    }
    page.setDefaultTimeout(15000)
    try {
      await checkHelp(page, origin, profile)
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
  const cwd = fileURLToPath(new URL('../../../', import.meta.url))
  server = spawn('uv', ['run', '--locked', '--extra', 'web', 'python', 'tests/browser_outage_server.py', data],
    { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
  const lines = createInterface({ input: server.stdout })
  const [origin] = await once(lines, 'line', { signal: AbortSignal.timeout(15000) })
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(new URL('/health', origin), { signal: AbortSignal.timeout(1000) }).catch(() => null)
    if (response?.ok) return origin
    await delay(100)
  }
  throw new Error('Der isolierte LexNav-Server wurde nicht bereit.')
}

async function checkHelp(page, origin, { width, height, mobile }) {
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: typeof name === 'string' })
  const activate = (locator) => mobile ? locator.tap() : locator.click()
  const help = page.getByRole('dialog', { name: 'Hilfe', exact: true })
  const quick = page.getByRole('dialog', { name: 'Schnellsuche' })
  const input = mobile
    ? quick.getByRole('textbox', { name: 'Schnellsuche' })
    : quick.getByRole('combobox', { name: 'Suchbegriff' })
  const example = (query) => button(new RegExp('^' + query), help)
  async function openHelp() {
    if (mobile) {
      await activate(button('Mehr'))
      await activate(button('Hilfe', page.getByRole('dialog', { name: 'Mehr' })))
    } else {
      await activate(button('Hilfe', page.getByRole('contentinfo')))
    }
    await help.waitFor()
  }

  await page.goto(origin)
  await activate(button('Weiter zur Suche'))
  await input.waitFor()
  await activate(button('Schließen', quick))
  await openHelp()

  await help.getByRole('heading', { name: 'Hilfe', exact: true }).waitFor()
  for (const title of ['Suchbeispiele', 'Anleitungen (Entwurf)', 'Häufige Fragen', 'Tastenkürzel im Browser']) {
    await help.getByRole('region', { name: title }).waitFor()
  }
  const faq = help.getByRole('region', { name: 'Häufige Fragen' })
  assert.equal(await faq.locator('dt').count(), 2)
  const keys = help.getByRole('region', { name: 'Tastenkürzel im Browser' }).locator('kbd')
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
  const modifier = mac ? 'Meta' : 'Control'
  assert.deepEqual(await keys.allTextContents(), mac ? ['⌘K', '⌘F', 'Enter', 'Esc', 'F2'] : ['Strg+K', 'Strg+F', 'Enter', 'Esc', 'F2'])
  for (const key of await keys.all()) await key.waitFor()
  await page.evaluate(() => document.fonts.ready)
  assert.ok(await faq.evaluate((region) => {
    const bounds = region.getBoundingClientRect()
    return bounds.left >= 0 && bounds.right <= window.innerWidth &&
      Array.from(region.querySelectorAll('dd')).every((answer) =>
        answer.scrollWidth <= answer.clientWidth && parseFloat(getComputedStyle(answer).fontSize) >= 14)
  }), 'Die FAQ muss auf beiden Größen ohne horizontalen Überlauf lesbar sein.')
  if (output) {
    await page.screenshot({
      path: resolve(output, `lexnav-hilfe-${width}x${height}.png`), animations: 'disabled', scale: 'css'
    })
  }

  const articles = [
    ['Fassungen eines Paragraphen vergleichen', '879 abgb'],
    ['Randzahl in den EStR finden', 'estr rz 102'],
    ['Judikatur zu einer Norm finden', 'jud zu 879 abgb'],
    ['Was hat sich im Gesetz geändert? (BGBl → Regierungsvorlage)', '1295 abgb'],
    ['DSGVO-Artikel samt EuGH-Rechtsprechung', 'art 6 dsgvo']
  ]
  const list = help.getByRole('region', { name: 'Anleitungen (Entwurf)' })
  assert.equal(await list.getByRole('button').count(), articles.length)
  const article = page.getByRole('dialog', { name: 'Anleitung (Entwurf)' })
  for (const [index, [title, query]] of articles.entries()) {
    await activate(button(new RegExp('^' + title.replace(/[()?]/g, '\\$&')), list))
    await article.getByRole('heading', { name: title, exact: true }).waitFor()
    assert.ok(await article.getByRole('listitem').count() >= 3)
    await article.getByRole('region', { name: 'Beispiel-Eingabe' }).waitFor()
    if (output && index === 0) {
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({
        path: resolve(output, `lexnav-hilfeartikel-${width}x${height}.png`), animations: 'disabled', scale: 'css'
      })
    }
    assert.ok(await article.evaluate((el) => el.scrollWidth <= el.clientWidth), 'Artikel ohne horizontalen Überlauf')
    await activate(button(new RegExp('^' + query), article))
    await input.waitFor()
    assert.equal(await input.inputValue(), query)
    await activate(button('Schließen', quick))
    await quick.waitFor({ state: 'hidden' })
    await openHelp()
  }
  await activate(button(/^Fassungen eines/, list))
  await activate(button(/Zur Hilfe/, article))
  await help.waitFor()

  await page.keyboard.press('Escape')
  await help.waitFor({ state: 'hidden' })
  await page.keyboard.press(`${modifier}+k`)
  await input.waitFor()
  await page.keyboard.press('Escape')
  await quick.waitFor({ state: 'hidden' })
  await page.keyboard.press('F2')
  const commands = page.getByRole('dialog', { name: 'Befehle' })
  await commands.waitFor()
  await page.keyboard.press('Escape')
  await commands.waitFor({ state: 'hidden' })

  await openHelp()
  await activate(button('Zur Suche', help))
  await input.waitFor()
  assert.equal(await input.inputValue(), '')
  await help.waitFor({ state: 'hidden' })
  await activate(button('Schließen', quick))

  await openHelp()
  const dsgvo = example('art 6 dsgvo')
  if (mobile) await activate(dsgvo)
  else {
    await dsgvo.focus()
    await page.keyboard.press('Tab')
    assert.ok(await example('findok liebhaberei').evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Enter')
  }
  await input.waitFor()
  assert.equal(await input.inputValue(), 'art 6 dsgvo')
  if (mobile) await activate(button('Suchen', quick))
  else await input.press('Enter')
  await page.locator('.reader-scroll [data-doc][data-block]')
    .filter({ hasText: 'Rechtmäßigkeit der Verarbeitung' }).first().waitFor()

  const reader = page.locator('.reader-scroll').first()
  await reader.focus()
  const readerBounds = await reader.boundingBox()
  const find = page.getByRole('search', { name: /Im (Dokument|Gesetz) suchen/ })
  if (mac) {
    await page.keyboard.press('Control+f')
    await page.keyboard.press('Control+k')
    assert.equal(await find.count(), 0)
    assert.equal(await quick.count(), 0)
  }
  await page.keyboard.press(`${modifier}+f`)
  const findInput = find.getByRole('textbox')
  await findInput.waitFor()
  assert.deepEqual(await reader.boundingBox(), readerBounds, 'Die Suchleiste darf den Lesebereich nicht verschieben.')
  assert.ok(await findInput.evaluate((el) => el === document.activeElement))
  await findInput.fill('Verarbeitung')
  await findInput.press('Enter')
  const count = find.getByRole('status').first()
  await count.filter({ hasText: /^Treffer \d+\/\d+$/ }).waitFor()
  const next = find.getByRole('button', { name: 'Nächster Treffer' })
  const before = await count.textContent()
  await findInput.press('ArrowDown')
  assert.notEqual(await count.textContent(), before)
  await findInput.press('ArrowUp')
  assert.equal(await count.textContent(), before)
  await findInput.press('Enter')
  assert.notEqual(await count.textContent(), before)
  await findInput.press('Shift+Enter')
  assert.equal(await count.textContent(), before)
  await findInput.press('Tab')
  assert.ok(await find.getByRole('button', { name: 'Voriger Treffer' }).evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Tab')
  assert.ok(await next.evaluate((el) => el === document.activeElement))
  if (output) {
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Shift+Tab')
    await page.screenshot({
      path: resolve(output, `lexnav-dokumentsuche-${width}x${height}.png`), animations: 'disabled', scale: 'css'
    })
  }
  await page.keyboard.press('Escape')
  await find.waitFor({ state: 'hidden' })
  assert.ok(await reader.evaluate((el) => el === document.activeElement))
  await page.keyboard.press(`${modifier}+f`)
  await findInput.waitFor()
  await page.keyboard.type('np')
  assert.equal(await findInput.inputValue(), 'np')
  await findInput.press('Escape')
  if (!mobile) {
    await page.keyboard.press('Control+Shift+t')
    await input.waitFor()
    await input.press('Escape')
    const tabs = page.getByRole('tablist', { name: 'Dokument-Tabs' })
    const selected = tabs.getByRole('tab', { selected: true })
    await selected.focus()
    const previous = await selected.getAttribute('id')
    await page.keyboard.press('ArrowLeft')
    assert.notEqual(await selected.getAttribute('id'), previous)
    assert.ok(await selected.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('ArrowRight')
    assert.equal(await selected.getAttribute('id'), previous)
    assert.ok(await selected.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Delete')
    await tabs.waitFor({ state: 'hidden' })
  }


  await openHelp()
  await activate(example('findok liebhaberei'))
  await input.waitFor()
  assert.equal(await input.inputValue(), 'findok liebhaberei')
  if (mobile) await activate(button('Suchen', quick))
  else await input.press('Enter')
  await page.getByRole('dialog', { name: /Findok.*Treffer/i }).waitFor()
  console.log('OK %d×%d · Hilfe, FAQ, Tastenkürzel, Rückkehr zur Suche, DSGVO-Artikel und Findok-Treffer', width, height)
}
