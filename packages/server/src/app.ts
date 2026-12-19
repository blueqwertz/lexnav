// The core is imported from its sources (relative path): Vercel compiles them with the function,
// and packages/core has no build step of its own.
// The LexNav web server on the TypeScript core (K.6): WebSocket /rpc and a one-shot HTTP stream
// on POST /rpc with the allow-list WEB_OPS, Origin check, /health, open registration and login
// with passkeys (at most LEXNAV_MAX_USERS accounts), anonymous use with rate limits per IP,
// and – for local runs and self-hosting – the landing page and the web build.
// On Vercel the same server is the default export of api/lexnav.ts; static files come from the
// CDN there. The transport code only moves messages; the domain logic lives in the core.

import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { extname, join, normalize, sep } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { PROTOCOL, SOURCES, VERSION, createCore, createEndpoint, type Dispatch, type ServerMessage } from '../../core/src/index.ts'
import { MIN_SECRET, type Config } from './config.ts'
import { LOGIN_CSS, LOGIN_JS, loginPage, messagePage, type LoginState } from './pages.ts'
import { PasskeyError, finishCeremony, startCeremony, type PasskeyContext } from './passkeys.ts'
import { COOKIE, clearCookie, issueToken, parseCookies, readToken, sessionCookie } from './session.ts'
import { cacheFetch, guardFetch, type ResponseCache } from './sources.ts'
import { DAY, HOUR, MINUTE, RateLimiter } from './ratelimit.ts'
import type { AuthStore, User } from './store.ts'
import { UserFiles } from './userfiles.ts'
import {
  AttemptLimiter, DailyLimiter, FREE_OPS, MSG_DAY_ACCOUNT, MSG_DAY_ANON, MSG_MINUTE_ANON, MSG_MINUTE_USER, MSG_OPS_ANON, READ_OPS, SEARCH_OPS, webDispatch
} from './web.ts'

export const UNAUTHORIZED_CLOSE = 4401
const DEFAULT_NEXT = '/app/'
const MAX_FORM = 64 * 1024
const USER_TTL = 5_000
const SOURCE_HOSTS = new Set(Object.keys(SOURCES))

const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; " +
  "connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json'
}

export interface ServerOptions {
  config: Config
  /** null: login storage not configured – the login stays closed */
  store: AuthStore | null
  fetch?: typeof fetch
  clock?: () => number
  log?: (line: string) => void
}

export interface LexNavServer {
  server: Server
  sources: ResponseCache
  close(): Promise<void>
}

/** Only relative paths below /app; anything else goes to the default. */
export function safeNext(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 2048) return DEFAULT_NEXT
  if (/[\u0000- \u007f\\]/.test(value)) return DEFAULT_NEXT
  if (!(value === '/app' || value.startsWith('/app/') || value.startsWith('/app?') || value.startsWith('/app#'))) return DEFAULT_NEXT
  return value
}

/** The URL the browser asked for. Behind a Vercel rewrite the function may see
 *  /api/lexnav?path=<first segment>&rest=<remainder> instead (vercel.json). */
export function requestUrl(raw: string | undefined): URL {
  const url = new URL(raw ?? '/', 'http://localhost')
  if (url.pathname === '/api/lexnav' || url.pathname === '/api/lexnav/') {
    const first = url.searchParams.get('path') ?? ''
    const rest = url.searchParams.get('rest') ?? ''
    url.searchParams.delete('path')
    url.searchParams.delete('rest')
    url.pathname = '/' + first + (rest ? '/' + rest : '')
  }
  return url
}

