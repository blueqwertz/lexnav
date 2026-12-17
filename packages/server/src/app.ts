// The core is imported from its sources (relative path): Vercel compiles them with the function,
// and packages/core has no build step of its own.
// The LexNav web server on the TypeScript core (K.6): WebSocket /rpc and a one-shot HTTP stream
// on POST /rpc with the allow-list WEB_OPS, Origin check, /health, owner login with passkeys,
// daily limits, and – for local runs and self-hosting – the landing page and the web build.
// On Vercel the same server is the default export of api/lexnav.ts; static files come from the
// CDN there. The transport code only moves messages; the domain logic lives in the core.

import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { extname, join, normalize, sep } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { PROTOCOL, SOURCES, VERSION, createCore, createEndpoint, type Dispatch, type ServerMessage } from '../../core/src/index.ts'
import { MIN_SECRET, type Config } from './config.ts'
import { LOGIN_CSS, LOGIN_JS, loginPage, messagePage, type LoginMode } from './pages.ts'
import { PasskeyError, finishCeremony, startCeremony, type PasskeyContext } from './passkeys.ts'
import { COOKIE, clearCookie, issueToken, parseCookies, readToken, sessionCookie } from './session.ts'
import { cacheFetch, guardFetch, type ResponseCache } from './sources.ts'
import type { AuthStore, Owner } from './store.ts'
import { UserFiles } from './userfiles.ts'
import { AttemptLimiter, DailyLimiter, FREE_OPS, MSG_DAY_ACCOUNT, READ_OPS, webDispatch } from './web.ts'

