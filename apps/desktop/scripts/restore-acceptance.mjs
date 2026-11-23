import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { enroll, virtualAuthenticator } from './preview-acceptance.mjs'

// Restore drill: two synthetic accounts create projects on a fresh instance, the
// backup script archives the data, a second instance with its own data directory
// starts from the restored archive, and both accounts sign in again with their
// passkeys. Nothing here touches the preview's live data.
const root = fileURLToPath(new URL('../../../', import.meta.url))
const output = process.env.LEXNAV_TEST_SCREENSHOTS
const run = Date.now().toString(36)
const accounts = ['a', 'b'].map((id) => ({
  id,
  email: `lexnav-restore-${id}-${run}@example.invalid`,
  projects: [`Restore-${id.toUpperCase()}-${run}-1`, `Restore-${id.toUpperCase()}-${run}-2`]
}))
const work = await mkdtemp(join(tmpdir(), 'lexnav-restore-'))
const servers = []
let browser

try {
  if (output) await mkdir(output, { recursive: true })
  browser = await chromium.launch()
  console.log('Headless Chromium %s', browser.version())

  const live = join(work, 'live')
  const source = await startServer(live, accounts.map((account) => account.email))
  console.log('Quellinstanz %s', source.origin)
  const credentials = []
  for (const account of accounts) {
    const { context, page } = await open(source.origin)
    try {
      const { cdp, authenticatorId } = await virtualAuthenticator(page)
      await enroll(page, new URL(await readFile(join(live, accounts.indexOf(account) + '.invite'), 'utf8')))
      await confirmAccount(page, source.origin, account)
      await page.goto(source.origin)
      await dismissStart(page)
      for (const name of account.projects) await createProject(page, name)
      await expectProjects(page, account, accounts)
      const { credentials: [credential] } = await cdp.send('WebAuthn.getCredentials', { authenticatorId })
      credentials.push(credential)
    } finally {
      await context.close()
    }
  }
  console.log('OK Zwei Testkonten mit je zwei eigenen Projekten angelegt')

  const archive = join(work, 'backup.tar.gz')
  execFileSync('sh', ['-c', 'uv run --locked --extra web python -I scripts/preview-backup.py backup "$1" > "$2"', 'sh', live, archive],
    { cwd: root })
  await stop(source)
  const restored = join(work, 'restored')
  const report = execFileSync('uv', ['run', '--locked', '--extra', 'web', 'python', '-I', 'scripts/preview-backup.py',
    'restore', archive, restored], { cwd: root, encoding: 'utf8' }).trim()
  assert.match(report, /integrity_check: OK \((\d+) databases\)/)
  assert.ok((await readdir(join(restored, 'users'))).length >= accounts.length, 'Nutzerdatenbanken fehlen im Archiv.')
  console.log('OK Sicherung eingespielt · %s', report)

  const target = await startServer(restored, [])
  assert.notEqual(target.origin, source.origin)
  console.log('Wiederhergestellte Instanz %s', target.origin)
  for (const [index, account] of accounts.entries()) {
    const { context, page } = await open(target.origin)
    try {
      const { cdp, authenticatorId } = await virtualAuthenticator(page)
      await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: credentials[index] })
      await page.goto(target.origin + '/account')
      await page.getByRole('button', { name: 'Mit Passkey anmelden' }).click()
      await page.waitForURL(target.origin + '/')
      await confirmAccount(page, target.origin, account)
      await page.goto(target.origin)
      await dismissStart(page)
      await expectProjects(page, account, accounts)
      if (output) await page.screenshot({ path: resolve(output, `lexnav-restore-${account.id}.png`), animations: 'disabled', scale: 'css' })
      console.log('OK %s meldet sich an und sieht genau die eigenen Projekte: %s', account.email, account.projects.join(', '))
    } finally {
      await context.close()
    }
  }
  console.log('OK Wiederherstellung geprüft: keine fehlenden oder fremden Projekte')
} finally {
  await browser?.close()
  for (const server of servers) await stop(server)
  await rm(work, { recursive: true, force: true })
}

async function open(origin) {
  const context = await browser.newContext({ ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  return { context, page }
}

async function startServer(data, emails) {
  await mkdir(data, { recursive: true })
  const child = spawn('uv', ['run', '--locked', '--extra', 'web', 'python', 'tests/browser_restore_server.py', data, ...emails],
    { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
  const server = { child }
  servers.push(server)
  const lines = createInterface({ input: child.stdout })
  ;[server.origin] = await once(lines, 'line', { signal: AbortSignal.timeout(20000) })
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      if ((await fetch(server.origin + '/health', { signal: AbortSignal.timeout(1000) })).ok) return server
    } catch (error) {
      if (child.exitCode !== null) throw error
    }
    await delay(100)
  }
  throw new Error('Der isolierte LexNav-Server wurde nicht bereit.')
}

async function stop({ child }) {
  if (child.exitCode === null && child.signalCode === null) {
    const stopped = once(child, 'exit')
    child.kill()
    await stopped
  }
}

async function confirmAccount(page, origin, account) {
  await page.goto(origin + '/account')
  assert.equal(await page.locator('main > p').first().textContent(), account.email,
    'Das angemeldete Konto entspricht nicht dem erwarteten Testkonto.')
}

async function dismissStart(page) {
  const start = page.getByRole('button', { name: 'Weiter zur Suche' })
  await start.waitFor()
  await start.click()
  await page.getByRole('dialog', { name: 'Schnellsuche' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Schnellsuche' }).waitFor({ state: 'hidden' })
}

async function openMenu(page) {
  await page.locator('[data-slot="sidebar-header"] [data-slot="sidebar-menu-button"]').first().click()
}

async function createProject(page, name) {
  await openMenu(page)
  await page.getByRole('menuitem', { name: /Projekte verwalten/ }).click()
  await page.getByPlaceholder('Neues Projekt: Name + Enter').fill(name)
  await page.getByRole('button', { name: 'Anlegen' }).click()
  await page.locator('[data-slot="sidebar-header"] [data-slot="sidebar-menu-button"]').first()
    .filter({ hasText: name }).waitFor()
}

async function expectProjects(page, account, all) {
  await openMenu(page)
  const menu = page.getByRole('menu')
  await menu.waitFor()
  for (const name of account.projects) {
    await menu.getByRole('menuitem', { name: new RegExp(name) }).waitFor()
  }
  for (const other of all.filter(({ id }) => id !== account.id)) {
    for (const name of other.projects) assert.equal(await menu.getByRole('menuitem', { name: new RegExp(name) }).count(), 0,
      `${account.email} sieht das fremde Projekt ${name}.`)
  }
  const names = (await menu.getByRole('menuitem').allInnerTexts()).filter((text) => text.includes('Restore-'))
  assert.equal(names.length, account.projects.length, `Unerwartete Projektliste: ${names.join(' | ')}`)
  await page.keyboard.press('Escape')
}
