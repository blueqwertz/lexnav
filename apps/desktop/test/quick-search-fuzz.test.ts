import { describe, expect, it } from 'vitest'
import { canonicalQuery } from '@/lib/mixed-citation'
import { citation } from '@/lib/quick-citation'

const tokens = [
  'ABGB', 'abgb', 'B-VG', 'bvg', 'EStG', 'estg 1988', 'KStG', 'WEG', 'weg', 'ARG', 'arg', 'DSGVO', 'EStR', 'Rom I-VO',
  'Data Act', 'ASVG', 'IO', 'EO', 'StGB', 'MRG', '§', '§§', 'Art', 'Art.', 'Artikel', 'Anl', 'Paragraph', 'par.',
  '1', '12', '879', '1295', '1328a', '12 a', '94', '0', '99999999999', '2022', '1988', 'Abs 2', 'Abs. 3', 'abs', '(3)',
  'Z 4', 'lit a', 'Satz 2', 'f', 'ff', 'iVm', 'idgF', 'a.F.', 'OGH', 'ogh', 'VfGH', 'vwgh', 'BVwG', 'LVwG', 'OLG Wien',
  'seit 2022', 'ab 2019', 'seit 1850', 'Fassung 1.1.2019', 'Fassung 2019-02-30', 'Fassung 2019', 'idF 31.12.2020',
  'Stand vom 1.3.2021', 'Mietvertrag', 'Schutzzweck', 'Judikatur', 'zu', 'und', 'oder', 'nicht', '?', '!', ',', '.', '(',
  ')', '"', '„Klausel“', 'z.B.', '4 Ob 8/25t', 'C-311/18', 'RV 958 XXVII GP', 'Rz 102', 'ECLI:AT:OGH0002:2020:0040OB00008.20T.0101.000',
  '😀', 'Ärzte', 'Straße', ' ', '\t', '  ', '-', '/', '\\', '[', '*', '$&', '.*', '(?:', 'null', 'undefined'
]

function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31
    return seed / 2 ** 31
  }
}

function inputs(count: number) {
  const next = random(20261213)
  return Array.from({ length: count }, () => {
    const length = 1 + Math.floor(next() * 7)
    return Array.from({ length }, () => tokens[Math.floor(next() * tokens.length)]).join(next() < 0.85 ? ' ' : '')
  })
}

describe('quick search never breaks on arbitrary input', () => {
  const cases = inputs(3000)

  it.each(cases.slice(0, 3000).map(text => [text]))('%j', (text) => {
    const parsed = citation(text)
    let end = -1
    for (const part of parsed.parts) {
      expect(part.start).toBeGreaterThanOrEqual(end)
      expect(part.end).toBeGreaterThan(part.start)
      expect(part.end).toBeLessThanOrEqual(text.length)
      expect(part.label.trim()).not.toBe('')
      end = part.end
    }

    const canonical = canonicalQuery(text)
    if (canonical) expect(canonical).toMatch(/^(?:§§?|Art\.|Anlage) \d+[a-z]{0,2} \S/)
  })
})

describe('what a lawyer types', () => {
  it.each([
    ['§ 879 ABGB.', '§ 879 ABGB'], ['§ 879 ABGB (', '§ 879 ABGB'], ['§ 12 a ABGB', '§ 12a ABGB'],
    ['Paragraph 879 ABGB', '§ 879 ABGB'], ['par. 879 abgb', '§ 879 ABGB'], ['§ 879 ABGB idgF', '§ 879 ABGB'],
    ['art 6 dsgvo', 'Art. 6 DSGVO'], ['Anl 1 ASVG', 'Anlage 1 ASVG'], ['§ 16 estg', '§ 16 EStG'],
    ['§ 879 iVm § 864a ABGB', undefined], ['§§ 1295 f ABGB', '§§ 1295 ABGB'], ['4 Ob 8/25t', undefined],
    ['§ 1295ff ABGB', '§ 1295 ABGB'], ['§ 1 weg', '§ 1 WEG'], ['ABGB 200 Jahre', undefined],
    ['§ 1325 und 1326 ABGB', undefined]
  ])('plain citation %j is searched as %j', (input, want) => expect(canonicalQuery(input)).toBe(want))

  it('keeps Ziffer apart from a lettered section', () => {
    expect(citation('§ 2 Z 3 KSchG').section?.label).toBe('§ 2')
    expect(citation('§ 1295 f ABGB').section?.label).toBe('§ 1295')
  })
  it('reads a quantity as no provision and a lowercase law only after a marked provision', () => {
    for (const text of ['ABGB 200 Jahre', 'EStG 10000 Euro', 'ABGB 5 %']) expect(citation(text).section).toBeUndefined()
    expect(citation('§ 200 Jahre ABGB').section?.label).toBe('§ 200')
    expect(citation('§ 1 weg').law?.key).toBe('WEG 2002')
    expect(citation('§§ 1325, 1326 ABGB').parts[0]).toMatchObject({ start: 0, end: 7, label: '§§ 1325' })
    for (const text of ['weg § 1', 'ich gehe weg', 'arg § 1']) expect(citation(text).law).toBeUndefined()
  })
})
