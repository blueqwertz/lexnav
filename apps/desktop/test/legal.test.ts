// Attribution of every data source, the "unofficial / no legal advice" notice and the embedded
// licence – what About, Settings → Datenquellen and the first-start dialog show.

import { describe, expect, it } from 'vitest'
import { DISCLAIMER, SOURCES, sourceFor } from '@shared/legal'
import { PRODUCT } from '@shared/brand'
import { LICENSE_TEXT } from '@/lib/license'

describe('data sources', () => {
  it('names each source with its licence', () => {
    const notice = Object.fromEntries(SOURCES.map((s) => [s.id, s.notice]))
    expect(notice.ris).toBe('Datenquelle: RIS – Rechtsinformationssystem des Bundes, CC BY 4.0')
    expect(notice.parlament).toBe('Datenquelle: Parlament Österreich, CC BY 4.0')
    expect(notice.eu).toBe('© Europäische Union, https://eur-lex.europa.eu')
    expect(notice.findok).toBe('Quelle: BMF Findok')
    for (const s of SOURCES) expect(s.url).toMatch(/^https:\/\//)
    expect(SOURCES.find((s) => s.id === 'eu')?.note).toContain('umformatiert')
  })

  it('status bar: source of the open document', () => {
    expect(sourceFor('norm')?.short).toBe('RIS (CC BY 4.0)')
    expect(sourceFor('decision')?.id).toBe('ris')
    expect(sourceFor('regv')?.id).toBe('parlament')
    expect(sourceFor('findok')?.id).toBe('findok')
    expect(sourceFor('eu')?.id).toBe('eu')
    expect(sourceFor('norm', 'eu')?.id).toBe('eu') // DSGVO article in an EU law session
    expect(sourceFor('norm', 'findok')?.id).toBe('findok') // EStR Randzahl
    expect(sourceFor(undefined)).toBeNull()
  })
})

describe('notice and licence', () => {
  it('unofficial, no legal advice, only the official promulgation is binding', () => {
    const t = DISCLAIMER.join(' ')
    expect(t).toContain(`${PRODUCT} ist eine inoffizielle App`)
    expect(t).toContain('kein Angebot des Bundes')
    expect(t).toContain('Keine Rechtsberatung')
    expect(t).toContain('Rechtsverbindlich sind nur die Kundmachungen im RIS')
  })

  it('embeds docs/legal/LIZENZ.md (MIT)', () => {
    expect(LICENSE_TEXT).toContain(`# Lizenz`)
    expect(LICENSE_TEXT).toContain('MIT License')
    expect(LICENSE_TEXT).toContain('Permission is hereby granted, free of charge')
  })
})
