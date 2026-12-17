// Fixed-window rate limits (requests per IP or account and minute/hour/day). The counters live
// in the store, so all serverless instances share them; if the store is missing or fails, the
// instance counts in memory instead. Keys are HMACs of the scope, the window and the IP or account
// with a server secret: the database never sees a raw IP address.

import { createHmac, randomBytes } from 'node:crypto'
import type { AuthStore } from './store.ts'

export interface Window {
  ms: number
  limit: number
}

export const MINUTE = 60_000
export const HOUR = 3_600_000
export const DAY = 86_400_000

export interface Verdict {
  ok: boolean
  /** seconds until the exceeded window ends */
  retryAfter: number
  /** the window that was exceeded */
  window?: Window
}

const MAX_MEMORY = 50_000

export class RateLimiter {
  private readonly memory = new Map<string, { count: number; expires: number }>()
  private readonly secret: string
  private readonly store: AuthStore | null
  private readonly clock: () => number
  private readonly log: (line: string) => void

  constructor(store: AuthStore | null, secret: string, clock: () => number = Date.now, log: (line: string) => void = () => {}) {
    this.store = store
    this.secret = secret || randomBytes(32).toString('hex')
    this.clock = clock
    this.log = log
  }

  /** Count one request of `id` in `scope` against every window with a limit > 0. */
  async hit(scope: string, id: string, windows: Window[], shared = true): Promise<Verdict> {
    const now = this.clock()
    const active = windows.filter((w) => w.limit > 0)
    if (active.length === 0) return { ok: true, retryAfter: 0 }
    const hits = active.map((w) => {
      const n = Math.floor(now / w.ms)
      const key = createHmac('sha256', this.secret).update(`${scope}|${w.ms}|${n}|${id}`).digest('base64url').slice(0, 32)
      return { key, expires: (n + 1) * w.ms }
    })
    let counts: number[] | null = null
    if (shared && this.store) {
      try {
        counts = await this.store.hit(hits, now)
      } catch (error) {
        this.log(`ratelimit_store_error error_type=${(error as Error).name}`)
      }
    }
    counts ??= this.memoryHit(hits, now)
    for (let i = 0; i < active.length; i++) {
      if (counts[i] > active[i].limit) return { ok: false, retryAfter: Math.max(1, Math.ceil((hits[i].expires - now) / 1000)), window: active[i] }
    }
    return { ok: true, retryAfter: 0 }
  }

  private memoryHit(hits: { key: string; expires: number }[], now: number): number[] {
    if (this.memory.size > MAX_MEMORY) {
      for (const [k, v] of this.memory) if (v.expires <= now) this.memory.delete(k)
      if (this.memory.size > MAX_MEMORY) this.memory.clear()
    }
    return hits.map((h) => {
      const entry = this.memory.get(h.key)
      if (!entry || entry.expires <= now) {
        this.memory.set(h.key, { count: 1, expires: h.expires })
        return 1
      }
      entry.count++
      return entry.count
    })
  }
}
