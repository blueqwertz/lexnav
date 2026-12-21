// Opening things and keeping the reading stream filled – port of apps/tui/internal/ui/flows.go.
// Every function takes the id of the pane that asks; answers go to that pane only.

import { canonicalQuery } from '@/lib/mixed-citation'
import { errText, isCancel, SEARCH_TIMEOUT } from '@/lib/rpc'
import { isOfflineWeb, OFFLINE_SEARCH } from '@/lib/offline'
import { host } from '@/lib/host'
import { notify, notifyError } from '@/lib/notify'
import { truncate } from '@/lib/text'
import { documentOutline, visibleOutline, type OutlineEntry } from '@/lib/outline'
import {
  closeDialog,
  cursorDoc,
  cursorIndex,
  get,
  pane,
  pushDialog,
  rpc,
  set,
  updatePane,
  type Pane,
  type ResultItem,
  type ResultsDialog,
  type TempMark
} from '@/state/store'
import type { Doc, Docs, Hit, Highlight, Law, Library, Opened, Outcome, Query, Session } from '@shared/types'
import { stopFind } from './find'
import { checkSources } from './sources'
import { inNewTab, switchProjectView } from './tabs'
import { backOf, openVersionHit, refsResults } from './versions'

export interface OpenCtx {
  note?: string
  results?: ResultsDialog // reopen without the law if it turns out empty
  chosenLaw?: Law
  rememberFor?: Query
}

function busy(pid: number, d: 1 | -1): void {
  updatePane(pid, (p) => ({ loading: Math.max(0, p.loading + d) }))
}

// ---------------------------------------------------------------------- search outcome

/** Open what a search found (port of handleOutcome). */
export function handleOutcome(pid: number, out: Outcome, ctx: OpenCtx = {}): void {
  if (!ctx.note) ctx.note = out.note
  if (out.open_hit && out.law) return void openLaw(pid, out.law, out.open_hit, '', false, ctx)
  if (out.open_hit) return void openDoc(pid, out.open_hit, ctx)
  if (out.law && out.laws.length === 0 && out.hits.length === 0) {
    openLaw(pid, out.law, null, '', false, ctx)
    if (out.message) notify(out.message, 'warning')
    return
  }
  if (out.laws.length || out.hits.length) {
    pushDialog(outcomeResults(pid, out))
    return
  }
  notify(out.message || 'Nichts gefunden', 'warning')
}

export function outcomeResults(pid: number, out: Outcome): Omit<ResultsDialog, 'id'> {
  const items: ResultItem[] = [...out.laws.map((law) => ({ law })), ...out.hits.map((hit) => ({ hit }))]
  let title = `${out.note} – ${items.length} Treffer`
  if (out.message) title += ` · ${out.message}`
  return { type: 'results', pane: pid, title, purpose: 'outcome', items, out }
}

/** Something was chosen in a results list. */
export function pickResult(d: ResultsDialog, it: ResultItem): void {
  const pid = d.pane
  if (it.law) {
    const law = it.law
    const q = d.out?.query
    if (q && q.kind === 'norm') {
      busy(pid, 1)
      rpc()
        .call<Outcome>('choose_law', { query: q, law })
        .then((out) => {
          if (!out.ok) return retryResults(d, law, out.message)
          handleOutcome(pid, out, { note: out.note, results: d, chosenLaw: law, rememberFor: q })
        })
        .catch((e) => notifyError(e, 'Fehler beim Laden'))
        .finally(() => busy(pid, -1))
      return
    }
    openLaw(pid, law, null, '', false, { note: law.label, results: d, chosenLaw: law })
    return
  }
  const h = it.hit
  if (!h) return
  const jq = h.meta?.jev_query
  if (jq) {
    busy(pid, 1)
    rpc()
      .call<Outcome>('run_query', { query: jq })
      .then((out) => handleOutcome(pid, out))
      .catch((e) => notifyError(e, 'Fehler beim Laden'))
      .finally(() => busy(pid, -1))
    return
  }
  if (d.purpose === 'refs') return followReference(pid, h)
  openDoc(pid, h)
}

