import { describe, expect, it } from 'vitest'
import { counter, covered, firstJump, newFind, resort, stepTarget, type FindState } from '../src/renderer/src/lib/find'
import type { SearchMatch } from '../src/shared/types'

const m = (index: number, block: number, start = 0, side?: 'old' | 'new'): SearchMatch => ({
  index,
  block,
  start,
  end: start + 3,
  doc_id: `D${index}`,
  kind: 'text',
  kind_label: 'Text',
  label: '',
  excerpt: '',
  excerpt_start: 0,
  excerpt_end: 0,
  entry: { doc_id: `D${index}`, section: `§ ${index}`, depth: 0, label: '' },
  side
})

function state(matches: SearchMatch[], patch: Partial<FindState> = {}): FindState {
  return resort({ ...newFind('k', 'TG', '', 'law'), matches, pending: true, busy: true, total: 10, ...patch })
}

describe('Strg+F bookkeeping (port of find.go)', () => {
  it('keeps hits in law order', () => {
    const f = state([m(5, 1), m(2, 0), m(5, 0, 9), m(5, 0, 1)])
    expect(f.order.map((i) => [f.matches[i].index, f.matches[i].block, f.matches[i].start])).toEqual([
      [2, 0, 0],
      [5, 0, 1],
      [5, 0, 9],
      [5, 1, 0]
    ])
  })

  it('first jump: the first hit after the cursor, once nothing closer can arrive', () => {
    // search started at § 4 (cursor there), searched 4,5 so far
    let f = state([m(6, 0)], { from: { index: 4, block: 0, side: 1, off: 0 }, first: 4, progress: 2 })
    expect(covered(f, 5)).toBe(true)
    expect(covered(f, 6)).toBe(false)
    expect(firstJump(f)).toBeNull() // § 6 not covered yet: a hit in § 5… could still come
    f = { ...f, progress: 3 }
    expect(firstJump(f)).toEqual({ i: 0, wrapped: false })
  })

  it('nothing after the cursor: wrap to the start once the search is done', () => {
    const f = state([m(1, 0)], { from: { index: 7, block: 0, side: 1, off: 0 }, first: 7, progress: 3 })
    expect(firstJump(f)).toBeNull()
    expect(firstJump({ ...f, busy: false })).toEqual({ i: 0, wrapped: true })
  })

  it('side-by-side: the old version (left) comes first in a row', () => {
    const f = state([m(-1, 3, 0, 'new'), m(-1, 3, 5, 'old')])
    expect(f.matches[f.order[0]].side).toBe('old')
  })

  it('n / p with wrap-around and hints', () => {
    const f = { ...state([m(1, 0), m(2, 0), m(3, 0)], { busy: false }), cur: 2 }
    expect(stepTarget(f, 1, { index: 0, block: 0, side: 1, off: 0 })).toEqual({ i: 0, hint: 'end' })
    expect(stepTarget({ ...f, cur: 0 }, -1, { index: 0, block: 0, side: 1, off: 0 })).toEqual({ i: 2, hint: 'start' })
    // no current hit yet: from the cursor
    expect(stepTarget({ ...f, cur: -1 }, 1, { index: 2, block: 0, side: 1, off: 0 })).toEqual({ i: 2, hint: '' })
    expect(stepTarget({ ...f, cur: -1 }, -1, { index: 2, block: 0, side: 1, off: 0 })).toEqual({ i: 1, hint: '' })
  })

  it('counter 3/17, + while searching, – before the first jump', () => {
    const f = state([m(1, 0), m(2, 0)])
    expect(counter(f)).toBe('–/2+')
    expect(counter({ ...f, cur: 1, busy: false })).toBe('2/2')
    expect(counter(null)).toBe('')
  })

  it('resort keeps the current hit', () => {
    let f = { ...state([m(5, 0)]), cur: 0 }
    f = resort({ ...f, matches: [...f.matches, m(1, 0)] })
    expect(f.matches[f.order[f.cur]].index).toBe(5)
  })
})