export const UNAUTHORIZED_CLOSE = 4401
const DEFAULT_NEXT = '/app/'
const MAX_FORM = 64 * 1024
const OWNER_TTL = 5_000
const SOURCE_HOSTS = new Set(Object.keys(SOURCES).filter((host) => host !== 'api.shrinkwrap.legal'))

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
  const coreEnv = { ...process.env, RIS_NAVIGATOR_AI: process.env.RIS_NAVIGATOR_AI ?? 'off' }
  const userFiles = store ? new UserFiles(store, cfg.dataDir, log) : null
  const daily = new DailyLimiter(clock)
  const attempts = new AttemptLimiter(60, 15 * 60_000, clock)
  const conns = { total: 0, ip: new Map<string, number>() }
  const sockets = new Set<WebSocket>()
  const secretOk = cfg.sessionSecret.length >= MIN_SECRET
  if (!secretOk) log('config_warning LEXNAV_SESSION_SECRET missing or shorter than 32 characters; login disabled')
  if (!store) log('config_warning no login store (DATABASE_URL / LEXNAV_AUTH_DB); login disabled')
  const passkeys: PasskeyContext | null = store ? { store, rpId: cfg.rpId, origin: cfg.origin, now: clock } : null

  let ownerCache: { at: number; owner: Owner | null } | null = null
  async function owner(fresh = false): Promise<Owner | null> {
    if (!store) return null
    if (!fresh && ownerCache && clock() - ownerCache.at < OWNER_TTL) return ownerCache.owner
    const current = await store.owner()
    ownerCache = { at: clock(), owner: current }
    return current
  }

  /** The logged-in owner of a request, or null. */
  async function sessionUser(req: IncomingMessage): Promise<string | null> {
    if (!store || !secretOk) return null
    const session = readToken(cfg.sessionSecret, parseCookies(req.headers.cookie).get(COOKIE), clock())
    if (!session) return null
    const current = await owner()
    return current && current.id === session.user && current.epoch === session.epoch ? current.id : null
  }

  function clientIp(req: IncomingMessage): string {
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    const ip = cfg.proxyHops > 0 && forwarded.length >= cfg.proxyHops ? forwarded[forwarded.length - cfg.proxyHops] : req.socket.remoteAddress ?? ''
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
  async function loginState(req: IncomingMessage, url: URL): Promise<{ mode: LoginMode; passkeys?: number }> {
    if (!store || !secretOk) return { mode: 'unavailable' }
    const user = await sessionUser(req)
    if (user) return { mode: 'account', passkeys: (await store.credentials(user)).length }
    void url
    return { mode: (await owner(true)) ? 'login' : 'claim' }
  }

  async function login(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const next = safeNext(url.searchParams.get('next'))
    let state: { mode: LoginMode; passkeys?: number }
    try {
      state = await loginState(req, url)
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
    const user = await sessionUser(req)
    try {
      if (step === 'options') return json(res, 200, await startCeremony(passkeys, body.mode, user))
      const verified = await finishCeremony(passkeys, body, user)
      ownerCache = null
      if (verified.mode === 'add') return json(res, 200, { redirect: '/login?added=1' })
      const current = await owner(true)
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
      await store.bumpEpoch(user)
      ownerCache = null
      for (const ws of sockets) ws.close(UNAUTHORIZED_CLOSE)
    }
    redirect(res, '/', { 'Set-Cookie': clearCookie(cfg.secureCookie) })
  }

  // ------------------------------------------------------------------ RPC
  /** A core connection for one owner; `changed` writes the user file back after each op. */
  async function openConnection(user: string): Promise<{ dispatch: Dispatch; close(): Promise<void> }> {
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

  /** Validate and rate-limit one client message; returns an error reply or null. */
  function admit(text: string, user: string): { error: ServerMessage } | { message: unknown } | { line: string } {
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
    if (!('cancel' in r) && !FREE_OPS.has(op)) {
      const exempt = cfg.limitExemptReadOps && READ_OPS.has(op)
      if (!exempt && !daily.hit(`acc:${user}`, cfg.limitAccountDay)) {
        return { error: { id: (r.id ?? null) as string | number | null, error: MSG_DAY_ACCOUNT, error_type: 'RateLimited' } }
      }
    }
    return { message: req }
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: cfg.maxMessage * 4 + 1024 })

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const reject = (status: number, text: string) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
    if (!originOk(req)) return reject(403, 'Forbidden')
    const user = await sessionUser(req).catch(() => null)
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!user) {
        ws.close(UNAUTHORIZED_CLOSE)
        return
      }
      const ip = clientIp(req)
      if (conns.total >= cfg.maxConnections || (conns.ip.get(ip) ?? 0) >= cfg.maxConnectionsPerIp) {
        ws.close(1013)
        return
      }
      conns.total++
      conns.ip.set(ip, (conns.ip.get(ip) ?? 0) + 1)
      sockets.add(ws)
      void serveSocket(ws, req, user).finally(() => {
        sockets.delete(ws)
        conns.total--
        const n = (conns.ip.get(ip) ?? 1) - 1
        if (n > 0) conns.ip.set(ip, n)
        else conns.ip.delete(ip)
      })
    })
  }

  async function serveSocket(ws: WebSocket, req: IncomingMessage, user: string): Promise<void> {
    const queued: string[] = []
    let endpoint: ReturnType<typeof createEndpoint> | null = null
    let closed = false
    const out = (msg: ServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
    }
    const handle = (text: string) => {
      if (!endpoint) return void queued.push(text)
      // The session can expire while the socket is open.
      if (!readToken(cfg.sessionSecret, parseCookies(req.headers.cookie).get(COOKIE), clock())) return ws.close(UNAUTHORIZED_CLOSE)
      const verdict = admit(text, user)
      if ('error' in verdict) out(verdict.error)
      else if ('line' in verdict) endpoint.receive(verdict.line)
      else endpoint.receiveMessage(verdict.message)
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
    const user = await sessionUser(req)
    if (!user) return json(res, 401, { error: 'Anmeldung erforderlich', error_type: 'Unauthorized' })
    if (req.headers.origin !== undefined && !originOk(req)) return json(res, 403, { error: 'Anfrage abgelehnt.' })
    const text = await readBody(req, cfg.maxMessage)
    if (text === null) return json(res, 413, { id: null, error: 'Nachricht zu groß', error_type: 'ProtocolError' })
    const verdict = admit(text, user)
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
    if (path === '/account' || path.startsWith('/account/')) return redirect(res, '/login')
    // Local runs and self-hosting: the web build behind the login, the landing page in front.
    if (cfg.webDir && (path === '/app' || path.startsWith('/app/'))) {
      if (!(await sessionUser(req))) return redirect(res, `/login?next=${encodeURIComponent(DEFAULT_NEXT)}`)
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
      for (const ws of sockets) ws.close(1001)
      await new Promise<void>((resolve) => server.close(() => resolve()))
      wss.close()
      await store?.close()
    }
  }
}
