// App state (zustand). Like the TUI (docs/DESIGN.md „Split-Ansicht“) all document state of a
// reader lives in a Pane; the app has one or two panes and the id of the focused one. Every
// bridge answer is applied to the pane that asked (by id) – if that pane is gone (split closed),
// the answer changes nothing.

import { create } from 'zustand'
import type { FindState } from '@/lib/find'
import { loadTocRn, type OutlineEntry } from '@/lib/outline'
import { Rpc, type Transport } from '@/lib/rpc'
import type {
  Block,
  DiffMark,
  Doc,
  Hello,
  HighlightRow,
  Hit,
  Law,
  Library,
  Outcome,
  Session,
  Side,
  Version,
  Watch
} from '@shared/types'
import type { BridgeStatus } from '@shared/ipc'

export interface Comparison {
  kind: 'current' | 'previous' | 'watch'
  old: Version
  new: Version
  markup: Doc | null
  side: Side | null // null: bridge < 0.3.0 → markup only
  lTitle: string
  rTitle: string
}

export interface VersionView {
  versions: Version[] // oldest first
  idx: number
  law: Session | null // the session we came from (Esc returns there)
  lawDoc: string
  diff: boolean
  cmp: Comparison | null
}

export interface SideView {
  left: Block[]
  marks: DiffMark[]
  lTitle: string
  rTitle: string
}

export interface Cursor {
  doc: string
  block: number
}

export interface TempMark {
  doc: string
  block: number
  start: number
  end: number
  side?: 'old' | 'new'
}

export interface ScrollRequest {
  doc: string
  block: number // -1: start of the part
  seq: number
}

export interface Pane {
  id: number
  session: Session | null
  single: Doc | null
  docs: Record<string, Doc> // loaded parts of the session (by doc_id)
  outline: OutlineEntry[] // single document: headings and Randnummern (lib/outline)
  cursor: Cursor | null
  scroll: ScrollRequest | null
  temp: TempMark | null
  side: SideView | null
  vview: VersionView | null
  viewBadge: string
  fassung: string
  status: string
  loading: number
  find: FindState | null // last Strg+F of this side (query + hits)
  findOpen: boolean
  findFocus: number // bump → focus the find field
  selecting: boolean // v: keyboard selection active
  narrow: boolean // too narrow for side-by-side (reader width)
  partChanged: string
  /** restored view: what this side should show until it has loaded (lazy tabs) */
  pending?: { law?: Law; doc_id?: string; hit?: Hit } | null
}

/** A tab: one view (one or two panes). The active tab lives in AppState.panes/focus. */
export interface Tab {
  id: number
  panes: Pane[]
  focus: number
  /** documents must be reopened on activation (web: new bridge after a reconnect) */
  stale?: boolean
}

export interface ResultItem {
  law?: Law
  hit?: Hit
}

export type ResultsPurpose = 'outcome' | 'refs' | 'jud' | 'versions'

export interface ResultsDialog {
  type: 'results'
  id: number
  pane: number
  title: string
  purpose: ResultsPurpose
  items: ResultItem[]
  out?: Outcome
  hints?: string
  loading?: boolean
  onPick?: (it: ResultItem) => void
  /** extra keys on the current item (c / d / expand); true = handled */
  extra?: (it: ResultItem, key: string) => boolean
}

export type Dialog =
  | { type: 'quick'; id: number; pane: number; initial?: string }
  | ResultsDialog
  | { type: 'projects'; id: number }
  | { type: 'highlights'; id: number; rows: HighlightRow[] }
  | { type: 'help'; id: number }
  | { type: 'webHelp'; id: number }
  | { type: 'helpArticle'; id: number; slug: string }
  | { type: 'palette'; id: number }
  | { type: 'date'; id: number; pane: number }
  | { type: 'jump'; id: number; pane: number }
  | { type: 'watchlist'; id: number }
  | { type: 'settings'; id: number }
  | { type: 'about'; id: number }
  | { type: 'welcome'; id: number }
  | { type: 'legal'; id: number; page: 'privacy' | 'license' }


export interface AppState {
  hello: Hello | null
  bridge: BridgeStatus | null // set when the bridge is down / not found
  panes: Pane[]
  focus: number // id of the focused pane
  /** all tabs; the entry of the active one is a stale copy – its live state is panes/focus */
  tabs: Tab[]
  activeTab: number
  tocHidden: boolean
  /** TOC of a judgment: Randnummern listed (else only headings) */
  tocRn: boolean
  sidebarOpen: boolean
  rightOpen: boolean
  dismissedSummary: string | null
  lib: Library
  watches: Watch[]
  watchChanged: number
  cmpLayout: 'side' | 'markup'
  theme: 'dark' | 'light' | 'auto'
  systemDark: boolean
  serif: boolean
  readerWidth: number
  dialogs: Dialog[]
  splitUsed: boolean
  /** data sources that failed recently ("Findok"), see features/sources */
  down: string[]
}

let paneSeq = 0
export function newPane(): Pane {
  return {
    id: ++paneSeq,
    session: null,
    single: null,
    docs: {},
    outline: [],
    cursor: null,
    scroll: null,
    temp: null,
    side: null,
    vview: null,
    viewBadge: '',
    fassung: '',
    status: '',
    loading: 0,
    find: null,
    findOpen: false,
    findFocus: 0,
    selecting: false,
    narrow: false,
    partChanged: ''
  }
}

