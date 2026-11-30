// Command dispatcher: key presses (via the shared keymap), native menu clicks, palette and
// context menus all end up in run(id).

import { proGate } from '@/lib/pro'
import type { FeatureId } from '@shared/features'
import { host } from '@/lib/host'
import { commandForKey, eventToSpec, type Ctx } from '@shared/keymap'
import { platform } from '@/lib/platform'
import { notify } from '@/lib/notify'
import { isOfflineWeb, OFFLINE_SEARCH } from '@/lib/offline'
import { errText } from '@/lib/rpc'
import { readers } from '@/state/readers'
import { cursorIndex, focused, get, isDark, pushDialog, rpc, set, updatePane, type Pane } from '@/state/store'
import type { HighlightRow } from '@shared/types'
import { findActive, openFind, stepFind } from './find'
import { copyCitation, copySelection, mark, openBrowser, unmark } from './marks'
import { activeRef, addToProject, jumpTo, openGriff, references, removeGriff, syncGriff, tocJump } from './open'
import { openInOther, otherPane, saveSplit, toggleSplit } from './split'
import { closeTab, cycleTab, newTab, saveView } from './tabs'
import {
  backToLaw,
  compareCurrent,
  diffPrevious,
  openFassungen,
  openJudikatur,
  openLawAt,
  stepVersion,
  toggleCompareLayout
} from './versions'
import { openWatchlist, watchCheck, watchToggle } from './watch'
import { exportData, importData } from './userdata'

export function keyContext(p: Pane = focused()): Ctx {
  const sel = readers.get(p.id)?.selection()
  return {
    version: !!p.vview,
    compare: !!p.vview?.cmp,
    selection: !!(sel && sel.length) || p.selecting,
    split: get().panes.length > 1,
    find: findActive(p),
    doc: !!(p.session || p.single)
  }
}

// ---------------------------------------------------------------------- theme / view

export function setMode(mode: 'dark' | 'light' | 'auto', announce = true): void {
  set({ theme: mode })
  host().desktop?.setTheme(mode === 'auto' ? 'system' : mode)
  void rpc().call('set_setting', { key: 'theme', value: mode }).catch(() => {})
  if (announce) notify(`Darstellung: ${mode === 'auto' ? 'automatisch' : isDark() ? 'dunkel' : 'hell'}`, 'info')
}

function toggleToc(): void {
  set((s) => ({ tocHidden: !s.tocHidden, region: s.region === 'toc' ? 'reader' : s.region }))
}

export function openHighlights(): void {
  rpc()
    .call<HighlightRow[]>('highlights_all')
    .then((rows) => pushDialog({ type: 'highlights', rows }))
    .catch((e) => notify(errText(e), 'error'))
}

/** Tab: split → other side; otherwise focus Griffband → Inhalt → Text. */
function cycleFocus(d: 1 | -1): void {
  const s = get()
  if (s.panes.length > 1) return otherPane()
  const order: ('griff' | 'toc' | 'reader')[] = []
  if (s.sidebarOpen) order.push('griff')
  if (!s.tocHidden && (focused().session || focused().outline.length)) order.push('toc')
  order.push('reader')
  const i = Math.max(0, order.indexOf(s.region))
  const next = order[(i + d + order.length) % order.length]
  const p = focused()
  set({
    region: next,
    tocCursor: next === 'toc' ? (p.session ? cursorIndex(p) : 0) : s.tocCursor,
    griffCursor: next === 'griff' && s.griffCursor < 0 && s.lib.items.length ? 0 : s.griffCursor
  })
  if (next === 'reader') readers.get(p.id)?.focus()
}

/** Esc in the reader: selection / hit mark → Fassung → § im Gesetz → split closes. */
function escape(): void {
  const s = get()
  if (s.region !== 'reader') {
    set({ region: 'reader' })
    syncGriff()
    readers.get(s.focus)?.focus()
    return
  }
  const p = focused()
  let had = readers.get(p.id)?.clearSelection() ?? false
  if (p.selecting || p.temp) {
    had = true
    updatePane(p.id, { selecting: false, temp: null })
  }
  if (had) return
  if (p.vview && backToLaw(p.id)) return
  if (s.panes.length > 1) toggleSplit()
}

// ---------------------------------------------------------------------- run

const desktopCommands = new Set(['bridgeRestart', 'quit', 'dataExport', 'dataImport'])

export function commandAvailable(id: string): boolean {
  return !desktopCommands.has(id) || !!host().desktop
}

/** Commands that need Pro (docs/PRICING.md); the unmark, list and export commands stay free. */
const PRO_COMMANDS: Record<string, FeatureId> = {
  judikatur: 'judikatur',
  fassungen: 'versions',
  compareCurrent: 'versions',
  compareLayout: 'versions',
  diffPrevious: 'versions',
  versionPrev: 'versions',
  versionNext: 'versions',
  lawAt: 'law_at',
  watchToggle: 'watch',
  watchLaw: 'watch',
  watchCheck: 'watch',
  mark1: 'marks',
  mark2: 'marks',
  mark3: 'marks',
  mark4: 'marks',
  addToProject: 'griff'
}

