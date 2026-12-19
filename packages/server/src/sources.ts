// Fetch wrappers for the source APIs (RIS, Findok, EUR-Lex, Parliament), ported from
// ris_core/respcache.py and ris_core/web.py (SourceGuard):
//
// * guardFetch: only HTTPS requests to allow-listed hosts on the default port, without
//   credentials in the URL; requests to the same source are paced.
// * cacheFetch: in-memory response cache for anonymous GET requests, with LRU eviction, a TTL
//   and coalescing of concurrent identical requests.
//
// Both wrappers keep all state in their closure; nothing is shared at module level.

export type FetchFn = typeof fetch

export interface GuardOptions {
  hosts: ReadonlySet<string>
  /** Requests per second per source; 0 disables pacing. */
  rate?: number
  /** Maps a lowercase host to its source name (pacing is per source). */
  sourceOf?: (host: string) => string
  clock?: () => number
  sleep?: (ms: number) => Promise<void>
}

export interface CacheOptions {
  /** Time to live of an entry in ms. */
  ttl?: number
  maxEntries?: number
  maxBytes?: number
  /** Largest response body in bytes that is kept. */
  maxBody?: number
  clock?: () => number
}

export interface ResponseCache {
  fetch: FetchFn
  stats(): { hits: number; entries: number; bytes: number }
}

const DEFAULT_RATE = 5
const DEFAULT_TTL = 600_000
const DEFAULT_MAX_ENTRIES = 512
const MAX_REDIRECTS = 10
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_BODY = 4 * 1024 * 1024

/** Headers that no longer describe the body once it is decoded and stored. */
const DROPPED_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding'])

interface Stored {
  status: number
  statusText: string
  url: string
  headers: [string, string][]
  body: Uint8Array
  expires: number
}

function urlOf(input: string | URL | Request): URL {
  return new URL(input instanceof Request ? input.url : String(input))
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/** Rejects with the signal's reason if the signal aborts before the promise settles. */
function until<T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return promise
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export function guardFetch(inner: FetchFn, opts: GuardOptions): FetchFn {
  const rate = opts.rate ?? DEFAULT_RATE
  const interval = rate > 0 ? 1000 / rate : 0
  const sourceOf = opts.sourceOf ?? ((host: string) => host)
  const clock = opts.clock ?? Date.now
  const sleep = opts.sleep ?? defaultSleep
  // Per source: the end of the last queued turn (turns are serialised) and the earliest
  // time the next request may start.
  const tails = new Map<string, Promise<void>>()
  const nextStart = new Map<string, number>()

  async function pace(source: string): Promise<void> {
    const previous = tails.get(source) ?? Promise.resolve()
    const turn = previous.then(async () => {
      const wait = (nextStart.get(source) ?? Number.NEGATIVE_INFINITY) - clock()
      if (wait > 0) await sleep(wait)
      nextStart.set(source, clock() + interval)
    })
    // A failed turn must not block the turns queued behind it.
    tails.set(source, turn.catch(() => undefined))
    await turn
  }

  function check(url: URL): string {
    const host = url.hostname.toLowerCase()
    if (
      url.protocol !== 'https:' ||
      !opts.hosts.has(host) ||
      url.port !== '' ||
      url.username !== '' ||
      url.password !== ''
    ) {
      throw new TypeError(`Quelle nicht erlaubt: ${host}`)
    }
    return host
  }

  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    let url = urlOf(input)
    const host = check(url)
    if (interval > 0) await pace(sourceOf(host))
    if (input instanceof Request || (init?.redirect && init.redirect !== 'follow')) return inner(input, init)
    // Follow redirects here so that every hop passes the allow-list (as SourceGuard did per request).
    let request: RequestInit = { ...init, redirect: 'manual' }
    for (let hop = 0; ; hop++) {
      const response = await inner(url.href, request)
      const location = response.headers.get('location')
      if (response.status < 300 || response.status >= 400 || response.status === 304 || !location) return response
      if (hop >= MAX_REDIRECTS) throw new TypeError('Zu viele Weiterleitungen')
      await response.body?.cancel()
      url = new URL(location, url)
      check(url)
      const method = (request.method ?? 'GET').toUpperCase()
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        request = { ...request, method: 'GET', body: undefined }
      }
    }
  }
}

