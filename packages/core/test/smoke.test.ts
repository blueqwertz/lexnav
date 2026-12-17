// Smoke test of the TypeScript core against the real sources (RIS, network), without a window.
// Run with pnpm smoke. Uses a fresh in-memory database.
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Core } from '../src/runtime/core.ts'
import { Store } from '../src/runtime/store.ts'
import { caller } from './core-caller.ts'

const on = !!process.env.RIS_SMOKE

describe.runIf(on)('smoke: TypeScript core ↔ real sources', () => {
  it('hello, parse, search 879 abgb, session_open, Strg+F, history, cancel', async () => {
    const core = new Core(new Store(':memory:'), { env: { ...process.env, RIS_NAVIGATOR_AI: 'off' } })
    const c = caller(core)
    const hello = await c.call<any>('hello', { units: 'utf16', client: 'ris-desktop-smoke', protocol: 1 })
    expect(hello.protocol).toBe(1)
    expect(hello.units).toBe('utf16')
    expect(hello.ops).toContain('item_copy')
    console.log('core', hello.version, 'db', hello.db, 'ai', JSON.stringify(hello.ai))

    const parsed = await c.call<any>('parse', { text: '879 abgb' })
    expect(parsed.queries[0].kind).toBe('norm')
    expect(parsed.queries[0].badge_label).toBe('Gesetz')

    const out = await c.call<any>('search', { text: '879 abgb', context: {} })
    expect(out.ok).toBe(true)
    expect(out.open_hit?.section).toBe('§ 879')
    const opened = await c.call<any>('session_open', { law: out.law, focus: out.open_hit, resume: false })
    const key = opened.session.key
    const entry = opened.session.entries[opened.index]
    expect(entry.section).toBe('§ 879')
    const doc = opened.docs.find((d: any) => d.index === opened.index).doc
    expect(doc.blocks.some((b: any) => /guten\s+Sitten/.test(b.text))).toBe(true)
    console.log('session', key, opened.session.entries.length, 'entries, complete:', opened.session.complete)

    const toc = await c.call<any>('session_toc', { key })
    expect(toc.entries.length).toBeGreaterThan(1000)

    const events: unknown[] = []
    const result = await c.call<{ matches: number }>('doc_search', { doc_id: doc.doc_id, text: 'guten Sitten' }, (event) => events.push(event))
    expect(result.matches).toBeGreaterThan(0)
    expect(events.flat()[0]).toHaveProperty('excerpt')

    const versions = await c.call<any[]>('norm_history', { doc_id: doc.doc_id })
    expect(versions.length).toBeGreaterThan(0)
    expect(versions.some((v) => v.current)).toBe(true)

    const refs = await c.call<any[]>('references', { key, doc_id: doc.doc_id })
    expect(refs.some((h) => h.meta?.history)).toBe(true)

    // cancel: a whole-law search ends without a result, the core stays usable
    const h = c.request('session_search', { key, start: doc.doc_id, text: 'qqxyzzy' })
    setTimeout(() => h.cancel(), 50)
    await expect(h.result).rejects.toThrow('abgebrochen')
    expect((await c.call<any>('ping')).pong).toBe(true)
    core.close()
  }, 180_000)
})

describe.runIf(on)('smoke GZ: case-number search against the real sources', () => {
  it('ogh 6 ob: 6Ob hits, newest first, no AI fallback message', async () => {
    const core = new Core(new Store(':memory:'), { env: { ...process.env, RIS_NAVIGATOR_AI: 'off' } })
    const c = caller(core)
    try {
      const out = await c.call<any>('search', { text: 'ogh 6 ob', context: {} })
      expect(out.ok).toBe(true)
      expect(out.hits.length).toBeGreaterThan(0)
      for (const h of out.hits) expect(String(h.gz).replace(/ /g, '').startsWith('6Ob')).toBe(true)
      const dates: string[] = out.hits.map((h: any) => h.date)
      for (let i = 1; i < dates.length; i++) expect(dates[i] <= dates[i - 1]).toBe(true)
      expect(String(out.message ?? '')).not.toContain('KI aus')
    } finally {
      core.close()
    }
  }, 60_000)

  it('vwgh ra 2023/01: Ra 2023/01 hits', async () => {
    const core = new Core(new Store(':memory:'), { env: { ...process.env, RIS_NAVIGATOR_AI: 'off' } })
    const c = caller(core)
    try {
      const out = await c.call<any>('search', { text: 'vwgh ra 2023/01', context: {} })
      expect(out.hits.length).toBeGreaterThan(0)
      for (const h of out.hits) expect(String(h.gz).startsWith('Ra 2023/01')).toBe(true)
    } finally {
      core.close()
    }
  }, 60_000)
})

describe.runIf(!on)('smoke (skipped)', () => {
  it('set RIS_SMOKE=1 to run against the real sources', () => {
    expect(join('a', 'b')).toBe('a/b')
  })
})
