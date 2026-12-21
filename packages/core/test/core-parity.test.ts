// Parity of the TypeScript core with the Python core it replaces (packages/ris_core).
// test/golden/core-golden.json.gz holds the Python core's outputs (scripts/record-core-parity.py):
// offline cases (quick-search rules, XML/HTML converters, diffs, Fassungen, Jev routing, Strg+F)
// and a recorded scenario of bridge ops whose HTTP answers are replayed here – the TypeScript
// core must give the same results for the same answers.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { Core, blockHits, excerptOf, findDesignations, findSections, outlineOf, searchPattern, serQuery } from '../src/runtime/core.ts'
import * as eurlex from '../src/runtime/eurlex.ts'
import * as findok from '../src/runtime/findok.ts'
import * as hist from '../src/runtime/history.ts'
import { htmlBlocks } from '../src/runtime/htmlblocks.ts'
import * as jev from '../src/runtime/jev.ts'
import { candidates } from '../src/runtime/lawcatalog.ts'
import { B, Doc, H, type Block, type Document } from '../src/runtime/models.ts'
import { affectedLaws } from '../src/runtime/parlament.ts'
import { parse } from '../src/runtime/query.ts'
import { pyJson, Store } from '../src/runtime/store.ts'
import { Resp } from '../src/runtime/net.ts'
import { Navigator, tocEntry } from '../src/runtime/service.ts'
import { decisionBlocks, genericBlocks, lawBlocks } from '../src/runtime/xmlparse.ts'
import metadata from '../package.json' with { type: 'json' }
import { caller } from './core-caller.ts'

const G = JSON.parse(gunzipSync(readFileSync(join(__dirname, 'golden', 'core-golden.json.gz'))).toString('utf8'))
const O = G.offline

const bl = (bs: Block[]) => bs.map((b) => [b.style, b.text, b.indent])

// Intended deviations from the Python core: Geschäftszahlen after a court word (gz-query.test.ts)
const PARSE_DEVIATIONS: Record<string, unknown> = {
  'vwgh 2020/01/0001': { kind: 'decision', court: 'Vwgh', gz: '2020/01/0001', note: 'GZ VwGH' }
}

describe('quick-search rules (parse)', () => {
  it.each(O.parse as [string, unknown[]][])('%s', (text, want) => {
    if (text in PARSE_DEVIATIONS) expect(parse(text)[0]).toMatchObject(PARSE_DEVIATIONS[text] as object)
    else expect(parse(text).map(serQuery)).toEqual(want)
  })
})

describe('RIS XML → blocks', () => {
  for (const [name, c] of Object.entries<any>(O.xml)) {
    it(name, () => {
      const [b, meta, heading] = lawBlocks(c.xml)
      expect([bl(b), meta, heading]).toEqual(c.law)
      expect(bl(decisionBlocks(c.xml))).toEqual(c.decision)
      expect(bl(genericBlocks(c.xml))).toEqual(c.generic)
    })
  }
})

describe('EUR-Lex HTML → blocks, sections; HTML → blocks', () => {
  const files = readFileSync
  for (const [name, c] of Object.entries<any>(O.eu)) {
    it(name, () => {
      const html = files(join(__dirname, '..', '..', '..', 'tests', 'fixtures', 'eu', name), 'utf8')
      const bs = eurlex.euBlocks(html)
      expect(bl(bs)).toEqual(c.blocks)
      expect(eurlex.sections(bs).map((s) => [s.key, s.label, s.num, s.heading, bl(s.blocks)])).toEqual(c.sections)
      expect(bl(htmlBlocks(html))).toEqual(c.html_blocks)
    })
  }
})

function loadDoc(d: any): Document {
  const h = d.hit ? H(d.hit.doc_id, d.hit.kind, d.hit.title, d.hit.subtitle ?? '', { ...d.hit, meta: d.hit.meta || {} }) : null
  return Doc(d.doc_id, d.kind, d.title, d.blocks.map((b: any) => B(b.style, b.text, b.indent ?? 0)), h, d.heading ?? null)
}

