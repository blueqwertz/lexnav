import { compactWeb } from '@/lib/responsive'
// Fassungen, Fassungsvergleich (side-by-side ↔ Markup), Diff, Stichtag, Judikatur – port of
// apps/tui/internal/ui/features.go.

import { errText } from '@/lib/rpc'
import { notify } from '@/lib/notify'
import { germanDate, parseDate, versionSpan } from '@/lib/text'
import {
  cursorDoc,
  dialog,
  get,
  pane,
  pushDialog,
  rpc,
  set,
  updateDialog,
  updatePane,
  type Comparison,
  type Pane,
  type ResultItem,
  type ResultsDialog,
  type VersionView
} from '@/state/store'
import type { Doc, DiffInfo, DiffMark, Hit, Opened, Version } from '@shared/types'
import { applyOpened, openLaw } from './open'
import { inNewTab } from './tabs'

function busy(pid: number, d: 1 | -1): void {
  updatePane(pid, (p) => ({ loading: Math.max(0, p.loading + d) }))
}

/** The § under the cursor if it belongs to a law (Fassungen, Judikatur, Watchlist). */
export function normDoc(p: Pane): Doc | null {
  const d = cursorDoc(p)
  if (!d || d.kind !== 'norm' || !d.hit?.gesetzesnummer) return null
  return d
}

// ---------------------------------------------------------------------- list entries

/** A list entry from a version (meta.version keeps the full record). */
export function versionHit(v: Version, base: string): Hit {
  return {
    doc_id: `ver:${v.doc_id}`,
    kind: 'norm',
    title: `↳ ${v.label}`,
    subtitle: '',
    badge_label: 'Fassung',
    meta: { version: v, base }
  }
}

export function hitVersion(h: Hit | undefined): Version | null {
  const v = h?.meta?.version
  return v && typeof v === 'object' ? (v as Version) : null
}

export function currentIdx(vs: Version[]): number {
  return vs.findIndex((v) => v.current)
}

export function nothingToCompare(cur: number): void {
  notify(cur < 0 ? 'Keine geltende Fassung im RIS – nichts zu vergleichen' : 'Geltende Fassung – nichts zu vergleichen', 'info')
}

export function noEarlier(v: Version): void {
  let msg = 'Keine frühere Fassung im RIS'
  if (v.section) msg += ` – ${v.section} gilt in dieser Fassung seit ${germanDate(v.valid_from)}`
  notify(msg, 'info')
}

// ---------------------------------------------------------------------- Verweise (r)

/** Results dialog for `r`: „Fassungen dieses §“ expands in place, c / d on versions. */
export function refsResults(pid: number, title: string, hits: Hit[]): Omit<ResultsDialog, 'id'> {
  const d: Omit<ResultsDialog, 'id'> = {
    type: 'results',
    pane: pid,
    title,
    purpose: 'refs',
    items: hits.map((hit) => ({ hit })),
    hints: 'Enter öffnen/aufklappen · c Vergleich mit geltender · d Diff zur vorigen · Esc schließen'
  }
  d.extra = function (this: void, it: ResultItem, key: string): boolean {
    const self = get().dialogs.find((x) => x.type === 'results' && x.extra === d.extra) as ResultsDialog | undefined
    if (!self || !it.hit) return false
    const h = it.hit
    if (h.meta?.history && (key === 'enter' || key === 'right' || key === 'space')) {
      expandHistory(self, it)
      return true
    }
    if (h.meta?.history && key === 'd') {
      closeSelf(self)
      diffPrevious(pid)
      return true
    }
    const cur = hitVersion(h)
    if (cur && (key === 'c' || key === 'd')) {
      const list = versionsOf(self.items)
      const idx = list.findIndex((v) => v.doc_id === cur.doc_id)
      if (key === 'c') {
        const g = currentIdx(list)
        if (g < 0 || g === idx) {
          nothingToCompare(g)
          return true
        }
        closeSelf(self)
        openCompare(pid, list, idx)
        return true
      }
      if (idx <= 0) {
        noEarlier(cur)
        return true
      }
      closeSelf(self)
      openDiff(pid, list[idx - 1], cur, list, idx)
      return true
    }
    return false
  }
  return d
}

