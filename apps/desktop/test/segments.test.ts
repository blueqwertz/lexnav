import { describe, expect, it } from 'vitest'
import { blockIndent, boldRanges, listSymbol, segments } from '../src/renderer/src/lib/segments'

const plain = (segs: { text: string }[]) => segs.map((s) => s.text).join('')

describe('block text rendering', () => {
  it('only the leading § / Art designation is bold – Absatznummern stay regular (KODEX)', () => {
    expect(boldRanges('§ 879. (1) Ein Vertrag, der … (2) Insbesondere', 'abs')).toEqual([{ start: 0, end: 6 }])
    expect(boldRanges('(1) Erster Satz', 'abs')).toEqual([])
    expect(boldRanges('Art. 7. Gleichheit', 'li')).toEqual([{ start: 0, end: 7 }])
    expect(boldRanges('§ 879. Überschrift', 'h2')).toEqual([])
    expect(boldRanges('a (1) (2) b', 'meta')).toEqual([])
  })

  it('segments keep the exact text (DOM selection offsets = block offsets)', () => {
    const t = '§ 1. Dieses Gesetz gilt für Verträge – „äöü“ 😀 Ende.'
    const segs = segments(t, 'abs', {
      highlights: [{ id: 1, start: 5, end: 18, color: 2 }],
      diff: [{ start: 12, end: 25, op: '+' }],
      temp: { start: t.indexOf('😀'), end: t.indexOf('😀') + 2 }
    })
    expect(plain(segs)).toBe(t)
    let at = 0
    for (const s of segs) {
      expect(s.start).toBe(at)
      at += s.text.length
    }
    const hl = segs.filter((s) => s.hl === 2)
    expect(plain(hl)).toBe(t.slice(5, 18))
    expect(plain(segs.filter((s) => s.add))).toBe(t.slice(12, 25))
    expect(plain(segs.filter((s) => s.hit))).toBe('😀') // a surrogate pair = 2 UTF-16 units
    expect(segs[0]).toMatchObject({ text: '§ 1.', bold: true })
  })

  it('overlapping highlights: the later one wins the colour, both ids are kept', () => {
    const segs = segments('abcdef', 'abs', {
      highlights: [
        { id: 1, start: 0, end: 4, color: 1 },
        { id: 2, start: 2, end: 6, color: 3 }
      ]
    })
    expect(segs.map((s) => [s.text, s.hl, s.hlIds])).toEqual([
      ['ab', 1, [1]],
      ['cd', 3, [1, 2]],
      ['ef', 3, [2]]
    ])
  })

  it('diff marks: removed / added; out-of-range marks are clipped', () => {
    const segs = segments('alt neu', 'abs', {
      diff: [
        { start: 0, end: 3, op: '-' },
        { start: 4, end: 99, op: '+' }
      ]
    })
    expect(segs.map((s) => [s.text, !!s.del, !!s.add])).toEqual([
      ['alt', true, false],
      [' ', false, false],
      ['neu', false, true]
    ])
  })

  it('empty text renders one empty segment', () => {
    expect(segments('', 'gap')).toEqual([{ text: '', start: 0 }])
  })

  it('list items hang in a symbol column, indent levels add 1.8em', () => {
    expect(listSymbol('1. Erstens', 'li')).toBe(3)
    expect(listSymbol('Erstens', 'li')).toBe(0)
    expect(listSymbol('1. Erstens', 'abs')).toBe(0)
    expect(blockIndent('1. Erstens', 'li', 1)).toEqual({ paddingLeft: '2.7em' })
    expect(blockIndent('a) Zweitens', 'li', 2)).toEqual({ paddingLeft: '4.5em' })
    expect(blockIndent('10. Zehntens', 'li', 1)).toEqual({ paddingLeft: '3.1em' })
    expect(blockIndent('Text', 'abs', 2)).toEqual({ paddingLeft: '3.6em' })
    expect(blockIndent('Text', 'abs', 0)).toEqual({})
  })
})