describe('Fassungsvergleich: diff + side-by-side', () => {
  for (const [name, c] of Object.entries<any>(O.compare)) {
    it(name, () => {
      for (const p of c.pairs) {
        const a = loadDoc(c.data.docs[p.a])
        const b = loadDoc(c.data.docs[p.b])
        expect(hist.alignGroups(a.blocks, b.blocks)).toEqual(p.groups)
        const d = hist.diffDocs(a, b)
        expect(d).toEqual(p.diff)
        const [doc, marks] = hist.diffDocument(d, 'T', b.hit)
        expect(bl(doc.blocks)).toEqual(p.doc)
        expect(marks).toEqual(p.marks)
        const [rd, ld, sm] = hist.sideDocuments(hist.sideBySide(a, b), 'T', b.hit)
        expect(bl(rd.blocks)).toEqual(p.right)
        expect(bl(ld.blocks)).toEqual(p.left)
        expect(sm).toEqual(p.side_marks)
      }
    })
  }
})

describe('Fassungen, Kundmachung, betroffene Gesetze', () => {
  for (const [name, c] of Object.entries<any>(O.history)) {
    it(name, () => {
      const hits = hist.parseVersionsFixture(c.data)
      expect(hist.versionsJson(hist.versionsFromHits(hits, c.section, null, c.today))).toEqual(c.versions)
    })
  }
  it('Kundmachungsorgan', () => {
    for (const [k, want] of O.kundmachung) {
      const km = hist.parseKundmachung(k)
      expect(km === null ? null : { stamm: hist.serRef(km.stamm), last: hist.serRef(km.last), line: hist.changeLine(km, '2026-01-01') }).toEqual(want)
    }
  })
  it('affected laws of an RV', () => {
    for (const [d, want] of O.affected) expect(affectedLaws(d)).toEqual(want)
  })
})

describe('Jev: request, cache key, routing', () => {
  for (const c of O.jev) {
    it(c.text, () => {
      const ctxKeys = [c.ctx.offenes_gesetz, ...(c.ctx.griffband || []), ...(c.ctx.zuletzt_gesetze || [])].filter(Boolean)
      const laws = candidates(c.text, [], ctxKeys)
      expect(laws.map((x) => x.key)).toEqual(c.laws)
      const [state, questions, secs] = jev.buildRequest(c.text, c.ctx, laws)
      expect(state).toEqual(c.state)
      expect(questions).toEqual(c.questions)
      expect(secs).toEqual(c.secs)
      // the answer cache stays valid: the same key as the Python core
      const it2 = new jev.Interpreter(null, 'jev-1.14.0', 1.5, { TYPESAFE_API_KEY: 'x' })
      expect((it2 as any).cacheKey(state, questions)).toBe(c.key)
      const res = jev.interpret(c.text, c.answers, laws, secs, c.ctx)
      expect(res.route).toBe(c.route)
      expect(res.candidates.map((x) => ({ query: serQuery(x.query), p: x.p, kind: x.kind }))).toEqual(c.candidates)
      expect(jev.summary(res)).toBe(c.summary)
    })
  }
})

