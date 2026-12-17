import { describe, it, expect } from 'vitest'
import { guardFetch, cacheFetch, type FetchFn } from '../src/sources.ts'

const HOST = 'data.example.test'
const hosts = new Set([HOST])

function urlText(input: string | URL | Request): string {
  if (input instanceof Request) return input.url
  return String(input)
}

/** Fake upstream: counts calls and answers with the given responder. */
function fakeInner(
  respond: (url: string, call: number) => Response | Promise<Response> = (url) => new Response(`body of ${url}`, { status: 200 })
): { fn: FetchFn; calls: string[] } {
  const calls: string[] = []
  const fn: FetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    void init
    const url = urlText(input)
    calls.push(url)
    return respond(url, calls.length)
  }
  return { fn, calls }
}

/** Manually resolved promise, to hold an upstream call open. */
function gate<T>(): { promise: Promise<T>; open: (value: T) => void; fail: (error: unknown) => void } {
  let open!: (value: T) => void
  let fail!: (error: unknown) => void
  const promise = new Promise<T>((resolve, reject) => {
    open = resolve
    fail = reject
  })
  return { promise, open, fail }
}

describe('guardFetch', () => {
  it('refuses hosts outside the allow-list without a network call', async () => {
    const inner = fakeInner()
    const guarded = guardFetch(inner.fn, { hosts })
    const url = 'https://evil.example.test/x'
    await expect(guarded(url)).rejects.toBeInstanceOf(TypeError)
    await expect(guarded(url)).rejects.toThrow(new TypeError('Quelle nicht erlaubt: evil.example.test'))
    expect(inner.calls).toEqual([])
  })

  it('refuses plain http, non-default ports and credentials', async () => {
    const inner = fakeInner()
    const guarded = guardFetch(inner.fn, { hosts })
    await expect(guarded(`http://${HOST}/x`)).rejects.toThrow('Quelle nicht erlaubt')
    await expect(guarded(`https://${HOST}:8443/x`)).rejects.toThrow('Quelle nicht erlaubt')
    await expect(guarded(`https://user:pw@${HOST}/x`)).rejects.toThrow('Quelle nicht erlaubt')
    expect(inner.calls).toEqual([])
  })

  it('allows an allow-listed https host, also with an explicit default port and upper-case host', async () => {
    const inner = fakeInner()
    const guarded = guardFetch(inner.fn, { hosts, rate: 0 })
    const response = await guarded(`https://${HOST.toUpperCase()}:443/x`)
    expect(response.status).toBe(200)
    expect(inner.calls).toHaveLength(1)
  })

  it('paces consecutive requests to the same source with a fake clock', async () => {
    let now = 0
    const sleeps: number[] = []
    const starts: number[] = []
    const inner = fakeInner(() => {
      starts.push(now)
      return new Response('ok', { status: 200 })
    })
    const guarded = guardFetch(inner.fn, {
      hosts,
      rate: 5, // 200 ms apart
      sourceOf: () => 'RIS',
      clock: () => now,
      sleep: async (ms) => {
        sleeps.push(ms)
        now += ms
      }
    })
    await guarded(`https://${HOST}/a`)
    await guarded(`https://${HOST}/b`)
    await guarded(`https://${HOST}/c`)
    expect(starts).toEqual([0, 200, 400])
    expect(sleeps).toEqual([200, 200])
  })

  it('does not pace requests of different sources against each other', async () => {
    let now = 0
    const sleeps: number[] = []
    const inner = fakeInner()
    const guarded = guardFetch(inner.fn, {
      hosts: new Set([HOST, 'other.example.test']),
      rate: 5,
      sourceOf: (host) => host,
      clock: () => now,
      sleep: async (ms) => {
        sleeps.push(ms)
        now += ms
      }
    })
    await guarded(`https://${HOST}/a`)
    await guarded(`https://other.example.test/a`)
    expect(sleeps).toEqual([])
    expect(inner.calls).toHaveLength(2)
  })
})

