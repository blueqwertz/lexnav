// Search bar of a pane, whole law / document in the bridge (session_search /
// doc_search), hits streamed; Enter jumps to the first hit after the cursor; n/p walk.

import { firstJump, newFind, resort, stepTarget, type FindState, type HitPos } from '@/lib/find'
import { errText, isCancel, STREAM_TIMEOUT } from '@/lib/rpc'
import { notify } from '@/lib/notify'
import { truncate } from '@/lib/text'
import { cursorIndex, pane, rpc, updatePane, type Pane } from '@/state/store'
import type { SearchDone, SearchMatch } from '@shared/types'
import { jumpTo, nextSeq } from './open'

const running = new Map<number, AbortController>()

export function findKey(p: Pane): { key: string; label: string; docId: string; scope: FindState['scope'] } | null {
  if (p.session) return { key: p.session.key, label: p.session.law.label, docId: '', scope: p.session.law.source === 'ris' ? 'law' : 'parts' }
  if (p.single) return { key: `doc:${p.single.doc_id}`, label: truncate(p.single.title, 40), docId: p.single.doc_id, scope: 'doc' }
  return null
}

export function wrapWord(p: Pane): string {
  return p.session && p.session.law.source === 'ris' ? 'des Gesetzes' : 'des Dokuments'
}

export function cursorHitPos(p: Pane): HitPos {
  return { index: p.session ? cursorIndex(p) : -1, block: p.cursor?.block ?? 0, side: 1, off: 0 }
}

/** Open the bar (again with the last query of this document). */
export function openFind(pid: number): void {
  const p = pane(pid)
  if (!p) return
  const k = findKey(p)
  if (!k) return notify('Zuerst ein Dokument öffnen', 'warning')
  if (p.find && p.find.key === k.key) {
    updatePane(pid, { findOpen: true, findFocus: p.findFocus + 1 })
    return
  }
  stopFind(pid, true)
  updatePane(pid, (q) => ({ find: newFind(k.key, k.label, k.docId, k.scope), findOpen: true, findFocus: q.findFocus + 1 }))
}

export function setFindQuery(pid: number, query: string): void {
  stopFind(pid)
  updatePane(pid, (p) => p.find ? {
    find: { ...newFind(p.find.key, p.find.label, p.find.docId, p.find.scope), query },
    temp: null
  } : {})
}

/** Stop a running search; clear: forget the hits too (another document opened). */
export function stopFind(pid: number, clear = false): void {
  running.get(pid)?.abort()
  running.delete(pid)
  if (clear) updatePane(pid, { find: null, findOpen: false })
}

function setFind(pid: number, fn: (f: FindState) => FindState): FindState | null {
  let out: FindState | null = null
  updatePane(pid, (p) => {
    if (!p.find) return {}
    out = fn(p.find)
    return { find: out }
  })
  return out
}

function maybeFirstJump(pid: number, f: FindState | null): void {
  if (!f) return
  const j = firstJump(f)
  if (!j) return
  setFind(pid, (x) => ({ ...x, pending: false }))
  const p = pane(pid)
  gotoFind(pid, j.i, j.wrapped && p ? endHint(p) : '')
}

export function endHint(p: Pane): string {
  return `Ende ${wrapWord(p)} erreicht – weiter am Anfang`
}
export function startHint(p: Pane): string {
  return `Anfang ${wrapWord(p)} erreicht – weiter am Ende`
}

