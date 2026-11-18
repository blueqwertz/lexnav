// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest'
import type { Doc } from '@shared/types'
import { recentDocuments, rememberPublicDocument } from '../src/renderer/src/lib/offline'

const doc: Doc = {
  doc_id: 'NOR1',
  kind: 'norm',
  title: '§ 879 ABGB',
  blocks: [{ text: 'Öffentlicher Rechtstext', style: 'p', indent: 0 }],
  source: 'https://www.ris.bka.gv.at/Dokument.wxe?Dokumentnummer=NOR1',
  reference: '§ 879 ABGB',
  citation: '§ 879 ABGB',
  meta: [['Privater Kontext', 'intern']],
  hit: null,
  highlights: [{ id: 1, block: 0, start: 0, end: 1, color: 0, text: 'Ö', note: 'Private Notiz' }]
}

describe('offline reading snapshots', () => {
  beforeEach(() => localStorage.clear())

  it('keeps readable public text without account annotations or metadata', () => {
    rememberPublicDocument(doc)
    expect(recentDocuments()).toEqual([{ ...doc, meta: [], highlights: [] }])
    expect(JSON.stringify(recentDocuments())).not.toMatch(/Privat/)
  })

  it('keeps the ten most recent documents and excludes other origins', () => {
    for (let n = 0; n < 12; n++) rememberPublicDocument({ ...doc, doc_id: `NOR${n}` })
    rememberPublicDocument(doc)
    rememberPublicDocument({ ...doc, doc_id: 'private', source: 'https://lexnav.test/account/export' })
    expect(recentDocuments().map((item) => item.doc_id)).toEqual([
      'NOR1', 'NOR11', 'NOR10', 'NOR9', 'NOR8', 'NOR7', 'NOR6', 'NOR5', 'NOR4', 'NOR3'
    ])
  })
})