describe('Strg+F / Strg+G helpers', () => {
  it('block hits and outline', () => {
    for (const c of O.find) {
      const [b] = lawBlocks(O.xml[c.doc].xml)
      const doc = Doc(c.doc, 'norm', c.doc, b)
      const pat = searchPattern(c.q)
      expect(blockHits(doc, pat, c.q, false, new Set()), `${c.doc} ${c.q}`).toEqual(c.hits)
      expect(blockHits(doc, pat, c.q, true, new Set(b.slice(0, 2).map((x) => x.text))), `${c.doc} ${c.q} toc`).toEqual(c.hits_toc)
      expect(outlineOf(doc)).toEqual(c.outline)
    }
  })
  it('find sections / designations', () => {
    const rows: [string, string | null][] = [['§ 1', '1'], ['§ 2', '2'], ['§ 25', '25'], ['§ 25a', '25a'], ['§ 879', '879'], ['§ 879a', '879a'], ['Art. 7', '7'],
      ['Artikel VII', null], ['Anlage 2', null], ['2.2 Liebhaberei', null], ['Erläuterungen', null]]
    const entries = rows.map(([s, n], i) => tocEntry(`d${i}`, s, n))
    for (const [t, secs, des] of O.sections) {
      expect(findSections(entries, t), t).toEqual(secs)
      expect(findDesignations(entries, t), t).toEqual(des)
    }
  })
  it('excerpt', () => {
    expect(excerptOf('a'.repeat(100) + 'XYZ' + 'b'.repeat(100), 100, 103)).toEqual(['…' + 'a'.repeat(48) + 'XYZ' + 'b'.repeat(78) + '…', 49, 52])
  })
})

// ====================================================================== replayed scenario
const R = G.replay
const DROP = new Set<string>([...G.drop, 'db'])

function normKey(method: string, url: string, body: string | null, lang: string | null): string {
  const u = new URL(url)
  const t = R.today
  const year = t.slice(0, 4)
  const qs = [...u.searchParams.entries()].map(([k, v]) => [k, k === 'gueltigkeitRequest.jahr' ? (v === year ? 'YEAR' : v) : v.replaceAll(t, 'TODAY')])
  qs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  let k = `${method} ${u.protocol}//${u.host}${u.pathname}?` + qs.map(([a, b]) => `${a}=${b}`).join('&')
  if (body) k += ' ' + pyJson(JSON.parse(body), true)
  if (lang) k += ` lang=${lang}`
  return k
}

function recordedKey(k: string): string {
  return k.replaceAll(R.today, 'TODAY')
    .replace(/^GET http:\/\/publications\.europa\.eu\//, 'GET https://publications.europa.eu/')
    .replace('https://ris.bka.gv.at/Dokumente/Bundesnormen/', 'https://ogd.ris.bka.gv.at/Dokumente/Bundesnormen/')
}

const responses = new Map<string, any>(Object.entries(R.responses).map(([k, v]) => [recordedKey(k), v]))
const missing: string[] = []

async function replayFetch(input: string, init?: RequestInit): Promise<Response> {
  let url = input
  let method = init?.method ?? 'GET'
  for (let hop = 0; hop < 6; hop++) {
    const h = new Headers(init?.headers)
    const lang = url.includes('publications.europa.eu/resource') ? h.get('accept-language') : null
    const key = normKey(method, url, method === 'POST' ? ((init?.body as string) ?? null) : null, lang)
    const rec = responses.get(key)
    if (!rec) {
      missing.push(key)
      throw new TypeError('fetch failed', { cause: new Error(`not recorded: ${key}`) })
    }
    const loc = rec.headers?.location
    if (init?.redirect !== 'manual' && [301, 302, 303, 307, 308].includes(rec.status) && loc) {
      url = new URL(loc, url).toString()
      if (rec.status === 303) method = 'GET'
      continue
    }
    const empty = rec.status === 204 || rec.status === 304
    return new Response(empty ? null : rec.body, { status: rec.status, headers: rec.headers })
  }
  throw new TypeError('too many redirects')
}

function clean(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(clean)
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) if (!DROP.has(k)) out[k] = clean(x)
    return out
  }
  return v
}

/** path and values of the first difference (readable failure messages) */
function firstDiff(a: unknown, b: unknown, path = ''): string {
  if (JSON.stringify(a) === JSON.stringify(b)) return ''
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)])
    for (const k of keys) {
      const d = firstDiff((a as any)[k], (b as any)[k], `${path}.${k}`)
      if (d) return d
    }
  }
  return `${path}: got ${JSON.stringify(a)?.slice(0, 400)} want ${JSON.stringify(b)?.slice(0, 400)}`
}