function closeSelf(d: ResultsDialog): void {
  set((s) => ({ dialogs: s.dialogs.filter((x) => x.id !== d.id) }))
}

/** Versions listed in a results dialog (newest first there) → oldest first. */
function versionsOf(items: ResultItem[]): Version[] {
  const out: Version[] = []
  for (const it of items) {
    const v = hitVersion(it.hit)
    if (v) out.unshift(v)
  }
  return out
}

/** „Fassungen dieses §“ → the versions, inserted below the entry. */
export function expandHistory(d: ResultsDialog, it: ResultItem): void {
  const h = it.hit
  const docId = typeof h?.meta?.history === 'string' ? h.meta.history : ''
  if (!h || !docId || h.meta.expanded) return
  h.meta.expanded = true
  updateDialog<ResultsDialog>(d.id, () => ({ loading: true }))
  rpc()
    .call<Version[]>('norm_history', { doc_id: docId })
    .then((vs) => {
      const cur = dialog<ResultsDialog>(d.id)
      if (!cur) return
      const pos = cur.items.findIndex((x) => x.hit === h) + 1
      const add: ResultItem[] = vs
        .slice()
        .reverse()
        .map((v) => ({ hit: versionHit(v, docId) }))
      const items = [...cur.items.slice(0, pos), ...add, ...cur.items.slice(pos)]
      const head = { ...h, subtitle: `${vs.length} Fassungen · Enter öffnet · c Vergleich mit geltender · d Diff zur vorigen` }
      items[pos - 1] = { hit: head }
      updateDialog<ResultsDialog>(d.id, () => ({ items, loading: false }))
    })
    .catch((e) => {
      h.meta.expanded = false
      updateDialog<ResultsDialog>(d.id, () => ({ loading: false }))
      notify(`Fassungen nicht ladbar: ${errText(e)}`, 'error')
    })
}

export function openVersionHit(pid: number, h: Hit): void {
  const v = hitVersion(h)
  if (!v?.hit) return
  const base = typeof h.meta?.base === 'string' ? h.meta.base : ''
  if (!base) return openVersion(pid, v, [], 0)
  // all versions of the § (cached in the bridge), so that c (Vergleich) and < > work
  rpc()
    .call<Version[]>('norm_history', { doc_id: base })
    .then((vs) => {
      const i = vs.findIndex((x) => x.doc_id === v.doc_id)
      openVersion(pid, i >= 0 ? vs[i] : v, i >= 0 ? vs : [], Math.max(0, i))
    })
    .catch(() => openVersion(pid, v, [], 0))
}

export function backOf(p: Pane): { law: Pane['session']; lawDoc: string } {
  if (p.vview) return { law: p.vview.law, lawDoc: p.vview.lawDoc }
  return { law: p.session, lawDoc: cursorDoc(p)?.doc_id ?? '' }
}

/** One version of a § in the reader („Fassung …“ in the header). */
export function openVersion(pid: number, v: Version, list: Version[], idx: number): void {
  const p = pane(pid)
  if (!p || !v.hit) return
  const back = backOf(p)
  busy(pid, 1)
  rpc()
    .call<Doc>('norm_version', { hit: v.hit })
    .then((d) => {
      applyOpened(pid, { kind: 'doc', doc: d } as Opened)
      let badge = `Fassung ${versionSpan(v)}`
      if (v.future) badge += ' (künftig)'
      else if (v.current) badge += ' (geltend)'
      updatePane(pid, { vview: { versions: list, idx, law: back.law, lawDoc: back.lawDoc, diff: false, cmp: null }, viewBadge: badge })
    })
    .catch((e) => notify(errText(e), 'error', 'Fehler beim Laden'))
    .finally(() => busy(pid, -1))
}

// ---------------------------------------------------------------------- Fassungen (f)

export function openFassungen(pid: number): void {
  const p = pane(pid)
  if (!p) return
  if (p.vview && p.vview.versions.length) return showVersions(pid, p.vview.versions, p.vview.lawDoc)
  const d = normDoc(p)
  if (!d) return notify('Fassungen gibt es für Bestimmungen eines Gesetzes (§ / Artikel)', 'warning')
  busy(pid, 1)
  rpc()
    .call<Version[]>('norm_history', { doc_id: d.doc_id })
    .then((vs) => {
      if (!vs.length) return notify('Keine Fassungen gefunden', 'warning')
      showVersions(pid, vs, d.doc_id)
    })
    .catch((e) => notify(`Fassungen nicht ladbar: ${errText(e)}`, 'error'))
    .finally(() => busy(pid, -1))
}

