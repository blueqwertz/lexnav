import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium, devices } from 'playwright'

const base = new URL(process.env.LEXNAV_TEST_URL ?? 'https://preview.example.ts.net:8443')
const output = resolve(process.env.LEXNAV_TEST_SCREENSHOTS ?? 'mobile-acceptance')
const inviteFile = process.env.LEXNAV_TEST_INVITE_FILE
assert.ok(inviteFile, 'LEXNAV_TEST_INVITE_FILE muss auf eine frische Einladung für ein Wegwerfkonto zeigen.')
const invite = URL.parse((await readFile(inviteFile, 'utf8')).trim())
assert.ok(invite?.origin === base.origin && invite.pathname === '/account/passkey/enroll' && invite.hash.startsWith('#invite.'),
  'Die Passkey-Einladung muss für die konfigurierte Vorschau ausgestellt sein.')

const profiles = [
  { name: 'iphone', device: 'iPhone 13', viewport: { width: 390, height: 844 }, phone: true },
  { name: 'android', device: 'Pixel 7', phone: true },
  { name: 'ipad', device: 'iPad Mini', tablet: true },
  { name: 'desktop', device: 'Desktop Chrome', viewport: { width: 1440, height: 900 } }
]
const examples = [
  ['533 abgb', 'Das Erbrecht gründet sich'],
  ['art 6 dsgvo', 'Rechtmäßigkeit der Verarbeitung'],
  ['estr rz 102', /^Rz 102(?:\s|$)/],
  ['4 Ob 8/25t', /4\s*Ob\s*8\/25t/i],
  ['jud zu 879 abgb', null]
]

const health = await fetch(new URL('/health', base))
assert.ok(health.ok, 'Healthcheck fehlgeschlagen')
const healthData = await health.json()
assert.equal(healthData.ok, true)
assert.deepEqual(healthData.sources_down, [])
await mkdir(output, { recursive: true })

const browser = await chromium.launch()
console.log('Headless Chromium %s · %s', browser.version(), base.origin)
const account = await browser.newPage()
account.setDefaultTimeout(15000)
try {
  const cdp = await account.context().newCDPSession(account)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true
    }
  })
  await account.goto(new URL('/account/passkey/enroll', base).href)
  // Keep the one-time link out of Playwright's navigation logs.
  await account.evaluate((hash) => { location.hash = hash }, invite.hash)
  await account.getByRole('checkbox').check()
  await account.getByRole('button', { name: 'Passkey einrichten' }).click()
  await account.waitForURL((url) => url.origin === base.origin && url.pathname === '/')
  const storageState = await account.context().storageState()

  for (const profile of profiles) {
    const schemes = profile.name === 'desktop' ? ['light'] : ['light', 'dark']
    for (const colorScheme of schemes) {
      const page = await browser.newPage({
        ...devices[profile.device],
        ...(profile.viewport && { viewport: profile.viewport }),
        colorScheme,
        storageState: profile.phone ? storageState : undefined
      })
      page.setDefaultTimeout(15000)
      const label = profile.name + '-' + colorScheme
      try {
        await checkProfile(page, profile, colorScheme, label)
        const { width, height } = page.viewportSize()
        console.log('OK %s %d×%d', label, width, height)
      } catch (error) {
        process.exitCode = 1
        console.error('FEHLER %s: %s', label, error.message)
      } finally {
        await page.context().close()
      }
    }
  }
} finally {
  try {
    await account.goto(new URL('/account', base).href)
    const confirmation = account.getByRole('checkbox', { name: /gespeicherten Daten endgültig löschen/ })
    if (await confirmation.isVisible()) {
      await confirmation.check()
      await account.getByRole('button', { name: 'Konto löschen', exact: true }).click()
      await account.goto(new URL('/account', base).href)
      await account.getByRole('button', { name: 'Mit Passkey anmelden' }).waitFor()
      console.log('Wegwerfkonto gelöscht')
    }
  } finally {
    await browser.close()
  }
}

async function checkProfile(page, profile, scheme, label) {
  const act = (locator) => profile.phone || profile.tablet ? locator.tap() : locator.click()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const reader = page.locator('.reader-scroll')
  const blocks = reader.locator('[data-doc][data-block]')
  await page.goto(base.href)
  await act(button('Weiter zur Suche'))
  const search = profile.phone
    ? page.getByRole('textbox', { name: 'Schnellsuche' })
    : page.getByRole('combobox', { name: 'Suchbegriff' })
  await search.waitFor()
  assert.equal(await page.locator('html').evaluate((html) => html.classList.contains('dark')), scheme === 'dark')
  if (profile.phone) {
    assert.equal(await reader.count(), 1)
    assert.ok(await search.evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 16))
    assert.ok((await search.boundingBox()).height >= 44)
  }

  for (const [query, text] of profile.name === 'desktop' ? examples.slice(0, 1) : examples) {
    if (!await search.isVisible()) await act(button(profile.phone ? 'Suche' : 'Quick Search'))
    await search.fill(query)
    await act(profile.phone ? button('Suchen') : page.getByRole('option', { name: 'Suchen: ' + query }))
    if (text === null) {
      const judgment = page.getByRole('dialog', { name: /Judikatur: 879 ABGB/ })
      await act(judgment.getByRole('option', { name: /OGH/ }).first())
      await reader.locator('[data-doc^="JJR"][data-block], [data-doc^="JJT"][data-block]').first().waitFor()
    } else {
      await blocks.filter({ hasText: text }).first().waitFor()
    }
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    console.log('  %s · %s geöffnet', label, query)

    if (query === '533 abgb') {
      await page.evaluate(() => document.fonts.ready)
      const { width, height } = page.viewportSize()
      assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollWidth, visualViewport.scale]), [width, 1])
      await page.screenshot({ path: resolve(output, ['lexnav', label, width + 'x' + height].join('-') + '.png'), animations: 'disabled', scale: 'css' })
      if (profile.phone) {
        await checkPhone(page, reader)
        console.log('  %s · Navigation, Inhaltsverzeichnis, Verweise, Fassungen und langes Drücken geprüft', label)
      }
      if (profile.tablet) {
        await checkTablet(page)
        console.log('  %s · Bibliothek, Inhalt und Verweise ein- und ausgeklappt', label)
      }
    }
  }
}