const canon = (xs: unknown[]) => xs.map((x) => JSON.stringify(clean(x))).sort()

describe('replayed scenario: same ops, same answers, same results', () => {
  it(`${R.steps.length} steps`, async () => {
    const store = new Store(':memory:')
    let time = Date.parse(`${R.today}T12:00:00`)
    const core = new Core(store, { fetch: replayFetch, env: { RIS_NAVIGATOR_AI: 'off' }, clock: () => time++ })
    const c = caller(core)
    const failures: string[] = []
    for (const [n, step] of (R.steps as any[]).entries()) {
      const events: unknown[] = []
      let got: unknown
      let err: any = null
      try {
        got = await c.call(step.op, step.data, (e) => events.push(e))
      } catch (e) {
        err = e
      }
      const where = `#${n} ${step.op} ${JSON.stringify(step.data).slice(0, 80)}`
      if (step.error) {
        if (!err) failures.push(`${where}: expected ${step.error}: ${step.message}, got a result`)
        else if (err.type !== step.error || err.message !== step.message) failures.push(`${where}: error ${err.type}: ${err.message} ≠ ${step.error}: ${step.message}`)
        continue
      }
      if (err) {
        failures.push(`${where}: ${err.type ?? err.name}: ${err.message}`)
        continue
      }
      // deliberate difference: Python titled a reopened § without section 'None'
      if (step.result?.doc?.title === 'None') {
        step.result.doc.title = (got as any)?.doc?.title
        step.result.doc.reference = (got as any)?.doc?.reference
        step.result.doc.citation = (got as any)?.doc?.citation
      }
      // The recording predates the current release. Check its versioned fields against package metadata.
      let expected = step.result
      if (step.op === 'hello') expected = { ...expected, version: metadata.version }
      if (step.op === 'data_export') expected = { ...expected, app: metadata.version }
      try {
        expect(clean(got)).toEqual(clean(expected))
        expect(canon(events)).toEqual(canon(step.events))
      } catch (e) {
        failures.push(`${where}:\n${String((e as Error).message).slice(0, 300)}\n${firstDiff(clean(got), clean(expected))}`)
      }
    }
    core.close()
    expect([...new Set(missing)], 'Requests absent from the recording').toEqual([])
    expect(failures, failures.join('\n\n')).toEqual([])
  }, 120_000)
})

it.each([
  ['EStR', 'EStR 2000'], ['estr', 'EStR 2000'], ['EStR 2000', 'EStR 2000'], ['VPR', 'VPR 2021'],
  ['gmsr', 'GMSR'], ['EStR 1988', null], ['ESt', null], ['', null], ['  ', null]
])('matches the Findok Richtlinie %j', (name, want) => {
  expect(findok.matchRichtlinie(name, ['EStR 2000', 'VPR 2010', 'VPR 2021', 'GMSR'])).toBe(want)
})

