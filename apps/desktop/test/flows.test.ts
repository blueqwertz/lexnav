// @vitest-environment jsdom

// Store-level flows against the in-memory bridge (cf. apps/tui/internal/ui/*_test.go).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { FakeBridge, settle } from './fake'
import { get, initialState, newPane, set, setTransport, useApp } from '../src/renderer/src/state/store'
import { applyOpened, ensureLoaded, followReference, handleOutcome, loadLibrary, openLaw, pickResult, projectOp } from '../src/renderer/src/features/open'
import { activateTab, allTabs, cycleTab, newTab, startView } from '../src/renderer/src/features/tabs'
import { restoreSplit, splitValue, toggleSplit } from '../src/renderer/src/features/split'
import { openFind, runFind, setFindQuery, stepFind } from '../src/renderer/src/features/find'
import { run } from '../src/renderer/src/features/commands'
import { OFFLINE_SEARCH } from '../src/renderer/src/lib/offline'
import { compareLayout, openCompare } from '../src/renderer/src/features/versions'
import type { ResultsDialog } from '../src/renderer/src/state/store'
import type { Doc, Law, Opened, Session, Version } from '../src/shared/types'

// ---------------------------------------------------------------------- fixtures
const law: Law = { gesetzesnummer: '10001622', abbr: 'ABGB', title: 'Allgemeines bürgerliches Gesetzbuch', label: 'ABGB', source: 'ris' }

function doc(id: string, section: string, text = `${section}. Text von ${section}.`): Doc {
  return {
    doc_id: id,
    kind: 'norm',
    title: `${section} ABGB`,
    heading: `Überschrift ${section}`,
    blocks: [
      { style: 'ptitle', text: `Überschrift ${section}`, indent: 0 },
      { style: 'abs', text, indent: 0 }
    ],
    meta: [],
    hit: { doc_id: id, kind: 'norm', title: 'ABGB', subtitle: section, gesetzesnummer: law.gesetzesnummer, abbr: 'ABGB', section, meta: {}, badge_label: 'Gesetz' },
    source: `https://ris/${id}`,
    reference: '',
    highlights: [],
    citation: `${section} ABGB`
  }
}

const N = 20
function session(complete = true): Session {
  return {
    key: law.gesetzesnummer,
    law,
    complete,
    info: {},
    entries: Array.from({ length: N }, (_, i) => ({ doc_id: `D${i}`, section: `§ ${i + 1}`, heading: null, depth: 0, label: `§ ${i + 1}` }))
  }
}

function opened(index: number, s = session()): Opened {
  const docs = []
  for (let i = Math.max(0, index - 1); i < Math.min(N, index + 4); i++) docs.push({ index: i, doc: doc(`D${i}`, `§ ${i + 1}`) })
  return { kind: 'law', session: s, index, docs, errors: [] }
}

let f: FakeBridge
beforeEach(() => {
  useApp.setState(initialState(), true)
  const p = newPane()
  set({ panes: [p], focus: p.id })
  f = new FakeBridge()
  f.on('session_open', (d) => opened(d.focus_doc ? Number(String(d.focus_doc).slice(1)) : 0))
  f.on('session_docs', (d) => ({ docs: d.indices.map((i: number) => ({ index: i, doc: doc(`D${i}`, `§ ${i + 1}`) })), errors: [] }))
  f.on('session_toc', () => session(true))
  setTransport(f)
})

const focused = () => get().panes.find((p) => p.id === get().focus)!

// ---------------------------------------------------------------------- tests
describe('opening a law', () => {
  it('shows the window around the §, cursor on it, remembers the position', async () => {
    const pid = get().focus
    await openLaw(pid, law, null, 'D7', false)
    const p = focused()
    expect(p.session?.entries).toHaveLength(N)
    expect(Object.keys(p.docs).sort()).toEqual(['D10', 'D6', 'D7', 'D8', 'D9'])
    expect(p.cursor).toEqual({ doc: 'D7', block: 0 })
    expect(p.scroll?.doc).toBe('D7')
    expect(f.last('session_open')).toMatchObject({ law: { gesetzesnummer: '10001622' }, focus_doc: 'D7' })
    await settle()
    expect(f.last('record_position')).toEqual({ law: '10001622', doc_id: 'D7' })
    expect(f.count('session_prefetch')).toBeGreaterThan(0)
  })

  it('an incomplete TOC is loaded in the background (both sides with the same law)', async () => {
    f.on('session_open', () => opened(3, session(false)))
    await openLaw(get().focus, law, null, '', false)
    await settle()
    expect(f.count('session_toc')).toBe(1)
    expect(focused().session?.complete).toBe(true)
  })

  it('the reader loads what comes into view (no duplicates while in flight)', async () => {
    const pid = get().focus
    await openLaw(pid, law, null, 'D0', false)
    f.hold('session_docs')
    ensureLoaded(pid, [12, 13, 12])
    ensureLoaded(pid, [13])
    expect(f.count('session_docs')).toBe(1)
    expect(f.last('session_docs').indices).toEqual([12, 13])
    f.release('session_docs')
    await settle()
    expect(focused().docs.D12).toBeTruthy()
  })
})

