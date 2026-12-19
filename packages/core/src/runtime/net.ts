// Network policy shared by every request of the core (port of ris_core/net.py):
//
// * load limit per host: at most MAX_PER_HOST requests in flight per host;
// * backoff on 429/503 (Retry-After honoured, capped), up to RETRIES retries;
// * outage detection per source: connection failures, timeouts and 429/502/503/504 after the
//   retries raise SourceUnavailable ("Findok derzeit nicht erreichbar"); status() lists the
//   sources that failed recently.
//
// The HTTP errors mirror httpx: HTTPError ⊃ TransportError ⊃ SourceUnavailable, HTTPStatusError.

import { AsyncLocalStorage } from 'node:async_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { Semaphore, clockMs, requestSignal } from './pyre.ts'

const freshSource = new AsyncLocalStorage<boolean>()

export function withFreshSource<T>(load: () => T): T {
  return freshSource.run(true, load)
}

export function wantsFreshSource(): boolean {
  return freshSource.getStore() === true
}

const RETRIES = 3
const BACKOFF = 1.0
const MAX_WAIT = 30.0
const DOWN_FOR = 120.0
const RETRY_STATUS = new Set([429, 503])
const DOWN_STATUS = new Set([429, 502, 503, 504])

export const SOURCES: Record<string, string> = {
  'data.bka.gv.at': 'RIS',
  'ogd.ris.bka.gv.at': 'RIS',
  'www.ris.bka.gv.at': 'RIS',
  'findok.bmf.gv.at': 'Findok',
  'www.parlament.gv.at': 'Parlament',
  'parlament.gv.at': 'Parlament',
  'publications.europa.eu': 'EUR-Lex',
  'eur-lex.europa.eu': 'EUR-Lex',
  'api.shrinkwrap.legal': 'shrinkwrap.legal'
}

export function sourceOf(host: string): string {
  host = (host || '').toLowerCase()
  if (host in SOURCES) return SOURCES[host]
  for (const [h, name] of Object.entries(SOURCES)) if (host.endsWith('.' + h)) return name
  return host || 'Quelle'
}

export class HTTPError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HTTPError'
  }
}

export class TransportError extends HTTPError {
  constructor(message: string) {
    super(message)
    this.name = 'TransportError'
  }
}

export class SourceUnavailable extends TransportError {
  readonly source: string
  readonly detail: string

  constructor(source: string, detail = '') {
    super(`${source} derzeit nicht erreichbar`)
    this.name = 'SourceUnavailable'
    this.source = source
    this.detail = detail
  }
}

export class HTTPStatusError extends HTTPError {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'HTTPStatusError'
    this.status = status
  }
}

// ---------------------------------------------------------------------- stats
interface HostStats {
  requests: number
  in_flight: number
  peak: number
  retries: number
  failures: number
  last_error: string
  down_since: number | null
  last_failure: number
}

const log = (...a: unknown[]) => {
  if (process.env.LEXNAV_NET_LOG) console.error('[net]', ...a)
}

function failed(host: string, st: HostStats, msg: string): void {
  const now = clockMs() / 1000
  st.failures++
  st.last_error = msg
  st.last_failure = now
  if (st.down_since === null) st.down_since = now
  log(`${host} (${sourceOf(host)}) nicht erreichbar: ${msg}`)
}

function retryAfter(r: Response, attempt: number): number {
  const v = r.headers.get('Retry-After')
  if (v) {
    const n = Number(v)
    if (!Number.isNaN(n)) return Math.min(MAX_WAIT, Math.max(0, n))
    const d = Date.parse(v)
    if (!Number.isNaN(d)) return Math.min(MAX_WAIT, Math.max(0, (d - clockMs()) / 1000))
  }
  return Math.min(MAX_WAIT, BACKOFF * 2 ** attempt)
}

// ---------------------------------------------------------------------- client
export type Params = Record<string, string | number | boolean | null | undefined>

export interface RequestOptions {
  params?: Params
  headers?: Record<string, string>
  /** seconds (httpx default: 30) */
  timeout?: number
  json?: unknown
  redirect?: RequestInit['redirect']
}

/** A fetched response with the body already read (like a non-streaming httpx response). */
export class Resp {
  constructor(status: number, headers: Headers, url: string, body: string) {
    this.status = status
    this.headers = headers
    this.url = url
    this.body = body
  }

  readonly status: number
  readonly headers: Headers
  readonly url: string
  readonly body: string

  get text(): string {
    return this.body
  }

  /** byte length of the body (len(r.content)) */
  get size(): number {
    return Buffer.byteLength(this.body, 'utf8')
  }

  json<T = any>(): T {
    try {
      return JSON.parse(this.body) as T
    } catch (e) {
      throw new JsonError((e as Error).message)
    }
  }

  raiseForStatus(): void {
    if (this.status >= 400) {
      const kind = this.status < 500 ? 'Client error' : 'Server error'
      throw new HTTPStatusError(`${kind} '${this.status}' for url '${this.url}'`, this.status)
    }
  }
}

export class JsonError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ValueError'
  }
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

export function buildUrl(url: string, params?: Params): string {
  if (!params) return url
  const u = new URL(url)
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    u.searchParams.append(k, String(v))
  }
  return u.toString()
}

export class Http {
  private readonly statsByHost = new Map<string, HostStats>()
  private readonly sems = new Map<string, Semaphore>()
  private readonly userAgent: string
  private readonly fetchImpl: FetchFn
  private readonly maxPerHost: number
  private readonly defaultTimeout = 30

