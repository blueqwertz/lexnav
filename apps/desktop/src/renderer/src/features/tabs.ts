// Tabs: every tab is one view (one pane, or two in the split). The active tab lives in
// AppState.panes/focus; the others are parked in AppState.tabs with their loaded documents.
// Each project remembers its tabs (setting "view:<project id>"): switching the project brings
// back exactly the tabs, split sides and places of the last visit.

import { host } from '@/lib/host'
import { notify } from '@/lib/notify'
import { compactWeb } from '@/lib/responsive'
import { get, newPane, newTabId, pane, pushDialog, rpc, set, updatePane, useApp, type AppState, type Pane, type Tab } from '@/state/store'
import type { Hit, Law } from '@shared/types'
import { nextSeq, syncGriff } from './open'
import { openPaneRef, paneRef, saveSplit, type PaneRef } from './split'

const MAX_TABS = 20

/** All tabs with the live state of the active one. */
export function allTabs(s: Pick<AppState, 'tabs' | 'activeTab' | 'panes' | 'focus'> = get()): Tab[] {
  const live = { panes: s.panes, focus: s.focus }
  const tabs = s.tabs.map((t) => (t.id === s.activeTab ? { ...t, ...live } : t))
  return tabs.some((t) => t.id === s.activeTab) ? tabs : [...tabs, { id: s.activeTab, ...live }]
}

/** Short title of a pane: „ABGB § 533“, a decision's number … */
export function paneTitle(p: Pane): string {
  const law = p.vview?.law?.law ?? p.session?.law
  if (law) {
    const name = law.abbr || law.label || law.title || ''
    const docId = p.vview?.lawDoc ?? p.cursor?.doc
    const part = docId ? p.session?.entries.find((e) => e.doc_id === docId)?.section : ''
    return [name, part].filter(Boolean).join(' ') || 'Gesetz'
  }
  if (p.single) return p.single.title || p.single.reference || 'Dokument'
  const r = p.pending
  if (r?.law) return r.law.abbr || r.law.label || 'Gesetz'
  if (r?.hit) return r.hit.title || 'Dokument'
  return 'Neuer Tab'
}

export function tabTitle(t: Tab): string {
  return t.panes.map(paneTitle).join(' | ')
}

/** Panes of a tab that comes to the front: scroll back to the cursor, reopen what is missing. */
function wake(t: Tab): Pane[] {
  return t.panes.map((p) => ({
    ...p,
    loading: 0,
    scroll: p.cursor ? { doc: p.cursor.doc, block: p.cursor.block, seq: nextSeq() } : p.scroll
  }))
}

function reopen(panes: Pane[], all: boolean): void {
  for (const p of panes) {
    if (!all && (p.session || p.single || !p.pending)) continue
    void openPaneRef(p.id, paneRef(p))
  }
}

export function activateTab(id: number): void {
  const s = get()
  if (id === s.activeTab) return
  const tabs = allTabs(s)
  const t = tabs.find((x) => x.id === id)
  if (!t) return
  const panes = wake(t)
  set({
    tabs: tabs.map((x) => (x.id === id ? { ...x, stale: false } : x)),
    activeTab: id,
    panes,
    focus: panes.some((p) => p.id === t.focus) ? t.focus : panes[0].id,
    region: 'reader'
  })
  reopen(panes, !!t.stale)
  syncGriff()
  saveSplit()
  saveView()
}

/** A new tab: Quick Search opens in it, it opens `target`, or stays empty ('empty'). */
export function newTab(target?: { law: Law; doc?: string } | { hit: Hit } | 'empty'): number | undefined {
  const s = get()
  const tabs = allTabs(s)
  if (tabs.length >= MAX_TABS) {
    notify(`Höchstens ${MAX_TABS} Tabs`, 'warning')
    return
  }
  const p = newPane()
  const id = newTabId()
  const at = tabs.findIndex((t) => t.id === s.activeTab) + 1
  set({
    tabs: [...tabs.slice(0, at), { id, panes: [p], focus: p.id }, ...tabs.slice(at)],
    activeTab: id,
    panes: [p],
    focus: p.id,
    region: 'reader'
  })
  if (target === 'empty') {
    /* the caller opens something */
  } else if (target) void openPaneRef(p.id, 'hit' in target ? { hit: target.hit } : { law: target.law, doc_id: target.doc })
  else pushDialog({ type: 'quick', pane: p.id })
  saveSplit()
  saveView()
  return p.id
}

export function cycleTab(d: 1 | -1): void {
  const s = get()
  const tabs = allTabs(s)
  if (tabs.length < 2) return
  const i = tabs.findIndex((t) => t.id === s.activeTab)
  activateTab(tabs[(i + d + tabs.length) % tabs.length].id)
}

/** Verweis, Fassungsvergleich: `run` opens something in a new tab right of the current one
 * (its pane seeded with `seed`). If the pane is still empty once loading ends (error, nothing
 * found), the tab closes and the origin tab comes back. With too many tabs, or on a phone (no
 * tab strip there), `run` gets `pid`. */
export function inNewTab(pid: number, run: (pid: number) => void, seed?: Partial<Pane>): void {
  if (compactWeb()) return run(pid)
  const from = get().activeTab
  const id = newTab('empty')
  if (id === undefined) return run(pid)
  if (seed) updatePane(id, seed)
  let started = false
  const stop = useApp.subscribe((s) => {
    const p = pane(id)
    const asked = s.dialogs.some((d) => (d as { pane?: number }).pane === id) // a list to choose from
    if (!p || p.session || p.single || asked) return stop()
    if (p.loading > 0) started = true
    else if (started) {
      stop()
      const t = allTabs().find((x) => x.panes.some((q) => q.id === id))
      if (t && t.panes.length === 1) closeTab(t.id, from)
    }
  })
  run(id)
}