export function run(id: string): void {
  if (!commandAvailable(id)) return
  if (PRO_COMMANDS[id] && !proGate(PRO_COMMANDS[id])) return
  const s = get()
  const p = focused()
  const pid = p.id
  const r = readers.get(pid)
  switch (id) {
    case 'quickSearch':
      if (isOfflineWeb()) return notify(OFFLINE_SEARCH, 'warning')
      if (!s.dialogs.some((d) => d.type === 'quick')) pushDialog({ type: 'quick', pane: pid })
      return
    case 'find':
      return openFind(pid)
    case 'findNext':
      if (!stepFind(pid, 1)) openFind(pid)
      return
    case 'findPrev':
      if (!stepFind(pid, -1)) openFind(pid)
      return
    case 'jump':
      if (!p.session) return notify('Zuerst ein Gesetz öffnen', 'warning')
      pushDialog({ type: 'jump', pane: pid })
      return
    case 'nextPart':
    case 'prevPart': {
      const d = id === 'nextPart' ? 1 : -1
      if (findActive(p)) {
        stepFind(pid, d)
        return
      }
      return partStep(p, d)
    }
    case 'pageDown':
      return r?.pageDown()
    case 'pageUp':
      return r?.pageUp()
    case 'lineDown':
      return r?.lineDown()
    case 'lineUp':
      return r?.lineUp()
    case 'top':
    case 'bottom':
      return edge(p, id === 'top' ? -1 : 1)
    case 'references':
      return references(pid)
    case 'openBrowser':
      return openBrowser(pid)
    case 'citation':
      return copyCitation(pid)
    case 'escape':
      return escape()
    case 'splitToggle':
      return toggleSplit()
    case 'focusCycle':
      return cycleFocus(1)
    case 'focusCycleBack':
      return cycleFocus(-1)
    case 'splitOther':
      return otherPane()
    case 'openInOther':
      return openInOther()
    case 'fassungen':
      return openFassungen(pid)
    case 'compareCurrent':
      return compareCurrent(pid)
    case 'compareLayout':
      return toggleCompareLayout(pid)
    case 'diffPrevious':
      return diffPrevious(pid)
    case 'versionPrev':
      return stepVersion(pid, -1)
    case 'versionNext':
      return stepVersion(pid, 1)
    case 'backToLaw':
      if (!backToLaw(pid)) notify('Keine Fassung offen', 'info')
      return
    case 'lawAt':
      return openLawAt(pid)
    case 'judikatur':
      return openJudikatur(pid)
    case 'watchToggle':
      return watchToggle(pid)
    case 'watchLaw':
      return watchToggle(pid, true)
    case 'watchlist':
      return openWatchlist()
    case 'watchCheck':
      void watchCheck(true)
      return
    case 'select':
      return r?.toggleSelect()
    case 'mark1':
    case 'mark2':
    case 'mark3':
    case 'mark4':
      return mark(pid, Number(id.slice(4)))
    case 'unmark':
      return unmark(pid)
    case 'copy':
      return copySelection(pid)
    case 'highlights':
      return openHighlights()
    case 'projects':
      pushDialog({ type: 'projects' })
      return
    case 'addToProject':
      return addToProject(pid)
    case 'closeTab':
      return closeTab()
    case 'newTab':
      newTab()
      return
    case 'nextTab':
      return cycleTab(1)
    case 'prevTab':
      return cycleTab(-1)
    case 'removeGriff':
      return removeOpenGriff()
    case 'tocToggle':
      return toggleToc()
    case 'sidebarToggle':
      set((x) => ({ sidebarOpen: !x.sidebarOpen, region: x.region === 'griff' ? 'reader' : x.region }))
      return
    case 'rightPanelToggle':
      set({ rightOpen: !s.rightOpen })
      return
    case 'themeToggle':
      return setMode(isDark() ? 'light' : 'dark')
    case 'themeLight':
      return setMode('light')
    case 'themeDark':
      return setMode('dark')
    case 'themeAuto':
      return setMode('auto')
    case 'fontToggle': {
      const serif = !s.serif
      set({ serif })
      void rpc().call('set_setting', { key: 'desktop_font', value: serif ? 'serif' : 'sans' }).catch(() => {})
      return
    }
    case 'palette':
      if (!s.dialogs.some((d) => d.type === 'palette')) pushDialog({ type: 'palette' })
      return
    case 'help':
      if (!s.dialogs.some((d) => d.type === 'help')) pushDialog({ type: 'help' })
      return
    case 'settings':
      pushDialog({ type: 'settings' })
      return
    case 'about':
      if (!s.dialogs.some((d) => d.type === 'about')) pushDialog({ type: 'about' })
      return
    case 'dataExport':
      void exportData()
      return
    case 'dataImport':
      void importData()
      return
    case 'bridgeRestart':
      void host().desktop?.restart().then((st) => {
        set({ bridge: st.alive ? null : st })
        notify(st.alive ? 'Bridge neu gestartet' : `Bridge: ${st.error}`, st.alive ? 'info' : 'error')
        if (st.alive) location.reload()
      })
      return
    case 'quit':
      saveView(true)
      saveSplit(true)
      setTimeout(() => host().desktop?.quit(), 150)
      return
  }
  if (/^griff[1-9]$/.test(id)) return openGriff(pid, Number(id.slice(5)) - 1)
}