export function createLexNavServer(opts: ServerOptions): LexNavServer {
  const { config: cfg, store } = opts
  const clock = opts.clock ?? Date.now
  const log = opts.log ?? ((line: string) => console.log(line))
  const sources = cacheFetch(guardFetch(opts.fetch ?? fetch, { hosts: SOURCE_HOSTS, rate: cfg.rate, sourceOf: (host) => SOURCES[host] ?? host }))
  const coreEnv = { RIS_NAVIGATOR_AI: 'off', RIS_NAVIGATOR_SHRINKWRAP: '1', ...process.env }
  const userFiles = store ? new UserFiles(store, cfg.dataDir, log) : null
  const daily = new DailyLimiter(clock)
  const attempts = new AttemptLimiter(60, 15 * 60_000, clock)
  const limiter = new RateLimiter(store, cfg.sessionSecret, clock, log)
  const conns = { total: 0, ip: new Map<string, number>() }
  /** open sockets and their account (null: anonymous) */
  const sockets = new Map<WebSocket, string | null>()
  const secretOk = cfg.sessionSecret.length >= MIN_SECRET
  if (!secretOk) log('config_warning LEXNAV_SESSION_SECRET missing or shorter than 32 characters; login disabled')
  if (!store) log('config_warning no login store (DATABASE_URL / LEXNAV_AUTH_DB); login disabled')
  const passkeys: PasskeyContext | null = store ? { store, rpId: cfg.rpId, origin: cfg.origin, now: clock, maxUsers: cfg.maxUsers } : null

  const userCache = new Map<string, { at: number; user: User | null }>()
  async function cachedUser(id: string, fresh = false): Promise<User | null> {
    if (!store) return null
    const hit = userCache.get(id)
    if (!fresh && hit && clock() - hit.at < USER_TTL) return hit.user
    const current = await store.user(id)
    if (userCache.size > 1000) userCache.clear()
    userCache.set(id, { at: clock(), user: current })
    return current
  }

  /** The logged-in user of a request, or null. */
  async function sessionUser(req: IncomingMessage, fresh = false): Promise<User | null> {
    if (!store || !secretOk) return null
    const session = readToken(cfg.sessionSecret, parseCookies(req.headers.cookie).get(COOKIE), clock())
    if (!session) return null
    const current = await cachedUser(session.user, fresh)
    return current && current.epoch === session.epoch ? current : null
  }

  function firstIp(value: string | string[] | undefined): string {
    return String(Array.isArray(value) ? value[0] : value ?? '').split(',')[0].trim()
  }

  function clientIp(req: IncomingMessage): string {
    let ip = ''
    if (cfg.ipHeader === 'vercel') {
      // set by Vercel's edge, which overwrites what the client sent
      ip = firstIp(req.headers['x-vercel-forwarded-for']) || firstIp(req.headers['x-real-ip'])
    } else if (cfg.ipHeader) {
      ip = firstIp(req.headers[cfg.ipHeader])
    }
    if (!ip) {
      const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
      ip = cfg.proxyHops > 0 && forwarded.length >= cfg.proxyHops ? forwarded[forwarded.length - cfg.proxyHops] : req.socket.remoteAddress ?? ''
    }
    ip = ip.replace(/^::ffff:/, '')
    // IPv6: one key per /64
    return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip
  }

  function originOk(req: IncomingMessage): boolean {
    const origin = req.headers.origin
    return typeof origin === 'string' && origin.replace(/\/+$/, '') === cfg.origin
  }

  // ------------------------------------------------------------------ HTTP helpers
  function send(res: ServerResponse, status: number, body: string | Buffer, type: string, headers: Record<string, string | string[]> = {}): void {
    res.statusCode = status
    res.setHeader('Content-Type', type)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    if (type.startsWith('text/html')) res.setHeader('Content-Security-Policy', CSP)
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
    res.end(body)
  }

  const json = (res: ServerResponse, status: number, data: unknown, headers: Record<string, string | string[]> = {}) =>
    send(res, status, JSON.stringify(data), 'application/json', { 'Cache-Control': 'no-store', ...headers })

  const redirect = (res: ServerResponse, location: string, headers: Record<string, string | string[]> = {}) => {
    res.statusCode = 303
    res.setHeader('Location', location)
    res.setHeader('Cache-Control', 'no-store')
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
    res.end()
  }

  async function readBody(req: IncomingMessage, limit = MAX_FORM): Promise<string | null> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > limit) return null
      chunks.push(chunk as Buffer)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
    const text = await readBody(req)
    if (text === null) return null
    try {
      const data: unknown = JSON.parse(text)
      return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  function serveFile(req: IncomingMessage, res: ServerResponse, root: string, rel: string, cache: string): boolean {
    const path = normalize(join(root, rel))
    if (path !== root && !path.startsWith(root.endsWith(sep) ? root : root + sep)) return false
    let file = path
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
    if (!existsSync(file) || !statSync(file).isFile()) return false
    const type = MIME[extname(file)] ?? 'application/octet-stream'
    res.statusCode = 200
    res.setHeader('Content-Type', type)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', type.startsWith('text/html') ? 'no-cache' : cache)
    if (type.startsWith('text/html')) res.setHeader('Content-Security-Policy', CSP)
    if (req.method === 'HEAD') {
      res.end()
      return true
    }
    createReadStream(file).pipe(res)
    return true
  }

  // ------------------------------------------------------------------ login
  async function loginState(req: IncomingMessage): Promise<Omit<LoginState, 'next'>> {
    if (!store || !secretOk) return { mode: 'unavailable' }
    const user = await sessionUser(req, true)
    if (user) {
      const passkeys = (await store.credentials(user.id)).length
      const users = user.admin ? await store.userCount() : undefined
      return { mode: 'account', passkeys, name: user.name, admin: user.admin, users, maxUsers: cfg.maxUsers }
    }
    return { mode: 'login', registration: (await store.userCount()) < cfg.maxUsers }
  }

  async function login(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const next = safeNext(url.searchParams.get('next'))
    let state: Omit<LoginState, 'next'>
    try {
      state = await loginState(req)
    } catch {
      log('login_store_error')
      state = { mode: 'unavailable' }
    }
    const notice = url.searchParams.get('added') === '1' ? 'Der neue Passkey ist eingerichtet.' : undefined
    send(res, state.mode === 'unavailable' ? 503 : 200, loginPage({ ...state, next, notice }), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' })
  }

  async function ceremony(req: IncomingMessage, res: ServerResponse, step: 'options' | 'verify'): Promise<void> {
    if (!passkeys || !secretOk) return json(res, 503, { error: 'Die Anmeldung ist auf diesem Server nicht eingerichtet.' })
    if (!originOk(req)) return json(res, 403, { error: 'Anfrage abgelehnt.' })
    if (!attempts.allow(clientIp(req))) return json(res, 429, { error: 'Zu viele Passkey-Anfragen. Bitte versuche es später erneut.' })
    const body = await readJson(req)
    if (!body) return json(res, 400, { error: 'Die Anfrage ist ungültig.' })
    const user = (await sessionUser(req))?.id ?? null
    try {
      if (step === 'options') {
        if (body.mode === 'register') {
          const verdict = await limiter.hit('signup', clientIp(req), [{ ms: HOUR, limit: cfg.limitSignupHour }, { ms: DAY, limit: cfg.limitSignupDay }])
          if (!verdict.ok) {
            return json(res, 429, { error: 'Zu viele Registrierungsversuche von diesem Anschluss. Bitte versuche es später erneut.' }, { 'Retry-After': String(verdict.retryAfter) })
          }
        }
        return json(res, 200, await startCeremony(passkeys, body.mode, user, body.name))
      }
      const verified = await finishCeremony(passkeys, body, user)
      if (verified.mode === 'add') return json(res, 200, { redirect: '/login?added=1' })
      const current = await cachedUser(verified.user, true)
      const token = issueToken(cfg.sessionSecret, verified.user, current?.epoch ?? 0, clock())
      log(`login mode=${verified.mode}`)
      return json(res, 200, { redirect: safeNext(body.next) }, { 'Set-Cookie': sessionCookie(token, cfg.secureCookie) })
    } catch (error) {
      if (error instanceof PasskeyError) return json(res, error.status, { error: error.message })
      log(`passkey_error error_type=${(error as Error).name}`)
      return json(res, 500, { error: 'Interner Fehler bei der Anmeldung.' })
    }
  }

  async function logout(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') return redirect(res, '/login')
    if (!originOk(req)) return send(res, 403, messagePage('Abmelden', 'Anfrage abgelehnt.'), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' })
    const form = new URLSearchParams((await readBody(req, 4096)) ?? '')
    const user = await sessionUser(req)
    if (user && store && form.get('everywhere') === '1') {
      await store.bumpEpoch(user.id)
      userCache.delete(user.id)
      closeSockets(user.id)
    }
    redirect(res, '/', { 'Set-Cookie': clearCookie(cfg.secureCookie) })
  }

  function closeSockets(user: string): void {
    for (const [ws, owner] of sockets) if (owner === user) ws.close(UNAUTHORIZED_CLOSE)
  }

  /** POST /account/delete: remove the logged-in user's account, passkeys and user data. */
  async function deleteAccount(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const page = (status: number, title: string, text: string, headers: Record<string, string> = {}) =>
      send(res, status, messagePage(title, text), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store', ...headers })
    if (req.method !== 'POST') return redirect(res, '/login')
    if (!originOk(req)) return page(403, 'Konto löschen', 'Anfrage abgelehnt.')
    const form = new URLSearchParams((await readBody(req, 4096)) ?? '')
    const user = await sessionUser(req, true)
    if (!user || !store) return redirect(res, '/login')
    if (form.get('confirm') !== '1') return page(400, 'Konto löschen', 'Bitte bestätige das Löschen mit dem Häkchen.')
    closeSockets(user.id)
    await userFiles?.drop(user.id)
    await store.deleteUser(user.id)
    userCache.delete(user.id)
    log('account_deleted')
    page(200, 'Konto gelöscht', 'Dein Konto, deine Passkeys und deine gespeicherten Daten sind gelöscht. LexNav kannst du weiterhin ohne Anmeldung nutzen.', { 'Set-Cookie': clearCookie(cfg.secureCookie) })
  }

  // ------------------------------------------------------------------ RPC
  /** A core connection for one user; `changed` writes the user file back after each op.
   *  Anonymous connections get a throwaway in-memory user database. */
  async function openConnection(user: string | null): Promise<{ dispatch: Dispatch; close(): Promise<void> }> {
    if (user === null) {
      const core = createCore({ fetch: sources.fetch, clock: { now: clock }, env: coreEnv }, { db: ':memory:', shared: join(cfg.dataDir, 'cache.db'), journal: 'DELETE' })
      return { dispatch: webDispatch(core, null), close: async () => core.close?.() }
    }
    if (!userFiles) throw new Error('kein Speicher')
    const file = await userFiles.open(user)
    const core = createCore(
      { fetch: sources.fetch, clock: { now: clock }, env: coreEnv },
      { db: file.path, shared: join(cfg.dataDir, 'cache.db'), journal: 'DELETE' }
    )
    const inner = webDispatch(core, user)
    return {
      dispatch: async (op, data, emit, signal) => {
        try {
          return await inner(op, data, emit, signal)
        } finally {
          file.changed()
        }
      },
      async close() {
        core.close?.()
        await file.release()
      }
    }
  }

  interface Limited {
    error: ServerMessage
    retryAfter: number
  }

  const limitedReply = (id: unknown, error: string, retryAfter: number): Limited =>
    ({ error: { id: (id ?? null) as string | number | null, error, error_type: 'RateLimited' }, retryAfter })

  /** Validate and rate-limit one client message; returns an error reply or the message. */
  async function admit(text: string, user: string | null, ip: string): Promise<{ error: ServerMessage; retryAfter?: number } | { message: unknown } | { line: string }> {
    if (Buffer.byteLength(text) > cfg.maxMessage) return { error: { id: null, error: 'Nachricht zu groß', error_type: 'ProtocolError' } }
    let req: unknown
    try {
      req = JSON.parse(text)
    } catch {
      return { line: text } // the endpoint reports the protocol error
    }
    const r = req as Record<string, unknown>
    const id = 'cancel' in (r ?? {}) ? r.cancel : r?.id
    if (!req || typeof req !== 'object' || Array.isArray(req) || (r.op !== undefined && typeof r.op !== 'string') ||
      !(id === undefined || id === null || typeof id === 'string' || Number.isInteger(id))) {
      return { error: { id: null, error: 'Ungültige RPC-Anfrage', error_type: 'ProtocolError' } }
    }
    const op = typeof r.op === 'string' ? r.op : ''
    if ('cancel' in r || FREE_OPS.has(op)) return { message: req }
    if (op === 'summary') {
      const actor = user === null ? `ip:${ip}` : `user:${user}`
      const verdict = await limiter.hit('summary', actor, [{ ms: MINUTE, limit: 6 }, { ms: DAY, limit: 60 }])
      if (!verdict.ok) return limitedReply(r.id, 'Limit für KI-Zusammenfassungen erreicht. Bitte versuche es später erneut.', verdict.retryAfter)
    }
    if (user === null) {
      const all = await limiter.hit('anon-ops', ip, [{ ms: MINUTE, limit: cfg.limitAnonOpsMinute }], false)
      if (!all.ok) return limitedReply(r.id, MSG_OPS_ANON, all.retryAfter)
      if (SEARCH_OPS.has(op)) {
        const v = await limiter.hit('anon-search', ip, [{ ms: MINUTE, limit: cfg.limitAnonMinute }, { ms: DAY, limit: cfg.limitAnonDay }])
        if (!v.ok) return limitedReply(r.id, v.window?.ms === DAY ? MSG_DAY_ANON : MSG_MINUTE_ANON, v.retryAfter)
      }
      return { message: req }
    }
    if (SEARCH_OPS.has(op)) {
      const v = await limiter.hit('user-search', user, [{ ms: MINUTE, limit: cfg.limitUserMinute }, { ms: DAY, limit: cfg.limitUserDay }])
      if (!v.ok) return limitedReply(r.id, v.window?.ms === DAY ? MSG_DAY_ACCOUNT : MSG_MINUTE_USER, v.retryAfter)
    }
    const exempt = cfg.limitExemptReadOps && READ_OPS.has(op)
    if (!exempt && !daily.hit(`acc:${user}`, cfg.limitAccountDay)) return limitedReply(r.id, MSG_DAY_ACCOUNT, 3600)
    return { message: req }
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: cfg.maxMessage * 4 + 1024 })

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const reject = (status: number, text: string) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
    if (!originOk(req)) return reject(403, 'Forbidden')
    // without a valid session the socket is anonymous
    const user = (await sessionUser(req).catch(() => null))?.id ?? null
    wss.handleUpgrade(req, socket, head, (ws) => {
      const ip = clientIp(req)
      if (conns.total >= cfg.maxConnections || (conns.ip.get(ip) ?? 0) >= cfg.maxConnectionsPerIp) {
        ws.close(1013)
        return
      }
      conns.total++
      conns.ip.set(ip, (conns.ip.get(ip) ?? 0) + 1)
      sockets.set(ws, user)
      void serveSocket(ws, req, user, ip).finally(() => {
        sockets.delete(ws)
        conns.total--
        const n = (conns.ip.get(ip) ?? 1) - 1
        if (n > 0) conns.ip.set(ip, n)
        else conns.ip.delete(ip)
      })
    })
  }

  async function serveSocket(ws: WebSocket, req: IncomingMessage, user: string | null, ip: string): Promise<void> {
    const queued: string[] = []
    let endpoint: ReturnType<typeof createEndpoint> | null = null
    let closed = false
    // Messages are admitted one after another (the rate check may wait for the database), so
    // that a cancel never overtakes its request; the ops themselves still run in parallel.
    let chain = Promise.resolve()
    const out = (msg: ServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
    }
    const admitOne = async (text: string) => {
      if (!endpoint || closed) return
      // The session can expire while the socket is open.
      if (user !== null && !readToken(cfg.sessionSecret, parseCookies(req.headers.cookie).get(COOKIE), clock())) return ws.close(UNAUTHORIZED_CLOSE)
      const verdict = await admit(text, user, ip)
      if ('error' in verdict) out(verdict.error)
      else if ('line' in verdict) endpoint.receive(verdict.line)
      else endpoint.receiveMessage(verdict.message)
    }
    const handle = (text: string) => {
      if (!endpoint) return void queued.push(text)
      chain = chain.then(() => admitOne(text)).catch((error: unknown) => log(`rpc_admit_error error_type=${(error as Error).name}`))
    }
    ws.on('message', (data, isBinary) => {
      if (isBinary) return out({ id: null, error: 'Ungültige RPC-Anfrage', error_type: 'ProtocolError' })
      handle(data.toString())
    })
    const done = new Promise<void>((resolve) => ws.on('close', () => {
      closed = true
      resolve()
    }))
    let conn: Awaited<ReturnType<typeof openConnection>> | null = null
    try {
      conn = await openConnection(user)
    } catch (error) {
      log(`rpc_open_failed error_type=${(error as Error).name}`)
      ws.close(1011)
      return
    }
    try {
      endpoint = createEndpoint(conn.dispatch, out)
      for (const text of queued.splice(0)) handle(text)
      if (!closed) await done
    } finally {
      await endpoint?.close()
      await conn.close()
    }
  }

  /** POST /rpc: one request, answered as a stream of protocol lines (NDJSON). */
  async function rpcStream(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.origin !== undefined && !originOk(req)) return json(res, 403, { error: 'Anfrage abgelehnt.' })
    // without a valid session the request is anonymous
    const user = (await sessionUser(req))?.id ?? null
    const text = await readBody(req, cfg.maxMessage)
    if (text === null) return json(res, 413, { id: null, error: 'Nachricht zu groß', error_type: 'ProtocolError' })
    const verdict = await admit(text, user, clientIp(req))
    if ('retryAfter' in verdict && verdict.retryAfter !== undefined) {
      return json(res, 429, verdict.error, { 'Retry-After': String(verdict.retryAfter) })
    }
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if ('error' in verdict) return void res.end(JSON.stringify(verdict.error) + '\n')
    const conn = await openConnection(user)
    let final!: () => void
    const finished = new Promise<void>((resolve) => (final = resolve))
    const endpoint = createEndpoint(conn.dispatch, (msg) => {
      res.write(JSON.stringify(msg) + '\n')
      if (!('event' in msg)) final()
    })
    res.on('close', () => final())
    if ('line' in verdict) endpoint.receive(verdict.line)
    else endpoint.receiveMessage(verdict.message)
    await finished
    await endpoint.close()
    await conn.close()
    res.end()
  }

  // ------------------------------------------------------------------ routing
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = requestUrl(req.url)
    const path = url.pathname
    const method = req.method ?? 'GET'
    if (path === '/health') {
      return json(res, 200, { ok: true, protocol: PROTOCOL, version: VERSION, sources_down: [], login: Boolean(store && secretOk) })
    }
    if (path === '/rpc' && method === 'POST') return rpcStream(req, res)
    if (path === '/login' && (method === 'GET' || method === 'HEAD')) return login(req, res, url)
    if (path === '/login/style.css') return send(res, 200, LOGIN_CSS, 'text/css; charset=utf-8', { 'Cache-Control': 'public, max-age=300' })
    if (path === '/login/passkey.js') return send(res, 200, LOGIN_JS, 'text/javascript; charset=utf-8', { 'Cache-Control': 'public, max-age=300' })
    if ((path === '/login/options' || path === '/login/verify') && method === 'POST') return ceremony(req, res, path === '/login/options' ? 'options' : 'verify')
    if (path === '/logout') return logout(req, res)
    if (path === '/account/delete') return deleteAccount(req, res)
    if (path === '/account' || path.startsWith('/account/')) return redirect(res, '/login')
    // Local runs and self-hosting: the web build (with or without login), the landing page in front.
    if (cfg.webDir && (path === '/app' || path.startsWith('/app/'))) {
      if (path === '/app') return redirect(res, '/app/')
      const rel = decodeURIComponent(path.slice('/app/'.length))
      if (serveFile(req, res, cfg.webDir, rel, rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')) return
      if (serveFile(req, res, cfg.webDir, 'index.html', 'no-cache')) return
    }
    if (cfg.landingDir && (method === 'GET' || method === 'HEAD') && serveFile(req, res, cfg.landingDir, decodeURIComponent(path.slice(1)), 'public, max-age=3600')) return
    send(res, 404, messagePage('Nicht gefunden', 'Diese Seite gibt es nicht.'), 'text/html; charset=utf-8')
  }

  const server = createHttpServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      log(`http_error error_type=${(error as Error).name}`)
      if (!res.headersSent) json(res, 500, { error: 'Interner Serverfehler' })
      else res.end()
    })
  })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = requestUrl(req.url).pathname
    if (path !== '/rpc') return void socket.destroy()
    upgrade(req, socket, head).catch(() => socket.destroy())
  })

  return {
    server,
    sources,
    async close() {
      for (const ws of sockets.keys()) ws.close(1001)
      await new Promise<void>((resolve) => server.close(() => resolve()))
      wss.close()
      await store?.close()
    }
  }
}