/** Show the list again without a law that turned out empty. */
export function retryResults(d: ResultsDialog, law: Law, msg: string): void {
  const text = msg || `${law.label}: keine geltenden Bestimmungen (aufgehoben?) – bitte anderes Gesetz wählen`
  const out = d.out
  const laws = (out?.laws ?? []).filter((l) => l.gesetzesnummer !== law.gesetzesnummer)
  if (!out || (laws.length === 0 && out.hits.length === 0)) {
    notify(text, 'error')
    return
  }
  pushDialog(outcomeResults(d.pane, { ...out, laws }))
  notify(text, 'error')
}

/** A Verweis opens in a new tab; a Fassung there keeps the way back (Esc) to the law. */
export function followReference(pid: number, h: Hit): void {
  const src = pane(pid)
  const seed = h.meta?.version && src ? { vview: { versions: [], idx: 0, ...backOf(src), diff: false, cmp: null } } : undefined
  inNewTab(pid, (id) => followIn(id, h), seed)
}

function followIn(pid: number, h: Hit): void {
  const name = typeof h.meta?.law_name === 'string' ? h.meta.law_name : ''
  if (name) {
    updatePane(pid, { status: `suche Gesetz „${name}“ …` })
    busy(pid, 1)
    rpc()
      .call<Outcome>('open_law_name', { name })
      .then((out) => handleOutcome(pid, out))
      .catch((e) => notifyError(e, 'Fehler beim Laden'))
      .finally(() => busy(pid, -1))
    return
  }
  if (h.meta?.version) {
    openVersionHit(pid, h)
    return
  }
  const q = typeof h.meta?.query === 'string' ? h.meta.query : ''
  if (q) {
    updatePane(pid, { status: `suche „${q}“ …` })
    return searchAndOpen(pid, q)
  }
  openDoc(pid, h)
}

export function searchAndOpen(pid: number, q: string): void {
  if (isOfflineWeb()) {
    notify(OFFLINE_SEARCH, 'warning')
    return
  }
  busy(pid, 1)
  searchOutcome(pid, q)
    .then((out) => handleOutcome(pid, out))
    .catch((e) => notifyError(e, 'Fehler beim Laden'))
    .finally(() => busy(pid, -1))
}

export async function searchOutcome(pid: number, text: string, signal?: AbortSignal): Promise<Outcome> {
  const query = canonicalQuery(text) ?? text
  const out = await rpc().call<Outcome>('search', { text: query, context: searchContext(pid) }, { signal, timeoutMs: SEARCH_TIMEOUT })
  // The core returns source failures as search outcomes as well as RPC errors.
  if (!host().desktop && (!out.ok || get().down.length)) void checkSources()
  return out
}

/** Compact context for the Jev fallback (open law/document, Griffband). */
export function searchContext(pid: number): Record<string, unknown> {
  const p = pane(pid)
  const ctx: Record<string, unknown> = {}
  if (p?.session) {
    ctx.offenes_gesetz = p.session.law.label
    const d = cursorDoc(p)
    if (d) ctx.offenes_dokument = d.title + (d.heading ? ` – ${d.heading}` : '')
  } else if (p?.single) {
    ctx.offenes_dokument = truncate(p.single.title, 120)
  }
  const gb = get()
    .lib.items.filter((it) => it.kind === 'law')
    .slice(0, 12)
    .map((it) => it.label)
  if (gb.length) ctx.griffband = gb
  return ctx
}

// ---------------------------------------------------------------------- opening

export function openLaw(pid: number, law: Law, focus: Hit | null, focusDoc: string, resume: boolean, ctx: OpenCtx = {}): Promise<void> {
  updatePane(pid, { status: `öffne ${law.label} …` })
  busy(pid, 1)
  const data: Record<string, unknown> = { law, resume }
  if (focus) data.focus = focus
  if (focusDoc) data.focus_doc = focusDoc
  return rpc()
    .call<Opened>('session_open', data)
    .then((o) => applyOpened(pid, { ...o, kind: 'law' }, ctx))
    .catch((e) => {
      updatePane(pid, { status: '' })
      notifyError(e, 'Fehler beim Laden')
    })
    .finally(() => busy(pid, -1))
}

