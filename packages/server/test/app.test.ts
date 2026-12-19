// The web server end to end on a random port: registration up to the cap (also racing),
// login, further device, account deletion, logout everywhere, anonymous use with rate limits,
// WebSocket /rpc and the HTTP stream – with a software
// passkey, an in-memory SQLite store and no network.

import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { configFromEnv } from '../src/config.ts'
import { createLexNavServer, requestUrl, type LexNavServer } from '../src/app.ts'
import { DatabaseSync } from 'node:sqlite'
import { RateLimiter } from '../src/ratelimit.ts'
import { readToken } from '../src/session.ts'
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
/** sources that answer at once with nothing: searches finish quickly */
const notFound = (async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch

const BASE_ENV = { LEXNAV_LIMIT_SIGNUP_HOUR: '1000', LEXNAV_LIMIT_SIGNUP_DAY: '1000' }

async function start(env: Record<string, string> = {}, fetchImpl: typeof fetch = offline): Promise<void> {
  // the origin must be known before listening: pick the port first
  const probe = createLexNavServer({ config: configFromEnv({}), store: null, log: () => {} })
  await new Promise<void>((r) => probe.server.listen(0, '127.0.0.1', () => r()))
  const port = (probe.server.address() as AddressInfo).port
  await probe.close()
  origin = `http://localhost:${port}`
  base = `http://127.0.0.1:${port}`
  const config = configFromEnv({ LEXNAV_ORIGIN: origin, LEXNAV_SESSION_SECRET: SECRET, LEXNAV_DATA_DIR: dir, LEXNAV_INSECURE_COOKIE: '1', ...BASE_ENV, ...env })
  app = createLexNavServer({ config, store, fetch: fetchImpl, log: () => {} })
  await new Promise<void>((r) => app.server.listen(port, '127.0.0.1', () => r()))
}

/** a server with other settings on the same store */
async function restart(env: Record<string, string>, fetchImpl?: typeof fetch): Promise<void> {
  await new Promise<void>((r) => app.server.close(() => r()))
  await start(env, fetchImpl)
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'lexnav-server-'))
  store = new SqliteAuthStore(join(dir, 'auth.db'))
  await store.init()
  await start()
})

afterEach(async () => {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
})

interface Opts {
  challenge: string
  publicKey: { challenge: string; user: { id: string } }
}

async function options(mode: string, cookie = '', name?: string): Promise<Opts> {
  return (await (await post('/login/options', { mode, name }, cookie)).json()) as Opts
}

async function post(path: string, body: unknown, cookie = '', withOrigin = true, extra: Record<string, string> = {}): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (withOrigin) headers.origin = origin
  Object.assign(headers, extra)
  if (cookie) headers.cookie = cookie
  return fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual' })
}

function cookieOf(r: Response): string {
  const set = r.headers.get('set-cookie') ?? ''
  expect(set).toMatch(/HttpOnly/)
  expect(set).toMatch(/SameSite=Lax/)
  return set.split(';')[0]
}

