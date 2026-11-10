import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { augmentedPath, BridgeClient, BridgeDown, BridgeError, bridgeCommand, Cancelled, splitArgs } from '../src/main/bridge'

const fake = () => {
  const c = new BridgeClient({ cmd: process.execPath, args: [join(__dirname, 'fake-bridge.cjs')] })
  c.start()
  return c
}

describe('BridgeClient (main process ↔ bridge child)', () => {
  it('requests, results and events in order', async () => {
    const c = fake()
    const h = await c.call<{ protocol: number; units: string }>('hello', { units: 'utf16' })
    expect(h.protocol).toBe(1)
    expect(h.units).toBe('utf16')
    const events: unknown[] = []
    const r = await c.call<{ echo: string; umlaut: string }>('echo', { text: 'x', n: 3 }, (e) => events.push(e))
    expect(r).toEqual({ echo: 'x', umlaut: 'Ä§ü' })
    expect(events).toEqual([{ i: 0 }, { i: 1 }, { i: 2 }])
    await c.close()
  })

  it('parallel requests get their own answers', async () => {
    const c = fake()
    const rs = await Promise.all([1, 2, 3, 4, 5].map((n) => c.call<{ echo: string }>('echo', { text: `t${n}` })))
    expect(rs.map((r) => r.echo)).toEqual(['t1', 't2', 't3', 't4', 't5'])
    await c.close()
  })

  it('bridge errors carry message, type and op', async () => {
    const c = fake()
    const e = await c.call<never>('fail').catch((x: BridgeError) => x)
    expect(e).toBeInstanceOf(BridgeError)
    expect(e.message).toBe('kaputt')
    expect(e.type).toBe('RisError')
    expect(e.op).toBe('fail')
    await c.close()
  })

  it('cancel ends a request locally and sends {cancel: id}', async () => {
    const c = fake()
    const h = c.request('slow')
    h.cancel()
    await expect(h.result).rejects.toBeInstanceOf(Cancelled)
    // the bridge is still usable
    expect((await c.call<{ echo: string }>('echo', { text: 'ok' })).echo).toBe('ok')
    await c.close()
  })

  it('ignores invalid lines and events without id', async () => {
    const c = fake()
    expect(await c.call('garbage')).toBe(true)
    await c.close()
  })

  it('a dying bridge fails pending requests with its last stderr line', async () => {
    const c = fake()
    let down: BridgeDown | null = null
    c.onDown = (e) => (down = e)
    const pending = c.request('slow').result.catch((e) => e)
    const died = await c.call<never>('die').catch((e: BridgeDown) => e)
    expect(died).toBeInstanceOf(BridgeDown)
    expect(died.message).toContain('No module named ris_core')
    expect(await pending).toBeInstanceOf(BridgeDown)
    expect(down).not.toBeNull()
    expect(c.alive).toBe(false)
    await expect(c.call('hello')).rejects.toBeInstanceOf(BridgeDown)
  })

  it('a missing executable is reported, not thrown', async () => {
    const c = new BridgeClient({ cmd: '/nonexistent/uv-binary', args: [] })
    c.start()
    const e = await c.call('hello').catch((x) => x)
    expect(e).toBeInstanceOf(BridgeDown)
  })
})

describe('bridge command', () => {
  it('default: uv run --project <repo>', () => {
    expect(bridgeCommand('/r', '')).toEqual({ cmd: 'uv', args: ['run', '--quiet', '--project', '/r', 'python', '-m', 'ris_core.bridge'] })
  })
  it('RIS_BRIDGE replaces the command line (quotes kept together)', () => {
    expect(bridgeCommand('/r', '"/a b/python" -m ris_core.bridge')).toEqual({ cmd: '/a b/python', args: ['-m', 'ris_core.bridge'] })
    expect(splitArgs("x 'y z' \"\"")).toEqual(['x', 'y z', ''])
  })
  it('augmented PATH adds the usual uv locations once', () => {
    const p = augmentedPath('/usr/bin', '/home/u')
    expect(p.split(':').filter((x) => x === '/usr/bin')).toHaveLength(1)
  })
})
