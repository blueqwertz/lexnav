// "Neu / Zuletzt veröffentlicht": pages of the core op `recent`, cached per source for a few
// minutes so that switching tabs and collapsing the list do not hit the sources again.
import { rpc } from '@/state/store'
import type { Recent, RecentItem } from '@shared/types'
import type { RecentSource } from '@/lib/startPrefs'

export const RECENT_PAGE_SIZE = 20
export const RECENT_TTL_MS = 10 * 60 * 1000
const RECENT_TIMEOUT_MS = 20000

interface Entry {
  at: number
  /** pages[i] holds page i + 1 */
  pages: RecentItem[][]
  total: number
  more: boolean
}

const cache = new Map<string, Entry>()

function fresh(source: string): Entry | undefined {
  const e = cache.get(source)
  if (!e) return undefined
  if (Date.now() - e.at >= RECENT_TTL_MS) {
    cache.delete(source)
    return undefined
  }
  return e
}

/** One page of recent items for `source`; served from the cache while it is fresh. */
export async function loadRecent(source: RecentSource, page: number): Promise<Recent> {
  const e = fresh(source)
  const cached = e?.pages[page - 1]
  if (e && cached) return { source, page, size: RECENT_PAGE_SIZE, total: e.total, more: e.more, items: cached }

  const r = await rpc().call<Recent>('recent', { source, page, size: RECENT_PAGE_SIZE }, { timeoutMs: RECENT_TIMEOUT_MS })
  if (page === 1) {
    cache.set(source, { at: Date.now(), pages: [r.items], total: r.total, more: r.more })
  } else if (e && e.pages.length === page - 1) {
    e.pages.push(r.items)
    e.total = r.total
    e.more = r.more
  }
  return r
}

/** Newest first; the core already sorts, this keeps the order stable across pages. */
export function sortByDate(items: RecentItem[]): RecentItem[] {
  return [...items].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
}

export function clearRecentCache(): void {
  cache.clear()
}