/** Split view: the new side shows the same document at the same place (own cursor/search). */
export function clonePane(p: Pane): Pane {
  return {
    ...p,
    id: ++paneSeq,
    docs: { ...p.docs },
    find: null,
    findOpen: false,
    loading: 0,
    selecting: false,
    temp: null,
    scroll: p.cursor ? { doc: p.cursor.doc, block: p.cursor.block, seq: Date.now() } : null,
    vview: p.vview ? { ...p.vview } : null
  }
}

let tabSeq = 0
export function newTabId(): number {
  return ++tabSeq
}

export const initialState = (): AppState => {
  const first = newPane()
  const tab = newTabId()
  return {
  hello: null,
  bridge: null,
  panes: [first],
  focus: first.id,
  tabs: [{ id: tab, panes: [first], focus: first.id }],
  activeTab: tab,
  tocHidden: false,
  tocRn: loadTocRn(),
  sidebarOpen: true,
  rightOpen: false,
  dismissedSummary: null,
  lib: { projects: [], active: 0, items: [] },
  watches: [],
  watchChanged: 0,
  cmpLayout: 'side',
  theme: 'auto',
  systemDark: false,
  serif: true,
  readerWidth: 96,
  dialogs: [],
  splitUsed: false,
  down: []
  }
}

export const useApp = create<AppState>(() => initialState())

// ---------------------------------------------------------------------- bridge
let rpcInstance: Rpc | null = null
export function setTransport(t: Transport): Rpc {
  rpcInstance?.dispose()
  rpcInstance = new Rpc(t)
  return rpcInstance
}
export function rpc(): Rpc {
  if (!rpcInstance) throw new Error('Bridge-Transport nicht gesetzt')
  return rpcInstance
}

// ---------------------------------------------------------------------- helpers
export const get = () => useApp.getState()
export const set = useApp.setState

/** Pane `id` – of the active tab, else of a background tab (answers that arrive late). */
export function pane(id: number): Pane | undefined {
  const s = get()
  const live = s.panes.find((p) => p.id === id)
  if (live) return live
  for (const t of s.tabs) if (t.id !== s.activeTab) for (const p of t.panes) if (p.id === id) return p
  return undefined
}

export function focused(): Pane {
  const s = get()
  return s.panes.find((p) => p.id === s.focus) ?? s.panes[0]
}

/** Update pane `id` (no-op if it is gone – an answer for a closed side). */
export function updatePane(id: number, patch: Partial<Pane> | ((p: Pane) => Partial<Pane>)): void {
  set((s) => {
    const i = s.panes.findIndex((p) => p.id === id)
    if (i < 0) {
      // a pane of a background tab (an answer that arrives after a tab switch)
      const t = s.tabs.find((x) => x.id !== s.activeTab && x.panes.some((p) => p.id === id))
      if (!t) return s
      const tabs = s.tabs.map((x) =>
        x === t ? { ...x, panes: x.panes.map((p) => (p.id === id ? { ...p, ...(typeof patch === 'function' ? patch(p) : patch) } : p)) } : x
      )
      return { tabs }
    }
    const p = s.panes[i]
    const next = { ...p, ...(typeof patch === 'function' ? patch(p) : patch) }
    const panes = s.panes.slice()
    panes[i] = next
    return { panes }
  })
}

export function isSplit(): boolean {
  return get().panes.length > 1
}

let dialogSeq = 0
type DialogInput = Dialog extends infer D ? (D extends Dialog ? Omit<D, 'id'> : never) : never

export function pushDialog(d: DialogInput): number {
  const id = ++dialogSeq
  set((s) => {
    const dialog = { ...d, id } as Dialog
    // a dialog that belongs to a side gives that side the focus (TUI: inPane + overlay)
    const pid = 'pane' in dialog ? dialog.pane : s.focus
    const focus = s.panes.some((p) => p.id === pid) ? pid : s.focus
    return { dialogs: [...s.dialogs, dialog], focus }
  })
  return id
}

export function closeDialog(id?: number): void {
  set((s) => ({ dialogs: id === undefined ? s.dialogs.slice(0, -1) : s.dialogs.filter((d) => d.id !== id) }))
}

export function updateDialog<T extends Dialog>(id: number, fn: (d: T) => Partial<T>): void {
  set((s) => ({ dialogs: s.dialogs.map((d) => (d.id === id ? ({ ...d, ...fn(d as T) } as Dialog) : d)) }))
}

export function dialog<T extends Dialog = Dialog>(id: number): T | undefined {
  return get().dialogs.find((d) => d.id === id) as T | undefined
}

export function topDialog(): Dialog | undefined {
  const d = get().dialogs
  return d[d.length - 1]
}

export function setting(key: string): string {
  return get().hello?.settings?.[key] ?? ''
}

export function isDark(s: Pick<AppState, 'theme' | 'systemDark'> = get()): boolean {
  return s.theme === 'dark' || (s.theme === 'auto' && s.systemDark)
}

/** The part (document) under the cursor of a pane. */
export function cursorDoc(p: Pane): Doc | null {
  if (p.single) return p.single
  if (!p.cursor) return null
  return p.docs[p.cursor.doc] ?? null
}

/** TOC index of the cursor's part (-1 none). */
export function cursorIndex(p: Pane): number {
  if (!p.session || !p.cursor) return -1
  const doc = p.cursor.doc
  return p.session.entries.findIndex((e) => e.doc_id === doc)
}