export function showVersions(pid: number, vs: Version[], base: string): void {
  const p = pane(pid)
  const d = p ? cursorDoc(p) : null
  const title = d ? `Fassungen · ${d.title.split(' · ')[0]}` : 'Fassungen'
  const items: ResultItem[] = vs
    .slice()
    .reverse()
    .map((v) => ({ hit: versionHit(v, base) }))
  const idxOf = (it: ResultItem) => {
    const v = hitVersion(it.hit)
    return v ? vs.findIndex((x) => x.doc_id === v.doc_id) : -1
  }
  let id = 0
  id = pushDialog({
    type: 'results',
    pane: pid,
    purpose: 'versions',
    title: `${title} · ${vs.length}`,
    hints: 'Enter öffnen · c Vergleich mit geltender · d Diff zur vorigen · Esc schließen',
    items,
    onPick: (it) => {
      const i = idxOf(it)
      if (i >= 0) openVersion(pid, vs[i], vs, i)
    },
    extra: (it, key) => {
      const i = idxOf(it)
      if (i < 0) return false
      if (key === 'd') {
        if (i === 0) {
          noEarlier(vs[0])
          return true
        }
        set((s) => ({ dialogs: s.dialogs.filter((x) => x.id !== id) }))
        openDiff(pid, vs[i - 1], vs[i], vs, i)
        return true
      }
      if (key === 'c') {
        const cur = currentIdx(vs)
        if (cur < 0 || cur === i) {
          nothingToCompare(cur)
          return true
        }
        set((s) => ({ dialogs: s.dialogs.filter((x) => x.id !== id) }))
        openCompare(pid, vs, i)
        return true
      }
      return false
    }
  })
}

/** What changed old → new (d: the version before) – side-by-side or markup. */
export function openDiff(pid: number, old: Version, nw: Version, list: Version[], idx: number): void {
  let title = `${nw.section} · Änderungen ${germanDate(old.valid_from)} → ${germanDate(nw.valid_from)}`
  if (nw.change) title += ` · ${nw.change.label}`
  const c: Comparison = {
    kind: 'previous',
    old,
    new: nw,
    markup: null,
    side: null,
    lTitle: `Fassung ${versionSpan(old)}`,
    rTitle: nw.current ? `geltende Fassung ${versionSpan(nw)}` : `Fassung ${versionSpan(nw)}`
  }
  loadCompare(pid, c, title, list, idx)
}

/** Fassungsvergleich of version i with the geltende Fassung (older left, newer right). */
export function openCompare(pid: number, list: Version[], i: number): void {
  const cur = currentIdx(list)
  if (cur < 0 || cur === i || i < 0 || i >= list.length) return nothingToCompare(cur)
  const v = list[i]
  const g = list[cur]
  let c: Comparison = { kind: 'current', old: v, new: g, markup: null, side: null, lTitle: `Fassung ${versionSpan(v)}`, rTitle: `geltende Fassung ${versionSpan(g)}` }
  if (i > cur) c = { ...c, old: g, new: v, lTitle: `geltende Fassung ${versionSpan(g)}`, rTitle: `künftige Fassung ${versionSpan(v)}` }
  const what = g.section + (g.hit?.abbr ? ` ${g.hit.abbr}` : '')
  loadCompare(pid, c, `${what} · Vergleich mit der geltenden Fassung`, list, i)
}

/** c in the text: viewed Fassung ↔ geltende; in the Vergleich again → the Fassung alone. */
export function compareCurrent(pid: number): void {
  const v = pane(pid)?.vview
  if (!v) return notify('Fassungsvergleich: zuerst eine ältere Fassung öffnen (f bzw. r → Fassungen)', 'info')
  if (v.cmp?.kind === 'current' && v.idx < v.versions.length) return openVersion(pid, v.versions[v.idx], v.versions, v.idx)
  if (!v.versions.length || v.idx >= v.versions.length) return notify('Vergleich mit der geltenden Fassung: zuerst eine Fassung öffnen (f)', 'info')
  const cur = currentIdx(v.versions)
  if (cur < 0 || cur === v.idx) return nothingToCompare(cur)
  openCompare(pid, v.versions, v.idx)
}

