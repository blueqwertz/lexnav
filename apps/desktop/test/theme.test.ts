import { describe, expect, it } from 'vitest'
import { contrast, HL_DARK, HL_LIGHT, TABS_DARK, TABS_LIGHT } from '../src/renderer/src/lib/theme'

describe('colours (as the TUI theme test)', () => {
  it('marker text (#101010) is readable on every marker colour', () => {
    for (const c of [...HL_DARK.slice(1), ...HL_LIGHT.slice(1)]) expect(contrast('#101010', c)).toBeGreaterThan(7)
  })
  it('register colours stand out from the sidebar', () => {
    for (const c of TABS_DARK) expect(contrast(c, '#18181b'), c).toBeGreaterThan(3)
    for (const c of TABS_LIGHT) expect(contrast(c, '#fafafa'), c).toBeGreaterThan(3)
  })
})
