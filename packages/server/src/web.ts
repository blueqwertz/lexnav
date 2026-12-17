// What a browser may do with the core (port of WebBridge and the limits in ris_core/web.py):
// the allow-list WEB_OPS, client-writable settings, ops that need an account, daily limits.

import { createHash, randomBytes } from 'node:crypto'
import { CoreError, type Core, type Dispatch } from '../../core/src/index.ts'

// Review new core operations before exposing them to the browser.
export const WEB_OPS: readonly string[] = [
  'search', 'choose_norm', 'summary', 'library', 'hello', 'ping', 'parse', 'history',
  'settings', 'set_setting', 'run_query', 'choose_law', 'open_law_name', 'references',
  'open_doc', 'session_open', 'session_docs', 'session_toc', 'session_headings',
  'session_prefetch', 'session_find', 'session_search', 'doc_search', 'marks_add',
  'marks_remove', 'highlights_all', 'highlight_open', 'projects', 'project_add_current',
  'item_open', 'item_move', 'item_copy', 'context', 'record_position', 'norm_info',
  'norm_history', 'norm_version', 'norm_diff', 'law_at', 'judikatur', 'watch_add',
  'watch_remove', 'watch_toggle', 'watch_list', 'watch_check', 'watch_seen', 'citation',
  'sources', 'data_export', 'data_import', 'recent'
]
const ALLOWED = new Set(WEB_OPS)

// Client-writable settings (UI state); "pos:…", "doc:…" are written by the core itself.
const SETTING_KEYS = new Set(['theme', 'ris_width', 'start_search', 'compare_layout', 'split', 'project'])

export function allowedSetting(key: unknown): boolean {
  return typeof key === 'string' && (SETTING_KEYS.has(key) || /^view:\d{1,9}$/.test(key))
}

// Ops that store user data need an account.
const ACCOUNT_OPS = new Set(['marks_add', 'marks_remove', 'project_add_current', 'item_move', 'watch_add', 'watch_remove', 'watch_toggle', 'watch_seen', 'data_import'])
const ACCOUNT_PROJECT_OPS = new Set(['new', 'open', 'delete'])
/** Ops that do not count against the daily limit. */
export const FREE_OPS = new Set(['hello', 'ping'])
/** Legal search and reading (optionally exempt from the daily limit). */
export const READ_OPS = new Set([
  'parse', 'search', 'run_query', 'choose_norm', 'choose_law', 'open_law_name', 'references', 'open_doc', 'session_open', 'session_docs',
  'session_toc', 'session_headings', 'session_prefetch', 'session_find', 'session_search', 'doc_search', 'norm_info', 'norm_history',
  'norm_version', 'norm_diff', 'law_at', 'judikatur', 'citation', 'recent'
])

/** Ops that query the legal sources; rate-limited per IP (anonymous) or account. */
export const SEARCH_OPS = new Set(['search', 'run_query', 'judikatur', 'doc_search', 'session_search'])

export const MSG_ACCOUNT = 'Anmelden zum Speichern: Markierungen, Projekte und Beobachtungen brauchen ein kostenloses Konto.'
export const MSG_DAY_ACCOUNT = 'Tageslimit erreicht – bitte morgen wieder versuchen.'
export const MSG_MINUTE_ANON = 'Zu viele Suchanfragen in kurzer Zeit. Bitte warte eine Minute oder melde dich an – angemeldet gelten höhere Limits.'
export const MSG_DAY_ANON = 'Tageslimit für Suchanfragen ohne Anmeldung erreicht. Melde dich kostenlos an, um weiterzusuchen.'
export const MSG_MINUTE_USER = 'Zu viele Suchanfragen in kurzer Zeit. Bitte warte eine Minute.'
export const MSG_OPS_ANON = 'Zu viele Anfragen in kurzer Zeit. Bitte warte eine Minute oder melde dich an – angemeldet gelten höhere Limits.'

/** Dispatch of one browser connection on top of a core connection. */
export function webDispatch(core: Core, account: string | null): Dispatch {
  return async (op, data, emit, signal) => {
    if (!ALLOWED.has(op)) throw new CoreError(`Unbekannter Befehl: ${op}`, 'ValueError')
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new CoreError('data muss ein Objekt sein', 'ValueError')
    const d = data as Record<string, unknown>
    if (account === null && (ACCOUNT_OPS.has(op) || (op === 'projects' && ACCOUNT_PROJECT_OPS.has(String(d.op))))) {
      throw new CoreError(MSG_ACCOUNT, 'AccountRequired')
    }
    if (op === 'set_setting' && !allowedSetting(d.key)) throw new CoreError('Einstellung nicht erlaubt', 'ValueError')
    const result = await core.dispatch(op, data, emit, signal)
    if (op === 'hello' && result && typeof result === 'object') {
      // never tell the browser where the server keeps its files
      return { ...(result as Record<string, unknown>), ops: [...WEB_OPS], db: '', account: account !== null }
    }
    return result
  }
}

/** Requests per key and day, in memory. Keys are hashed with a salt that changes every day. */
export class DailyLimiter {
  private day = -1
  private salt = Buffer.alloc(0)
  private counts = new Map<string, number>()
  private readonly clock: () => number

  constructor(clock: () => number = Date.now) {
    this.clock = clock
  }

  hit(key: string, limit: number): boolean {
    const day = Math.floor(this.clock() / 86_400_000)
    if (day !== this.day) {
      this.day = day
      this.salt = randomBytes(16)
      this.counts = new Map()
    }
    const h = createHash('sha256').update(this.salt).update(key).digest('hex').slice(0, 24)
    const n = this.counts.get(h) ?? 0
    if (n >= limit) return false
    this.counts.set(h, n + 1)
    return true
  }
}

/** Sliding-window attempt counter (login ceremonies per IP). */
export class AttemptLimiter {
  private readonly hits = new Map<string, number[]>()
  private readonly limit: number
  private readonly windowMs: number
  private readonly clock: () => number

  constructor(limit: number, windowMs: number, clock: () => number = Date.now) {
    this.limit = limit
    this.windowMs = windowMs
    this.clock = clock
  }

  allow(key: string): boolean {
    const now = this.clock()
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs)
    if (recent.length >= this.limit) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    this.hits.set(key, recent)
    if (this.hits.size > 10_000) this.hits.clear()
    return true
  }
}
