// Quick Search recognises Austrian case numbers (Geschäftszahlen, GZ) completely or as prefixes.
// A trailing '*' in `gz` marks a prefix search. Regression guards keep norms and law-text
// searches away from the GZ rules.
import { describe, expect, it } from 'vitest'
import { parse } from '../src/runtime/query.ts'

type Row = [input: string, kind: string, court: string | null, gz: string | null, note?: string]

const GZ: Row[] = [
  ['ogh 6 ob', 'decision', 'Justiz', '6Ob*', 'GZ-Präfix OGH'],
  ['6 ob', 'decision', 'Justiz', '6Ob*', 'GZ-Präfix OGH'],
  ['6Ob', 'decision', 'Justiz', '6Ob*', 'GZ-Präfix OGH'],
  ['ogh: 6 ob', 'decision', 'Justiz', '6Ob*', 'GZ-Präfix OGH'],
  ['OGH 6 Ob 123/24x', 'decision', 'Justiz', '6Ob123/24x', 'GZ Justiz'],
  ['6Ob123/24x', 'decision', 'Justiz', '6Ob123/24x', 'GZ Justiz'],
  ['6 Ob 123/24 x', 'decision', 'Justiz', '6Ob123/24x', 'GZ Justiz'],
  ['ogh 6 ob 123/24 x', 'decision', 'Justiz', '6Ob123/24x', 'GZ Justiz'],
  ['ogh 6 ob 123', 'decision', 'Justiz', '6Ob123*'],
  ['ogh 6 ob 123/24', 'decision', 'Justiz', '6Ob123/24', 'GZ Justiz'],
  ['9 ObA', 'decision', 'Justiz', '9ObA*'],
  ['10 obs 5', 'decision', 'Justiz', '10ObS5*'],
  ['1 ok', 'decision', 'Justiz', '1Ok*'],
  ['olg 1 r', 'decision', 'Justiz', '1R*', 'GZ-Präfix OLG'],
  ['olg 1 r 23/24', 'decision', 'Justiz', '1R23/24', 'GZ Justiz'],
  ['vwgh ra', 'decision', 'Vwgh', 'Ra*'],
  ['vwgh ra 2023/01', 'decision', 'Vwgh', 'Ra 2023/01/*'],
  ['Ra 2023/01', 'decision', 'Vwgh', 'Ra 2023/01/*'],
  ['ra 2023', 'decision', 'Vwgh', 'Ra 2023/*'],
  ['vwgh 2023', 'decision', 'Vwgh', '2023/*'],
  ['vwgh 2020/01/0001', 'decision', 'Vwgh', '2020/01/0001', 'GZ VwGH'],
  ['vwgh Ra 2020/01/0001', 'decision', 'Vwgh', 'Ra 2020/01/0001', 'GZ VwGH'],
  ['vfgh e 12', 'decision', 'Vfgh', 'E12*', 'GZ-Präfix VfGH'],
  ['vfgh g', 'decision', 'Vfgh', 'G*'],
  ['vfgh E 1234/2024', 'decision', 'Vfgh', 'E 1234/2024', 'GZ VfGH'],
  ['bvwg w123', 'decision', 'Bvwg', 'W123*'],
  ['W123 2348', 'decision', 'Bvwg', 'W123 2348*'],
  ['W123 2234567-1', 'decision', 'Bvwg', 'W123 2234567-1', 'GZ BVwG'],
  ['lvwg', 'decision', 'Lvwg', 'LVwG*'],
  ['lvwg 2026/37', 'decision', 'Lvwg', 'LVwG-2026/37*'],
]

describe('GZ queries (parse)', () => {
  it.each(GZ)('%s', (input, kind, court, gz, note) => {
    const q = parse(input)[0]
    expect(q.kind).toBe(kind)
    expect(q.court).toBe(court)
    expect(q.gz).toBe(gz)
    if (note !== undefined) expect(q.note).toBe(note)
  })

  it('no GZ input becomes a plain search', () => {
    for (const [input] of GZ) {
      for (const q of parse(input)) expect(q.kind, input).not.toBe('search')
    }
  })
})

describe('regression guards: not GZ', () => {
  it.each([
    ['ogh zu 879 abgb', 'decision', '879 ABGB', 'Judikatur zur Norm'],
    ['ogh 879 abgb', 'decision', '879 ABGB', 'Judikatur zur Norm'],
  ])('%s', (input, kind, text, note) => {
    const q = parse(input)[0]
    expect(q.kind).toBe(kind)
    expect(q.text).toBe(text)
    expect(q.note).toBe(note)
    expect(q.gz).toBeNull()
  })

  it('879 abgb is a norm', () => {
    const q = parse('879 abgb')[0]
    expect(q.kind).toBe('norm')
    expect(q.law).toBe('ABGB')
    expect(q.section).toBe('879')
  })

  it.each(['5 kschg', '§ 6 ob'])('%s is a norm', (input) => {
    expect(parse(input)[0].kind).toBe('norm')
  })

  it.each(['w123', '2023/01'])('%s is not a decision', (input) => {
    expect(parse(input)[0].kind).not.toBe('decision')
  })
})