function partStep(p: Pane, d: 1 | -1): void {
  if (p.session) {
    const i = cursorIndex(p) + d
    if (i < 0 || i >= p.session.entries.length) return
    return jumpTo(p.id, i, -1, 0, null)
  }
  if (p.single && p.cursor) {
    // single document: next / previous heading of the outline
    const b = p.cursor.block
    const list = p.outline
    const target = d > 0 ? list.find((o) => o.block > b) : [...list].reverse().find((o) => o.block < b)
    if (target) updatePane(p.id, { cursor: { doc: p.single.doc_id, block: target.block }, scroll: { doc: p.single.doc_id, block: target.block, seq: Date.now() } })
  }
}

function edge(p: Pane, d: 1 | -1): void {
  if (p.session) {
    const i = d < 0 ? 0 : p.session.entries.length - 1
    return jumpTo(p.id, i, -1, 0, null)
  }
  if (p.single) {
    const block = d < 0 ? 0 : p.single.blocks.length - 1
    updatePane(p.id, { cursor: { doc: p.single.doc_id, block }, scroll: { doc: p.single.doc_id, block, seq: Date.now() } })
  }
}

/** The open law / document out of the Griffband (was ⌘W before tabs). */
function removeOpenGriff(): void {
  const ref = activeRef(focused())
  const it = get().lib.items.find((x) => x.ref === ref)
  if (!it) return notify('Dieses Dokument ist nicht im Griffband (+ fügt es hinzu)', 'info')
  removeGriff(it.id)
  notify(`${it.label} aus dem Griffband entfernt`, 'info')
}

// ---------------------------------------------------------------------- keyboard

let lastKey = { id: '', t: 0 }

/** Menu clicks right after the same key press are the key's echo (some platforms deliver
 * both): run once. */
export function runFromMenu(id: string): void {
  if (lastKey.id === id && performance.now() - lastKey.t < 400) return
  run(id)
}

function inTextField(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el || !el.tagName) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
}

/** Lists in the sidebar / TOC with keyboard focus (region griff / toc). */
function regionKey(spec: string): boolean {
  const s = get()
  if (s.region === 'griff') {
    const n = s.lib.items.length
    const c = s.griffCursor
    switch (spec) {
      case 'down':
      case 'j':
        set({ griffCursor: Math.min(n - 1, c + 1) })
        return true
      case 'up':
      case 'k':
        set({ griffCursor: Math.max(0, c - 1) })
        return true
      case 'home':
        set({ griffCursor: 0 })
        return true
      case 'end':
        set({ griffCursor: n - 1 })
        return true
      case 'enter':
        if (c >= 0) openGriff(s.focus, c)
        return true
      case 'delete':
      case 'backspace':
        if (c >= 0 && s.lib.items[c]) removeGriff(s.lib.items[c].id)
        return true
    }
    return false
  }
  if (s.region === 'toc') {
    const p = focused()
    const n = p.session ? p.session.entries.length : p.outline.length
    const c = s.tocCursor
    const page = 15
    const move = (x: number) => set({ tocCursor: Math.max(0, Math.min(n - 1, x)) })
    switch (spec) {
      case 'down':
      case 'j':
        move(c + 1)
        return true
      case 'up':
      case 'k':
        move(c - 1)
        return true
      case 'pgdown':
        move(c + page)
        return true
      case 'pgup':
        move(c - page)
        return true
      case 'home':
        move(0)
        return true
      case 'end':
        move(n - 1)
        return true
      case 'enter':
        if (c >= 0) {
          tocJump(p.id, c)
          readers.get(p.id)?.focus()
        }
        return true
    }
  }
  return false
}

export function onKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.isComposing) return
  const spec = eventToSpec(e, platform)
  if (!spec) return
  const s = get()
  // dialogs handle their own keys (Esc closes) – only global combos pass
  const inDialog = s.dialogs.length > 0
  // Local mobile drawers handle focus navigation without a store dialog.
  if (!inDialog && e.target instanceof Element && e.target.closest('[data-vaul-drawer]')) return
  const field = inTextField(e.target)
  if (!inDialog && !field && regionKey(spec)) {
    e.preventDefault()
    return
  }
  const cmd = commandForKey(spec, platform, keyContext(), field || inDialog)
  if (!cmd || !commandAvailable(cmd.id)) return
  if (inDialog && !['quickSearch', 'palette', 'projects', 'watchlist', 'quit', 'settings', 'about', 'newTab', 'nextTab', 'prevTab'].includes(cmd.id)) return
  e.preventDefault()
  e.stopPropagation()
  lastKey = { id: cmd.id, t: performance.now() }
  if (inDialog) set({ dialogs: [] })
  run(cmd.id)
}