/** Word diff + side-by-side rows in one call. A new comparison opens in a new tab; one that is
 * already shown (< >, c, d in the comparison) changes in place. */
export function loadCompare(
  pid: number,
  c: Comparison,
  title: string,
  list: Version[],
  idx: number,
  back?: ReturnType<typeof backOf>
): void {
  const p = pane(pid)
  if (!p) return
  const way = back ?? backOf(p)
  if (back || !p.vview?.cmp) return inNewTab(pid, (id) => fetchCompare(id, c, title, list, idx, way))
  fetchCompare(pid, c, title, list, idx, way)
}

function fetchCompare(pid: number, c: Comparison, title: string, list: Version[], idx: number, back: ReturnType<typeof backOf>): void {
  busy(pid, 1)
  rpc()
    .call<Doc>('norm_diff', { a: c.old.doc_id, b: c.new.doc_id, title, side: true })
    .then((d) => {
      const side = d.side ?? null
      const markup = { ...d, side: null }
      const vview: VersionView = { versions: list, idx, law: back.law, lawDoc: back.lawDoc, diff: true, cmp: { ...c, side, markup } }
      updatePane(pid, { vview })
      showCompare(pid, true)
    })
    .catch((e) => notify(`Diff nicht möglich: ${errText(e)}`, 'error'))
    .finally(() => busy(pid, -1))
}

/** What the comparison shows now: the chosen layout, but markup when the side is too
 * narrow or the bridge sent no side-by-side rows. */
export function compareLayout(p: Pane): 'side' | 'markup' {
  const c = p.vview?.cmp
  if (!c || !c.side || (!compactWeb() && (get().cmpLayout === 'markup' || p.narrow))) return 'markup'
  return 'side'
}

/** Put the comparison into the reader in the current layout (cursor stays at the paragraph). */
export function showCompare(pid: number, announce: boolean): void {
  const p = pane(pid)
  const v = p?.vview
  const c = v?.cmp
  if (!p || !v || !c || !c.markup) return
  let keep = ''
  if (p.single && /^(cmp|diff):/.test(p.single.doc_id) && p.cursor) keep = p.single.blocks[p.cursor.block]?.text ?? ''
  const layout = compareLayout(p)
  if (layout === 'side' && c.side) {
    const info: DiffInfo = { a: c.old.doc_id, b: c.new.doc_id, added: c.markup.diff?.added ?? 0, removed: c.markup.diff?.removed ?? 0, marks: [] }
    const left: DiffMark[] = []
    for (const m of c.side.marks) (m.side === 'old' ? left : info.marks).push(m)
    const doc: Doc = { ...c.side.doc, diff: info }
    applyOpened(pid, { kind: 'doc', doc } as Opened, {}, true)
    updatePane(pid, { side: { left: c.side.left, marks: left, lTitle: c.lTitle, rTitle: c.rTitle } })
  } else {
    applyOpened(pid, { kind: 'doc', doc: { ...c.markup } } as Opened, {}, true)
  }
  updatePane(pid, (q) => {
    const patch: Partial<Pane> = { vview: v }
    if (keep && q.single) {
      const k = keep.slice(0, 40).toLowerCase()
      const bi = q.single.blocks.findIndex((b) => b.text.toLowerCase().startsWith(k))
      if (bi >= 0) {
        patch.cursor = { doc: q.single.doc_id, block: bi }
        patch.scroll = { doc: q.single.doc_id, block: bi, seq: Date.now() }
      }
    }
    return patch
  })
  updatePane(pid, (q) => ({ viewBadge: compareBadge(q) }))
  const q = pane(pid)
  if (announce && q && layout === 'markup' && get().cmpLayout !== 'markup' && c.side) {
    notify(get().panes.length > 1 ? 'Split-Ansicht: zu schmal für side-by-side – Markup' : 'Zu schmal für side-by-side – Markup', 'info')
  }
}

