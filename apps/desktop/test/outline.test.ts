import { describe, expect, it } from 'vitest'
import { documentOutline, visibleOutline } from '../src/renderer/src/lib/outline'

const b = (style: string, text: string) => ({ style, text, indent: 0 })

describe('outline of a single document', () => {
  it('lists the Randnummern of an OGH decision under its headings', () => {
    const o = documentOutline([
      b('h2', 'Text'),
      b('abs', 'Begründung:'),
      b('abs', '[1] Am 16. 10. 2023 wurde ein Insolvenzverfahren eröffnet.'),
      b('abs', '[2] Am 24. 10. 2023 war der Insolvenzverwalter …'),
      b('h2', 'Rechtliche Beurteilung'),
      b('abs', '[3] Der Revisionsrekurs ist zulässig.')
    ])
    expect(o.map((e) => [e.kind, e.num ?? e.label, e.depth])).toEqual([
      ['h', 'Text', 0],
      ['rn', '1', 1],
      ['rn', '2', 1],
      ['h', 'Rechtliche Beurteilung', 0],
      ['rn', '3', 1]
    ])
    expect(o[1].label).toBe('Am 16. 10. 2023 wurde ein Insolvenzverfahren eröffnet.')
  })

  it('VwGH/VfGH "1 Text" and EuGH "36  Text"; Roman part headings; only counting numbers', () => {
    const o = documentOutline([
      b('h2', 'Begründung'),
      b('abs', 'I. Antrag'),
      b('abs', '1 1.1. Mit Bescheid des Landeshauptmannes …'),
      b('abs', '20 000 t sind zu lagern.'),
      b('abs', '2  Die Richtlinie 91/676 hat gemäß ihrem Art. 1 zum Ziel …'),
      b('abs', 'II. Rechtslage'),
      b('abs', '7 Tage später …'),
      b('abs', '3 § 24 ABGB lautet:'),
      b('li', '1. die eine Kapazitätsausweitung …'),
      b('abs', 'III. Im Übrigen werden die Beschwerden abgewiesen.')
    ])
    expect(o.map((e) => [e.kind, e.num ?? e.label, e.depth])).toEqual([
      ['h', 'Begründung', 0],
      ['h', 'I. Antrag', 1],
      ['rn', '1', 2],
      ['rn', '2', 2],
      ['h', 'II. Rechtslage', 1],
      ['rn', '3', 2]
    ])
  })

  it('Findok "Rz" blocks count as Randnummern', () => {
    const o = documentOutline([b('rz', 'Rz 1'), b('abs', 'x'), b('rz', 'Rz 2'), b('rz', 'Rz 3')])
    expect(o.filter((e) => e.kind === 'rn').map((e) => e.num)).toEqual(['1', '2', '3'])
  })

  it('fewer than three Randnummern: headings only', () => {
    const o = documentOutline([b('h2', 'Spruch'), b('abs', '1 Euro wird bezahlt.'), b('abs', '2 Mal …')])
    expect(o.map((e) => e.label)).toEqual(['Spruch'])
  })

  it('switch to headings only', () => {
    const o = documentOutline([b('h1', 'Urteil'), b('abs', '1  a'), b('abs', '2  b'), b('abs', '3  c')])
    expect(visibleOutline(o, false).map((e) => e.label)).toEqual(['Urteil'])
    expect(visibleOutline(o, true)).toHaveLength(4)
  })
})