describe('search outcome', () => {
  it('reports offline search in the browser and still opens Electron search', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const warning = vi.spyOn(toast, 'warning')
    try {
      run('quickSearch')
      if (window.ris) {
        expect(get().dialogs).toMatchObject([{ type: 'quick', pane: get().focus }])
        expect(warning).not.toHaveBeenCalled()
      } else {
        expect(get().dialogs).toEqual([])
        expect(warning).toHaveBeenCalledWith(OFFLINE_SEARCH, expect.any(Object))
      }
    } finally {
      online.mockRestore()
      warning.mockRestore()
    }
  })

  it('several laws → results list for the asking side; norm query → choose_law', async () => {
    const pid = get().focus
    f.on('choose_law', () => ({ query: {}, label: '', note: '§ 1 ABGB', ok: true, message: '', open_hit: doc('D0', '§ 1').hit, law, laws: [], hits: [] }))
    handleOutcome(pid, {
      query: { kind: 'norm', note: '', label: '§ 1', badge_label: 'Gesetz' },
      label: '',
      note: '§ 1',
      ok: true,
      message: '',
      open_hit: null,
      law: null,
      laws: [law, { ...law, gesetzesnummer: '2', abbr: 'X', label: 'X' }],
      hits: []
    })
    const d = get().dialogs.at(-1) as ResultsDialog
    expect(d.type).toBe('results')
    expect(d.pane).toBe(pid)
    expect(d.items).toHaveLength(2)
    pickResult(d, d.items[0])
    await settle()
    expect(f.last('choose_law').law.gesetzesnummer).toBe('10001622')
    expect(f.count('session_open')).toBe(1)
  })
})

describe('split view', () => {
  it('opens as a clone, Esc-chain closes it, the active side stays', async () => {
    await openLaw(get().focus, law, null, 'D5', false)
    toggleSplit()
    expect(get().panes).toHaveLength(2)
    const [l, r] = get().panes
    expect(get().focus).toBe(r.id)
    expect(r.cursor).toEqual(l.cursor)
    run('escape') // nothing else to undo → closes the split like t
    expect(get().panes.map((p) => p.id)).toEqual([r.id])
  })

  it('the bridge answer lands on the side that asked, even after the focus moved', async () => {
    await openLaw(get().focus, law, null, 'D5', false)
    toggleSplit()
    const [left, right] = get().panes
    set({ focus: left.id })
    f.hold('session_open')
    const p = openLaw(left.id, law, null, 'D12', false)
    set({ focus: right.id })
    f.release('session_open')
    await p
    const [l2, r2] = get().panes
    expect(l2.cursor?.doc).toBe('D12')
    expect(r2.cursor?.doc).toBe('D5')
    expect(get().focus).toBe(right.id)
  })

  it('an answer for a closed side changes nothing', async () => {
    await openLaw(get().focus, law, null, 'D5', false)
    toggleSplit()
    const [left, right] = get().panes
    f.hold('session_open')
    const p = openLaw(right.id, law, null, 'D12', false)
    set({ focus: left.id })
    toggleSplit() // closes; left (focused) stays
    f.release('session_open')
    await p
    expect(get().panes.map((x) => x.id)).toEqual([left.id])
    expect(get().panes[0].cursor?.doc).toBe('D5')
  })

  it('is saved in the TUI format and restored from it', async () => {
    await openLaw(get().focus, law, null, 'D5', false)
    toggleSplit()
    const v = JSON.parse(splitValue())
    expect(v.focus).toBe(1)
    expect(v.panes).toHaveLength(2)
    expect(v.panes[0]).toMatchObject({ law: { gesetzesnummer: '10001622' }, doc_id: 'D5' })
    expect(f.last('set_setting')).toMatchObject({ key: 'split' })

    useApp.setState(initialState(), true)
    const p = newPane()
    set({ panes: [p], focus: p.id })
    const tui = JSON.stringify({ focus: 0, panes: [{ law, doc_id: 'D3' }, { law, doc_id: 'D9' }] })
    expect(restoreSplit(tui)).toBe(true)
    await settle()
    const [a, b] = get().panes
    expect(a.cursor?.doc).toBe('D3')
    expect(b.cursor?.doc).toBe('D9')
    expect(get().focus).toBe(a.id)
  })
})