/** ⌘W: close a tab (default the active one); the last tab closes the app. `back`: the tab that
 * comes to the front instead of the neighbour. */
export function closeTab(id = get().activeTab, back?: number): void {
  const s = get()
  const tabs = allTabs(s)
  if (tabs.length <= 1) {
    const desktop = host().desktop
    if (desktop) {
      saveView(true)
      saveSplit(true)
      setTimeout(() => desktop.quit(), 150)
      return
    }
    // the browser tab cannot be closed by the page: start over with an empty view
    const p = newPane()
    set({ tabs: [{ id: s.activeTab, panes: [p], focus: p.id }], panes: [p], focus: p.id, region: 'reader' })
    saveSplit(true)
    saveView()
    return
  }
  const i = tabs.findIndex((t) => t.id === id)
  if (i < 0) return
  const rest = tabs.filter((t) => t.id !== id)
  if (id !== s.activeTab) {
    set({ tabs: rest })
    saveView()
    return
  }
  const next = rest.find((t) => t.id === back) ?? rest[Math.min(i, rest.length - 1)]
  const panes = wake(next)
  set({
    tabs: rest.map((x) => (x.id === next.id ? { ...x, stale: false } : x)),
    activeTab: next.id,
    panes,
    focus: panes.some((p) => p.id === next.focus) ? next.focus : panes[0].id,
    region: 'reader'
  })
  reopen(panes, !!next.stale)
  syncGriff()
  saveSplit(true)
  saveView()
}

/** Web reconnect: the background tabs reopen their documents on the new bridge when shown. */
export function markTabsStale(): void {
  set((s) => ({ tabs: s.tabs.map((t) => (t.id === s.activeTab ? t : { ...t, stale: true })) }))
}

// ---------------------------------------------------------------------- per-project view

interface ViewRef {
  active: number
  tabs: { focus: number; panes: PaneRef[] }[]
}

export function viewValue(s: AppState = get()): string {
  const tabs = allTabs(s)
  const v: ViewRef = {
    active: Math.max(0, tabs.findIndex((t) => t.id === s.activeTab)),
    tabs: tabs.map((t) => ({ focus: Math.max(0, t.panes.findIndex((p) => p.id === t.focus)), panes: t.panes.map(paneRef) }))
  }
  return JSON.stringify(v)
}

const viewKey = (project: number) => `view:${project}`
const lastSaved = new Map<number, string>()
let timer: ReturnType<typeof setTimeout> | undefined
let paused = false
let ready = false // nothing is written before the start has restored the stored view

function writeView(project: number, val: string): void {
  if (project <= 0 || lastSaved.get(project) === val) return
  lastSaved.set(project, val)
  void rpc().call('set_setting', { key: viewKey(project), value: val }).catch(() => {})
}

/** Remember the tabs of the active project (debounced; `now` writes at once). */
export function saveView(now = false): void {
  if (paused || !ready) return
  if (timer) clearTimeout(timer)
  const write = () => writeView(get().lib.active, viewValue())
  if (now) write()
  else timer = setTimeout(write, 800)
}

/** Show a stored view (tabs, split sides, places). False: nothing (usable) stored. */
export function restoreView(raw: string | null | undefined): boolean {
  let v: ViewRef
  try {
    v = JSON.parse(raw || '')
  } catch {
    return false
  }
  const refs = (v?.tabs ?? []).filter((t) => Array.isArray(t?.panes) && t.panes.length > 0).slice(0, MAX_TABS)
  if (!refs.length) return false
  const tabs: Tab[] = refs.map((t) => {
    const panes = t.panes.slice(0, 2).map((ref) => ({ ...newPane(), pending: ref.law || ref.hit ? ref : null }))
    return { id: newTabId(), panes, focus: panes[Math.max(0, Math.min(panes.length - 1, t.focus ?? 0))].id }
  })
  const active = tabs[Math.max(0, Math.min(tabs.length - 1, v.active ?? 0))]
  set({ tabs, activeTab: active.id, panes: active.panes, focus: active.focus, region: 'reader', splitUsed: get().splitUsed || active.panes.length > 1 })
  reopen(active.panes, false)
  syncGriff()
  return true
}

/** Project switch: park the view of `from`, bring back the one of `to` (empty if none). */
export async function switchProjectView(from: number, to: number): Promise<void> {
  if (timer) clearTimeout(timer)
  if (from > 0) writeView(from, viewValue())
  paused = true
  try {
    const got = await rpc()
      .call<Record<string, string | null>>('settings', { keys: [viewKey(to)] })
      .catch(() => ({}) as Record<string, string | null>)
    if (get().lib.active !== to) return // switched again meanwhile
    const raw = got[viewKey(to)] ?? ''
    if (raw) lastSaved.set(to, raw)
    if (!restoreView(raw)) {
      const p = newPane()
      const id = newTabId()
      set({ tabs: [{ id, panes: [p], focus: p.id }], activeTab: id, panes: [p], focus: p.id, region: 'reader' })
    }
  } finally {
    paused = false
  }
  saveSplit(true)
}

/** Start: the view of the active project; older data only knows the split (setting "split"). */
export async function startView(): Promise<boolean> {
  const project = get().lib.active
  try {
    if (project <= 0) return false
    const got = await rpc()
      .call<Record<string, string | null>>('settings', { keys: [viewKey(project)] })
      .catch(() => ({}) as Record<string, string | null>)
    const raw = got[viewKey(project)] ?? ''
    if (raw) lastSaved.set(project, raw)
    // a document the user opened meanwhile (start search) wins over the stored view
    if (get().panes.some((p) => p.session || p.single || p.loading)) return false
    return restoreView(raw)
  } finally {
    ready = true
  }
}