describe('cacheFetch', () => {
  it('answers a repeated GET from memory with one upstream call and the same body', async () => {
    const inner = fakeInner()
    const cache = cacheFetch(inner.fn)
    const url = `https://${HOST}/search?q=1`
    const first = await cache.fetch(url, { headers: { accept: 'application/json' } })
    const second = await cache.fetch(url, { headers: { accept: 'application/json' } })
    expect(await first.text()).toBe(`body of ${url}`)
    expect(await second.text()).toBe(`body of ${url}`)
    expect(inner.calls).toHaveLength(1)
    expect(cache.stats()).toMatchObject({ hits: 1, entries: 1 })
  })

  it('keys on the accept header', async () => {
    const inner = fakeInner()
    const cache = cacheFetch(inner.fn)
    const url = `https://${HOST}/x`
    await cache.fetch(url, { headers: { accept: 'text/html' } })
    await cache.fetch(url, { headers: { accept: 'application/json' } })
    expect(inner.calls).toHaveLength(2)
  })

  it('does not cache responses with set-cookie, non-200 status, POST or cookie/authorization requests', async () => {
    const url = `https://${HOST}/x`

    const withCookie = fakeInner(() => new Response('a', { status: 200, headers: { 'set-cookie': 'sid=1' } }))
    const cookieCache = cacheFetch(withCookie.fn)
    await cookieCache.fetch(url)
    await cookieCache.fetch(url)
    expect(withCookie.calls).toHaveLength(2)

    const notOk = fakeInner(() => new Response('gone', { status: 404 }))
    const notOkCache = cacheFetch(notOk.fn)
    await notOkCache.fetch(url)
    await notOkCache.fetch(url)
    expect(notOk.calls).toHaveLength(2)

    const post = fakeInner()
    const postCache = cacheFetch(post.fn)
    await postCache.fetch(url, { method: 'POST', body: 'x' })
    await postCache.fetch(url, { method: 'POST', body: 'x' })
    expect(post.calls).toHaveLength(2)

    const cookie = fakeInner()
    const cookieReqCache = cacheFetch(cookie.fn)
    await cookieReqCache.fetch(url, { headers: { cookie: 'sid=1' } })
    await cookieReqCache.fetch(url, { headers: { cookie: 'sid=1' } })
    expect(cookie.calls).toHaveLength(2)

    const auth = fakeInner()
    const authCache = cacheFetch(auth.fn)
    await authCache.fetch(url, { headers: { authorization: 'Bearer t' } })
    await authCache.fetch(url, { headers: { authorization: 'Bearer t' } })
    expect(auth.calls).toHaveLength(2)
    expect(authCache.stats().entries).toBe(0)
  })

  it('does not keep bodies larger than maxBody', async () => {
    const inner = fakeInner(() => new Response('x'.repeat(100), { status: 200 }))
    const cache = cacheFetch(inner.fn, { maxBody: 10 })
    const url = `https://${HOST}/big`
    expect(await (await cache.fetch(url)).text()).toHaveLength(100)
    expect(await (await cache.fetch(url)).text()).toHaveLength(100)
    expect(inner.calls).toHaveLength(2)
  })

  it('expires entries after the ttl', async () => {
    let now = 0
    const inner = fakeInner()
    const cache = cacheFetch(inner.fn, { ttl: 1000, clock: () => now })
    const url = `https://${HOST}/x`
    await cache.fetch(url)
    now = 999
    await cache.fetch(url)
    expect(inner.calls).toHaveLength(1)
    now = 1000
    await cache.fetch(url)
    expect(inner.calls).toHaveLength(2)
  })

  it('evicts the least recently used entry beyond maxEntries', async () => {
    const inner = fakeInner()
    const cache = cacheFetch(inner.fn, { maxEntries: 2 })
    const a = `https://${HOST}/a`
    const b = `https://${HOST}/b`
    const c = `https://${HOST}/c`
    await cache.fetch(a)
    await cache.fetch(b)
    await cache.fetch(c) // evicts a
    expect(cache.stats().entries).toBe(2)
    await cache.fetch(c)
    expect(inner.calls).toEqual([a, b, c])
    await cache.fetch(a) // evicted: upstream again, evicts b
    expect(inner.calls).toEqual([a, b, c, a])
  })

  it('keeps the recently used entry when evicting', async () => {
    const inner = fakeInner()
    const cache = cacheFetch(inner.fn, { maxEntries: 2 })
    const a = `https://${HOST}/a`
    const b = `https://${HOST}/b`
    const c = `https://${HOST}/c`
    await cache.fetch(a)
    await cache.fetch(b)
    await cache.fetch(a) // hit: a becomes most recently used
    await cache.fetch(c) // evicts b, not a
    await cache.fetch(a)
    expect(inner.calls).toEqual([a, b, c])
  })

  it('shares one upstream call between two concurrent identical requests', async () => {
    const held = gate<Response>()
    const inner = fakeInner(() => held.promise)
    const cache = cacheFetch(inner.fn)
    const url = `https://${HOST}/x`
    const p1 = cache.fetch(url)
    const p2 = cache.fetch(url)
    held.open(new Response('shared', { status: 200 }))
    const [r1, r2] = await Promise.all([p1, p2])
    expect(await r1.text()).toBe('shared')
    expect(await r2.text()).toBe('shared')
    expect(inner.calls).toHaveLength(1)
  })

  it('rejects an aborted waiter alone and leaves the leader untouched', async () => {
    const held = gate<Response>()
    const inner = fakeInner(() => held.promise)
    const cache = cacheFetch(inner.fn)
    const url = `https://${HOST}/x`
    const reason = new Error('waiter gave up')
    const controller = new AbortController()
    const leader = cache.fetch(url)
    const waiter = cache.fetch(url, { signal: controller.signal })
    controller.abort(reason)
    await expect(waiter).rejects.toBe(reason)
    held.open(new Response('done', { status: 200 }))
    expect(await (await leader).text()).toBe('done')
    expect(inner.calls).toHaveLength(1)
  })

  it('lets a waiter retry upstream when the leader fails', async () => {
    const first = gate<Response>()
    const inner = fakeInner((_url, call) => (call === 1 ? first.promise : new Response('second', { status: 200 })))
    const cache = cacheFetch(inner.fn)
    const url = `https://${HOST}/x`
    const leader = cache.fetch(url)
    const waiter = cache.fetch(url)
    first.fail(new TypeError('network down'))
    await expect(leader).rejects.toThrow('network down')
    expect(await (await waiter).text()).toBe('second')
    expect(inner.calls).toHaveLength(2)
  })

  it('lets a waiter retry upstream when the leader response is not cacheable', async () => {
    const first = gate<Response>()
    const inner = fakeInner((_url, call) =>
      call === 1 ? first.promise : new Response('fresh', { status: 200 })
    )
    const cache = cacheFetch(inner.fn)
    const url = `https://${HOST}/x`
    const leader = cache.fetch(url)
    const waiter = cache.fetch(url)
    first.open(new Response('private', { status: 200, headers: { 'set-cookie': 'sid=1' } }))
    expect(await (await leader).text()).toBe('private')
    expect(await (await waiter).text()).toBe('fresh')
    expect(inner.calls).toHaveLength(2)
  })
})

describe('guardFetch redirects', () => {
  it('checks every redirect hop against the allow-list', async () => {
    const calls: string[] = []
    const inner = (async (input: string | URL | Request) => {
      const url = String(input)
      calls.push(url)
      if (url === 'https://a.example/start') return new Response(null, { status: 302, headers: { location: '/next' } })
      if (url === 'https://a.example/next') return new Response(null, { status: 301, headers: { location: 'https://evil.example/x' } })
      return new Response('ok')
    }) as typeof fetch
    const guarded = guardFetch(inner, { hosts: new Set(['a.example']), rate: 0 })
    await expect(guarded('https://a.example/start')).rejects.toThrow('Quelle nicht erlaubt: evil.example')
    expect(calls).toEqual(['https://a.example/start', 'https://a.example/next'])
  })

  it('follows allowed redirects', async () => {
    const inner = (async (input: string | URL | Request) =>
      String(input).endsWith('/start') ? new Response(null, { status: 302, headers: { location: '/end' } }) : new Response('done')) as typeof fetch
    const guarded = guardFetch(inner, { hosts: new Set(['a.example']), rate: 0 })
    expect(await (await guarded('https://a.example/start')).text()).toBe('done')
  })
})
