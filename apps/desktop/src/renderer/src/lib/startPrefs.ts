// Persisted choices of the start page. localStorage can be unavailable (private mode, blocked
// storage) – then the defaults apply and nothing is saved.

export const RECENT_SOURCES = [
  { id: 'vfgh', label: 'VfGH' },
  { id: 'vwgh', label: 'VwGH' },
  { id: 'ogh', label: 'OGH' },
  { id: 'bvwg', label: 'BVwG' },
  { id: 'bgbl', label: 'BGBl' }
] as const

export type RecentSource = (typeof RECENT_SOURCES)[number]['id']

const OPEN_KEY = 'lexnav.start.recentOpen'
const SOURCE_KEY = 'lexnav.start.recentSource'
const DEFAULT_SOURCE: RecentSource = 'vfgh'

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage unavailable: keep the choice for this session only */
  }
}

/** Whether the "Neu veröffentlicht" list is expanded (default: yes). */
export function loadRecentOpen(): boolean {
  return read(OPEN_KEY) !== '0'
}

export function saveRecentOpen(open: boolean): void {
  write(OPEN_KEY, open ? '1' : '0')
}

/** The last selected source tab (default: VfGH). */
export function loadRecentSource(): RecentSource {
  const v = read(SOURCE_KEY)
  return RECENT_SOURCES.some((s) => s.id === v) ? (v as RecentSource) : DEFAULT_SOURCE
}

export function saveRecentSource(source: RecentSource): void {
  write(SOURCE_KEY, source)
}