export function openDoc(pid: number, h: Hit, ctx: OpenCtx = {}): Promise<void> {
  updatePane(pid, { status: `lade ${truncate(h.title, 50)} …` })
  busy(pid, 1)
  return rpc()
    .call<Opened>('open_doc', { hit: h })
    .then((o) => applyOpened(pid, o, ctx))
    .catch((e) => {
      updatePane(pid, { status: '' })
      notifyError(e, 'Fehler beim Laden')
    })
    .finally(() => busy(pid, -1))
}

export async function refreshDocument(pid: number, doc: Doc): Promise<void> {
  const current = pane(pid)
  if (!current || cursorDoc(current) !== doc || !doc.hit) return
  const session = current.session
  try {
    let refreshed: Doc | undefined
    if (session) {
      const index = cursorIndex(current)
      const result = await rpc().call<Docs>('session_docs', { key: session.key, indices: [index], refresh: true })
      refreshed = result.docs[0]?.doc
    } else if (current.vview && doc.kind === 'norm') {
      refreshed = await rpc().call<Doc>('norm_version', { hit: doc.hit, refresh: true })
    } else {
      const result = await rpc().call<Opened>('open_doc', { hit: doc.hit, refresh: true })
      refreshed = result.doc ?? undefined
    }
    const active = pane(pid)
    if (!active || active.session?.key !== session?.key) return
    if ((session ? active.docs[doc.doc_id] : active.single) !== doc) return
    if (!refreshed || refreshed.doc_id !== doc.doc_id) throw new Error('Das Dokument konnte nicht neu geladen werden.')
    const showing = cursorDoc(active) === doc
    if (showing && active.find) stopFind(pid, true)
    const cursor = active.cursor && { ...active.cursor, block: Math.max(0, Math.min(active.cursor.block, refreshed.blocks.length - 1)) }
    const patch = showing ? { cursor, temp: null, selecting: false } : {}
    if (session) updatePane(pid, { ...patch, docs: { ...active.docs, [doc.doc_id]: refreshed } })
    else updatePane(pid, { ...patch, single: refreshed, outline: outlineOf(refreshed) })
  } catch (e) {
    if (!isCancel(e)) notifyError(e, 'Dokument konnte nicht neu geladen werden')
  }
}

function outlineOf(doc: Doc): OutlineEntry[] {
  return documentOutline(doc.blocks)
}

let scrollSeq = 0
export const nextSeq = () => ++scrollSeq

/** Show a session window or a single document (port of applyOpened). */
export function applyOpened(pid: number, o: Opened, ctx: OpenCtx = {}, keepVersion = false): void {
  const p = pane(pid)
  if (!p) return
  if (o.kind === 'none') {
    notify(o.message || 'Nichts zu öffnen', 'info')
    return
  }
  if (!o.empty) {
    const newKey = o.session ? o.session.key : o.doc ? `doc:${o.doc.doc_id}` : ''
    if (p.find && p.find.key !== newKey) stopFind(pid, true)
  }
  if (o.kind === 'doc') {
    const doc = o.doc
    if (!doc) return
    updatePane(pid, {
      session: null,
      single: doc,
      docs: {},
      fassung: '',
      side: null,
      outline: outlineOf(doc),
      cursor: { doc: doc.doc_id, block: 0 },
      scroll: { doc: doc.doc_id, block: 0, seq: nextSeq() },
      temp: null,
      selecting: false,
      ...(keepVersion ? {} : { vview: null, viewBadge: '' }),
      status: ''
    })
  } else {
    const s = o.session
    if (o.empty || !s) {
      if (ctx.results && ctx.chosenLaw) return retryResults(ctx.results, ctx.chosenLaw, o.message ?? '')
      updatePane(pid, { status: '' })
      notify(o.message || 'Nichts gefunden', 'error')
      return
    }
    const docs: Record<string, Doc> = p.session?.key === s.key ? { ...p.docs } : {}
    for (const d of o.docs ?? []) docs[d.doc.doc_id] = d.doc
    const idx = Math.max(0, Math.min(o.index ?? 0, s.entries.length - 1))
    const docId = s.entries[idx]?.doc_id ?? ''
    let block = 0
    if (o.anchor && docs[docId]) {
      const a = o.anchor.toLowerCase()
      const bi = docs[docId].blocks.findIndex((b) => b.text.toLowerCase().startsWith(a))
      if (bi >= 0) block = bi
    }
    updatePane(pid, {
      session: s,
      single: null,
      docs,
      side: null,
      fassung: typeof s.info?.fassung === 'string' ? s.info.fassung : '',
      outline: [],
      cursor: { doc: docId, block },
      scroll: { doc: docId, block, seq: nextSeq() },
      temp: null,
      selecting: false,
      partChanged: '',
      vview: null,
      viewBadge: '',
      status: ''
    })
    toastErrors(o.errors)
    if (!s.complete) loadFullTOC(pid, s.key)
    else headings(pid, s.key)
    prefetch(s.key, idx)
    if (ctx.rememberFor && ctx.chosenLaw && (get().hello?.ops.includes('remember_law') ?? true)) {
      void rpc().call('remember_law', { query: ctx.rememberFor, law: ctx.chosenLaw }).catch(() => {})
    }
  }
  if (ctx.note) notify(ctx.note, 'info')
  afterMove(pid)
}

