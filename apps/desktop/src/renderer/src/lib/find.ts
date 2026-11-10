// Strg+F hit bookkeeping (port of apps/tui/internal/ui/find.go, without the UI): hits arrive
// in groups while the bridge searches the whole law from the reading position; they are kept in
// law order; the first jump goes to the first hit *after the cursor* as soon as no closer hit can
// still arrive; n/p walk with wrap-around.

import type { SearchMatch } from '@shared/types'

/** Position of a hit; side-by-side: in one row the old version (side 0) comes first. */
export interface HitPos {
  index: number
  block: number
  side: number
  off: number
}

export function less(p: HitPos, o: HitPos): boolean {
  if (p.index !== o.index) return p.index < o.index
  if (p.block !== o.block) return p.block < o.block
  if (p.side !== o.side) return p.side < o.side
  return p.off < o.off
}

export function posOf(m: SearchMatch): HitPos {
  return { index: m.index, block: m.block, side: m.side === 'old' ? 0 : 1, off: m.start }
}

export interface FindState {
  query: string // what is in the field
  searched: string // what the hits are for
  matches: SearchMatch[] // arrival order
  order: number[] // indices into matches, law order
  cur: number // position in order (-1: none yet)
  busy: boolean
  status: string
  pending: boolean // first jump still to do
  from: HitPos // cursor when the search started
  first: number // entry index the search started at
  total: number // entries of the law (0: single document)
  progress: number
  key: string // session key or 'doc:<id>'
  label: string
  docId: string // single document; '' = session
  scope: 'law' | 'doc' | 'parts'
}

export function newFind(key: string, label: string, docId: string, scope: FindState['scope']): FindState {
  return {
    query: '',
    searched: '',
    matches: [],
    order: [],
    cur: -1,
    busy: false,
    status: '',
    pending: false,
    from: { index: -1, block: 0, side: 1, off: 0 },
    first: 0,
    total: 0,
    progress: 0,
    key,
    label,
    docId,
    scope
  }
}

export function resort(f: FindState): FindState {
  const curMatch = f.cur >= 0 && f.cur < f.order.length ? f.matches[f.order[f.cur]] : null
  const order = f.matches.map((_, i) => i)
  order.sort((i, j) => {
    const a = posOf(f.matches[i])
    const b = posOf(f.matches[j])
    return less(a, b) ? -1 : less(b, a) ? 1 : i - j
  })
  let cur = f.cur
  if (curMatch) cur = order.findIndex((k) => f.matches[k] === curMatch)
  return { ...f, order, cur }
}

/** Is entry idx already covered by the search (search order starts at `first`, wraps)? */
export function covered(f: FindState, idx: number): boolean {
  if (!f.busy || f.total === 0) return true
  return (((idx - f.first) % f.total) + f.total) % f.total < f.progress
}

/** Which hit (position in order) the first jump goes to – or null: wait / nothing.
 * wrapped: no hit after the cursor, continue at the start (hint). */
export function firstJump(f: FindState): { i: number; wrapped: boolean } | null {
  if (!f.pending) return null
  for (let i = 0; i < f.order.length; i++) {
    const m = f.matches[f.order[i]]
    if (less(f.from, posOf(m))) {
      if (!covered(f, m.index)) return null // a closer hit could still come in
      return { i, wrapped: false }
    }
  }
  if (f.busy) return null
  if (f.order.length === 0) return null
  return { i: 0, wrapped: true }
}

/** Next/previous hit from the current one (or from the cursor when none is current). */
export function stepTarget(f: FindState, d: 1 | -1, cursor: HitPos): { i: number; hint: '' | 'end' | 'start' } | null {
  const n = f.order.length
  if (n === 0) return null
  if (f.cur < 0) {
    for (let i = 0; i < n; i++) {
      if (less(cursor, posOf(f.matches[f.order[i]]))) {
        return d < 0 ? { i: (i - 1 + n) % n, hint: i === 0 ? 'start' : '' } : { i, hint: '' }
      }
    }
    return { i: 0, hint: 'end' }
  }
  const next = f.cur + d
  if (next >= n) return { i: 0, hint: 'end' }
  if (next < 0) return { i: n - 1, hint: 'start' }
  return { i: next, hint: '' }
}

/** Counter '3/17' ('3/17+' while searching, '–/17' before the first jump). */
export function counter(f: FindState | null): string {
  if (!f || f.order.length === 0) return ''
  const more = f.busy ? '+' : ''
  if (f.cur < 0) return `–/${f.order.length}${more}`
  return `${f.cur + 1}/${f.order.length}${more}`
}
