// The golden-case checker itself (packages/core/test/golden): same matching and comparison
// rules as tests/golden_harness.py, so a red case means the core differs, not the checker.

import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { createCore, createDispatch, type CoreEnv } from '../src/core.ts'
import { OPS } from '../src/protocol/ops.ts'
import { createCassette, requestKey, type HttpEntry } from './golden/cassette.ts'
import { canonical, caseNames, expectedFinals, loadCase, normalized, PLACEHOLDER } from './golden/case.ts'
import { runCase } from './golden/run.ts'

// computed with request_key() of tests/golden_harness.py
const PYTHON_KEYS: [string, string, string | null, string][] = [
  ['GET', 'https://data.bka.gv.at/ris/api/v2.6/Bundesrecht?Titel=Fern-+und+Ausw%C3%A4rts&Applikation=BrKons&Seitennummer=1', null,
    'GET https://data.bka.gv.at/ris/api/v2.6/Bundesrecht?Applikation=BrKons&Seitennummer=1&Titel=Fern- und Auswärts'],
  ['get', 'https://Findok.BMF.gv.at/findok/api/volltext/abkz?abkz=EStR+2000', null,
    'GET https://findok.bmf.gv.at/findok/api/volltext/abkz?abkz=EStR 2000'],
  ['GET', 'https://publications.europa.eu/resource/cellar/5f2552c2-cc45-11e6/DOC_3', null,
    'GET https://publications.europa.eu/resource/cellar/5f2552c2-cc45-11e6/DOC_3'],
  ['GET', 'https://www.parlament.gv.at/gegenstand/XXVIII/I/1?json=true&b=&a=%20x', null,
    'GET https://www.parlament.gv.at/gegenstand/XXVIII/I/1?a= x&b=&json=true'],
  ['GET', 'https://h.example/a%20b/%C3%A4?z=1&a=2&a=1', null, 'GET https://h.example/a b/ä?a=1&a=2&z=1'],
  ['POST', 'https://h.example/x', '{"b": [1, "ä"], "a": {"d": null, "c": true}}',
    'POST https://h.example/x {"a": {"c": true, "d": null}, "b": [1, "ä"]}'],
  ['POST', 'https://h.example/form', 'b=2&a=%C3%A41', 'POST https://h.example/form a=ä1&b=2'],
  ['POST', 'https://h.example/text', 'kein formular', 'POST https://h.example/text kein formular']
]

describe('request keys', () => {
  it.each(PYTHON_KEYS)('%s %s', (method, url, body, key) => {
    expect(requestKey(method, url, body)).toBe(key)
  })

  it('every recorded request has a unique key', () => {
    for (const name of caseNames()) {
      const keys = loadCase(name).http.filter((e) => !e.prefix).map((e) => requestKey(e.method, e.url, e.body))
      expect(new Set(keys).size, name).toBe(keys.length)
    }
  })
})

describe('cassette', () => {
  const entries: HttpEntry[] = [
    { method: 'GET', url: 'https://a.example/old?x=1', status: 303, headers: { location: '/new' }, text: '' },
    { method: 'GET', url: 'https://a.example/new', status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
      gzip: gzipSync(Buffer.from('<p>ä</p>')).toString('base64') },
    { method: 'GET', url: 'https://down.example/', prefix: true, synthetic: 'Ausfall', status: 502, headers: {}, text: '' }
  ]

  it('follows redirects, unpacks gzip and answers prefixes', async () => {
    const c = createCassette(entries)
    const r = await c.fetch('https://a.example/old?x=1')
    expect([r.status, r.url, r.redirected, await r.text()]).toEqual([200, 'https://a.example/new', true, '<p>ä</p>'])
    expect((await c.fetch('https://down.example/api/x?y=2')).status).toBe(502)
    const manual = await c.fetch('https://a.example/old?x=1', { redirect: 'manual' })
    expect([manual.status, manual.headers.get('location')]).toEqual([303, '/new'])
  })

  it('fails like the network for unknown requests and honours abort', async () => {
    const c = createCassette(entries)
    await expect(c.fetch('https://a.example/other')).rejects.toThrow('fetch failed')
    expect(c.unknown).toEqual(['GET https://a.example/other'])
    const abort = new AbortController()
    abort.abort(new Error('weg'))
    await expect(c.fetch('https://a.example/new', { signal: abort.signal })).rejects.toThrow('weg')
  })

  it('replays every recorded body', () => {
    for (const name of caseNames()) {
      for (const e of loadCase(name).http) expect(e.gzip ?? e.text ?? e.base64, `${name} ${e.url}`).toBeDefined()
    }
  })
})

describe('golden files', () => {
  it('cover every op', () => {
    const covered = new Set(caseNames().flatMap((n) => loadCase(n).ops))
    expect(OPS.filter((op) => !covered.has(op))).toEqual([])
  })

  it('normalise machine-dependent fields and parser messages', () => {
    const data = loadCase('protocol')
    const step = data.steps[0]!
    const [hello] = normalized(data, step, step.expect)
    expect((hello!.result as Record<string, unknown>).db).toBe(PLACEHOLDER)
    expect((hello!.result as Record<string, unknown>).version).toBe(PLACEHOLDER)
    const raw = data.steps.find((s) => s.send.includes('{kaputt'))!
    expect(normalized(data, raw, [{ id: null, error: 'ungültiges JSON: Unexpected token k', error_type: 'ProtocolError' }]))
      .toEqual(normalized(data, raw, raw.expect))
  })

  it('compare unordered steps as a multiset with the final reply last', () => {
    const a = canonical([{ id: '1', event: 2 }, { id: '1', event: 1 }, { id: '1', result: 0 }], true)
    const b = canonical([{ id: '1', event: 1 }, { id: '1', event: 2 }, { id: '1', result: 0 }], true)
    expect(a).toEqual(b)
    expect(canonical([{ id: '1', event: 2 }, { id: '1', event: 1 }], false)).not.toEqual(canonical([{ id: '1', event: 1 }, { id: '1', event: 2 }], false))
  })

  it('wait for every final reply except cancelled requests', () => {
    const want = expectedFinals([{ id: 's', op: 'search' }, { cancel: 's' }, { id: 'p', op: 'ping' }, '{kaputt'])
    expect([...want]).toEqual([['"p"', 1], ['null', 1]])
  })
})

describe('runner', () => {
  it('replays a case against a core and finds the green steps', async () => {
    // a core that only knows ping (with the frozen clock): the ping steps of "cancel" are green
    const make = (env: CoreEnv) => ({
      dispatch: createDispatch(env, { ping: async (e) => ({ pong: true as const, t: e.clock.now() / 1000 }) })
    })
    const r = await runCase(loadCase('cancel'), make, 2000)
    expect(r.steps.map((s) => s.ok)).toEqual([false, true, false, true])
  })

  it('the K.1 core answers every op with NotPorted (golden cases red as allowed)', async () => {
    const r = await runCase(loadCase('protocol'), createCore, 2000)
    expect(r.ok).toBe(false)
    // only the envelope is green already: unknown op and unreadable line
    expect(r.steps.filter((s) => s.ok).map((s) => s.ops)).toEqual([['nope'], []])
  })
})
