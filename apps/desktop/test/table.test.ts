import { describe, expect, it } from 'vitest'
import { numericCell, tableCells, tableColumns } from '../src/renderer/src/lib/layout'

describe('table rows', () => {
  it('splits cells and keeps the separators (text stays block.text)', () => {
    const t = 'für die ersten 13 539 Euro (Anm. 2) │ 0%'
    const c = tableCells(t)!
    expect(c.map((x) => t.slice(x.start, x.end))).toEqual(['für die ersten 13 539 Euro (Anm. 2)', ' │ ', '0%'])
    expect(c.map((x) => t.slice(x.start, x.end)).join('')).toBe(t)
    expect(c.filter((x) => x.sep)).toHaveLength(1)
  })
  it('no separator → no cells', () => {
    expect(tableCells('nur Text')).toBeNull()
  })
})

describe('table columns', () => {
  it('rows of one table share a template; short columns get a fixed width', () => {
    const blocks = [
      { style: 'abs', text: 'Anhang 1' },
      { style: 'table', text: ' │ Spalte 1 │ Spalte 2' },
      { style: 'table', text: 'Z 1 │ a) Deponien für gefährliche Abfälle;\nb) Anlagen zur Behandlung │ ' },
      { style: 'abs', text: 'danach' },
      { style: 'table', text: 'Einkommen │ 0%' }
    ]
    const cols = tableColumns(blocks)
    expect(cols[0]).toBeUndefined()
    expect(cols[1]).toBe(cols[2])
    expect(cols[1]?.cols).toBe('4ch minmax(0, 36fr) 9ch')
    expect(cols[1]?.heads).toEqual(['', 'Spalte 1', 'Spalte 2'])
    expect(cols[4]?.cols).toBe('10ch 3ch')
    expect(tableColumns(blocks)).toBe(cols)
  })
  it('a rare long cell does not widen a short column', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ style: 'table', text: `Z ${i + 1} │ Vorhaben mit einer langen Beschreibung` }))
    rows.push({ style: 'table', text: '(Anm.: Z 38 aufgehoben durch BGBl. I Nr. 153/2004) │ ' })
    expect(tableColumns(rows)[0]?.cols).toBe('5ch minmax(0, 38fr)')
  })
  it('numeric cells', () => {
    expect(numericCell('13 539 €')).toBe(true)
    expect(numericCell('25%')).toBe(true)
    expect(numericCell('Z 1')).toBe(false)
    expect(numericCell('')).toBe(false)
  })
})
