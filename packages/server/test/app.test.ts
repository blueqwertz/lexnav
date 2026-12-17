// The web server end to end on a random port: owner claim (also two racing claims), login,
// further device, logout everywhere, WebSocket /rpc and the HTTP stream – with a software
// passkey, an in-memory SQLite store and no network.

import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { configFromEnv } from '../src/config.ts'
import { createLexNavServer, requestUrl, type LexNavServer } from '../src/app.ts'
import { SqliteAuthStore } from '../src/store.ts'
import { WEB_OPS } from '../src/web.ts'
import { SoftPasskey } from './authenticator.ts'

const SECRET = 'x'.repeat(40)
let dir = ''
let app: LexNavServer
let base = ''
let origin = ''
let store: SqliteAuthStore
const offline = (async () => {
  throw new TypeError('offline')
}) as typeof fetch

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'lexnav-server-'))
  store = new SqliteAuthStore(join(dir, 'auth.db'))
  await store.init()
  // the origin must be known before listening: pick the port first
  const probe = createLexNavServer({ config: configFromEnv({}), store: null, log: () => {} })
  await new Promise<void>((r) => probe.server.listen(0, '127.0.0.1', () => r()))
  const port = (probe.server.address() as AddressInfo).port
  await probe.close()
  origin = `http://localhost:${port}`
  base = `http://127.0.0.1:${port}`
  const config = configFromEnv({ LEXNAV_ORIGIN: origin, LEXNAV_SESSION_SECRET: SECRET, LEXNAV_DATA_DIR: dir, LEXNAV_INSECURE_COOKIE: '1' })
  app = createLexNavServer({ config, store, fetch: offline, log: () => {} })
  await new Promise<void>((r) => app.server.listen(port, '127.0.0.1', () => r()))
})

afterEach(async () => {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
})

interface Opts {
  challenge: string
  publicKey: { challenge: string; user: { id: string } }
}

async function options(mode: string, cookie = ''): Promise<Opts> {
  return (await (await post('/login/options', { mode }, cookie)).json()) as Opts
}

async function post(path: string, body: unknown, cookie = '', withOrigin = true): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (withOrigin) headers.origin = origin
  if (cookie) headers.cookie = cookie
  return fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual' })
}

function cookieOf(r: Response): string {
  const set = r.headers.get('set-cookie') ?? ''
  expect(set).toMatch(/HttpOnly/)
  expect(set).toMatch(/SameSite=Lax/)
  return set.split(';')[0]
}

async function register(key: SoftPasskey, mode: 'claim' | 'add', cookie = ''): Promise<Response> {
  const { challenge, publicKey } = await options(mode, cookie)
  return post('/login/verify', { challenge, mode, next: '/app/', credential: key.create(publicKey) }, cookie)
}

async function login(key: SoftPasskey): Promise<Response> {
  const { challenge, publicKey } = await options('login')
  return post('/login/verify', { challenge, mode: 'login', next: '/app/', credential: key.get(publicKey) })
}

function socket(cookie: string, headerOrigin = origin): Promise<{ ws: WebSocket; closed: Promise<number> }> {
  const ws = new WebSocket(base.replace('http', 'ws') + '/rpc', { headers: { origin: headerOrigin, ...(cookie ? { cookie } : {}) } })
  const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)))
  return new Promise((resolve, reject) => {
    ws.on('open', () => resolve({ ws, closed }))
    ws.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)))
    ws.on('error', reject)
  })
}

function call(ws: WebSocket, id: string, op: string, data: unknown = {}): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const onMessage = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(raw.toString()) as Record<string, unknown>
      if (msg.id === id && !('event' in msg)) {
        ws.off('message', onMessage)
        resolve(msg)
      }
    }
    ws.on('message', onMessage)
    ws.send(JSON.stringify({ id, op, data }))
  })
}

