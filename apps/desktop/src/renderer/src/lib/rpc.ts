// Renderer side of the bridge: request IDs, streaming events, cancellation and timeouts.

export interface Transport {
  call(rid: string, op: string, data: unknown): Promise<unknown>
  cancel(rid: string): void
  onEvent(cb: (rid: string, event: unknown) => void): () => void
}

export class RpcError extends Error {
  constructor(
    message: string,
    public type = '',
    public op = ''
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

export class CancelledError extends Error {
  constructor() {
    super('abgebrochen')
    this.name = 'CancelledError'
  }
}

export class TimeoutError extends Error {
  constructor(public seconds: number) {
    super(`Zeitüberschreitung nach ${seconds} s – Server antwortet nicht.`)
    this.name = 'TimeoutError'
  }
}

export interface CallOptions {
  onEvent?: (event: any) => void
  signal?: AbortSignal
  /** default 90 s (as the TUI); 0 = none */
  timeoutMs?: number
}

export const CALL_TIMEOUT = 90_000
export const SEARCH_TIMEOUT = 60_000
export const STREAM_TIMEOUT = 10 * 60_000

/** ipcRenderer.invoke rejects with "Error invoking remote method …: Error: {json}". */
export function decodeError(e: unknown, op: string): Error {
  if (e instanceof CancelledError) return e
  if (e instanceof RpcError) return new RpcError(e.message, e.type, op)
  const msg = e instanceof Error ? e.message : String(e)
  const i = msg.indexOf('{')
  if (i >= 0) {
    try {
      const d = JSON.parse(msg.slice(i)) as { message?: string; type?: string }
      if (d.type === 'Cancelled') return new CancelledError()
      return new RpcError(d.message ?? msg, d.type ?? '', op)
    } catch {
      /* fall through */
    }
  }
  return new RpcError(msg, '', op)
}

/** Text of an error for toasts (like the TUI's errText: "Typ: Meldung"). */
export function errText(e: unknown): string {
  if (e instanceof RpcError) {
    // SourceUnavailable: the message already names the source ("Findok derzeit nicht erreichbar");
    // AccountRequired / RateLimited: the server's German message is the text
    if (e.type && !['Exception', 'Error', 'BridgeDown', 'BridgeError', 'SourceUnavailable', 'AccountRequired', 'RateLimited'].includes(e.type)) return `${e.type}: ${e.message}`
    return e.message
  }
  if (e instanceof Error) return e.message
  return String(e)
}

export function isCancel(e: unknown): boolean {
  return e instanceof CancelledError
}

export class Rpc {
  private next = 0
  private listeners = new Map<string, (event: unknown) => void>()
  private off: () => void
  /** called for every failed call except cancels (outage check, plan 4.1) */
  onError: ((e: Error) => void) | null = null

  constructor(
    private t: Transport,
    private prefix = 'r'
  ) {
    this.off = t.onEvent((rid, event) => this.listeners.get(rid)?.(event))
  }

  dispose(): void {
    this.off()
  }

  call<T = any>(op: string, data: unknown = {}, opts: CallOptions = {}): Promise<T> {
    const rid = `${this.prefix}${++this.next}`
    const timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT
    if (opts.onEvent) this.listeners.set(rid, opts.onEvent)
    return new Promise<T>((resolve, reject) => {
      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = () => {
        done = true
        this.listeners.delete(rid)
        if (timer) clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (done) return
        finish()
        this.t.cancel(rid)
        reject(new CancelledError())
      }
      if (opts.signal?.aborted) {
        this.listeners.delete(rid)
        reject(new CancelledError())
        return
      }
      opts.signal?.addEventListener('abort', onAbort)
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (done) return
          finish()
          this.t.cancel(rid)
          reject(new TimeoutError(Math.round(timeoutMs / 1000)))
        }, timeoutMs)
      }
      this.t.call(rid, op, data ?? {}).then(
        (v) => {
          if (done) return
          finish()
          resolve(v as T)
        },
        (e) => {
          if (done) return
          finish()
          const err = decodeError(e, op)
          if (!(err instanceof CancelledError)) this.onError?.(err)
          reject(err)
        }
      )
    })
  }
}
