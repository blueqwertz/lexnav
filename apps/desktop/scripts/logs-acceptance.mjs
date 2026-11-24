import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { enroll, virtualAuthenticator } from './preview-acceptance.mjs'

// Distinct synthetic values. None of them may appear in any service log line.
const secrets = {
  search: 'lex37-suchbegriff-dsgvo',
  email: 'lexnav-logs-lex37@example.invalid',
  http: 'lex37-http-fehler-inhalt',
  rpc: 'lex37-rpc-fehler',
  source: 'Quellenfehler lex37',
  docText: 'Rechtmäßigkeit der Verarbeitung'
}
const data = await mkdtemp(join(tmpdir(), 'lexnav-logs-'))
let server
let browser
let logs = ''

try {
  const origin = await startFixture()
  browser = await chromium.launch()
  const invite = new URL(await readFile(join(data, 'konto.invite'), 'utf8'))
  const token = invite.hash.slice(1)
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage()
  page.setDefaultTimeout(15000)
  await page.goto(origin)
  await virtualAuthenticator(page)
  await enroll(page, invite)

  const rpc = (op, payload) => page.evaluate(([url, o, d]) => new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.onerror = () => reject(new Error('WebSocket'))
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, op: o, data: d }))
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (message.id === 1 && ('result' in message || 'error' in message)) { ws.close(); resolve(message) }
    }
  }), [origin.replace('http', 'ws') + '/rpc', op, payload])

  // 1. Normal flow: search for a synthetic term and open a document.
  const found = await rpc('search', { text: 'art 6 dsgvo', ai: false })
  assert.ok(found.result, 'Suche fehlgeschlagen: ' + found.error_type)
  const text = JSON.stringify(found.result)
  const hit = JSON.parse(text).hits?.[0] ?? JSON.parse(text).results?.[0] ?? JSON.parse(text)[0]
  if (hit) await rpc('open_doc', { hit })

  // 2. Controlled errors: HTTP 500, unexpected RPC exception, source outages.
  const http = await page.request.get(origin + '/synthetic-error', { params: { private: secrets.http } })
  assert.equal(http.status(), 500)
  const failure = await rpc('search', { text: secrets.rpc })
  assert.equal(failure.error_type, 'RuntimeError')
  await rpc('search', { text: 'rs ' + secrets.search, ai: false })
  await rpc('search', { text: '§ 533 ABGB', ai: false })
  await rpc('search', { text: 'findok ' + secrets.search, ai: false })
  await (await import('node:fs/promises')).writeFile(join(data, 'findok-down'), '')
  await rpc('search', { text: 'findok ' + secrets.search, ai: false })
  await page.close()
  await delay(500)

  // 3. Inspect: nothing private in the logs, fixed codes and source status still visible.
  const all = logs
  const forbidden = [...Object.values(secrets), token, 'Test-Passkey']
  for (const value of forbidden) assert.ok(!all.includes(value), 'Wert im Betriebslog gefunden: ' + value.slice(0, 12) + '…')
  const credential = all.split('\n').find((line) => /credential|\bassertion\b|set-cookie|authorization/i.test(line))
  assert.equal(credential, undefined, 'Anmeldedaten-Begriff im Betriebslog')
  assert.match(all, /HTTP-Anfrage fehlgeschlagen/)
  assert.match(all, /rpc_error error_type=RuntimeError source=-/)
  assert.match(all, /data\.bka\.gv\.at \(RIS\) nicht erreichbar: ConnectError/)
  assert.match(all, /findok\.bmf\.gv\.at \(Findok\)[^\n]*HTTP 502/)
  console.log('OK %d Logzeilen ohne synthetische Suchbegriffe, Inhalte oder Zugangswerte; feste Fehlercodes und Quellenstatus sichtbar',
    all.split('\n').filter(Boolean).length)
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
  server = spawn('uv', ['run', '--locked', '--extra', 'web', 'python', 'tests/browser_logs_server.py', data],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
  server.stderr.on('data', (chunk) => { logs += chunk })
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
