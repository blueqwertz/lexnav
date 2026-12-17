// @vitest-environment jsdom

// Start page helpers: persisted prefs, the recent-list cache and the search prefixes.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeBridge } from './fake'
import { initialState, setTransport, useApp } from '../src/renderer/src/state/store'
import { clearRecentCache, loadRecent, RECENT_TTL_MS, sortByDate } from '../src/renderer/src/features/recent'
import { loadRecentOpen, loadRecentSource, saveRecentOpen, saveRecentSource } from '../src/renderer/src/lib/startPrefs'
import { withFilter } from '../src/renderer/src/lib/startFilters'
import type { Hit, Recent, RecentItem } from '../src/shared/types'

function item(title: string, date: string): RecentItem {
  const hit: Hit = { doc_id: title, kind: 'norm', title, subtitle: '', meta: {}, badge_label: 'Entscheidung' }
  return { art: 'Entscheidung', organ: 'VfGH', date, number: 'G 1/26', title, hit }
}

function page(n: number, more: boolean): Recent {
  return { source: 'vfgh', page: n, size: 20, total: 40, more, items: [item(`Seite ${n}`, '2026-01-0' + n)] }
}

let f: FakeBridge

beforeEach(() => {
  useApp.setState(initialState(), true)
  localStorage.clear()
  clearRecentCache()
  f = new FakeBridge()
  f.on('recent', (d) => page(d.page, d.page < 2))
  setTransport(f)
})

describe('start page prefs', () => {
  it('opens the recent list and selects VfGH by default', () => {
    expect(loadRecentOpen()).toBe(true)
    expect(loadRecentSource()).toBe('vfgh')
  })

  it('remembers the collapsed state and the source tab', () => {
    saveRecentOpen(false)
    expect(localStorage.getItem('lexnav.start.recentOpen')).toBe('0')
    expect(loadRecentOpen()).toBe(false)
    saveRecentOpen(true)
    expect(loadRecentOpen()).toBe(true)

    saveRecentSource('ogh')
    expect(loadRecentSource()).toBe('ogh')
  })

  it('falls back to the default for an unknown stored source', () => {
    localStorage.setItem('lexnav.start.recentSource', 'nope')
    expect(loadRecentSource()).toBe('vfgh')
  })
})

describe('loadRecent cache', () => {
  it('does not ask the core again for a fresh page', async () => {
    const a = await loadRecent('vfgh', 1)
    const b = await loadRecent('vfgh', 1)
    expect(f.count('recent')).toBe(1)
    expect(b.items).toEqual(a.items)
    expect(b.more).toBe(true)
  })

  it('caches each source and page separately', async () => {
    await loadRecent('vfgh', 1)
    await loadRecent('vwgh', 1)
    await loadRecent('vfgh', 2)
    await loadRecent('vfgh', 2)
    expect(f.count('recent')).toBe(3)
    expect(f.last('recent')).toEqual({ source: 'vfgh', page: 2, size: 20 })
  })

  it('asks again once the entry is older than the TTL', async () => {
    const now = Date.now()
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      await loadRecent('ogh', 1)
      spy.mockReturnValue(now + RECENT_TTL_MS + 1)
      await loadRecent('ogh', 1)
      expect(f.count('recent')).toBe(2)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('sortByDate', () => {
  it('sorts newest first and keeps the order of equal dates', () => {
    const sorted = sortByDate([item('a', '2026-01-02'), item('b', '2026-03-01'), item('c', '2026-01-02')])
    expect(sorted.map((i) => i.title)).toEqual(['b', 'a', 'c'])
  })
})

describe('withFilter', () => {
  it('puts the chip prefix in front of the text', () => {
    expect(withFilter('4 Ob 8/25t', 'jud ')).toBe('jud 4 Ob 8/25t')
    expect(withFilter('  87/2015 ', 'bgbl ')).toBe('bgbl 87/2015')
  })

  it('leaves text that already starts with the prefix alone', () => {
    expect(withFilter('bgbl i 87/2015', 'bgbl ')).toBe('bgbl i 87/2015')
    expect(withFilter('JUD 4 Ob 8/25t', 'jud ')).toBe('JUD 4 Ob 8/25t')
    expect(withFilter('jud', 'jud ')).toBe('jud')
  })

  it('does not treat a longer word as the prefix', () => {
    expect(withFilter('judikatur', 'jud ')).toBe('jud judikatur')
  })

  it('keeps the text when the filter is "Alle" and stays empty for empty input', () => {
    expect(withFilter('art 6 dsgvo', '')).toBe('art 6 dsgvo')
    expect(withFilter('   ', 'rv ')).toBe('')
  })
})
