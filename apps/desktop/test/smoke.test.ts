// Smoke test of the main process' bridge client against the real bridge (uv run … ris_core.bridge),
// without a window. Network (RIS) needed for the search part. Run: RIS_SMOKE=1 pnpm smoke
// Uses RIS_NAVIGATOR_DB if set (point it to a copy – it writes history/positions).
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BridgeClient, bridgeCommand } from '../src/main/bridge'
import { findRepo } from '../src/main/repo'

const on = !!process.env.RIS_SMOKE
const repo = findRepo(resolve(__dirname, '..'))

describe.runIf(on)('smoke: main-process client ↔ real bridge', () => {
  it('hello, parse, search 879 abgb, session_open, Strg+F, history, cancel', async () => {
    const c = new BridgeClient(bridgeCommand(repo, process.env.RIS_BRIDGE))
    c.start()
    const hello = await c.call<any>('hello', { units: 'utf16', client: 'ris-desktop-smoke', protocol: 1 })
    expect(hello.protocol).toBe(1)
    expect(hello.units).toBe('utf16')
    expect(hello.ops).toContain('item_copy')
    console.log('bridge', hello.version, 'db', hello.db, 'ai', JSON.stringify(hello.ai))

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

    const events: any[] = []
    const done = await c.call<any>('session_search', { key, start: doc.doc_id, text: 'guten Sitten' }, (e) => events.push(e))
    const hits = events.filter(Array.isArray).flat()
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]).toHaveProperty('excerpt')
    console.log('Strg+F', done.matches, 'hits,', done.checked, 'checked')

    const versions = await c.call<any[]>('norm_history', { doc_id: doc.doc_id })
    expect(versions.length).toBeGreaterThan(0)
    expect(versions.some((v) => v.current)).toBe(true)

    const refs = await c.call<any[]>('references', { key, doc_id: doc.doc_id })
    expect(refs.some((h) => h.meta?.history)).toBe(true)

    // cancel: a whole-law search ends without a result, the bridge stays usable
    const h = c.request('session_search', { key, start: doc.doc_id, text: 'Vertrag' })
    setTimeout(() => h.cancel(), 50)
    await expect(h.result).rejects.toThrow('abgebrochen')
    expect((await c.call<any>('ping')).pong).toBe(true)
    await c.close()
  }, 180_000)
})

describe.runIf(!on)('smoke (skipped)', () => {
  it('set RIS_SMOKE=1 to run against the real bridge', () => {
    expect(join('a', 'b')).toBe('a/b')
  })
})