describe('Strg+F', () => {
  it('jumps to the first hit after the cursor, n/p walk with wrap-around', async () => {
    const pid = get().focus
    await openLaw(pid, law, null, 'D5', false)
    f.on('session_search', (_d, emit) => {
      const hit = (i: number) => ({
        index: i,
        doc_id: `D${i}`,
        kind: 'text',
        kind_label: 'Text',
        label: '',
        block: 1,
        start: 0,
        end: 3,
        excerpt: 'xxx',
        excerpt_start: 0,
        excerpt_end: 3,
        entry: { doc_id: `D${i}`, section: `§ ${i + 1}`, depth: 0, label: '' }
      })
      emit([hit(2), hit(8)])
      emit({ progress: N, total: N })
      return { matches: 2, checked: N, total: N, failures: 0, limited: false, complete: true }
    })
    openFind(pid)
    setFindQuery(pid, 'xxx')
    runFind(pid)
    await settle()
    let p = focused()
    expect(f.last('session_search')).toMatchObject({ key: '10001622', start: 'D5', text: 'xxx' })
    expect(p.find?.cur).toBe(1) // § 9 (index 8) is the first hit after § 6
    expect(p.cursor).toEqual({ doc: 'D8', block: 1 })
    expect(p.temp).toMatchObject({ doc: 'D8', block: 1, start: 0, end: 3 })
    stepFind(pid, 1) // wraps to § 3
    p = focused()
    expect(p.find?.cur).toBe(0)
    expect(p.cursor?.doc).toBe('D2')
    run('nextPart') // n during a search = next hit
    expect(focused().find?.cur).toBe(1)
  })
})

describe('Fassungsvergleich', () => {
  const ver = (id: string, from: string, current = false): Version => ({
    doc_id: id,
    section: '§ 1',
    valid_from: from,
    kundmachung: '',
    current,
    never: false,
    future: false,
    label: from,
    span: from,
    hit: doc(id, '§ 1').hit
  })
  it('side-by-side when wide, markup when narrow (and on s)', async () => {
    const pid = get().focus
    await openLaw(pid, law, null, 'D0', false)
    const right = { ...doc('cmp:1', '§ 1'), diff: null }
    f.on('norm_diff', () => ({
      ...doc('diff:1', '§ 1'),
      diff: { marks: [{ block: 1, start: 0, end: 3, op: '+' }], added: 1, removed: 0, a: 'V0', b: 'V1' },
      side: { doc: right, left: right.blocks, marks: [{ block: 1, start: 0, end: 2, op: '-', side: 'old' }, { block: 1, start: 0, end: 3, op: '+', side: 'new' }] }
    }))
    const first = get().activeTab
    openCompare(pid, [ver('V0', '1991-03-01'), ver('V1', '2020-01-01', true)], 0)
    await settle()
    // the comparison opens in a new tab, the law stays in the old one
    expect(allTabs()).toHaveLength(2)
    expect(get().activeTab).not.toBe(first)
    expect(allTabs().find((t) => t.id === first)?.panes[0].cursor?.doc).toBe('D0')
    let p = focused()
    expect(f.last('norm_diff')).toMatchObject({ a: 'V0', b: 'V1', side: true })
    expect(compareLayout(p)).toBe('side')
    expect(p.single?.doc_id).toBe('cmp:1')
    expect(p.side?.marks).toHaveLength(1)
    expect(p.viewBadge).toBe('Fassung 01.03.1991 ↔ geltend · +1 −0 · side-by-side')
    run('compareLayout') // s
    p = focused()
    expect(p.single?.doc_id).toBe('diff:1')
    expect(p.side).toBeNull()
    expect(f.last('set_setting')).toEqual({ key: 'compare_layout', value: 'markup' })
    run('escape') // back to the § in the law
    await settle()
    expect(focused().vview).toBeNull()
    expect(focused().session?.key).toBe('10001622')
  })
})