export function cacheFetch(inner: FetchFn, opts: CacheOptions = {}): ResponseCache {
  const ttl = opts.ttl ?? DEFAULT_TTL
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  const maxBody = opts.maxBody ?? DEFAULT_MAX_BODY
  const clock = opts.clock ?? Date.now

  // Insertion order is LRU order: a hit re-inserts its key at the end.
  const entries = new Map<string, Stored>()
  let bytes = 0
  // key -> promise of the leader's stored value, or null when the leader produced nothing
  // shareable (failure, uncacheable response); waiters then retry on their own.
  const inflight = new Map<string, Promise<Stored | null>>()
  let hits = 0

  function lookup(key: string): Stored | undefined {
    const entry = entries.get(key)
    if (entry === undefined) return undefined
    if (entry.expires <= clock()) {
      drop(key)
      return undefined
    }
    entries.delete(key)
    entries.set(key, entry)
    return entry
  }

  function store(key: string, entry: Stored): void {
    drop(key)
    entries.set(key, entry)
    bytes += entry.body.byteLength
    while (entries.size > maxEntries || bytes > maxBytes) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      drop(oldest)
    }
  }

  function drop(key: string): void {
    const entry = entries.get(key)
    if (entry === undefined) return
    entries.delete(key)
    bytes -= entry.body.byteLength
  }

  // Every caller gets its own Response over a copy of the body.
  function respond(entry: Stored): Response {
    const response = new Response(entry.body.slice(), {
      status: entry.status,
      statusText: entry.statusText,
      headers: entry.headers
    })
    // keep the final URL after redirects (the core resolves relative links against it)
    Object.defineProperty(response, 'url', { value: entry.url })
    return response
  }

  function isStorable(response: Response): boolean {
    if (response.status !== 200 || response.headers.has('set-cookie')) return false
    const declared = response.headers.get('content-length')
    return !(declared !== null && Number(declared) > maxBody)
  }

  const cachedFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const isRequest = input instanceof Request
    const url = urlOf(input)
    const method = (init?.method ?? (isRequest ? input.method : 'GET')).toUpperCase()
    const headers = new Headers(isRequest ? input.headers : undefined)
    new Headers(init?.headers).forEach((value, name) => headers.set(name, value))
    if (method !== 'GET' || headers.has('cookie') || headers.has('authorization') || headers.get('cache-control') === 'no-cache') {
      return inner(input, init)
    }

    const key = `${method} ${url.href} accept=${headers.get('accept') ?? ''}`
    for (;;) {
      const hit = lookup(key)
      if (hit !== undefined) {
        hits++
        return respond(hit)
      }
      const pending = inflight.get(key)
      if (pending === undefined) break
      // Waiting only joins the leader: an abort of this caller rejects this call alone.
      const shared = await until(pending, init?.signal)
      if (shared !== null) return respond(shared)
      // The leader failed or produced nothing shareable: loop and try ourselves.
    }

    let release!: (value: Stored | null) => void
    const gate = new Promise<Stored | null>((resolve) => {
      release = resolve
    })
    inflight.set(key, gate)
    let shared: Stored | null = null
    try {
      const upstream = await inner(input, init)
      if (!isStorable(upstream)) return upstream
      const body = new Uint8Array(await upstream.arrayBuffer())
      const headerPairs: [string, string][] = []
      upstream.headers.forEach((value, name) => {
        if (!DROPPED_HEADERS.has(name)) headerPairs.push([name, value])
      })
      const entry: Stored = {
        status: upstream.status,
        statusText: upstream.statusText,
        url: upstream.url,
        headers: headerPairs,
        body,
        expires: clock() + ttl
      }
      if (body.byteLength <= maxBody && body.byteLength <= maxBytes) {
        store(key, entry)
        shared = entry
      }
      return respond(entry)
    } finally {
      if (inflight.get(key) === gate) inflight.delete(key)
      release(shared)
    }
  }

  return {
    fetch: cachedFetch,
    stats: () => ({ hits, entries: entries.size, bytes })
  }
}