let names = 0
async function register(key: SoftPasskey, mode: 'register' | 'add' = 'register', cookie = '', name = `Nutzer ${++names}`): Promise<Response> {
  const { challenge, publicKey } = await options(mode, cookie, name)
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

describe('registration and login', () => {
  it('registers users with unique names, the first one as admin, then logs in', async () => {
    const page = await (await fetch(base + '/login')).text()
    expect(page).toContain('data-passkey="register"')
    expect(page).toContain('data-passkey="login"')
    const anna = new SoftPasskey('localhost', origin)
    const first = await register(anna, 'register', '', 'Anna')
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ redirect: '/app/' })
    const cookie = cookieOf(first)
    expect((await register(new SoftPasskey('localhost', origin), 'register', '', 'Bernd')).status).toBe(200)

    // the name is unique regardless of case and spacing
    const taken = await post('/login/options', { mode: 'register', name: '  anna ' })
    expect(taken.status).toBe(409)
    expect(((await taken.json()) as { error: string }).error).toMatch(/Benutzername ist bereits vergeben/)
    expect((await post('/login/options', { mode: 'register', name: 'x' })).status).toBe(400)
    expect((await post('/login/options', { mode: 'register', name: '<script>' })).status).toBe(400)

    expect(await store.userCount()).toBe(2)
    const account = await (await fetch(base + '/login', { headers: { cookie } })).text()
    expect(account).toContain('Anna')
    expect(account).toContain('(Administration)')
    expect(account).toContain('2 von 100 Konten vergeben.')
    expect(account).toContain('data-passkey="add"')

    const loggedIn = await login(anna)
    expect(loggedIn.status).toBe(200)
    cookieOf(loggedIn)
  })

  it('never lets more than LEXNAV_MAX_USERS accounts in, even when registering in parallel', async () => {
    await restart({ LEXNAV_MAX_USERS: '3' })
    const keys = Array.from({ length: 10 }, () => new SoftPasskey('localhost', origin))
    const opts = await Promise.all(keys.map((_, i) => options('register', '', `Parallel ${i}`)))
    expect(opts.every((o) => typeof o.challenge === 'string')).toBe(true)
    const results = await Promise.all(keys.map((key, i) =>
      post('/login/verify', { challenge: opts[i].challenge, mode: 'register', credential: key.create(opts[i].publicKey) })))
    const statuses = results.map((r) => r.status)
    expect(statuses.filter((s) => s === 200)).toHaveLength(3)
    expect(statuses.filter((s) => s === 409)).toHaveLength(7)
    const refused = results.find((r) => r.status === 409)!
    expect(((await refused.json()) as { error: string }).error).toBe('Die Registrierung ist derzeit geschlossen: Alle Plätze sind vergeben.')
    expect(await store.userCount()).toBe(3)

    // full: the form is gone and new ceremonies are refused early
    expect(await (await fetch(base + '/login')).text()).toContain('Alle Plätze sind vergeben')
    expect((await post('/login/options', { mode: 'register', name: 'Spät' })).status).toBe(409)
  })

  it('enforces the cap atomically in the store', async () => {
    const credential = (i: number) => ({ id: `cred-${i}`, user: `user-${i}-0000000`, publicKey: new Uint8Array([1]), counter: 0, transports: [] })
    const results = await Promise.all(Array.from({ length: 150 }, (_, i) =>
      store.register({ id: `user-${i}-0000000`, name: `Name ${i}` }, credential(i), 100, i)))
    expect(results.filter((r) => r === 'ok')).toHaveLength(100)
    expect(results.filter((r) => r === 'full')).toHaveLength(50)
    expect(await store.userCount()).toBe(100)
    expect((await store.user('user-0-0000000'))?.admin).toBe(true)
    expect((await store.user('user-1-0000000'))?.admin).toBe(false)
  })

  it('migrates the owner of a single-owner store as admin with its passkeys', async () => {
    const path = join(dir, 'old.db')
    const old = new DatabaseSync(path)
    old.exec(`CREATE TABLE owner (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
      CREATE TABLE credentials (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES owner(id) ON DELETE CASCADE, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, created INTEGER NOT NULL, last_used INTEGER);
      CREATE TABLE ceremonies (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, mode TEXT NOT NULL, user_id TEXT, expires INTEGER NOT NULL);
      INSERT INTO owner VALUES (1, 'owner-0001', 2, 1);
      INSERT INTO credentials VALUES ('cred-1', 'owner-0001', x'01', 0, '[]', 1, NULL);`)
    old.close()
    const migrated = new SqliteAuthStore(path)
    await migrated.init()
    await migrated.init()
    expect(await migrated.user('owner-0001')).toEqual({ id: 'owner-0001', name: 'Admin', admin: true, epoch: 2 })
    expect((await migrated.credentials('owner-0001')).map((c) => c.id)).toEqual(['cred-1'])
    const result = await migrated.register({ id: 'user-0000002', name: 'Neu' }, { id: 'cred-2', user: 'user-0000002', publicKey: new Uint8Array([1]), counter: 0, transports: [] }, 100, 2)
    expect(result).toBe('ok')
    expect((await migrated.user('user-0000002'))?.admin).toBe(false)
    await migrated.close()
  })

  it('refuses ceremonies without the right origin, replays and foreign origins', async () => {
    expect((await post('/login/options', { mode: 'register', name: 'Anna' }, '', false)).status).toBe(403)
    const key = new SoftPasskey('localhost', origin)
    const { challenge, publicKey } = await options('register', '', 'Anna')
    const wrong = await post('/login/verify', { challenge, mode: 'register', credential: key.create(publicKey, 'https://evil.example') })
    expect(wrong.status).toBe(400)
    // the challenge was used up by the failed attempt
    expect((await post('/login/verify', { challenge, mode: 'register', credential: key.create(publicKey) })).status).toBe(400)
    expect(await store.userCount()).toBe(0)
  })

  it('limits registration attempts per IP', async () => {
    await restart({ LEXNAV_LIMIT_SIGNUP_HOUR: '2', LEXNAV_IP_HEADER: 'x-real-ip' })
    const ip = { 'x-real-ip': '203.0.113.7' }
    expect((await post('/login/options', { mode: 'register', name: 'Eins' }, '', true, ip)).status).toBe(200)
    expect((await post('/login/options', { mode: 'register', name: 'Zwei' }, '', true, ip)).status).toBe(200)
    const third = await post('/login/options', { mode: 'register', name: 'Drei' }, '', true, ip)
    expect(third.status).toBe(429)
    expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0)
    // another address is not affected, logins are not counted
    expect((await post('/login/options', { mode: 'register', name: 'Vier' }, '', true, { 'x-real-ip': '203.0.113.8' })).status).toBe(200)
    expect((await post('/login/options', { mode: 'login' }, '', true, ip)).status).toBe(200)
  })

  it('lets a logged-in user add a device only to their own account', async () => {
    const first = new SoftPasskey('localhost', origin)
    const cookie = cookieOf(await register(first, 'register', '', 'Anna'))
    const other = cookieOf(await register(new SoftPasskey('localhost', origin), 'register', '', 'Bernd'))
    expect((await post('/login/options', { mode: 'add' })).status).toBe(401)
    const second = new SoftPasskey('localhost', origin)
    const added = await register(second, 'add', cookie)
    expect(added.status).toBe(200)
    expect(await added.json()).toEqual({ redirect: '/login?added=1' })
    second.userHandle = first.userHandle
    expect((await login(second)).status).toBe(200)
    const anna = (await store.credential(Buffer.from(second.id).toString('base64url')))!.user
    expect((await store.credentials(anna)).length).toBe(2)

    // a ceremony started by Anna cannot be finished with Bernd's session
    const { challenge, publicKey } = await options('add', cookie)
    const third = new SoftPasskey('localhost', origin)
    expect((await post('/login/verify', { challenge, mode: 'add', credential: third.create(publicKey) }, other)).status).toBe(401)
    expect((await store.credentials(anna)).length).toBe(2)
  })

  it('logs out everywhere by raising the session epoch', async () => {
    const cookie = cookieOf(await register(new SoftPasskey('localhost', origin)))
    const out = await fetch(base + '/logout', { method: 'POST', headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'everywhere=1', redirect: 'manual' })
    expect(out.status).toBe(303)
    expect(out.headers.get('set-cookie')).toMatch(/Max-Age=0/)
    expect(await (await fetch(base + '/login', { headers: { cookie } })).text()).toContain('data-passkey="login"')
  })

  it('deletes an account with its passkeys and user data', async () => {
    const key = new SoftPasskey('localhost', origin)
    const cookie = cookieOf(await register(key, 'register', '', 'Anna'))
    const { ws } = await socket(cookie)
    await call(ws, '1', 'set_setting', { key: 'theme', value: 'dark' })
    ws.close()
    const id = (await store.credential(Buffer.from(key.id).toString('base64url')))!.user
    for (let i = 0; i < 50 && (await store.userFileVersion(id)) === 0; i++) await new Promise((r) => setTimeout(r, 20))

    const form = (body: string, withOrigin = true) => fetch(base + '/account/delete', {
      method: 'POST', redirect: 'manual', body,
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...(withOrigin ? { origin } : {}) }
    })
    expect((await form('confirm=1', false)).status).toBe(403)
    expect((await form('')).status).toBe(400)
    const deleted = await form('confirm=1')
    expect(deleted.status).toBe(200)
    expect(deleted.headers.get('set-cookie')).toMatch(/Max-Age=0/)
    expect(await store.user(id)).toBeNull()
    expect(await store.credentials(id)).toEqual([])
    expect(await store.userFileVersion(id)).toBe(0)
    expect((await login(key)).status).toBe(400)
    // the name is free again
    expect((await post('/login/options', { mode: 'register', name: 'Anna' })).status).toBe(200)
  })

  it('treats a forged session cookie as anonymous', async () => {
    await register(new SoftPasskey('localhost', origin))
    const { ws } = await socket('lexnav_app=abc.def')
    expect(((await call(ws, '1', 'hello')).result as Record<string, unknown>).account).toBe(false)
    ws.close()
  })
})