describe('applyOpened', () => {
  it('a single document: outline from h1/h2, never asks for a summary', async () => {
    let asked = 0
    f.on('summary', () => (asked++, { available: false, sections: [], message: '' }))
    const pid = get().focus
    const d: Doc = {
      ...doc('JJT_1', '4 Ob 8/25t'),
      kind: 'decision',
      blocks: [
        { style: 'h1', text: 'Kopf', indent: 0 },
        { style: 'abs', text: 'a', indent: 0 },
        { style: 'h2', text: 'Begründung', indent: 0 }
      ]
    }
    applyOpened(pid, { kind: 'doc', doc: d })
    await settle()
    const p = focused()
    expect(p.outline.map((o) => o.label)).toEqual(['Kopf', 'Begründung'])
    expect(asked).toBe(0)
  })
})

describe('tabs', () => {
  it('a new tab is its own view; switching back keeps the place, ⌘W closes the active tab', async () => {
    await openLaw(get().focus, law, null, 'D5', false)
    const first = get().activeTab
    const pid = newTab('empty')!
    expect(allTabs()).toHaveLength(2)
    expect(get().panes.map((p) => p.id)).toEqual([pid])
    await openLaw(pid, law, null, 'D12', false)
    activateTab(first)
    expect(focused().cursor?.doc).toBe('D5')
    expect(focused().scroll?.doc).toBe('D5')
    cycleTab(1)
    expect(focused().cursor?.doc).toBe('D12')
    run('closeTab')
    expect(allTabs()).toHaveLength(1)
    expect(get().activeTab).toBe(first)
    expect(focused().cursor?.doc).toBe('D5')
  })

  it('an answer for a background tab lands there', async () => {
    const first = get().activeTab
    const pid = get().focus
    f.hold('session_open')
    const p = openLaw(pid, law, null, 'D7', false)
    newTab('empty')
    f.release('session_open')
    await p
    activateTab(first)
    expect(focused().cursor?.doc).toBe('D7')
  })

  it('each project brings back its own tabs and split', async () => {
    const stored: Record<string, string> = {}
    f.on('set_setting', (d) => ((stored[d.key] = d.value), true))
    f.on('settings', (d) => Object.fromEntries(d.keys.map((k: string) => [k, stored[k] ?? null])))
    let active = 1
    f.on('library', () => ({ projects: [{ id: 1, name: 'A', count: 0 }, { id: 2, name: 'B', count: 0 }], active, items: [], history: [] }))
    f.on('projects', (d) => ((active = d.id), { projects: [{ id: 1, name: 'A', count: 0 }, { id: 2, name: 'B', count: 0 }], active, items: [], history: [] }))
    await loadLibrary()
    await startView()
    await openLaw(get().focus, law, null, 'D3', false)
    const pid = newTab('empty')!
    await openLaw(pid, law, null, 'D9', false)
    toggleSplit()
    projectOp('open', { id: 2 })
    await settle()
    expect(JSON.parse(stored['view:1']).tabs).toHaveLength(2)
    expect(allTabs()).toHaveLength(1)
    expect(focused().session).toBeNull()

    projectOp('open', { id: 1 })
    await settle()
    const tabs = allTabs()
    expect(tabs).toHaveLength(2)
    expect(get().activeTab).toBe(tabs[1].id)
    expect(get().panes).toHaveLength(2)
    expect(get().panes.map((p) => p.cursor?.doc)).toEqual(['D9', 'D9'])
    // the background tab loads when it is shown
    expect(tabs[0].panes[0].session).toBeNull()
    activateTab(tabs[0].id)
    await settle()
    expect(focused().cursor?.doc).toBe('D3')
  })
})

describe('Verweise', () => {
  const ref = { doc_id: 'r1', kind: 'norm', title: 'MRG', subtitle: '', badge_label: 'Gesetz', meta: { law_name: 'MRG' } } as never
  it('a Verweis opens in a new tab', async () => {
    await openLaw(get().focus, law, null, 'D5', false)
    const first = get().activeTab
    f.on('open_law_name', () => ({ ok: true, note: '', message: '', law, laws: [], hits: [], open_hit: null }))
    followReference(get().focus, ref)
    await settle()
    expect(allTabs()).toHaveLength(2)
    expect(get().activeTab).not.toBe(first)
    expect(focused().session?.key).toBe('10001622')
    expect(allTabs().find((t) => t.id === first)?.panes[0].cursor?.doc).toBe('D5')
  })
  it('a Verweis that fails closes its tab again', async () => {
    await openLaw(get().focus, law, null, 'D5', false)
    const first = get().activeTab
    f.on('open_law_name', () => {
      throw new Error(JSON.stringify({ message: 'weg', type: 'ValueError' }))
    })
    followReference(get().focus, ref)
    await settle()
    expect(allTabs()).toHaveLength(1)
    expect(get().activeTab).toBe(first)
    expect(focused().cursor?.doc).toBe('D5')
  })
})
