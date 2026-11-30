// Upstream answers of a golden case as a fetch function (tests/golden_harness.py records
// them from the Python bridge). Same matching rules as `request_key` there.

import { gunzipSync } from 'node:zlib'
import { setImmediate } from 'node:timers/promises'

export interface HttpEntry {
  method: string
  url: string
  body?: string
  prefix?: boolean
  synthetic?: string
  status: number
  headers: Record<string, string>
  text?: string
  base64?: string
  gzip?: string
}

function byCodePoint(a: string, b: string): number {
  const x = [...a]
  const y = [...b]
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!
    if (d) return d
  }
  return x.length - y.length
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** Python's json.dumps(sort_keys=True, ensure_ascii=False) for request bodies. */
function pyDumps(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(pyDumps).join(', ')}]`
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).sort(byCodePoint)
    return `{${keys.map((k) => `${JSON.stringify(k)}: ${pyDumps((v as Record<string, unknown>)[k])}`).join(', ')}}`
  }
  if (v === true) return 'true'
  if (v === false) return 'false'
  if (v === null) return 'null'
  return JSON.stringify(v)
}

function sortedPairs(params: URLSearchParams): string {
  return [...params]
    .sort((a, b) => byCodePoint(a[0], b[0]) || byCodePoint(a[1], b[1]))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
}

export function requestKey(method: string, url: string, body?: string | null): string {
  const u = new URL(url)
  let key = `${method.toUpperCase()} ${u.protocol}//${u.host.toLowerCase()}${decodePath(u.pathname) || '/'}`
  const query = sortedPairs(u.searchParams)
  if (query) key += `?${query}`
  if (body) {
    let text = body
    try {
      text = pyDumps(JSON.parse(body))
    } catch {
      if (body.includes('=') && !body.includes(' ')) text = sortedPairs(new URLSearchParams(body))
    }
    key += ` ${text}`
  }
  return key
}

export function entryBody(e: HttpEntry): Buffer {
  if (e.gzip !== undefined) return gunzipSync(Buffer.from(e.gzip, 'base64'))
  if (e.base64 !== undefined) return Buffer.from(e.base64, 'base64')
  return Buffer.from(e.text ?? '', 'utf8')
}

const REDIRECT = new Set([301, 302, 303, 307, 308])

export interface Cassette {
  fetch: typeof fetch
  /** requests the recording has no answer for (the core asked something else than Python) */
  unknown: string[]
  /** every request the core made, in order */
  requests: string[]
}

async function bodyText(body: RequestInit['body']): Promise<string> {
  if (body === undefined || body === null) return ''
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  return new Response(body).text()
}

export function createCassette(entries: HttpEntry[]): Cassette {
  const prefixes = entries.filter((e) => e.prefix).map((e) => [requestKey(e.method, e.url), e] as const)
  const index = new Map(entries.filter((e) => !e.prefix).map((e) => [requestKey(e.method, e.url, e.body), e]))
  const unknown: string[] = []
  const requests: string[] = []

  function lookup(key: string): HttpEntry | undefined {
    for (const [p, e] of prefixes) if (key.startsWith(p)) return e
    return index.get(key)
  }

  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : undefined
    let url = req ? req.url : String(input)
    let method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
    let body = method === 'GET' || method === 'HEAD' ? '' : await bodyText(init?.body ?? (req ? await req.text() : null))
    const signal = init?.signal ?? req?.signal
    const redirect = init?.redirect ?? req?.redirect ?? 'follow'
    for (let hop = 0; hop < 20; hop++) {
      await setImmediate() // answers arrive asynchronously, as from the network
      signal?.throwIfAborted()
      const key = requestKey(method, url, body)
      requests.push(key)
      const entry = lookup(key)
      if (!entry) {
        unknown.push(key)
        throw new TypeError('fetch failed', { cause: new Error(`golden: keine Aufnahme für ${key}`) })
      }
      const location = entry.headers['location']
      if (REDIRECT.has(entry.status) && location && redirect !== 'manual') {
        if (redirect === 'error') throw new TypeError('fetch failed', { cause: new Error('redirect') })
        url = new URL(location, url).toString()
        if (entry.status === 303 || ((entry.status === 301 || entry.status === 302) && method === 'POST')) {
          method = 'GET'
          body = ''
        }
        continue
      }
      const content = entryBody(entry)
      const res = new Response(content.length ? new Uint8Array(content) : null, { status: entry.status, headers: entry.headers })
      Object.defineProperty(res, 'url', { value: url })
      Object.defineProperty(res, 'redirected', { value: hop > 0 })
      return res
    }
    throw new TypeError('fetch failed', { cause: new Error('zu viele Weiterleitungen') })
  }
  return { fetch: fetchFn as typeof fetch, unknown, requests }
}
