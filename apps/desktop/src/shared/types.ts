// Data types of the bridge protocol (ris_core.bridge, see docs/DESIGN.md). Same shapes as the
// Go TUI's apps/tui/internal/rpc/types.go. Text offsets are UTF-16 code units per block text
// (the desktop app announces "utf16" in hello – JavaScript string indices).

export interface Hit {
  doc_id: string
  kind: string
  title: string
  subtitle: string
  xml_url?: string | null
  html_url?: string | null
  web_url?: string | null
  gesetzesnummer?: string | null
  abbr?: string | null
  section?: string | null
  section_num?: string | null
  court_app?: string | null
  gz?: string | null
  date?: string | null
  doc_type?: string | null
  meta: Record<string, any>
  badge_label: string
}

export interface Law {
  gesetzesnummer: string
  abbr?: string | null
  title?: string | null
  typ?: string | null
  label: string
  source: string
}

/** Query keeps every field of ris_core.models.Query (it round-trips to run_query / choose_law). */
export interface Query {
  kind: string
  law?: string | null
  section?: string | null
  note: string
  label: string
  badge_label: string
  [k: string]: any
}

export interface Outcome {
  query: Query
  label: string
  note: string
  ok: boolean
  message: string
  open_hit: Hit | null
  law: Law | null
  laws: Law[]
  hits: Hit[]
}

export interface Block {
  style: string
  text: string
  indent: number
}

export interface Highlight {
  id: number
  block: number
  start: number
  end: number
  color: number
  text: string
  note?: string | null
}

export interface Ref {
  organ: string
  teil: string
  nr: string
  jahr: string
  label: string
  query: string
}

export interface Change {
  text: string
  stamm?: Ref | null
  last?: Ref | null
  in_force: string
}

export interface DiffMark {
  block: number
  start: number
  end: number
  op: '+' | '-'
  side?: 'old' | 'new'
}

export interface DiffInfo {
  marks: DiffMark[]
  added: number
  removed: number
  a: string
  b: string
}

export interface Side {
  doc: Doc
  left: Block[]
  marks: DiffMark[]
}

export interface Doc {
  doc_id: string
  kind: string
  title: string
  heading?: string | null
  blocks: Block[]
  meta: string[][]
  hit: Hit | null
  source: string
  reference: string
  highlights: Highlight[]
  changed?: Change | null
  citation: string
  diff?: DiffInfo | null
  side?: Side | null
  /** scanned original (BGBl 1945–2003) */
  pdf_url?: string | null
  summary_available?: boolean
  fetched_at?: number | null
}

export interface Entry {
  doc_id: string
  section: string
  section_num?: string | null
  heading?: string | null
  depth: number
  label: string
}

export interface Session {
  key: string
  law: Law
  complete: boolean
  info: Record<string, any>
  entries: Entry[]
}

export interface IndexedDoc {
  index: number
  doc: Doc
}

/** Result of session_open (and open_doc / item_open / highlight_open). */
export interface Opened {
  kind: 'law' | 'doc' | 'none' | string
  empty?: boolean
  message?: string
  session?: Session | null
  index?: number
  anchor?: string | null
  docs?: IndexedDoc[]
  errors?: string[]
  doc?: Doc | null
}

export interface Docs {
  docs: IndexedDoc[]
  errors: string[]
}

export interface HistoryRow {
  query: string
  label: string
}

export interface Project {
  id: number
  name: string
  count: number
}

export interface Item {
  id: number
  kind: 'law' | 'doc' | string
  ref: string
  label: string
  title?: string | null
  position: number
}

export interface Library {
  projects: Project[]
  active: number
  items: Item[]
  history?: { query: string; label: string | null; ts?: number }[]
  added?: string
  ref?: string
}

export interface HighlightRow {
  id: number
  doc_id: string
  gesetzesnummer?: string | null
  section?: string | null
  color: number
  text: string
  note?: string | null
  where: string
}

export interface FindTarget {
  index: number
  doc_id: string
  label: string
}

/** One Strg+F hit. block -1: hit in the TOC (jump to the start of the §). */
export interface SearchMatch {
  index: number
  doc_id: string
  kind: 'section' | 'heading' | 'text' | string
  kind_label: string
  label: string
  block: number
  start: number
  end: number
  excerpt: string
  excerpt_start: number
  excerpt_end: number
  entry: Entry
  side?: 'old' | 'new'
}

export interface SearchDone {
  matches: number
  checked: number
  total: number
  failures: number
  limited: boolean
  complete: boolean
}

export interface Hello {
  protocol: number
  version: string
  units: string
  ops: string[]
  ai: { available: boolean; name?: string | null; error?: string | null }
  settings: Record<string, string | null>
  db?: string
  account?: boolean
  error_reports?: boolean
}

export interface Version {
  doc_id: string
  section: string
  valid_from: string
  valid_to?: string | null
  kundmachung: string
  change?: Ref | null
  xml_url?: string | null
  web_url?: string | null
  current: boolean
  never: boolean
  future: boolean
  label: string
  span: string
  hit?: Hit | null
}

export interface Watch {
  id: number
  kind: 'norm' | 'law' | string
  label: string
  gesetzesnummer: string
  section?: string | null
  doc_id?: string | null
  seen: string
  current: string
  changed: boolean
  old_doc_id?: string | null
  new_doc_id?: string | null
  checked?: number | null
  detail: string
}

/** One entry of the "Neu / Zuletzt veröffentlicht" list (core op `recent`). */
export interface RecentItem {
  art: string
  organ: string
  /** ISO yyyy-mm-dd */
  date: string
  number: string
  title: string
  hit: Hit
}

export interface Recent {
  source: string
  page: number
  size: number
  total: number
  more: boolean
  items: RecentItem[]
}