/** One toast per batch of failing §§ (the bridge reports each only once). */
export function toastErrors(errs: string[] | undefined): void {
  if (!errs?.length) return
  const more = errs.length > 1 ? ` (+${errs.length - 1} weitere)` : ''
  notify(errs[0] + more, 'error', 'Bestimmung nicht ladbar')
}

/** Replace the session of every pane that shows `key` (split: both sides may). */
function setSession(key: string, fn: (s: Session) => Session): void {
  set((st) => ({
    panes: st.panes.map((p) => (p.session?.key === key ? { ...p, session: fn(p.session) } : p))
  }))
}

export function loadFullTOC(pid: number, key: string): void {
  rpc()
    .call<Session>('session_toc', { key })
    .then((s) => {
      setSession(key, () => ({ ...s, key }))
      headings(pid, key)
    })
    .catch((e) => notify(`Inhaltsverzeichnis unvollständig: ${errText(e)}`, 'warning'))
}

const headingRuns = new Set<string>()

/** Fill missing § headings near the cursor (streamed). */
export function headings(pid: number, key: string): void {
  if (headingRuns.has(key)) return
  const p = pane(pid)
  headingRuns.add(key)
  rpc()
    .call(
      'session_headings',
      { key, around: Math.max(0, p ? cursorIndex(p) : 0) },
      {
        timeoutMs: 0,
        onEvent: (ev: { headings?: { index: number; heading: string; label: string }[] }) => {
          const hs = ev.headings ?? []
          if (!hs.length) return
          setSession(key, (s) => {
            const entries = s.entries.slice()
            for (const h of hs) {
              if (h.index < entries.length) entries[h.index] = { ...entries[h.index], heading: h.heading, label: h.label }
            }
            return { ...s, entries }
          })
        }
      }
    )
    .catch(() => {})
    .finally(() => headingRuns.delete(key))
}

export function prefetch(key: string, idx: number): void {
  void rpc()
    .call('session_prefetch', { key, index: idx, radius: 8 })
    .catch(() => {})
}

// ---------------------------------------------------------------------- the reading stream

const inflight = new Map<string, Set<number>>()

/** Load the §§ with these TOC indices into the pane's stream (the reader asks for what is
 * visible; the TUI's extend ±4). */