it('resolves a Richtlinie from the Findok list when the search is down', async () => {
  const store = new Store(':memory:')
  try {
    const nav = new Navigator(store, { env: { RIS_NAVIGATOR_AI: 'off' } })
    const list = [{ konsehs: [{ abkuerzung: null, titel: 'EStR 2000, Einkommensteuerrichtlinien 2000' }, 'kaputt', { titel: null }] }, null, { konsehs: 'kaputt' }]
    const estr = {
      konsehId: 'k1', titel: 'EStR 2000, Einkommensteuerrichtlinien 2000',
      inhaltsdokumentData: { ueberschriften: [{ segmentId: 's1', linkText: '2.2 Liebhaberei', randzahlen: '(Rz 100 - 110)' }] }
    }
    const urls: string[] = []
    vi.spyOn(nav.http, 'get').mockImplementation(async (url, opts) => {
      const abkz = (opts?.params as Record<string, string> | undefined)?.abkz
      urls.push(url + (abkz ? `?${abkz}` : ''))
      const reply = url.endsWith('/richtlinien/materieGruppe') ? list : abkz === 'EStR 2000' ? estr : null
      return new Resp(reply ? 200 : 404, new Headers(), url, reply ? JSON.stringify(reply) : '')
    })
    vi.spyOn(nav.http, 'stream').mockImplementation(async (url) => ({ response: { status: 404, url } as never, abort: () => {} }) as never)
    let out = await nav.search('EStR Rz 102', false, null)
    expect(out.open_hit?.doc_id).toBe('s1')
    expect(out.law?.abbr).toBe('EStR 2000')
    expect(urls.some(u => u.endsWith('/richtlinien/materieGruppe'))).toBe(true)
    urls.length = 0
    out = await nav.search('estr rz 105', false, null)
    expect(out.open_hit?.doc_id).toBe('s1')
    expect(urls.some(u => u.endsWith('/richtlinien/materieGruppe'))).toBe(false)
    out = await nav.search('GrEStR Rz 1', false, null)
    expect(out.open_hit).toBeFalsy()
    expect(out.message).toBe("Richtlinie 'GrEStR' nicht in Findok gefunden")
  } finally {
    store.close()
  }
})

it('stops a Jev request nobody waits for any more, without an error', async () => {
  let aborted = false
  const slow = ((_url: string, init: RequestInit) => new Promise((_, reject) => {
    init.signal!.addEventListener('abort', () => { aborted = true; reject(init.signal!.reason) })
  })) as never
  const llm = new jev.Interpreter(null, 'jev-1.14.0', 30, { TYPESAFE_API_KEY: 'x' }, slow)
  const cancel = new AbortController()
  const pending = llm.interpret('§ 879 ABGB Knebelung', null, [], cancel.signal)
  await new Promise(resolve => setTimeout(resolve, 0))
  cancel.abort()
  expect(await pending).toBeNull()
  expect(aborted).toBe(true)
  expect(llm.error_last).toBeNull()
  expect(llm.available).toBe(true)
})

it.each([
  ['§ 1325 und 1326 ABGB', 'norm', 'ABGB', '1325'], ['1325 und 1326 abgb', 'norm', 'ABGB', '1325'],
  ['ABGB 1325 bis 1328', 'norm', 'ABGB', '1325'], ['§§ 1325, 1326 ABGB', 'norm', 'ABGB', '1325'],
  ['§§ 1325-1328 ABGB', 'norm', 'ABGB', '1325'], ['§ 1325–1328 ABGB', 'norm', 'ABGB', '1325'],
  ['§ 1295ff ABGB', 'norm', 'ABGB', '1295'], ['§ 12f ABGB', 'norm', 'ABGB', '12f'], ['§ 3 Jahre', 'norm', 'Jahre', '3'],
  ['ABGB 200 Jahre', 'law', 'ABGB 200 Jahre', null], ['EStG 10000 Euro', 'law', 'EStG 10000 Euro', null],
  ['ABGB 5 %', 'law', 'ABGB 5 %', null], ['StGB 3 Jahre Haft', 'search', null, null]
])('reads %j like the Python core', (text, kind, law, section) => {
  const [q] = parse(text)
  expect([q.kind, q.law ?? null, q.section ?? null]).toEqual([kind, law, section])
})

it.each([
  ['Badegewässer-RL', 'eu'], ['Kommunalabwasser-Richtlinie', 'eu'], ['Quirl', 'law'], ['Lohnsteuerrichtlinie', 'law']
])('reads the EU directive %j like the Python core', (text, kind) => {
  const qs = parse(text)
  expect(qs[0].kind).toBe(kind)
  if (kind === 'eu') {
    expect([qs[0].badge, qs[0].text]).toEqual(['EU-RL', text.replace(/-(?:RL|Richtlinie)$/i, '') + ' Richtlinie'])
    expect(qs.slice(1).map(q => q.kind)).toEqual(['law', 'search'])
  }
})
