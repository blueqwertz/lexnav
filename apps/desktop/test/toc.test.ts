import { describe, expect, it } from 'vitest'
import { tocHeading } from '../src/renderer/src/components/Toc'

describe('TOC heading', () => {
  it('drops a heading that only repeats the §', () => {
    expect(tocHeading('§ 89', '§ 89.')).toBe('')
    expect(tocHeading('§ 89', null)).toBe('')
  })
  it('keeps a real Paragraphenüberschrift', () => {
    expect(tocHeading('§ 108', 'Antrag auf Einstellung')).toBe('Antrag auf Einstellung')
  })
})