async function checkPhone(page, reader) {
  const nav = page.getByRole('navigation', { name: 'Hauptnavigation' })
  await nav.waitFor()
  const buttons = nav.getByRole('button')
  assert.deepEqual(await buttons.allTextContents(), ['Suche', 'Verlauf', 'Projekte', 'Mehr'])
  assert.ok(await buttons.evaluateAll((nodes) => nodes.every((el) => el.offsetHeight >= 44 && el.offsetWidth >= 44)))
  const docNav = page.getByRole('navigation', { name: 'Dokument' })
  const dialog = (name) => page.getByRole('dialog', { name })
  const paragraph = reader.locator('[data-doc][data-block]').filter({ hasText: 'Das Erbrecht gründet sich' }).first()
  await longPress(page, paragraph)
  const marks = dialog('Absatz markieren')
  await marks.getByRole('button', { name: 'gelb', exact: true }).tap()
  const highlight = paragraph.locator('[data-hl]').first()
  await highlight.waitFor()
  await marks.waitFor({ state: 'hidden' })
  await longPress(page, paragraph)
  await marks.getByRole('button', { name: 'Markierung entfernen' }).tap()
  await highlight.waitFor({ state: 'detached' })
  await marks.waitFor({ state: 'hidden' })

  await docNav.getByRole('button', { name: 'Verweise' }).tap()
  const references = dialog(/Verweise · § 533 ABGB/)
  await references.getByRole('option', { name: /Judikatur zu § 533 ABGB/ }).waitFor()
  await closeSheet(references)

  await docNav.getByRole('button', { name: 'Fassungen' }).tap()
  const versions = dialog(/Fassungen · § 533 ABGB/)
  const original = versions.getByRole('option', { name: /Stammfassung/ })
  await original.tap()
  await page.getByRole('button', { name: 'Zum Gesetz' }).tap()
  await paragraph.waitFor()
  await docNav.getByRole('button', { name: 'Fassungen' }).tap()
  await original.locator('..').getByRole('button', { name: 'Mit geltender vergleichen' }).tap()
  const older = reader.locator('[data-side="old"][data-block]').first()
  await older.waitFor()
  const current = older.locator('..').locator('[data-block]:not([data-side])')
  const oldBox = await older.boundingBox()
  const currentBox = await current.boundingBox()
  assert.ok(currentBox.y >= oldBox.y + oldBox.height, 'Die Fassungen müssen untereinander stehen.')
  await page.getByRole('button', { name: 'Zum Gesetz' }).tap()

  await docNav.getByRole('button', { name: 'Inhalt' }).tap()
  const contents = dialog('Inhaltsverzeichnis')
  await contents.getByRole('button', { name: /^§ 534\b/ }).tap()
  await contents.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => {
    const reader = document.querySelector('.reader-scroll')
    const viewport = reader.getBoundingClientRect()
    return Array.from(reader.querySelectorAll('[data-block]')).some((el) => {
      const block = el.getBoundingClientRect()
      return /^§ 534\./.test(el.textContent.trim()) && block.bottom > viewport.top && block.top < viewport.bottom
    })
  })

  await nav.getByRole('button', { name: 'Verlauf' }).tap()
  const library = dialog('Verlauf und Watchlist')
  await library.getByRole('button', { name: 'Watchlist öffnen' }).tap()
  await closeSheet(dialog('Watchlist'))
  await nav.getByRole('button', { name: 'Projekte' }).tap()
  await closeSheet(dialog('Projekte'))
  await nav.getByRole('button', { name: 'Mehr' }).tap()
  const more = dialog('Mehr')
  await more.getByRole('link', { name: 'Konto' }).waitFor()
  await closeSheet(more)
}

async function checkTablet(page) {
  const footer = page.locator('footer')
  assert.equal(await footer.getByRole('button', { name: 'Befehle' }).count(), 0)
  for (const [name, id] of [['Bibliothek', 'sidebar'], ['Inhalt', 'toc'], ['Verweise', 'right']]) {
    const toggle = footer.getByRole('button', { name, exact: true })
    assert.ok((await toggle.boundingBox()).height >= 44)
    const panel = page.locator('[data-panel-id="' + id + '"]')
    const expanded = await toggle.getAttribute('aria-pressed') === 'true'
    await panel.waitFor({ state: expanded ? 'visible' : 'hidden' })
    await toggle.tap()
    await panel.waitFor({ state: expanded ? 'hidden' : 'visible' })
    assert.equal(await toggle.getAttribute('aria-pressed'), String(!expanded))
    await toggle.tap()
    await panel.waitFor({ state: expanded ? 'visible' : 'hidden' })
    assert.equal(await toggle.getAttribute('aria-pressed'), String(expanded))
  }
}

async function closeSheet(dialog) {
  await dialog.getByRole('button', { name: 'Schließen', exact: true }).tap()
  await dialog.waitFor({ state: 'hidden' })
}

async function longPress(page, target) {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
    })
    try {
      await page.getByRole('dialog', { name: 'Absatz markieren' }).waitFor()
    } finally {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
  } finally {
    await cdp.detach()
  }
}
