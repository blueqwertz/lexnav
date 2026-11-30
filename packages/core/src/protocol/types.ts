// Data types of the protocol, as the Python core serialises them (bridge.py ser_*, history.py,
// userdata.py). Field names stay snake_case: they are the wire format. apps/desktop/src/shared/
// types.ts and apps/tui/internal/rpc/types.go describe the same shapes from the client side.

export type Kind = 'norm' | 'law' | 'decision' | 'bgbl' | 'regv' | 'findok' | 'eu' | 'search'

export type Units = 'utf16' | 'codepoint'

export type SectionType = 'Paragraph' | 'Artikel' | 'Anlage' | 'Erwägungsgrund' | (string & {})

/** models.Query: what the quick search understood. */
export interface QueryFields {
  kind: Kind
  law: string | null
  section: string | null
  section_type: SectionType
  court: string | null
  gz: string | null
  rs: string | null
  ecli: string | null
  bgbl_teil: string | null
  bgbl_nr: string | null
  bgbl_jahr: string | null
  gp: string | null
  doc_nr: string | null
  celex: string | null
  case: string | null
  badge: string | null
  text: string | null
  note: string
}

export interface Query extends QueryFields {
  label: string
  badge_label: string
}

/** A query sent back by the client (run_query, choose_law, …): unknown fields are ignored. */
export type QueryInput = Partial<QueryFields> & { kind: Kind; [extra: string]: unknown }

/** models.Hit + badge_label. meta is source specific (findok ids, celex, jev_query, …). */
export interface Hit {
  doc_id: string
  kind: Kind
  title: string
  subtitle: string
  xml_url: string | null
  html_url: string | null
  web_url: string | null
  gesetzesnummer: string | null
  abbr: string | null
  section: string | null
  section_num: string | null
  court_app: string | null
  gz: string | null
  date: string | null
  doc_type: string | null
  meta: Record<string, unknown>
  badge_label: string
}

export type HitInput = Partial<Omit<Hit, 'badge_label'>> & { doc_id: string; title: string; [extra: string]: unknown }

/** service.LawRef + label/source. gesetzesnummer encodes the source: "findok:…", "parl:…", "eu:…". */
export interface Law {
  gesetzesnummer: string
  abbr: string | null
  title: string | null
  typ: string | null
  label: string
  source: 'ris' | 'findok' | 'parl' | 'eu'
}

