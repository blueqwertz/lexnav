// Main process ↔ core worker (src/main/core-worker.ts): one pending entry per request id, events
// before the final result go to the request's listener, cancel sends {cancel: id} and ends the
// request locally, a dying worker fails every pending request. Same interface as the former
// Python bridge client, so the IPC handlers did not change.

import { Worker } from 'node:worker_threads'

export class CoreError extends Error {
  constructor(
    message: string,
    public type: string = '',
    public op: string = '',
    public source = ''
  ) {
    super(message)
    this.name = 'CoreError'
  }
}

export class CoreDown extends Error {
  constructor(public detail = '') {
    super(detail ? `Kern nicht erreichbar: ${detail}` : 'Kern nicht erreichbar')
    this.name = 'BridgeDown'
  }
}

export class Cancelled extends Error {
  constructor() {
    super('abgebrochen')
    this.name = 'Cancelled'
  }
}

type EventFn = (event: unknown) => void

interface Pending {
  op: string
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  onEvent?: EventFn
}

export interface CallHandle<T = unknown> {
  id: string
  result: Promise<T>
  cancel: () => void
}

interface Reply {
  id?: string
  result?: unknown
  event?: unknown
  error?: string
  error_type?: string
  source?: string
}

export class CoreClient {
  private worker: Worker | null = null
  private next = 0
  private pending = new Map<string, Pending>()
  private deadErr: CoreDown | null = null
  private lastError = ''
  onDown?: (err: CoreDown) => void

  constructor(
    private script: string,
    private env: NodeJS.ProcessEnv = process.env
  ) {}

  get alive(): boolean {
    return this.worker !== null && this.deadErr === null
  }

  get dead(): CoreDown | null {
    return this.deadErr
  }

  stderr(): string {
    return this.lastError
  }

  start(): void {
    this.deadErr = null
    let w: Worker
    try {
      w = new Worker(this.script, { env: this.env, stderr: false })
    } catch (e) {
      this.die((e as Error).message)
      return
    }
    this.worker = w
    w.on('message', (m: Reply) => this.onMessage(m))
    w.on('error', (e) => {
      this.lastError = e.stack || e.message
      this.die(e.message)
    })
    w.on('exit', (code) => this.die(code ? `beendet (Code ${code})` : 'beendet'))
  }

  private die(detail: string): void {
    if (this.deadErr) return
    this.deadErr = new CoreDown(detail)
    this.worker = null
    for (const [, p] of this.pending) p.reject(this.deadErr)
    this.pending.clear()
    this.onDown?.(this.deadErr)
  }

  private onMessage(m: Reply): void {
    if (m.id == null) return
    const p = this.pending.get(m.id)
    if (!p) return
    if (m.error !== undefined) {
      this.pending.delete(m.id)
      p.reject(new CoreError(m.error, m.error_type ?? '', p.op, m.source ?? ''))
    } else if ('result' in m) {
      this.pending.delete(m.id)
      p.resolve(m.result)
    } else if ('event' in m) {
      p.onEvent?.(m.event)
    }
  }

  /** Start a request; `result` resolves with the final result, `cancel` ends it. */
  request<T = unknown>(op: string, data: unknown = {}, onEvent?: EventFn): CallHandle<T> {
    const id = String(++this.next)
    let cancel = () => {}
    const result = new Promise<T>((resolve, reject) => {
      const w = this.worker
      if (this.deadErr || !w) {
        reject(this.deadErr ?? new CoreDown('nicht gestartet'))
        return
      }
      this.pending.set(id, { op, resolve: resolve as (v: unknown) => void, reject, onEvent })
      try {
        w.postMessage({ id, op, data: data ?? {} })
      } catch (e) {
        this.pending.delete(id)
        reject(new CoreError((e as Error).message, 'DataCloneError', op))
        return
      }
      cancel = () => {
        if (this.pending.delete(id)) {
          w.postMessage({ cancel: id })
          reject(new Cancelled())
        }
      }
    })
    return { id, result, cancel: () => cancel() }
  }

  call<T = unknown>(op: string, data: unknown = {}, onEvent?: EventFn): Promise<T> {
    return this.request<T>(op, data, onEvent).result
  }

  /** Close the database cleanly and end the worker; terminate after `timeoutMs`. */
  async close(timeoutMs = 3000): Promise<void> {
    const w = this.worker
    if (!w) return
    this.worker = null
    this.deadErr = new CoreDown('beendet')
    for (const p of this.pending.values()) p.reject(this.deadErr)
    this.pending.clear()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => void w.terminate(), timeoutMs)
      w.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      w.postMessage({ close: true })
    })
  }
}
