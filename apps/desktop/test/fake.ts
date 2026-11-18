// In-memory bridge for renderer tests (like apps/tui/internal/ui/fake_test.go): handlers per
// op, every call recorded; events go through the transport like window.ris does.
import type { Transport } from '../src/renderer/src/lib/rpc'

type Handler = (data: any, emit: (ev: unknown) => void) => unknown | Promise<unknown>

export class FakeBridge implements Transport {
  handlers: Record<string, Handler> = {}
  calls: { op: string; data: any; rid: string }[] = []
  cancelled: string[] = []
  private listeners: ((rid: string, ev: unknown) => void)[] = []
  private gates = new Map<string, () => void>()

  constructor() {
    const ok = (v: unknown): Handler => () => v
    this.handlers.hello = ok({ protocol: 1, version: 'fake', units: 'utf16', ops: [], ai: { available: false, error: 'aus' }, settings: { start_search: '0' } })
    this.handlers.library = ok({ projects: [{ id: 1, name: 'Allgemein', count: 0 }], active: 1, items: [], history: [] })
    for (const op of ['set_setting', 'record_position', 'session_prefetch', 'remember_law']) this.handlers[op] = ok(true)
    this.handlers.session_headings = ok({ done: true })
  }

  on(op: string, h: Handler): this {
    this.handlers[op] = h
    return this
  }

  /** Hold the answers of `op` until release(op). */
  hold(op: string): void {
    const h = this.handlers[op]
    this.handlers[op] = (d, emit) =>
      new Promise((res) => {
        this.gates.set(op, () => res(h(d, emit)))
      })
  }
  release(op: string): void {
    this.gates.get(op)?.()
    this.gates.delete(op)
  }

  count(op: string): number {
    return this.calls.filter((c) => c.op === op).length
  }
  last(op: string): any {
    return [...this.calls].reverse().find((c) => c.op === op)?.data
  }

  async call(rid: string, op: string, data: unknown): Promise<unknown> {
    this.calls.push({ op, data: JSON.parse(JSON.stringify(data ?? {})), rid })
    const h = this.handlers[op]
    if (!h) throw new Error(JSON.stringify({ message: `Unbekannter Befehl: ${op}`, type: 'ValueError' }))
    const v = await h(data, (ev) => this.listeners.forEach((l) => l(rid, ev)))
    return JSON.parse(JSON.stringify(v ?? null))
  }
  cancel(rid: string): void {
    this.cancelled.push(rid)
  }
  onEvent(cb: (rid: string, ev: unknown) => void): () => void {
    this.listeners.push(cb)
    return () => (this.listeners = this.listeners.filter((l) => l !== cb))
  }
}

export const tick = () => new Promise((r) => setTimeout(r, 0))
export async function settle(n = 5): Promise<void> {
  for (let i = 0; i < n; i++) await tick()
}
