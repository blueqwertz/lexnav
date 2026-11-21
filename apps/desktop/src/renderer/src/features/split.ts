// Split view: two independent readers; the one with the focus gets keys and dialogs.
// Saved as setting "split" in the TUI's format, so both apps restore the same view.

import { notify } from '@/lib/notify'
import { clonePane, cursorDoc, focused, get, newPane, pane, rpc, set, setting, updatePane, type Pane } from '@/state/store'
import type { Hit, Law } from '@shared/types'
import { stopFind } from './find'
import { nextSeq, openDoc, openLaw, syncGriff } from './open'

export interface PaneRef {
  law?: Law
  doc_id?: string
  hit?: Hit
}

/** What reopens a side after a restart (a version/comparison: the § in the law). */
export function paneRef(p: Pane): PaneRef {
  const v = p.vview
  if (v?.law) return { law: v.law.law, doc_id: v.lawDoc }
  const cur = cursorDoc(p)
  if (p.session) {
    const src = p.session.law.source
    if (src === 'ris' || !src) return cur ? { law: p.session.law, doc_id: cur.doc_id } : { law: p.session.law }
    return cur?.hit ? { hit: cur.hit } : {}
  }
  if (p.single?.hit) return { hit: p.single.hit }
  return {}
}

export function openPaneRef(id: number, ref: PaneRef): Promise<void> | undefined {
  if (ref.law) return openLaw(id, ref.law, null, ref.doc_id ?? '', !ref.doc_id)
  if (ref.hit) return openDoc(id, ref.hit)
}

export function splitValue(): string {
  const s = get()
  if (s.panes.length < 2) return ''
  return JSON.stringify({ focus: Math.max(0, s.panes.findIndex((p) => p.id === s.focus)), panes: s.panes.map(paneRef) })
}

let last = ''
let timer: ReturnType<typeof setTimeout> | undefined

/** Store the split (setting "split", '' when closed) – debounced, also on every move. */
export function saveSplit(now = false): void {
  const write = () => {
    const val = splitValue()
    if (val === last) return
    last = val
    if (val === '' && setting('split') === '' && !get().splitUsed) return // never used: nothing to write
    set({ splitUsed: true })
    void rpc().call('set_setting', { key: 'split', value: val }).catch(() => {})
  }
  if (timer) clearTimeout(timer)
  if (now) write()
  else timer = setTimeout(write, 800)
}

export function toggleSplit(): void {
  const s = get()
  if (s.panes.length > 1) {
    const keep = focused()
    for (const p of s.panes) if (p.id !== keep.id) stopFind(p.id)
    set({ panes: [keep], focus: keep.id, region: 'reader' })
    saveSplit(true)
    syncGriff()
    return
  }
  const cur = focused()
  const n = clonePane(cur)
  set({ panes: [cur, n], focus: n.id, region: 'reader' })
  saveSplit(true)
  notify('Tab wechselt die Seite · / öffnet in der aktiven Seite · t/Esc schließt', 'info', 'Split-Ansicht')
}

export function focusPane(id: number): void {
  if (get().focus === id || !pane(id)) return
  set({ focus: id, region: 'reader' })
  syncGriff()
}

export function otherPane(): void {
  const s = get()
  if (s.panes.length < 2) return notify('Keine Split-Ansicht offen – t öffnet sie', 'info')
  const other = s.panes.find((p) => p.id !== s.focus)
  if (other) focusPane(other.id)
}

/** The pane that is not focused – opening the split if needed (context menu „in Split“). */
export function otherSide(): number {
  let s = get()
  if (s.panes.length < 2) {
    toggleSplit()
    s = get()
    return s.focus
  }
  return s.panes.find((p) => p.id !== s.focus)!.id
}

/** Open a TOC entry (or the current document) in the other side. */
export function openInOther(target?: { law: Law; doc: string } | { hit: Hit }): void {
  const src = focused()
  if (!target) {
    const r = paneRef(src)
    if (r.law) target = { law: r.law, doc: r.doc_id ?? '' }
    else if (r.hit) target = { hit: r.hit }
    else return notify('Zuerst ein Dokument öffnen', 'warning')
  }
  const s = get()
  if (s.panes.length < 2) {
    // a fresh right side (not a clone) that then opens the target
    const n = newPane()
    set({ panes: [src, n], focus: n.id, region: 'reader' })
  } else {
    const other = s.panes.find((p) => p.id !== s.focus)!
    set({ focus: other.id })
  }
  const pid = get().focus
  if ('hit' in target) void openDoc(pid, target.hit)
  else void openLaw(pid, target.law, null, target.doc, !target.doc)
  saveSplit()
}

/** Reopen the split of the last run (both sides load their documents). */
export function restoreSplit(raw: string): boolean {
  let st: { focus?: number; panes?: PaneRef[] }
  try {
    st = JSON.parse(raw)
  } catch {
    return false
  }
  if (!raw || !st.panes || st.panes.length !== 2 || get().panes.length > 1) return false
  const left = get().panes[0]
  const right = newPane()
  set({ panes: [left, right], focus: [left, right][Math.max(0, Math.min(1, st.focus ?? 0))].id, splitUsed: true })
  last = raw
  void openPaneRef(left.id, st.panes[0])
  void openPaneRef(right.id, st.panes[1])
  return true
}

/** ⌘W: split → close the active side; otherwise remove the open register from the Griffband. */
export function closeTab(): void {
  const s = get()
  if (s.panes.length > 1) {
    const other = s.panes.find((p) => p.id !== s.focus)!
    stopFind(s.focus)
    set({ panes: [other], focus: other.id })
    saveSplit(true)
    return
  }
  const p = focused()
  const ref = p.vview?.law?.law.gesetzesnummer ?? p.session?.law.gesetzesnummer ?? p.single?.doc_id ?? ''
  const it = s.lib.items.find((x) => x.ref === ref)
  if (!it) return notify('Dieses Dokument ist nicht im Griffband (+ fügt es hinzu)', 'info')
  void rpc()
    .call('projects', { op: 'remove_item', id: it.id })
    .then((l: any) => {
      set({ lib: l })
      notify(`${it.label} aus dem Griffband entfernt`, 'info')
    })
}

export function scrollCursorIntoView(pid: number): void {
  const p = pane(pid)
  if (p?.cursor) updatePane(pid, { scroll: { ...p.cursor, seq: nextSeq() } })
}
