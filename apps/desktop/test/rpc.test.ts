import { describe, expect, it, vi } from 'vitest'
import { CancelledError, decodeError, errText, Rpc, RpcError, TimeoutError } from '../src/renderer/src/lib/rpc'
import { FakeBridge } from './fake'

describe('renderer RPC client', () => {
  it('routes events to the request that asked', async () => {
    const f = new FakeBridge()
      .on('a', (_d, emit) => (emit({ n: 1 }), emit({ n: 2 }), 'A'))
      .on('b', (_d, emit) => (emit({ n: 9 }), 'B'))
    const rpc = new Rpc(f)
    const ea: unknown[] = []
    const eb: unknown[] = []
    const [a, b] = await Promise.all([rpc.call('a', {}, { onEvent: (e) => ea.push(e) }), rpc.call('b', {}, { onEvent: (e) => eb.push(e) })])
    expect([a, b]).toEqual(['A', 'B'])
    expect(ea).toEqual([{ n: 1 }, { n: 2 }])
    expect(eb).toEqual([{ n: 9 }])
  })

  it('bridge errors keep their type (decoded from the IPC message)', async () => {
    const f = new FakeBridge().on('x', () => {
      throw new Error("Error invoking remote method 'bridge:call': Error: " + JSON.stringify({ message: 'nicht gefunden', type: 'KeyError' }))
    })
    const e = await new Rpc(f).call('x').catch((x) => x)
    expect(e).toBeInstanceOf(RpcError)
    expect(e.type).toBe('KeyError')
    expect(errText(e)).toBe('KeyError: nicht gefunden')
    expect(decodeError(new Error('Error: ' + JSON.stringify({ message: 'x', type: 'Cancelled' })), 'op')).toBeInstanceOf(CancelledError)
    expect(errText(new RpcError('weg', 'BridgeDown'))).toBe('weg')
  })

  it('abort cancels the request in the bridge (Esc in Quick Search)', async () => {
    const f = new FakeBridge()
    f.on('slow', () => new Promise(() => {}))
    const rpc = new Rpc(f)
    const ac = new AbortController()
    const p = rpc.call('slow', {}, { signal: ac.signal })
    ac.abort()
    await expect(p).rejects.toBeInstanceOf(CancelledError)
    expect(f.cancelled).toEqual([f.calls[0].rid])
  })

  it('timeout cancels too', async () => {
    vi.useFakeTimers()
    const f = new FakeBridge().on('slow', () => new Promise(() => {}))
    const p = new Rpc(f).call('slow', {}, { timeoutMs: 60_000 })
    vi.advanceTimersByTime(60_001)
    await expect(p).rejects.toBeInstanceOf(TimeoutError)
    await expect(p).rejects.toThrow('Zeitüberschreitung nach 60 s')
    expect(f.cancelled).toHaveLength(1)
    vi.useRealTimers()
  })
})