/** Enter with a new query: search, then jump to the first hit after the cursor. */
export function runFind(pid: number): void {
  const p = pane(pid)
  const f0 = p?.find
  if (!p || !f0) return
  const text = f0.query.trim()
  if (!text) return
  stopFind(pid)
  const from = cursorHitPos(p)
  setFind(pid, (f) => ({
    ...f,
    searched: f.query,
    matches: [],
    order: [],
    cur: -1,
    busy: true,
    pending: true,
    progress: 0,
    status: 'sucht …',
    from,
    first: Math.max(0, from.index),
    total: p.session && !f.docId ? p.session.entries.length : 0
  }))
  const ac = new AbortController()
  running.set(pid, ac)
  const start = p.cursor?.doc ?? ''
  const [op, data] = f0.docId
    ? ['doc_search', { doc_id: f0.docId, text }]
    : ['session_search', { key: f0.key, start, text }]
  rpc()
    .call<SearchDone>(op, data, {
      signal: ac.signal,
      timeoutMs: STREAM_TIMEOUT,
      onEvent: (ev: unknown) => {
        if (ac.signal.aborted) return
        if (Array.isArray(ev)) {
          const f = setFind(pid, (x) => resort({ ...x, matches: [...x.matches, ...(ev as SearchMatch[])] }))
          maybeFirstJump(pid, f)
          return
        }
        const pr = ev as { progress?: number; total?: number }
        if (pr && typeof pr.total === 'number' && pr.total > 0) {
          const f = setFind(pid, (x) => ({
            ...x,
            progress: pr.progress ?? 0,
            total: pr.total ?? x.total,
            status: `durchsucht ${pr.progress}/${pr.total} Bestimmungen …`
          }))
          maybeFirstJump(pid, f)
        }
      }
    })
    .then((d) => {
      if (ac.signal.aborted) return
      const q = pane(pid)
      const f = setFind(pid, (x) => {
        let status = `im ganzen Gesetz (${d.checked} Bestimmungen)`
        if (x.docId) status = 'im ganzen Dokument'
        else if (q?.session && q.session.law.source !== 'ris') status = `im ganzen Dokument (${d.checked} Teile)`
        if (d.limited) status += ' · nur die ersten 250'
        if (d.failures > 0) status += ` · ${d.failures} nicht ladbar`
        if (x.matches.length === 0) status = q && wrapWord(q) === 'des Gesetzes' ? 'Keine Treffer im Gesetz' : 'Keine Treffer im Dokument'
        return { ...x, busy: false, status }
      })
      maybeFirstJump(pid, f)
    })
    .catch((e) => {
      if (ac.signal.aborted || isCancel(e)) return
      setFind(pid, (x) => ({ ...x, busy: false, status: `Fehler: ${errText(e)}` }))
    })
    .finally(() => {
      if (running.get(pid) === ac) running.delete(pid)
    })
}

/** Jump to hit i (position in law order); cursor, TOC, header follow. */
export function gotoFind(pid: number, i: number, hint: string): void {
  const p = pane(pid)
  const f = p?.find
  if (!p || !f || !f.order.length) return
  const n = f.order.length
  i = ((i % n) + n) % n
  setFind(pid, (x) => ({ ...x, cur: i }))
  const m = f.matches[f.order[i]]
  if (m.index < 0) {
    const doc = p.single?.doc_id
    if (doc && m.block >= 0) {
      updatePane(pid, {
        temp: { doc, block: m.block, start: m.start, end: m.end, side: m.side === 'old' ? 'old' : undefined },
        cursor: { doc, block: m.block },
        scroll: { doc, block: m.block, seq: nextSeq() }
      })
    }
  } else if (m.block < 0) {
    jumpTo(pid, m.index, -1, 0, null)
  } else {
    const doc = p.session?.entries[m.index]?.doc_id ?? m.doc_id
    jumpTo(pid, m.index, m.block, m.start, { doc, block: m.block, start: m.start, end: m.end })
  }
  if (hint) notify(hint, 'info')
}

export function stepFind(pid: number, d: 1 | -1): boolean {
  const p = pane(pid)
  const f = p?.find
  if (!p || !p.findOpen || !f || !f.order.length) return false
  if (f.cur < 0) setFind(pid, (x) => ({ ...x, pending: false }))
  const t = stepTarget(f, d, cursorHitPos(p))
  if (!t) return false
  gotoFind(pid, t.i, t.hint === 'end' ? endHint(p) : t.hint === 'start' ? startHint(p) : '')
  return true
}

/** Esc: the hit walk ends, the cursor stays where it is. */
export function endFind(pid: number): void {
  stopFind(pid)
  setFind(pid, (x) => x.busy ? {
    ...newFind(x.key, x.label, x.docId, x.scope), query: x.query
  } : x)
  updatePane(pid, { findOpen: false, temp: null })
}

/** A search with hits is open: n/p walk through hits. */
export function findActive(p: Pane): boolean {
  return !!(p.findOpen && p.find && p.find.order.length > 0)
}