  constructor(userAgent: string, fetchImpl: FetchFn = fetch, env = process.env) {
    this.userAgent = userAgent
    this.fetchImpl = fetchImpl
    const limit = Number(env.LEXNAV_MAX_PER_HOST)
    this.maxPerHost = Number.isSafeInteger(limit) && limit > 0 ? limit : 4
  }

  private stats(host: string): HostStats {
    let stats = this.statsByHost.get(host)
    if (!stats) {
      stats = { requests: 0, in_flight: 0, peak: 0, retries: 0, failures: 0, last_error: '', down_since: null, last_failure: 0 }
      this.statsByHost.set(host, stats)
    }
    return stats
  }

  private semaphore(host: string): Semaphore {
    let semaphore = this.sems.get(host)
    if (!semaphore) {
      semaphore = new Semaphore(this.maxPerHost)
      this.sems.set(host, semaphore)
    }
    return semaphore
  }

  status(now = clockMs() / 1000): Record<string, { source: string; down: boolean; error: string; requests: number; retries: number; failures: number; peak: number; hosts: string[] }> {
    const out: ReturnType<Http['status']> = {}
    for (const [host, st] of this.statsByHost) {
      const src = sourceOf(host)
      const d = (out[src] ??= { source: src, down: false, error: '', requests: 0, retries: 0, failures: 0, peak: 0, hosts: [] })
      d.hosts.push(host)
      d.requests += st.requests
      d.retries += st.retries
      d.failures += st.failures
      d.peak = Math.max(d.peak, st.peak)
      if (st.down_since !== null && now - st.last_failure < DOWN_FOR) {
        d.down = true
        d.error = st.last_error
      }
    }
    return out
  }

  downSources(now?: number): string[] {
    return Object.values(this.status(now))
      .filter((d) => d.down)
      .map((d) => d.source)
      .sort()
  }

  get(url: string, opts: RequestOptions = {}): Promise<Resp> {
    return this.request('GET', url, opts)
  }

  post(url: string, opts: RequestOptions = {}): Promise<Resp> {
    return this.request('POST', url, opts)
  }

  /** Raw response for streaming (SSE); the caller reads `body` and aborts with `abort()`. */
  async stream(url: string, opts: RequestOptions = {}): Promise<{ response: Response; abort: () => void }> {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(new TimeoutErr()), (opts.timeout ?? this.defaultTimeout) * 1000)
    try {
      const response = await this.limited('GET', buildUrl(url, opts.params), opts, ctl)
      return { response, abort: () => ctl.abort() }
    } finally {
      clearTimeout(t)
    }
  }

  async request(method: string, url: string, opts: RequestOptions = {}): Promise<Resp> {
    const full = buildUrl(url, opts.params)
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(new TimeoutErr()), (opts.timeout ?? this.defaultTimeout) * 1000)
    try {
      const r = await this.limited(method, full, opts, ctl)
      let body: string
      try {
        body = await r.text()
      } catch (e) {
        requestSignal()?.throwIfAborted()
        const host = new URL(full).hostname
        failed(host, this.stats(host), String((e as Error).message))
        throw new SourceUnavailable(sourceOf(host), (e as Error).message)
      }
      return new Resp(r.status, r.headers, r.url || full, body)
    } finally {
      clearTimeout(t)
    }
  }

  private async limited(method: string, url: string, opts: RequestOptions, ctl: AbortController): Promise<Response> {
    const host = new URL(url).hostname
    const st = this.stats(host)
    const s = this.semaphore(host)
    const request = requestSignal()
    const signal = request ? AbortSignal.any([request, ctl.signal]) : ctl.signal
    const headers: Record<string, string> = { 'User-Agent': this.userAgent, ...(opts.headers ?? {}) }
    if (wantsFreshSource()) headers['Cache-Control'] = 'no-cache'
    let body: string | undefined
    if (opts.json !== undefined) {
      body = JSON.stringify(opts.json)
      headers['Content-Type'] = 'application/json'
    }
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      await s.acquire()
      let r: Response
      let wait = 0
      try {
        st.in_flight++
        st.peak = Math.max(st.peak, st.in_flight)
        st.requests++
        const t0 = Date.now()
        try {
          signal.throwIfAborted()
          r = await this.fetchImpl(url, { method, headers, body, redirect: opts.redirect ?? 'follow', signal })
        } catch (e) {
          request?.throwIfAborted()
          const err = e as Error & { cause?: Error }
          const why = ctl.signal.aborted && ctl.signal.reason instanceof TimeoutErr ? 'ReadTimeout' : `${err.cause?.message || err.message}`
          failed(host, st, why)
          log(`${method} ${host} → ${why} (${(Date.now() - t0) / 1000}s)`)
          throw new SourceUnavailable(sourceOf(host), why)
        } finally {
          st.in_flight--
        }
        log(`${method} ${host} → ${r.status} (${(Date.now() - t0) / 1000}s, in flight ${st.in_flight})`)
        if (RETRY_STATUS.has(r.status) && attempt < RETRIES) {
          wait = retryAfter(r, attempt)
          await r.body?.cancel().catch(() => {})
          st.retries++
        }
      } finally {
        s.release()
      }
      if (RETRY_STATUS.has(r.status) && attempt < RETRIES) {
        await delay(wait * 1000, undefined, { signal: request })
        continue
      }
      if (DOWN_STATUS.has(r.status)) {
        await r.body?.cancel().catch(() => {})
        failed(host, st, `HTTP ${r.status}`)
        throw new SourceUnavailable(sourceOf(host), `HTTP ${r.status}`)
      }
      st.down_since = null
      return r
    }
    throw new Error('unreachable')
  }
}

class TimeoutErr extends Error {
  constructor() {
    super('timeout')
  }
}
