import { expect, it, vi } from 'vitest'
import { CancelledError, Rpc } from '@/lib/rpc'
import { UNAUTHORIZED_CLOSE, WebSocketTransport } from '@/lib/websocket'

class Socket extends EventTarget {
  readyState = 0
  send = vi.fn<(message: string) => void>()

  open() {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  close(code = 1000) {
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code }))
  }

  reply(data: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }))
  }
}

it('routes concurrent results, events, typed errors and cancellation by request ID', async () => {
  const socket = new Socket()
  const transport = new WebSocketTransport('ws://localhost/rpc', () => socket as unknown as WebSocket)
  const off = transport.onConnection(() => {})
  const rpc = new Rpc(transport)
  socket.open()
  const event = vi.fn()
  const controller = new AbortController()
  const first = rpc.call('search', { query: 'ABGB' }, { onEvent: event, signal: controller.signal })
  const second = rpc.call('hello')
  expect(socket.send.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
    { id: 'r1', op: 'search', data: { query: 'ABGB' } }, { id: 'r2', op: 'hello', data: {} }
  ])
  socket.reply({ id: 'r2', result: false })
  await expect(second).resolves.toBe(false)
  socket.reply({ id: 'r1', event: { progress: 1 } })
  expect(event).toHaveBeenCalledWith({ progress: 1 })
  controller.abort()
  await expect(first).rejects.toBeInstanceOf(CancelledError)
  expect(socket.send).toHaveBeenLastCalledWith('{"cancel":"r1"}')
  socket.reply({ id: 'r1', event: { progress: 2 } })
  expect(event).toHaveBeenCalledTimes(1)
  const third = rpc.call('session_open')
  socket.reply({ id: 'r3', error: 'Ausfall', error_type: 'SourceUnavailable' })
  await expect(third).rejects.toMatchObject({ message: 'Ausfall', type: 'SourceUnavailable', op: 'session_open' })
  rpc.dispose()
  off()
})

it('rejects pending requests on disconnect and reconnects without replaying them', async () => {
  vi.useFakeTimers()
  try {
    const first = new Socket()
    const second = new Socket()
    const open = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
    const transport = new WebSocketTransport('wss://example.com/rpc', open)
    const states = vi.fn()
    const off = transport.onConnection(states)
    first.open()
    const pending = transport.call('a', 'run_query', {})
    first.close()
    await expect(pending).rejects.toMatchObject({ type: 'BridgeDown' })
    await expect(transport.call('b', 'hello', {})).rejects.toMatchObject({ type: 'BridgeDown' })
    vi.advanceTimersByTime(1_000)
    expect(open).toHaveBeenCalledTimes(2)
    second.open()
    expect(second.send).not.toHaveBeenCalled()
    expect(states.mock.calls.flat()).toEqual(['connecting', 'connected', 'disconnected', 'connected'])
    const next = transport.call('c', 'hello', {})
    second.reply({ id: 'c', result: null })
    await expect(next).resolves.toBeNull()
    off()
  } finally {
    vi.useRealTimers()
  }
})

it('does not reconnect after an unauthorized close and calls onUnauthorized', async () => {
  vi.useFakeTimers()
  try {
    const socket = new Socket()
    const open = vi.fn(() => socket as unknown as WebSocket)
    const onUnauthorized = vi.fn()
    const transport = new WebSocketTransport('wss://example.com/rpc', open, onUnauthorized)
    const states = vi.fn()
    const off = transport.onConnection(states)
    socket.open()
    const pending = transport.call('a', 'run_query', {})
    socket.close(UNAUTHORIZED_CLOSE)
    await expect(pending).rejects.toMatchObject({ type: 'BridgeDown' })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(open).toHaveBeenCalledTimes(1)
    expect(states.mock.calls.flat()).toEqual(['connecting', 'connected', 'disconnected'])
    off()
  } finally {
    vi.useRealTimers()
  }
})
