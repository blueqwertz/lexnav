// Every op of the protocol: request data, events and result (Python: bridge.Bridge.OPS and its
// op_* methods). The order of OPS is the one hello reports.

import type {
  CacheStats,
  CachedHit,
  Docs,
  Doc,
  DiffDoc,
  FindTarget,
  HighlightRow,
  Highlight,
  Hit,
  HitInput,
  HistoryRow,
  ImportAdded,
  LawInput,
  Library,
  LibraryAdded,
  NormInfo,
  Opened,
  Outcome,
  Query,
  QueryInput,
  SearchDone,
  SearchMatch,
  SearchProgress,
  Session,
  SessionOpened,
  SourceStatus,
  SummarySection,
  Units,
  UserData,
  Version,
  Watch,
  WatchCheck,
  WatchEvent,
  WatchState
} from './types.ts'

export const OPS = [
  // protocol / TUI
  'search', 'choose_norm', 'summary', 'library', 'hello', 'ping', 'parse', 'history', 'settings', 'set_setting',
  'run_query', 'choose_law', 'open_law_name', 'references', 'open_doc', 'session_open', 'session_docs', 'session_toc',
  'session_headings', 'session_prefetch', 'session_find', 'session_search', 'doc_search', 'marks_add', 'marks_remove',
  'highlights_all', 'highlight_open', 'projects', 'project_add_current', 'item_open', 'item_move', 'item_copy',
  'context', 'remember_law', 'record_position',
  // BGBl / Fassungen / Judikatur / Watchlist
  'norm_info', 'norm_history', 'norm_version', 'norm_diff', 'law_at', 'judikatur', 'watch_add', 'watch_remove',
  'watch_toggle', 'watch_list', 'watch_check', 'watch_seen', 'citation',
  // outages / load (4.1, 4.3), export/import (4.5)
  'sources', 'data_export', 'data_import',
  // start page: newest documents per source
  'recent'
] as const

export type Op = (typeof OPS)[number]

export function isOp(op: string): op is Op {
  return (OPS as readonly string[]).includes(op)
}

type None = Record<string, never>

/** data, events (never: the op sends none) and result of each op. */
export interface OpSpec {
  hello: { data: { units?: Units; client?: string }; event: never; result: Hello }
  ping: { data: None; event: never; result: { pong: true; t: number } }
  parse: { data: { text?: string }; event: never; result: { queries: Query[] } }
  history: { data: { limit?: number }; event: never; result: HistoryRow[] }
  settings: { data: { keys?: string[] }; event: never; result: Record<string, string | null> }
  set_setting: { data: { key: string; value: unknown }; event: never; result: true }
  context: { data: None; event: never; result: { zuletzt_gesetze: string[] } }
  sources: { data: None; event: never; result: Sources }
  recent: { data: { source: RecentSource; page?: number; size?: number }; event: never; result: Recent }
  data_export: { data: None; event: never; result: UserData }
  data_import: { data: { data: unknown }; event: never; result: { added: ImportAdded; library: Library; watchlist: Watch[] } }

  search: { data: { text: string; ai?: boolean; context?: Record<string, unknown> | null }; event: never; result: Outcome }
  run_query: { data: { query: QueryInput }; event: never; result: Outcome }
  choose_norm: { data: { query: QueryInput; law: LawInput }; event: never; result: Outcome }
  choose_law: { data: { query: QueryInput; law: LawInput }; event: never; result: Outcome }
  remember_law: { data: { query: QueryInput; law: LawInput }; event: never; result: true }
  open_law_name: { data: { name: string }; event: never; result: Outcome }
  references: { data: { key?: string | null; doc_id?: string | null }; event: never; result: Hit[] }
  summary: { data: { hit: HitInput }; event: never; result: { available: boolean; sections: SummarySection[]; message: string } }