export function ensureLoaded(pid: number, idxs: number[]): void {
  const p = pane(pid)
  const s = p?.session
  if (!p || !s) return
  const key = s.key
  const flKey = `${pid}:${key}`
  let fl = inflight.get(flKey)
  if (!fl) inflight.set(flKey, (fl = new Set()))
  const missing = [...new Set(idxs)].filter((i) => i >= 0 && i < s.entries.length && !p.docs[s.entries[i].doc_id] && !fl!.has(i))
  if (!missing.length) return
  missing.sort((a, b) => a - b)
  for (let n = 0; n < missing.length; n += 8) {
    const chunk = missing.slice(n, n + 8)
    chunk.forEach((i) => fl!.add(i))
    rpc()
      .call<Docs>('session_docs', { key, indices: chunk })
      .then((d) => {
        const cur = pane(pid)
        if (!cur?.session || cur.session.key !== key) return
        updatePane(pid, (q) => {
          const docs = { ...q.docs }
          for (const x of d.docs) docs[x.doc.doc_id] = x.doc
          return { docs }
        })
        toastErrors(d.errors)
      })
      .catch((e) => {
        if (!isCancel(e)) notify(`Nachladen fehlgeschlagen: ${errText(e)}`, 'error')
      })
      .finally(() => chunk.forEach((i) => fl!.delete(i)))
  }
}

/** The cursor may be in another § now: remember the reading position (not in a Fassung). */
export function afterMove(pid: number): void {
  const p = pane(pid)
  if (!p?.session || !p.cursor) return
  const doc = p.cursor.doc
  if (doc && doc !== p.partChanged && p.docs[doc]) {
    updatePane(pid, { partChanged: doc })
    if (!p.fassung && !p.vview) {
      void rpc()
        .call('record_position', { law: p.session.law.gesetzesnummer, doc_id: doc })
        .catch(() => {})
    }
    const idx = cursorIndex(p)
    if (idx >= 0) prefetch(p.session.key, idx)
  }
}

/** TOC entry `idx` of the session (single document: outline entry). */
export function tocJump(pid: number, idx: number): void {
  const p = pane(pid)
  if (!p) return
  if (!p.session) {
    const it = visibleOutline(p.outline, get().tocRn)[idx]
    if (it && p.single) {
      updatePane(pid, { cursor: { doc: p.single.doc_id, block: it.block }, scroll: { doc: p.single.doc_id, block: it.block, seq: nextSeq() } })
    }
    return
  }
  jumpTo(pid, idx, -1, 0, null)
}

/** Show § idx with the cursor on `block` (-1: start of the §); temp marks a search hit. */
export function jumpTo(pid: number, idx: number, block: number, _off: number, temp: TempMark | null): void {
  const p = pane(pid)
  const s = p?.session
  if (!p || !s || idx < 0 || idx >= s.entries.length) return
  const doc = s.entries[idx].doc_id
  updatePane(pid, {
    cursor: { doc, block: Math.max(0, block) },
    scroll: { doc, block, seq: nextSeq() },
    temp,
    selecting: false
  })
  const want: number[] = []
  for (let i = Math.max(0, idx - 1); i < Math.min(s.entries.length, idx + 4); i++) want.push(i)
  ensureLoaded(pid, want)
  prefetch(s.key, idx)
}

// ---------------------------------------------------------------------- highlights

/** New highlights of a document – on both sides of the split view. */
export function setMarks(docId: string, hl: Highlight[]): void {
  set((st) => ({
    panes: st.panes.map((p) => {
      let changed = false
      let single = p.single
      if (single?.doc_id === docId) {
        single = { ...single, highlights: hl }
        changed = true
      }
      let docs = p.docs
      if (docs[docId]) {
        docs = { ...docs, [docId]: { ...docs[docId], highlights: hl } }
        changed = true
      }
      return changed ? { ...p, single, docs } : p
    })
  }))
}

/** Remove a highlight id from every loaded document (overview delete). */
export function dropMark(id: number): void {
  set((st) => ({
    panes: st.panes.map((p) => {
      const strip = (d: Doc) => (d.highlights.some((h) => h.id === id) ? { ...d, highlights: d.highlights.filter((h) => h.id !== id) } : d)
      const docs: Record<string, Doc> = {}
      for (const [k, d] of Object.entries(p.docs)) docs[k] = strip(d)
      return { ...p, docs, single: p.single ? strip(p.single) : null }
    })
  }))
}

