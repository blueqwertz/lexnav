// Protocol envelope (bridge.py serve(), tests/test_bridge.py::test_hello_parse_and_errors and
// ::test_cancel_ends_request_without_result) on the TypeScript endpoint.

import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'

import { CoreError, createDispatch, type OpTable } from '../src/core.ts'
import { createEndpoint } from '../src/protocol/endpoint.ts'
import type { ServerMessage } from '../src/protocol/wire.ts'

interface Ctx {
  started: string[]
}

function setup(ops: Partial<OpTable<Ctx>>) {
  const ctx: Ctx = { started: [] }
  const out: ServerMessage[] = []
  const ep = createEndpoint(createDispatch(ctx, ops), (m) => out.push(JSON.parse(JSON.stringify(m)) as ServerMessage))
  const send = (v: unknown) => ep.receive(typeof v === 'string' ? v : JSON.stringify(v))
  return { ctx, out, ep, send }
}

const tick = () => sleep(5)

describe('endpoint', () => {
  it('answers unknown ops, unported ops, broken JSON and non-objects', async () => {
    const { out, send } = setup({})
    send({ id: '1', op: 'nope', data: {} })
    send({ id: '2', op: 'hello' })
    send('{kaputt')
    send('[1, 2]')
    send('   ')
    await tick()
    expect(out).toEqual([
      { id: null, error: expect.stringMatching(/^ungültiges JSON: /), error_type: 'ProtocolError' },
      { id: null, error: 'ungültige Anfrage: kein JSON-Objekt', error_type: 'ProtocolError' },
      { id: '1', error: 'Unbekannter Befehl: nope', error_type: 'ValueError' },
      { id: '2', error: 'hello ist im TypeScript-Kern noch nicht portiert', error_type: 'NotPorted' }
    ])
  })

  it('sends events before the result and errors with their source', async () => {
    const { out, send } = setup({
      session_headings: async (_ctx, data, emit) => {
        emit({ headings: [{ index: 1, heading: 'Frist', label: '§ 1  Frist' }] })
        return { done: true }
      },
      citation: async () => {
        throw new CoreError('Findok derzeit nicht erreichbar', 'SourceUnavailable', 'Findok')
      },
      settings: async () => {
        throw new TypeError('kaputt')
      }
    })
    send({ id: 'h', op: 'session_headings', data: { key: '1' } })
    send({ id: 'c', op: 'citation', data: { doc_id: 'x' } })
    send({ id: 's', op: 'settings' })
    await tick()
    expect(out).toEqual([
      { id: 'h', event: { headings: [{ index: 1, heading: 'Frist', label: '§ 1  Frist' }] } },
      { id: 'h', result: { done: true } },
      { id: 'c', error: 'Findok derzeit nicht erreichbar', error_type: 'SourceUnavailable', source: 'Findok' },
      { id: 's', error: 'kaputt', error_type: 'TypeError' }
    ])
  })

  it('passes Python-falsy data as {}', async () => {
    const seen: unknown[] = []
    const { send } = setup({
      settings: async (_ctx, data) => {
        seen.push(data)
        return {}
      }
    })
    for (const data of [null, 0, '', false, [], {}]) send({ id: String(seen.length) + Math.random(), op: 'settings', data })
    send({ id: 'x', op: 'settings', data: { keys: ['theme'] } })
    await tick()
    expect(seen).toEqual([{}, {}, {}, {}, {}, {}, { keys: ['theme'] }])
  })

  it('cancel ends a request without a reply; an active id is refused', async () => {
    let release: () => void = () => {}
    const { out, send, ep } = setup({
      search: (_ctx, _data, _emit, signal) =>
        new Promise((resolve, reject) => {
          release = () => resolve({} as never)
          signal.addEventListener('abort', () => reject(signal.reason))
        }),
      ping: async () => ({ pong: true, t: 1 })
    })
    // cancelled in the same chunk: the op never starts
    send({ id: 's', op: 'search', data: { text: 'x' } })
    send({ cancel: 's' })
    send({ id: 'p', op: 'ping' })
    await tick()
    expect(out).toEqual([{ id: 'p', result: { pong: true, t: 1 } }])

    // running: a second request with its id is refused, cancel later ends it silently
    send({ id: 'd', op: 'search', data: { text: 'x' } })
    await tick()
    send({ id: 'd', op: 'search', data: { text: 'x' } })
    await tick()
    expect(out.at(-1)).toEqual({ id: 'd', error: 'Anfrage-ID bereits aktiv', error_type: 'ProtocolError' })
    send({ cancel: 'd' })
    send({ cancel: 'unbekannt' })
    release()
    await tick()
    expect(out.filter((m) => m.id === 'd')).toHaveLength(1)

    // the id is free again
    send({ id: 'd', op: 'ping' })
    await tick()
    expect(out.at(-1)).toEqual({ id: 'd', result: { pong: true, t: 1 } })
    await ep.close()
  })

  it('close aborts what is still running', async () => {
    const { ep, send, out } = setup({
      search: (_ctx, _data, _emit, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    })
    send({ id: 'a', op: 'search', data: { text: 'x' } })
    await tick()
    await ep.close()
    expect(out).toEqual([])
  })
})
