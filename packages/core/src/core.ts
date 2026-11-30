// The core: ops as functions (ctx, data, emit, signal) → result. Everything a connection needs
// (sessions, loaded documents, offset unit, …) lives in its context, nothing in module
// variables, so the core can run in many serverless instances later (E17, docs/TS-CORE.md).
//
// K.1: only the frame. The ops follow in K.2–K.4; until then every op answers NotPorted.

import { isOp, type Op, type OpData, type OpEvent, type OpResult } from './protocol/ops.ts'
import type { ErrorType } from './protocol/wire.ts'

/** Wall clock, injectable (tests and golden cases freeze it). */
export interface Clock {
  /** milliseconds since the epoch */
  now(): number
}

/** What the core gets from its host: network, clock and configuration. */
export interface CoreEnv {
  fetch: typeof fetch
  clock: Clock
  env: Readonly<Record<string, string | undefined>>
}

export type Emit<E> = (event: E) => void

export type OpHandler<C, O extends Op> = (
  ctx: C,
  data: OpData<O>,
  emit: Emit<OpEvent<O>>,
  signal: AbortSignal
) => Promise<OpResult<O>>

export type OpTable<C> = { [O in Op]: OpHandler<C, O> }

/** An error the client sees as {error, error_type, source?}. */
export class CoreError extends Error {
  readonly type: ErrorType
  readonly source: string | undefined

  constructor(message: string, type: ErrorType, source?: string) {
    super(message)
    this.name = type
    this.type = type
    this.source = source
  }
}

export type Dispatch = (op: string, data: unknown, emit: Emit<unknown>, signal: AbortSignal) => Promise<unknown>

/** Dispatch of one connection: unknown ops are a ValueError (as in Python), known ops that
 * are not ported yet a NotPorted error. Request data is passed on unchecked. */
export function createDispatch<C>(ctx: C, ops: Partial<OpTable<C>>): Dispatch {
  return async (op, data, emit, signal) => {
    if (!isOp(op)) throw new CoreError(`Unbekannter Befehl: ${op}`, 'ValueError')
    const fn = ops[op] as OpHandler<C, Op> | undefined
    if (!fn) throw new CoreError(`${op} ist im TypeScript-Kern noch nicht portiert`, 'NotPorted')
    return fn(ctx, data as OpData<Op>, emit as Emit<OpEvent<Op>>, signal)
  }
}

export interface Connection {
  env: CoreEnv
}

export interface Core {
  dispatch: Dispatch
}

/** One connection to the core (desktop window, TUI process, WebSocket). */
export function createCore(env: CoreEnv): Core {
  const ctx: Connection = { env }
  return { dispatch: createDispatch(ctx, {}) }
}