/** 'Fassung 01.03.1991 ↔ geltend · +12 −5 · side-by-side' (header). */
export function compareBadge(p: Pane): string {
  const c = p.vview?.cmp
  if (!c) return p.viewBadge
  const counts = c.markup?.diff ? `+${c.markup.diff.added} −${c.markup.diff.removed}` : ''
  const layout = compareLayout(p) === 'markup' ? 'Markup' : 'side-by-side'
  if (c.kind === 'current') {
    const what = c.new.future ? `geltend ↔ künftig ab ${germanDate(c.new.valid_from)}` : `Fassung ${germanDate(c.old.valid_from)} ↔ geltend`
    return `${what} · ${counts} · ${layout}`
  }
  return `Diff ${counts} · ${layout}`
}

/** s in a comparison: side-by-side ↔ markup (remembered, setting compare_layout). */
export function toggleCompareLayout(pid: number): void {
  const p = pane(pid)
  const c = p?.vview?.cmp
  if (!p || !c) return notify('s wechselt im Vergleich zwischen side-by-side und Markup – c vergleicht mit der geltenden Fassung', 'info')
  if (!c.side) return notify('Side-by-side braucht eine neuere Bridge (uv sync) – Markup', 'warning')
  const next = get().cmpLayout === 'markup' ? 'side' : 'markup'
  set({ cmpLayout: next })
  void rpc().call('set_setting', { key: 'compare_layout', value: next }).catch(() => {})
  if (next === 'side' && p.narrow) {
    updatePane(pid, (q) => ({ viewBadge: compareBadge(q) }))
    return notify('Side-by-side gewählt – braucht mehr Breite, bis dahin Markup', 'info')
  }
  showCompare(pid, false)
}

/** After a resize the comparison may have to change between side and markup. */
export function relayoutCompare(pid: number): void {
  const p = pane(pid)
  if (!p?.vview?.cmp) return
  if (!!p.side !== (compareLayout(p) === 'side')) showCompare(pid, true)
}

/** < / > while a version is shown → older / newer (a diff stays a diff). */
export function stepVersion(pid: number, d: number): void {
  const v = pane(pid)?.vview
  if (!v || !v.versions.length) return
  const i = v.idx + d
  if (i < 0) return noEarlier(v.versions[0])
  if (i >= v.versions.length) return notify('Keine spätere Fassung im RIS', 'info')
  if (v.cmp?.kind === 'current') {
    if (v.versions[i].current) {
      openVersion(pid, v.versions[i], v.versions, i)
      return notify('Geltende Fassung – nichts zu vergleichen', 'info')
    }
    return openCompare(pid, v.versions, i)
  }
  if (v.diff) {
    if (i === 0) return noEarlier(v.versions[0])
    return openDiff(pid, v.versions[i - 1], v.versions[i], v.versions, i)
  }
  openVersion(pid, v.versions[i], v.versions, i)
}

/** Esc in a version/diff view: back to the § in the law. */
export function backToLaw(pid: number): boolean {
  const v = pane(pid)?.vview
  if (!v?.law) return false
  updatePane(pid, { vview: null })
  void openLaw(pid, v.law.law, null, v.lawDoc, false)
  return true
}

/** d in the text: what the last amendment changed in the § under the cursor. */
export function diffPrevious(pid: number): void {
  const p = pane(pid)
  if (!p) return
  const v = p.vview
  if (v && v.versions.length) {
    if (v.idx <= 0) return noEarlier(v.versions[0])
    return openDiff(pid, v.versions[v.idx - 1], v.versions[v.idx], v.versions, v.idx)
  }
  const d = normDoc(p)
  if (!d) return notify('Diff gibt es für Bestimmungen eines Gesetzes (§ / Artikel)', 'warning')
  busy(pid, 1)
  rpc()
    .call<Version[]>('norm_history', { doc_id: d.doc_id })
    .then((vs) => {
      let idx = vs.findIndex((x) => x.doc_id === d.doc_id)
      if (idx < 0) idx = currentIdx(vs)
      if (!vs.length) return notify('Keine Fassungen im RIS gefunden', 'info')
      if (idx <= 0) return noEarlier(vs[Math.max(0, idx)])
      openDiff(pid, vs[idx - 1], vs[idx], vs, idx)
    })
    .catch((e) => notify(`Fassungen nicht ladbar: ${errText(e)}`, 'error'))
    .finally(() => busy(pid, -1))
}

