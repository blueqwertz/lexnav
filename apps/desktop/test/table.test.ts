import { describe, expect, it } from 'vitest'
import { tableCells } from '../src/renderer/src/components/BlockText'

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
