// The protocol state machine of one connection, independent of the transport: lines in,
// messages out. Same behaviour as serve() in bridge.py: every request runs on its own, events
// before the final reply, cancel ends a request without a reply, a second request with an
// active id and an unreadable line are ProtocolErrors. Transports (stdio, WebSocket, in-process,
// K.4) only move lines; they contain no domain logic.

import { CoreError, type Dispatch } from '../core.ts'
import type { ErrorMessage, RequestId, ServerMessage } from './wire.ts'

export interface Endpoint {
  /** one line of the client (a JSON object; blank lines are ignored) */
  receive(line: string): void
  /** One structured message from a host that already decoded it. */
  receiveMessage(message: unknown): void
  /** abort every running request and wait until they have ended */
  close(): Promise<void>
}

interface Running {
  abort: AbortController
  done: Promise<void>
}

type Key = string

function keyOf(id: RequestId): Key {
  return JSON.stringify(id ?? null)
}

export function errorReply(id: RequestId, err: unknown): ErrorMessage {
  if (err instanceof CoreError) {
    const reply: ErrorMessage = { id, error: err.message || err.type, error_type: err.type }
    if (err.source !== undefined) reply.source = err.source
    return reply
  }
  if (err instanceof Error) return { id, error: err.message || err.name, error_type: err.name }
  return { id, error: String(err), error_type: 'Error' }
}

/** `req.get("data") or {}` in Python: every falsy value becomes {} */
function pyFalsy(v: unknown): boolean {
  if (v === undefined || v === null || v === false || v === 0 || v === '') return true
  if (Array.isArray(v)) return v.length === 0
  return typeof v === 'object' && Object.keys(v).length === 0
}

export function createEndpoint(dispatch: Dispatch, send: (msg: ServerMessage) => void): Endpoint {
  const running = new Map<Key, Running>()

  function start(id: RequestId, op: string, data: unknown): void {
    const key = keyOf(id)
    const abort = new AbortController()
    const { signal } = abort
    const done = (async () => {
      // a cancel in the same chunk of lines comes before the op starts (as in Python)
      await Promise.resolve()
      try {
        if (signal.aborted) return
        const result = await dispatch(op, data, (event) => {
          if (!signal.aborted) send({ id, event })
        }, signal)
        if (!signal.aborted) send({ id, result })
      } catch (err) {
        if (!signal.aborted) send(errorReply(id, err))
      } finally {
        if (running.get(key)?.abort === abort) running.delete(key)
      }
    })()
    running.set(key, { abort, done })
  }

  function receiveMessage(msg: unknown): void {
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) {
      send({ id: null, error: 'ungültige Anfrage: kein JSON-Objekt', error_type: 'ProtocolError' })
      return
    }
    const req = msg as Record<string, unknown>
    if ('cancel' in req) {
      running.get(keyOf(req.cancel as RequestId))?.abort.abort()
      return
    }
    const id = (req.id ?? null) as RequestId
    if (running.has(keyOf(id))) {
      send({ id, error: 'Anfrage-ID bereits aktiv', error_type: 'ProtocolError' })
      return
    }
    const data = pyFalsy(req.data) ? {} : req.data
    start(id, typeof req.op === 'string' ? req.op : '', data)
  }

  return {
    receive(line) {
      const text = line.trim()
      if (!text) return
      let msg: unknown
      try {
        msg = JSON.parse(text)
      } catch (err) {
        send({ id: null, error: `ungültiges JSON: ${(err as Error).message}`, error_type: 'ProtocolError' })
        return
      }
      receiveMessage(msg)
    },
    receiveMessage,
    async close() {
      const all = [...running.values()]
      for (const r of all) r.abort.abort()
      await Promise.allSettled(all.map((r) => r.done))
    }
  }
}