export interface LawInput {
  gesetzesnummer: string
  abbr?: string | null
  title?: string | null
  typ?: string | null
  [extra: string]: unknown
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

/** A stored highlight in a document, offsets in the client's unit. */
export interface Highlight {
  id: number
  block: number
  color: number
  text: string
  note: string | null
  start: number
  end: number
}

/** history.GRef serialised: one Gesetzblatt reference. */
export interface GRef {
  organ: string
  teil: string
  nr: string
  jahr: string
  label: string
  query: string | null
  cite: string
}

export interface Change {
  stamm: GRef | null
  last: GRef | null
  in_force: string
  text: string
}

export interface Doc {
  doc_id: string
  kind: Kind
  title: string
  heading: string | null
  blocks: Block[]
  meta: [string, string][]
  hit: Hit | null
  source: string
  reference: string
  highlights: Highlight[]
  changed: Change | null
  citation: string
  pdf_url: string | null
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

export interface SideBySide {
  doc: Doc
  left: Block[]
  marks: DiffMark[]
}

export interface DiffDoc extends Doc {
  diff: DiffInfo
  side?: SideBySide
}

/** service.TocEntry as sent in a session (label = section + heading). */
export interface Entry {
  doc_id: string
  section: string
  section_num: string | null
  heading: string | null
  depth: number
  label: string
}

/** service.TocEntry as stored (search matches carry it). */
export interface TocEntry {
  doc_id: string
  section: string
  section_num: string | null
  heading: string | null
  xml_url: string | null
  depth: number
}

export interface Session {
  key: string
  law: Law
  complete: boolean
  info: Record<string, unknown>
  entries: Entry[]
}

export interface IndexedDoc {
  index: number
  doc: Doc
}

export interface Docs {
  docs: IndexedDoc[]
  /** new load errors, "§ 5: …" (each § and message only once per connection) */
  errors: string[]
}

export interface SessionWindow extends Docs {
  session: Session
  index: number
  anchor: string | null
}

export interface SessionEmpty {
  empty: true
  message: string
}

export type SessionOpened = SessionWindow | SessionEmpty

/** open_doc / item_open / highlight_open */
export type Opened =
  | ({ kind: 'law' } & SessionOpened)
  | { kind: 'doc'; doc: Doc; summary: boolean }
  | { kind: 'none'; message: string }

export interface HistoryRow {
  query: string
  label: string
}

export interface Project {
  id: number
  name: string
  created: number
  count: number
}

export interface Item {
  id: number
  kind: 'law' | 'doc'
  ref: string
  label: string
  title: string | null
  position: number
}

export interface HistoryEntry {
  id: number
  query: string
  label: string | null
  ts: number
}

export interface Library {
  projects: Project[]
  active: number
  items: Item[]
  history: HistoryEntry[]
}

export interface LibraryAdded extends Library {
  added: string
  ref: string
}

export interface HighlightRow {
  id: number
  doc_id: string
  gesetzesnummer: string | null
  section: string | null
  color: number
  text: string
  note: string | null
  where: string
}

export interface FindTarget {
  index: number
  doc_id: string
  label: string
}

/** One Strg+F match. block -1: match in the TOC. index -1: single document. */
export interface SearchMatch {
  entry: TocEntry
  index: number
  doc_id: string
  kind: 'section' | 'heading' | 'text'
  label: string
  kind_label: string
  block: number
  start: number
  end: number
  excerpt: string
  excerpt_start: number
  excerpt_end: number
  side?: 'old' | 'new'
}

export interface SearchProgress {
  progress: number
  total: number
}

export interface SearchDone {
  checked: number
  total: number
  failures: number
  limited: boolean
  complete: boolean
  matches: number
}

export interface NormInfo {
  kundmachung: string
  in_force: string | null
  out_of_force: string | null
  beachte: string | null
  stamm: GRef | null
  last: GRef | null
  text: string | null
}

export interface Version {
  doc_id: string
  section: string
  valid_from: string
  valid_to: string | null
  kundmachung: string
  change: GRef | null
  xml_url: string | null
  web_url: string | null
  current: boolean
  never: boolean
  future: boolean
  label: string
  span: string
  hit: Record<string, unknown>
}

/** history.watch_list: the row of table `watch` plus derived fields. */
export interface Watch {
  id: number
  kind: 'norm' | 'law'
  gesetzesnummer: string
  section: string | null
  doc_id: string | null
  label: string
  typ: string | null
  seen: string
  seen_doc: string | null
  current: string | null
  current_doc: string | null
  detail: string | null
  changed: boolean
  checked: number | null
  created: number
  old_doc_id: string | null
  new_doc_id: string | null
}

export interface WatchState {
  watching: boolean
  label: string
  list: Watch[]
}

export interface WatchCheck {
  list: Watch[]
  changed: number
  checked: number
}

export type WatchEvent = { id: number; changed: boolean } | { id: number; error: string }

/** Judikatur hit as cached by history.judikatur (meta only with text/list values). */
export interface CachedHit {
  doc_id: string
  kind: Kind
  title: string
  subtitle: string
  xml_url: string | null
  html_url: string | null
  web_url: string | null
  court_app: string | null
  gz: string | null
  date: string | null
  doc_type: string | null
  meta: Record<string, string | unknown[]>
  badge_label: string
}

export interface SourceStatus {
  source: string
  down: boolean
  error: string
  requests: number
  retries: number
  failures: number
  peak: number
  hosts: string[]
}

export interface CacheStats {
  hits: number
  misses: number
  stale: number
}

export interface SummarySection {
  title: string
  text: string
  items: string[] | null
}

/** Export format of the user's data (launch plan 4.5), format "lexnav-userdata" version 1. */
export interface UserData {
  format: 'lexnav-userdata'
  version: 1
  exported: string
  app: string
  highlights: {
    doc_id: string
    gesetzesnummer: string | null
    section: string | null
    block: number
    start: number
    end: number
    color: number
    text: string
    note: string | null
    created: number
  }[]
  projects: { name: string; created: number; items: { kind: 'law' | 'doc'; ref: string; label: string; title: string | null }[] }[]
  active_project: string | null
  watchlist: {
    kind: 'norm' | 'law'
    gesetzesnummer: string
    section: string | null
    doc_id: string | null
    label: string
    typ: string | null
    seen: string
    seen_doc: string | null
    created: number
  }[]
  documents: Record<string, string>
}

export interface ImportAdded {
  highlights: number
  projects: number
  items: number
  watchlist: number
}