describe('anonymous use and rate limits', () => {
  it('serves anonymous sockets without saving user data', async () => {
    const { ws } = await socket('')
    const hello = (await call(ws, '1', 'hello')).result as Record<string, unknown>
    expect(hello.account).toBe(false)
    const refused = await call(ws, '2', 'marks_add', {})
    expect(refused.error_type).toBe('AccountRequired')
    expect(refused.error).toMatch(/^Anmelden zum Speichern/)
    expect((await call(ws, '3', 'remember_law', {})).error_type).toBe('ValueError')
    ws.close()
  })

  it('answers anonymous POST /rpc and returns 429 over the limit, logged-in users get more', async () => {
    await restart({ LEXNAV_LIMIT_ANON_MINUTE: '3', LEXNAV_LIMIT_USER_MINUTE: '5' }, notFound)
    const ping = await post('/rpc', { id: 1, op: 'ping' }, '', false)
    expect(ping.status).toBe(200)
    expect((await ping.text()).trim().split('\n').map((l) => JSON.parse(l)).at(-1)).toHaveProperty('result')
    const search = (cookie = '') => post('/rpc', { id: 2, op: 'search', data: { text: 'ABGB' } }, cookie)
    for (let i = 0; i < 3; i++) expect((await search()).status).toBe(200)
    const limited = await search()
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
    const body = (await limited.json()) as { error: string }
    expect(body).toMatchObject({ id: 2, error_type: 'RateLimited' })
    expect(body.error).toMatch(/melde dich an/)
    // other ops still work, and a logged-in user from the same address has their own budget
    expect((await post('/rpc', { id: 3, op: 'ping' })).status).toBe(200)
    const cookie = cookieOf(await register(new SoftPasskey('localhost', origin)))
    for (let i = 0; i < 5; i++) expect((await search(cookie)).status).toBe(200)
    expect((await search(cookie)).status).toBe(429)

    // over the WebSocket the limit is an error reply
    const { ws } = await socket('')
    const reply = await call(ws, '9', 'search', { text: 'ABGB' })
    expect(reply.error_type).toBe('RateLimited')
    ws.close()
  })

  it('counts per client IP from the platform header, not from spoofable ones', async () => {
    await restart({ LEXNAV_LIMIT_ANON_MINUTE: '1', LEXNAV_IP_HEADER: 'vercel' }, notFound)
    const search = (headers: Record<string, string>) => post('/rpc', { id: 1, op: 'search', data: { text: 'x' } }, '', true, headers)
    expect((await search({ 'x-vercel-forwarded-for': '198.51.100.1', 'x-forwarded-for': '1.1.1.1' })).status).toBe(200)
    expect((await search({ 'x-vercel-forwarded-for': '198.51.100.1', 'x-forwarded-for': '2.2.2.2' })).status).toBe(429)
    expect((await search({ 'x-vercel-forwarded-for': '198.51.100.2' })).status).toBe(200)
    expect((await search({ 'x-real-ip': '198.51.100.3' })).status).toBe(200)
    expect((await search({ 'x-real-ip': '198.51.100.3' })).status).toBe(429)
  })

  it('shares the counters between instances through the store', async () => {
    const a = new RateLimiter(store, SECRET)
    const b = new RateLimiter(store, SECRET)
    const w = [{ ms: 60_000, limit: 2 }]
    expect((await a.hit('s', 'ip', w)).ok).toBe(true)
    expect((await b.hit('s', 'ip', w)).ok).toBe(true)
    expect((await a.hit('s', 'ip', w)).ok).toBe(false)
  })
})