// ---------------------------------------------------------------------- Stichtag (D)

export function openLawAt(pid: number): void {
  const p = pane(pid)
  if (!p) return
  if (!p.session && !p.vview) return notify('Zuerst ein Gesetz öffnen', 'warning')
  if (p.session && p.session.law.source !== 'ris') return notify('Fassungen zum Stichtag gibt es für Bundesrecht (RIS)', 'warning')
  pushDialog({ type: 'date', pane: pid })
}

/** The whole law as it was in force on `input` (TT.MM.JJJJ), at the same §. */
export function lawAt(pid: number, input: string): string {
  const iso = parseDate(input)
  if (!iso) return 'Datum als TT.MM.JJJJ eingeben'
  const p = pane(pid)
  const s = p?.session ?? p?.vview?.law
  if (!p || !s) return ''
  const section = cursorDoc(p)?.hit?.section ?? ''
  const law = s.law
  busy(pid, 1)
  rpc()
    .call<Opened>('law_at', { law, date: iso, section })
    .then((o) => {
      if (o.empty) return notify(`${law.label}: am ${germanDate(iso)} keine geltenden Bestimmungen`, 'warning')
      applyOpened(pid, { ...o, kind: 'law' }, { note: `${law.label} · Fassung vom ${germanDate(iso)}` })
    })
    .catch((e) => notify(errText(e), 'error', 'Fehler beim Laden'))
    .finally(() => busy(pid, -1))
  return ''
}

// ---------------------------------------------------------------------- Judikatur (J)

export function sortByDate(items: ResultItem[]): ResultItem[] {
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => {
      const da = a.it.hit?.date ?? ''
      const db = b.it.hit?.date ?? ''
      return da < db ? 1 : da > db ? -1 : a.i - b.i
    })
    .map((x) => x.it)
}

export function openJudikatur(pid: number): void {
  const p = pane(pid)
  if (!p) return
  const d = normDoc(p)
  if (!d) return notify('Judikatur gibt es zu Bestimmungen eines Gesetzes (§ / Artikel)', 'warning')
  const what = d.title.split(' · ')[0]
  const id = pushDialog({
    type: 'results',
    pane: pid,
    purpose: 'jud',
    title: `Judikatur zu ${what}`,
    loading: true,
    items: [],
    hints: 'Enter öffnen · tippen filtert · neueste zuerst · Esc schließen'
  })
  const add = (hits: Hit[]) =>
    updateDialog<ResultsDialog>(id, (dl) => ({ items: sortByDate([...dl.items, ...hits.map((hit) => ({ hit }))]) }))
  rpc()
    .call<{ norm: string; hits: Hit[] }>(
      'judikatur',
      { doc_id: d.doc_id },
      { timeoutMs: 0, onEvent: (ev: { hits?: Hit[] }) => ev.hits && add(ev.hits) }
    )
    .then((res) => {
      const dl = dialog<ResultsDialog>(id)
      if (!dl) return
      if (!dl.items.length) add(res.hits) // from the cache: no events
      const n = dialog<ResultsDialog>(id)?.items.length ?? 0
      updateDialog<ResultsDialog>(id, () => ({
        loading: false,
        title: n ? `Judikatur zu ${what} · ${n}` : `Keine Judikatur zu ${what} (Norm ${res.norm})`
      }))
    })
    .catch((e) => {
      updateDialog<ResultsDialog>(id, () => ({ loading: false }))
      notify(`Judikatur nicht ladbar: ${errText(e)}`, 'error')
    })
}

/** Watchlist: diff of two documents by id (no version list). */
export function openDiffIds(pid: number, oldId: string, newId: string, section: string, title: string): void {
  const p = pane(pid)
  if (!p) return
  const old: Version = { doc_id: oldId, section, valid_from: 'bisher', kundmachung: '', current: false, never: false, future: false, label: '', span: '' }
  const nw: Version = { ...old, doc_id: newId, valid_from: 'jetzt' }
  loadCompare(pid, { kind: 'watch', old, new: nw, markup: null, side: null, lTitle: 'zuletzt gesehen', rTitle: 'jetzt geltend' }, title, [], 0, {
    law: p.session,
    lawDoc: cursorDoc(p)?.doc_id ?? ''
  })
}