export function docOf(p: Pane, docId: string): Doc | null {
  if (p.single?.doc_id === docId) return p.single
  return p.docs[docId] ?? null
}

// ---------------------------------------------------------------------- projects / Griffband

export function setLibrary(l: Library): void {
  const from = get().lib.active
  set({ lib: l })
  // another project: its own tabs and split come back (not at the start – App restores then)
  if (from > 0 && l.active > 0 && l.active !== from) void switchProjectView(from, l.active)
}

export function loadLibrary(): Promise<void> {
  return rpc()
    .call<Library>('library')
    .then(setLibrary)
    .catch((e) => notify(`Projekte: ${errText(e)}`, 'error'))
}

export function activeRef(p: Pane): string {
  if (p.vview?.law) return p.vview.law.law.gesetzesnummer
  return p.session?.law.gesetzesnummer ?? p.single?.doc_id ?? ''
}

export function addToProject(pid: number): void {
  const p = pane(pid)
  if (!p) return
  const data: Record<string, unknown> = {}
  if (p.vview?.law) data.key = p.vview.law.key
  else if (p.session) data.key = p.session.key
  else if (p.single) data.doc_id = p.single.doc_id
  else return void notify('Zuerst ein Gesetz oder Dokument öffnen', 'warning')
  rpc()
    .call<Library>('project_add_current', data)
    .then((l) => {
      setLibrary(l)
      notify(`${l.added} → Griffband`, 'info')
    })
    .catch((e) => notifyError(e))
}

export function openGriff(pid: number, i: number): void {
  const it = get().lib.items[i]
  if (!it) return
  updatePane(pid, { status: `öffne ${it.label} …` })
  busy(pid, 1)
  rpc()
    .call<Opened>('item_open', { id: it.id })
    .then((o) => applyOpened(pid, o))
    .catch((e) => {
      updatePane(pid, { status: '' })
      notifyError(e, 'Fehler beim Laden')
    })
    .finally(() => busy(pid, -1))
}

export function removeGriff(itemId: number): void {
  rpc()
    .call<Library>('projects', { op: 'remove_item', id: itemId })
    .then(setLibrary)
    .catch((e) => notifyError(e))
}

export function moveGriff(itemId: number, delta: number): void {
  rpc()
    .call<Library>('item_move', { id: itemId, delta })
    .then(setLibrary)
    .catch((e) => notifyError(e))
}

export function copyGriff(itemId: number, project: number, move: boolean): void {
  const name = get().lib.projects.find((p) => p.id === project)?.name ?? ''
  rpc()
    .call<Library>('item_copy', { id: itemId, project, move })
    .then((l) => {
      setLibrary(l)
      notify(`${l.added} → ${name}${move ? ' (verschoben)' : ''}`, 'info')
    })
    .catch((e) => notifyError(e))
}

export function projectOp(op: 'new' | 'open' | 'delete', data: Record<string, unknown>): void {
  rpc()
    .call<Library>('projects', { ...data, op })
    .then(setLibrary)
    .catch((e) => notify(`Projekte: ${errText(e)}`, 'error'))
}

// ---------------------------------------------------------------------- references

export function referencesData(p: Pane): { data: Record<string, unknown>; what: string } {
  const d = cursorDoc(p)
  const data: Record<string, unknown> = {}
  let what = ''
  if (p.session) {
    data.key = p.session.key
    what = p.session.law.label
  }
  if (d) {
    data.doc_id = d.doc_id
    what = d.title
  }
  return { data, what }
}

export function references(pid: number): void {
  const p = pane(pid)
  if (!p) return
  const { data, what } = referencesData(p)
  busy(pid, 1)
  rpc()
    .call<Hit[]>('references', data)
    .then((hits) => {
      if (!hits.length) return notify('Keine Verweise für dieses Dokument', 'warning')
      pushDialog(refsResults(pid, `Verweise · ${what}`, hits))
    })
    .catch((e) => notify(`Verweise nicht ladbar: ${errText(e)}`, 'error'))
    .finally(() => busy(pid, -1))
}

export function closeTop(): void {
  closeDialog()
}