describe('rpc', () => {
  it('keeps a document timestamp on cache hits and reloads through both source caches', async () => {
    const calls: (string | null)[] = []
    await restart({}, (async (_input, init) => {
      calls.push(new Headers(init?.headers).get('cache-control'))
      if (calls.length === 3) return new Response('Keine XML-Antwort')
      return new Response(`<risdok><nutzdaten><absatz>Text ${calls.length}</absatz></nutzdaten></risdok>`)
    }) as typeof fetch)
    const { ws } = await socket('')
    const hit = { doc_id: 'JJT_TEST', kind: 'decision', title: 'Testentscheidung', xml_url: 'https://www.ris.bka.gv.at/test.xml' }
    try {
      await call(ws, 'hello', 'hello', { document_status: true })
      const read = async (id: string, refresh = false) => {
        const reply = await call(ws, id, 'open_doc', { hit, refresh })
        return (reply.result as { doc: { fetched_at: number; blocks: { text: string }[] } }).doc
      }
      const first = await read('first')
      expect(first.fetched_at).toBeGreaterThan(0)
      expect(first.blocks.map((block) => block.text)).toContain('Text 1')
      expect(await read('cached')).toEqual(first)
      const fresh = await read('fresh', true)
      expect(fresh.blocks.map((block) => block.text)).toContain('Text 2')
      expect(fresh.fetched_at).toBeGreaterThan(first.fetched_at)
      expect((await call(ws, 'bad', 'open_doc', { hit, refresh: true })).error_type).toBe('ParseError')
      expect(await read('updated')).toEqual(fresh)
      expect(calls).toEqual([null, 'no-cache', 'no-cache'])
    } finally {
      ws.close()
    }
  })

  it('fetches individual decision summaries through the server and limits repeat calls', async () => {
    const seen: string[] = []
    await restart({}, (async (input) => {
      seen.push(String(input))
      return Response.json({ summary: { sachverhalt: 'Ein Testfall.' } })
    }) as typeof fetch)
    const hit = { doc_id: 'JJT_20250101_OGH0002_0040OB00008_25T0000_000', kind: 'decision', court_app: 'Justiz' }
    const summary = (docId = hit.doc_id) => post('/rpc', { id: 1, op: 'summary', data: { hit: { ...hit, doc_id: docId } } })
    expect(await (await summary('../norm/laws')).text()).toContain('"available":false')
    expect(seen).toEqual([])
    for (let i = 0; i < 5; i++) {
      expect(await (await summary()).text()).toContain('"sections":[{"title":"Sachverhalt","text":"Ein Testfall.","items":null}]')
    }
    expect((await summary()).status).toBe(429)
    expect(seen).toEqual([`https://api.shrinkwrap.legal/api/case-law/shrinkwrap/Justiz/${hit.doc_id}`])
  })

  it('refuses foreign origins', async () => {
    await expect(socket('', 'https://evil.example')).rejects.toThrow('HTTP 403')
  })

  it('serves the allow-listed ops and keeps the user data', async () => {
    const cookie = cookieOf(await register(new SoftPasskey('localhost', origin)))
    const other = cookieOf(await register(new SoftPasskey('localhost', origin)))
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
    const user = readToken(SECRET, cookie.split('=')[1])!.user
    for (let i = 0; i < 50 && (await store.userFileVersion(user)) === 0; i++) await new Promise((r) => setTimeout(r, 20))
    expect(await store.userFileVersion(user)).toBeGreaterThan(0)

    // a new connection (as on another instance) sees the setting
    const again = await socket(cookie)
    const settings = (await call(again.ws, '5', 'settings', { keys: ['theme'] })).result as Record<string, unknown>
    expect(JSON.stringify(settings)).toContain('dark')
    again.ws.close()

    // another user has their own data
    const theirs = await socket(other)
    const otherSettings = (await call(theirs.ws, '6', 'settings', { keys: ['theme'] })).result as Record<string, unknown>
    expect(JSON.stringify(otherSettings)).not.toContain('dark')
    theirs.ws.close()
  })

  it('answers POST /rpc as a stream and refuses foreign origins', async () => {
    expect((await post('/rpc', { id: 1, op: 'ping' }, '', true, { origin: 'https://evil.example' })).status).toBe(403)
    const cookie = cookieOf(await register(new SoftPasskey('localhost', origin)))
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