  open_doc: { data: { hit: HitInput }; event: never; result: Opened }
  session_open: {
    data: { law: LawInput; focus?: HitInput | null; focus_doc?: string | null; resume?: boolean; fassung?: string | null }
    event: never
    result: SessionOpened
  }
  session_docs: { data: { key: string; indices: number[] }; event: never; result: Docs }
  session_toc: { data: { key: string }; event: never; result: Session }
  session_headings: {
    data: { key: string; around?: number; limit?: number }
    event: { headings: { index: number; heading: string; label: string }[] }
    result: { done: true }
  }
  session_prefetch: { data: { key: string; index: number; radius?: number }; event: never; result: true }
  session_find: { data: { key: string; text?: string }; event: never; result: FindTarget[] }
  session_search: { data: { key: string; start?: string | null; text: string }; event: SearchMatch[] | SearchProgress; result: SearchDone }
  doc_search: { data: { doc_id: string; text: string }; event: SearchMatch[]; result: SearchDone }
  record_position: { data: { law: string; doc_id: string }; event: never; result: true }

  marks_add: {
    data: { doc_id: string; color: number; spans: { block: number; start: number; end: number }[] }
    event: never
    result: { ids: number[]; highlights: Highlight[] }
  }
  marks_remove: { data: { ids: number[]; doc_id?: string | null }; event: never; result: { highlights: Highlight[] } }
  highlights_all: { data: None; event: never; result: HighlightRow[] }
  highlight_open: { data: { id: number }; event: never; result: Opened }

  library: { data: None; event: never; result: Library }
  projects: {
    data: { op?: 'new' | 'open' | 'delete' | 'remove_item'; name?: string; id?: number }
    event: never
    result: Library
  }
  project_add_current: { data: { key: string } | { doc_id: string }; event: never; result: LibraryAdded }
  item_open: { data: { id: number }; event: never; result: Opened }
  item_move: { data: { id: number; delta: number }; event: never; result: Library }
  item_copy: { data: { id: number; project: number; move?: boolean }; event: never; result: LibraryAdded }

  norm_info: { data: { doc_id: string }; event: never; result: NormInfo }
  norm_history: { data: { doc_id: string; refresh?: boolean }; event: never; result: Version[] }
  norm_version: { data: { hit: HitInput }; event: never; result: Doc }
  norm_diff: { data: { a: string; b: string; title?: string; side?: boolean }; event: never; result: DiffDoc }
  law_at: { data: { law: LawInput; date: string; section?: string | null }; event: never; result: SessionOpened }
  judikatur: {
    data: { doc_id: string; refresh?: boolean }
    event: { app: string; hits: CachedHit[] }
    result: { norm: string | null; hits: Hit[] }
  }
  citation: { data: { doc_id: string }; event: never; result: { text: string } }

  watch_add: { data: { doc_id: string } | { key: string }; event: never; result: WatchState }
  watch_toggle: { data: { doc_id: string } | { key: string; law: true }; event: never; result: WatchState }
  watch_remove: { data: { id: number }; event: never; result: Watch[] }
  watch_list: { data: None; event: never; result: Watch[] }
  watch_check: { data: { force?: boolean }; event: WatchEvent; result: WatchCheck }
  watch_seen: { data: { id: number }; event: never; result: Watch[] }
}

export type OpData<O extends Op> = OpSpec[O]['data']
export type OpEvent<O extends Op> = OpSpec[O]['event']
export type OpResult<O extends Op> = OpSpec[O]['result']

export interface Hello {
  protocol: number
  version: string
  units: Units
  ops: Op[]
  ai: { available: boolean; name: string | null; error: string | null }
  /** settings the UI needs at start (theme, ris_width, project, start_search, compare_layout, split) */
  settings: Record<string, string | null>
  /** path of the database (desktop); the web server leaves it out */
  db?: string
}

export type RecentSource = 'vfgh' | 'vwgh' | 'ogh' | 'bvwg' | 'bgbl'

export interface RecentItem {
  /** Entscheidungsart / BGBl type */
  art: string
  /** court or BGBl part */
  organ: string
  date: string
  /** Geschäftszahl / BGBl number */
  number: string
  title: string
  hit: Hit
}

export interface Recent {
  source: RecentSource
  page: number
  size: number
  total: number
  more: boolean
  items: RecentItem[]
}

export interface Sources {
  down: string[]
  sources: Record<string, SourceStatus>
  cache: CacheStats
}
