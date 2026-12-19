import type { Doc } from '@shared/types'
import { host } from './host'

// Increment the key when changing the snapshot format. App-shell updates keep compatible texts.
const KEY = 'lexnav:public-reading:v1'
const MAX_DOCUMENTS = 10
const MAX_BYTES = 1_000_000
const PUBLIC_SOURCES = new Set(['www.ris.bka.gv.at', 'ris.bka.gv.at', 'eur-lex.europa.eu', 'findok.bmf.gv.at'])

export const OFFLINE_SEARCH = 'Offline – neue Suchen benötigen eine Internetverbindung.'

export function isOfflineWeb(): boolean {
  return !host().desktop && !navigator.onLine
}

export function recentDocuments(): Doc[] {
  try {
    const items = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(items) ? items : []
  } catch {
    return []
  }
}

export function rememberPublicDocument(doc: Doc): void {
  if (doc.diff || doc.side || !doc.blocks.length) return
  try {
    const source = new URL(doc.source)
    if (source.protocol !== 'https:' || !PUBLIC_SOURCES.has(source.hostname)) return
    // Copy only public document fields. The bridge also returns account annotations and hit context.
    const snapshot: Doc = {
      doc_id: doc.doc_id,
      kind: doc.kind,
      title: doc.title,
      heading: doc.heading,
      blocks: doc.blocks.map(({ text, style, indent }) => ({ text, style, indent })),
      source: doc.source,
      reference: doc.reference,
      citation: doc.citation,
      meta: [],
      hit: null,
      highlights: []
    }
    if (doc.fetched_at != null) snapshot.fetched_at = doc.fetched_at
    if (JSON.stringify(snapshot).length > MAX_BYTES) return
    const items = [snapshot, ...recentDocuments().filter((item) => item.doc_id !== snapshot.doc_id)]
      .slice(0, MAX_DOCUMENTS)
    while (JSON.stringify(items).length > MAX_BYTES) items.pop()
    localStorage.setItem(KEY, JSON.stringify(items))
  } catch {
    // Storage may be disabled or full.
  }
}