describe('owner claim and login', () => {
  it('lets exactly one person claim, then only login', async () => {
    expect(await (await fetch(base + '/login')).text()).toContain('data-passkey="claim"')
    const owner = new SoftPasskey('localhost', origin)
    const claimed = await register(owner, 'claim')
    expect(claimed.status).toBe(200)
    expect(await claimed.json()).toEqual({ redirect: '/app/' })
    const cookie = cookieOf(claimed)

    // registration is closed for good
    const again = await post('/login/options', { mode: 'claim' })
    expect(again.status).toBe(409)
    expect(await (await fetch(base + '/login')).text()).toContain('data-passkey="login"')

    const loggedIn = await login(owner)
    expect(loggedIn.status).toBe(200)
    cookieOf(loggedIn)
    expect(await (await fetch(base + '/login', { headers: { cookie } })).text()).toContain('data-passkey="add"')
  })

  it('lets only one of two racing claims win', async () => {
    const a = new SoftPasskey('localhost', origin)
    const b = new SoftPasskey('localhost', origin)
    const oa = await options('claim')
    const ob = await options('claim')
    const [ra, rb] = await Promise.all([
      post('/login/verify', { challenge: oa.challenge, mode: 'claim', credential: a.create(oa.publicKey) }),
      post('/login/verify', { challenge: ob.challenge, mode: 'claim', credential: b.create(ob.publicKey) })
    ])
    expect([ra.status, rb.status].sort()).toEqual([200, 409])
    expect((await store.credentials((await store.owner())!.id)).length).toBe(1)
    const loser = ra.status === 409 ? a : b
    expect((await login(loser)).status).toBe(400)
  })

  it('refuses ceremonies without the right origin, replays and foreign origins', async () => {
    expect((await post('/login/options', { mode: 'claim' }, '', false)).status).toBe(403)
    const key = new SoftPasskey('localhost', origin)
    const { challenge, publicKey } = await options('claim')
    const wrong = await post('/login/verify', { challenge, mode: 'claim', credential: key.create(publicKey, 'https://evil.example') })
    expect(wrong.status).toBe(400)
    // the challenge was used up by the failed attempt
    expect((await post('/login/verify', { challenge, mode: 'claim', credential: key.create(publicKey) })).status).toBe(400)
    expect(await store.owner()).toBeNull()
  })

  it('lets only the logged-in owner add a device', async () => {
    const first = new SoftPasskey('localhost', origin)
    const cookie = cookieOf(await register(first, 'claim'))
    expect((await post('/login/options', { mode: 'add' })).status).toBe(401)
    const second = new SoftPasskey('localhost', origin)
    const added = await register(second, 'add', cookie)
    expect(added.status).toBe(200)
    expect(await added.json()).toEqual({ redirect: '/login?added=1' })
    second.userHandle = first.userHandle
    expect((await login(second)).status).toBe(200)
  })

  it('logs out everywhere by raising the session epoch', async () => {
    const cookie = cookieOf(await register(new SoftPasskey('localhost', origin), 'claim'))
    const out = await fetch(base + '/logout', { method: 'POST', headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'everywhere=1', redirect: 'manual' })
    expect(out.status).toBe(303)
    expect(out.headers.get('set-cookie')).toMatch(/Max-Age=0/)
    expect(await (await fetch(base + '/login', { headers: { cookie } })).text()).toContain('data-passkey="login"')
  })

  it('does not accept a forged session cookie', async () => {
    await register(new SoftPasskey('localhost', origin), 'claim')
    const { closed } = await socket('lexnav_app=abc.def')
    expect(await closed).toBe(4401)
  })
})

describe('rpc', () => {
  it('closes the socket with 4401 without a session and refuses foreign origins', async () => {
    const { closed } = await socket('')
    expect(await closed).toBe(4401)
    await expect(socket('', 'https://evil.example')).rejects.toThrow('HTTP 403')
  })

  it('serves the allow-listed ops and keeps the user data', async () => {
    const cookie = cookieOf(await register(new SoftPasskey('localhost', origin), 'claim'))
    const { ws } = await socket(cookie)
    const hello = await call(ws, '1', 'hello')
    const result = hello.result as Record<string, unknown>
    expect(result.ops).toEqual([...WEB_OPS])
    expect(result.db).toBe('')
    expect(result.account).toBe(true)
    expect((await call(ws, '2', 'remember_law', {})).error_type).toBe('ValueError')
    expect((await call(ws, '3', 'set_setting', { key: 'pos:x', value: 1 })).error).toBe('Einstellung nicht erlaubt')
    expect((await call(ws, '4', 'set_setting', { key: 'theme', value: 'dark' })).result).toBeDefined()
    ws.close()
    // the user file is written back to the store
    const owner = (await store.owner())!
    for (let i = 0; i < 50 && (await store.userFileVersion(owner.id)) === 0; i++) await new Promise((r) => setTimeout(r, 20))
    expect(await store.userFileVersion(owner.id)).toBeGreaterThan(0)

    // a new connection (as on another instance) sees the setting
    const again = await socket(cookie)
    const settings = (await call(again.ws, '5', 'settings', { keys: ['theme'] })).result as Record<string, unknown>
    expect(JSON.stringify(settings)).toContain('dark')
    again.ws.close()
  })

  it('answers POST /rpc as a stream and refuses it without a session', async () => {
    expect((await post('/rpc', { id: 1, op: 'ping' }, '', false)).status).toBe(401)
    const cookie = cookieOf(await register(new SoftPasskey('localhost', origin), 'claim'))
    const r = await post('/rpc', { id: 1, op: 'ping' }, cookie)
    expect(r.headers.get('content-type')).toMatch(/ndjson/)
    const lines = (await r.text()).trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.at(-1)).toMatchObject({ id: 1 })
    expect(lines.at(-1)).toHaveProperty('result')
  })

  it('understands the Vercel rewrite form of a path', async () => {
    expect(requestUrl('/api/lexnav?path=login&rest=style.css&next=/app/').pathname).toBe('/login/style.css')
    expect(requestUrl('/api/lexnav?path=login&next=%2Fapp%2F').searchParams.get('next')).toBe('/app/')
    expect((await fetch(base + '/api/lexnav?path=health')).status).toBe(200)
  })

  it('reports health without a session', async () => {
    const health = await (await fetch(base + '/health')).json()
    expect(health).toMatchObject({ ok: true, protocol: 1, login: true })
  })
})
