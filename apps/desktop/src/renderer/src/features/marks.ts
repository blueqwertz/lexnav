// Markieren 1–4, entfernen, kopieren, Zitat – on the DOM selection or the cursor paragraph.

import { host } from '@/lib/host'
import { errText } from '@/lib/rpc'
import { notify } from '@/lib/notify'
import { proGate } from '@/lib/pro'
import { cursorDoc, pane, rpc, updatePane } from '@/state/store'
import { readers, type SelSpan } from '@/state/readers'
import type { Highlight } from '@shared/types'
import { docOf, setMarks } from './open'

/** The selection spans of the pane, or the cursor's whole paragraph without a selection. */
export function spansFor(pid: number): SelSpan[] {
  const sel = readers.get(pid)?.selection()
  if (sel && sel.length) return sel
  const p = pane(pid)
  if (!p?.cursor) return []
  const d = docOf(p, p.cursor.doc)
  const b = d?.blocks[p.cursor.block]
  if (!d || !b) return []
  return [{ doc: d.doc_id, block: p.cursor.block, start: 0, end: b.text.length }]
}

export function mark(pid: number, color: number): void {
  const p = pane(pid)
  if (!p || !proGate('marks')) return
  if (p.vview?.cmp) return notify('Markieren geht in einer Fassung, nicht im Vergleich (c: zurück zur Fassung)', 'info')
  const spans = spansFor(pid)
  readers.get(pid)?.clearSelection()
  updatePane(pid, { selecting: false })
  const byDoc = new Map<string, { block: number; start: number; end: number }[]>()
  for (const s of spans) {
    if (s.end <= s.start) continue
    const list = byDoc.get(s.doc) ?? []
    list.push({ block: s.block, start: s.start, end: s.end })
    byDoc.set(s.doc, list)
  }
  for (const [doc, list] of byDoc) {
    rpc()
      .call<{ highlights: Highlight[] }>('marks_add', { doc_id: doc, color, spans: list })
      .then((r) => setMarks(doc, r.highlights))
      .catch((e) => notify(`Markieren fehlgeschlagen: ${errText(e)}`, 'error'))
  }
}

/** x: the highlights under the selection / pointer, else all in the cursor paragraph. */
export function unmark(pid: number, at?: { doc: string; ids: number[] }): void {
  const p = pane(pid)
  if (!p) return
  if (p.vview?.cmp) return notify('Markieren geht in einer Fassung, nicht im Vergleich (c: zurück zur Fassung)', 'info')
  let doc = at?.doc ?? ''
  let ids = at?.ids ?? []
  if (!ids.length) {
    const sel = readers.get(pid)?.selection()
    if (sel?.length) {
      for (const s of sel) {
        const d = docOf(p, s.doc)
        for (const h of d?.highlights ?? []) {
          if (h.block === s.block && h.start < Math.max(s.end, s.start + 1) && s.start <= h.end) {
            doc = s.doc
            ids.push(h.id)
          }
        }
      }
    }
  }
  if (!ids.length && p.cursor) {
    const d = docOf(p, p.cursor.doc)
    doc = p.cursor.doc
    ids = (d?.highlights ?? []).filter((h) => h.block === p.cursor!.block).map((h) => h.id)
  }
  if (!ids.length) return notify('Keine Markierung hier', 'info')
  rpc()
    .call<{ highlights: Highlight[] }>('marks_remove', { doc_id: doc, ids })
    .then((r) => {
      setMarks(doc, r.highlights)
      notify('Markierung entfernt', 'info')
    })
    .catch((e) => notify(errText(e), 'error'))
}

export function copySelection(pid: number): void {
  const r = readers.get(pid)
  let text = r?.selectedText() ?? ''
  if (!text) {
    const p = pane(pid)
    const d = p?.cursor ? docOf(p, p.cursor.doc) : null
    text = d?.blocks[p!.cursor!.block]?.text ?? ''
  }
  if (!text) return
  copy(text, 'In Zwischenablage kopiert')
}

export function copyCitation(pid: number): void {
  const p = pane(pid)
  const d = p ? cursorDoc(p) : null
  if (!d) return
  const c = d.citation || d.title
  copy(c, `Zitat kopiert: ${c}`)
}

export function openBrowser(pid: number): void {
  const p = pane(pid)
  const d = p ? cursorDoc(p) : null
  const url = d?.source
  if (!url) return
  void host().openExternal(url).then((ok) => {
    if (!ok) copy(url, 'Browser nicht startbar – Link kopiert', true)
  })
}

function copy(text: string, message: string, warning = false): void {
  void host().copy(text)
    .then(() => notify(message, warning ? 'warning' : 'info'))
    .catch((e) => notify(errText(e), 'error', 'Kopieren fehlgeschlagen'))
}
